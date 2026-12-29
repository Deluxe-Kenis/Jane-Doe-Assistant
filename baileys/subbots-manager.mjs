// Manager de subbots (sesiones Baileys adicionales) para Jane Doe Assistant.
// Cada subbot tiene su propia carpeta de autenticación, modo y estado; el
// registro se guarda de forma atómica y las sesiones se supervisan/reconectan.
import fs from "node:fs";
import path from "node:path";

const ACTIVE_STATUSES = new Set(["open", "connecting", "pairing", "reconnecting"]);
const STALE_STATUSES = new Set(["open", "connecting", "pairing", "reconnecting"]);

function digitsOf(v) {
  return String(v || "").replace(/\D/g, "");
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
function safeId(id) {
  return /^[A-Za-z0-9_-]{4,24}$/.test(String(id || ""));
}
function maskNumber(num) {
  const s = String(num || "");
  if (s.length <= 4) return s;
  return s.slice(0, 3) + "…" + s.slice(-3);
}

export function createSubbotManager({
  baseDir,
  config,
  baileys,
  createInstance,
  makeLogger = () => undefined,
  log = console.log,
  notifyOwner = async () => {}
}) {
  const {
    makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion,
    Browsers, DisconnectReason
  } = baileys || {};

  const ROOT = path.join(baseDir, (config?.subbots?.dir) || "subbots");
  const REGISTRY = path.join(ROOT, "subbots.json");
  const MAX_SUBBOTS = Math.max(1, Number(config?.subbots?.max) || 10);
  const MAX_ATTEMPTS = Math.max(1, Number(config?.subbots?.maxReconnectAttempts) || 12);
  const BASE_BACKOFF = Math.max(10, Number(config?.subbots?.baseBackoffMs) || 2000);
  const MAX_BACKOFF = Math.max(BASE_BACKOFF, Number(config?.subbots?.maxBackoffMs) || 60000);
  const WATCHDOG_MS = Math.max(20, Number(config?.subbots?.watchdogIntervalMs) || 60000);
  const rawLongDisconnect = config?.subbots?.longDisconnectMs;
  const LONG_DISCONNECT_MS = rawLongDisconnect === undefined || rawLongDisconnect === null
    ? 30 * 60 * 1000
    : Math.max(0, Number(rawLongDisconnect) || 0);
  const LONG_DISCONNECT_CHECK_MS = Math.max(20, Number(config?.subbots?.longDisconnectCheckMs) || 60000);
  const MAIN_NUMBER = digitsOf(config?.bot?.number || config?.pairing?.number || "");
  const VERSION_TTL = 60 * 60 * 1000;

  fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(ROOT, 0o700); } catch {}

  let data = { version: 1, updatedAt: 0, subbots: {} };
  const runtimes = new Map(); // id -> runtime
  const clearingIds = new Set();
  let cachedVersion = null;
  let cachedVersionAt = 0;
  let closing = false;
  let longDisconnectTimer = null;

  // ---------- Registro ----------
  function normalizeRecord(raw, fallbackId) {
    const number = digitsOf(raw?.number || fallbackId);
    const id = String(raw?.id || fallbackId || number);
    return {
      id,
      number,
      label: String(raw?.label || ("Subbot " + String(number).slice(-4))).slice(0, 40),
      enabled: raw?.enabled !== false,
      status: String(raw?.status || "disabled"),
      createdAt: Number(raw?.createdAt) || Date.now(),
      pairedAt: raw?.pairedAt ? Number(raw.pairedAt) : null,
      lastConnectedAt: raw?.lastConnectedAt ? Number(raw.lastConnectedAt) : null,
      lastDisconnectedAt: raw?.lastDisconnectedAt ? Number(raw.lastDisconnectedAt) : null,
      lastError: String(raw?.lastError || "").slice(0, 300),
      reconnectAttempts: Number(raw?.reconnectAttempts) || 0,
      disconnectedSince: raw?.disconnectedSince ? Number(raw.disconnectedSince) : null,
      jid: String(raw?.jid || ""),
      lid: String(raw?.lid || "")
    };
  }

  function loadRegistry() {
    for (const candidate of [REGISTRY, REGISTRY + ".bak"]) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const raw = JSON.parse(fs.readFileSync(candidate, "utf8"));
        if (!raw || typeof raw !== "object" || !raw.subbots || typeof raw.subbots !== "object") continue;
        const subbots = {};
        for (const [id, rec] of Object.entries(raw.subbots)) {
          if (!safeId(id)) continue;
          const norm = normalizeRecord(rec, id);
          if (!/^\d{6,15}$/.test(norm.number)) continue;
          norm.id = norm.number;
          subbots[norm.id] = norm;
        }
        data = { version: 1, updatedAt: Number(raw.updatedAt) || 0, subbots };
        return;
      } catch (e) {
        log("SUBBOT-REGISTRY-LOAD-ERROR:" + candidate + " " + (e?.message || e));
      }
    }
    data = { version: 1, updatedAt: 0, subbots: {} };
  }

  function saveRegistry() {
    try {
      fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 });
      data.updatedAt = Date.now();
      const json = JSON.stringify(data, null, 2) + "\n";
      if (fs.existsSync(REGISTRY)) {
        try { fs.copyFileSync(REGISTRY, REGISTRY + ".bak"); } catch {}
      }
      const tmp = REGISTRY + ".tmp";
      fs.writeFileSync(tmp, json, { mode: 0o600 });
      fs.renameSync(tmp, REGISTRY);
      try { fs.chmodSync(REGISTRY, 0o600); } catch {}
    } catch (e) {
      log("SUBBOT-REGISTRY-SAVE-ERROR:" + (e?.message || e));
    }
  }

  loadRegistry();

  // ---------- Carpetas de sesión ----------
  function subbotDir(id) {
    return path.join(ROOT, String(id));
  }
  function authDir(id) {
    return path.join(subbotDir(id), "auth");
  }
  function modeFile(id) {
    return path.join(subbotDir(id), "mode.json");
  }
  function getVersion() {
    const now = Date.now();
    if (cachedVersion && now - cachedVersionAt < VERSION_TTL) return Promise.resolve(cachedVersion);
    return fetchLatestBaileysVersion()
      .then((v) => {
        if (v?.version) {
          cachedVersion = v.version;
          cachedVersionAt = now;
        }
        return cachedVersion;
      })
      .catch(() => cachedVersion);
  }

  function pruneCorruptBackups(id) {
    try {
      const dir = subbotDir(id);
      if (!fs.existsSync(dir)) return;
      const list = fs.readdirSync(dir).filter((f) => f.startsWith("auth.corrupt-")).sort();
      for (const old of list.slice(0, Math.max(0, list.length - 2))) {
        try { fs.rmSync(path.join(dir, old), { recursive: true, force: true }); } catch {}
      }
    } catch {}
  }

  function ensureAuthIntegrity(id) {
    const dir = authDir(id);
    const credsFile = path.join(dir, "creds.json");
    if (fs.existsSync(credsFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(credsFile, "utf8"));
        if (!parsed || typeof parsed !== "object") throw new Error("creds.json inválido");
      } catch (e) {
        const bad = path.join(subbotDir(id), "auth.corrupt-" + Date.now());
        try {
          fs.renameSync(dir, bad);
        } catch {
          try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
        }
        pruneCorruptBackups(id);
        log("SUBBOT-AUTH-CORRUPT:" + id + " " + (e?.message || e));
        notifyOwner(
          "⚠️ La sesión del subbot *" + (data.subbots[id]?.label || id) + "* estaba dañada y se archivó.\n" +
          "Hay que vincularlo de nuevo con `#subbot reparar " + id + "`."
        ).catch(() => {});
      }
    }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(dir, 0o700); } catch {}
    return dir;
  }

  function removeAuthDir(id) {
    try { fs.rmSync(authDir(id), { recursive: true, force: true }); } catch {}
  }

  // ---------- Utilidades de estado ----------
  function resolve(ref) {
    const key = String(ref || "").trim();
    if (!key) return null;
    if (data.subbots[key]) return data.subbots[key];
    const digits = digitsOf(key);
    if (digits && data.subbots[digits]) return data.subbots[digits];
    const lower = key.toLowerCase();
    return Object.values(data.subbots).find((r) => r.label.toLowerCase() === lower) || null;
  }

  function summary(rec) {
    const rt = runtimes.get(rec.id);
    const live = rt && ACTIVE_STATUSES.has(rt.status) ? rt.status : rec.status;
    return {
      id: rec.id,
      number: rec.number,
      label: rec.label,
      enabled: Boolean(rec.enabled),
      status: live,
      connected: live === "open",
      pairingCode: rt?.pairingCode || "",
      pairingAt: rt?.pairingAt || 0,
      reconnectAttempts: Number(rec.reconnectAttempts) || 0,
      lastError: rec.lastError || "",
      lastConnectedAt: rec.lastConnectedAt || null,
      lastDisconnectedAt: rec.lastDisconnectedAt || null,
      disconnectedSince: rec.disconnectedSince || null,
      offlineMs: rec.disconnectedSince ? Math.max(0, Date.now() - rec.disconnectedSince) : 0,
      pairedAt: rec.pairedAt || null,
      createdAt: rec.createdAt || null,
      jid: rec.jid || "",
      lid: rec.lid || ""
    };
  }

  function fmtDuration(ms) {
    const s = Math.max(0, Math.round(Number(ms || 0) / 1000));
    if (s < 60) return s + " s";
    const m = Math.round(s / 60);
    if (m < 60) return m + " min";
    const h = Math.floor(m / 60);
    const rem = m % 60;
    return h + " h" + (rem ? " " + rem + " min" : "");
  }

  function list() {
    return Object.values(data.subbots).map(summary).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  function setStatus(rec, status, patch = {}) {
    rec.status = status;
    rec.lastError = patch.lastError !== undefined ? String(patch.lastError || "").slice(0, 300) : rec.lastError;
    const rt = runtimes.get(rec.id);
    if (rt) rt.status = status;
    saveRegistry();
  }

  function clearTimers(rt) {
    if (!rt) return;
    for (const key of ["reconnectTimer", "resetTimer", "watchdogTimer", "pairingRefreshTimer"]) {
      if (rt[key]) {
        try { clearTimeout(rt[key]); } catch {}
        try { clearInterval(rt[key]); } catch {}
        rt[key] = null;
      }
    }
  }

  function createRuntime(id) {
    return {
      id,
      gen: 0,
      sock: null,
      host: null,
      auth: null,
      status: "connecting",
      manualStop: false,
      starting: false,
      reconnectTimer: null,
      resetTimer: null,
      watchdogTimer: null,
      pairingCode: null,
      pairingAt: 0,
      pairingPromise: null,
      lastActivityAt: Date.now(),
      openedAt: 0
    };
  }

  async function logoutAndClose(id) {
    const rt = runtimes.get(id);
    if (!rt) return;
    rt.manualStop = true;
    rt.gen++;
    clearTimers(rt);
    const sock = rt.sock;
    if (sock && rt.status === "open") {
      try { await Promise.race([sock.logout?.(), sleep(4000)]); } catch {}
    }
    await closeRuntime(id);
  }

  async function closeRuntime(id, { logout = false } = {}) {
    const rt = runtimes.get(id);
    if (!rt) return;
    rt.manualStop = true;
    rt.gen++;
    clearTimers(rt);
    const sock = rt.sock;
    rt.sock = null;
    rt.pairingCode = null;
    rt.pairingAt = 0;
    if (sock) {
      if (logout) {
        try { await Promise.race([sock.logout?.(), sleep(4000)]); } catch {}
      }
      try { sock.ev?.removeAllListeners?.(); } catch {}
      try { sock.end?.(undefined); } catch {}
    }
    try { rt.host?.shutdown?.(); } catch {}
    runtimes.delete(id);
  }

  // ---------- Notificaciones / pairing ----------
  async function notifyPairing(rec, code) {
    await notifyOwner(
      "🔑 *Código de vinculación para " + rec.label + "*\n" +
      "Número: " + rec.number + "\n\n" +
      "*" + code + "*\n\n" +
      "En el WhatsApp de ese número: Dispositivos vinculados → Vincular con número de teléfono.\n" +
      "Si el código vence, pedí otro con `#subbot codigo " + rec.id + "`."
    ).catch(() => {});
  }

  function requestPairingCode(rt, rec, gen, { notify = true, retries = 4 } = {}) {
    if (rt.pairingPromise) return rt.pairingPromise;
    const run = async () => {
      for (let attempt = 1; attempt <= retries; attempt++) {
        if (rt.gen !== gen || !rt.sock || closing) return null;
        if (rt.auth?.state?.creds?.registered) return null;
        await sleep(attempt === 1 ? 1800 : 4500);
        if (rt.gen !== gen || !rt.sock || closing) return null;
        if (rt.auth?.state?.creds?.registered) return null;
        try {
          const code = await rt.sock.requestPairingCode(rec.number);
          if (rt.gen !== gen || closing) return null;
          const cleanCode = String(code || "");
          if (!cleanCode) throw new Error("código vacío");
          rt.pairingCode = cleanCode;
          rt.pairingAt = Date.now();
          rec.status = "pairing";
          rec.lastError = "";
          saveRegistry();
          log("SUBBOT-PAIRING:" + rec.id + ":" + cleanCode);
          if (notify) await notifyPairing(rec, cleanCode);
          return cleanCode;
        } catch (e) {
          log("SUBBOT-PAIRING-ERROR:" + rec.id + " intento=" + attempt + " " + (e?.message || e));
          if (attempt === retries) {
            rec.lastError = "No se pudo generar el código de vinculación: " + (e?.message || e);
            rec.status = "error";
            rt.status = "error";
            saveRegistry();
          }
        }
      }
      return null;
    };
    rt.pairingPromise = run().finally(() => { rt.pairingPromise = null; });
    return rt.pairingPromise;
  }

  function waitForPairing(id, timeoutMs = 20000) {
    return new Promise((resolvePromise) => {
      const t0 = Date.now();
      const tick = () => {
        const rt = runtimes.get(id);
        if (rt?.pairingCode) return resolvePromise(rt.pairingCode);
        if (rt?.status === "open" || !rt || rt.status === "error") return resolvePromise("");
        if (Date.now() - t0 >= timeoutMs) return resolvePromise(rt?.pairingCode || "");
        setTimeout(tick, 150);
      };
      tick();
    });
  }

  function waitForSettled(id, timeoutMs = 12000) {
    return new Promise((resolvePromise) => {
      const t0 = Date.now();
      const tick = () => {
        const rt = runtimes.get(id);
        const rec = data.subbots[id];
        if (!rt || !rec) return resolvePromise({ status: rec?.status || "error", pairingCode: "" });
        if (rt.pairingCode) return resolvePromise({ status: rt.status, pairingCode: rt.pairingCode });
        if (["open", "error", "logged_out", "replaced", "disabled", "stopped"].includes(rt.status)) {
          return resolvePromise({ status: rt.status, pairingCode: rt.pairingCode || "" });
        }
        if (Date.now() - t0 >= timeoutMs) return resolvePromise({ status: rt.status, pairingCode: rt.pairingCode || "" });
        setTimeout(tick, 150);
      };
      tick();
    });
  }

  // ---------- Desconexión larga: limpieza automática de sesión ----------
  async function clearLongDisconnectedSession(rec) {
    const id = rec.id;
    const offlineMs = rec.disconnectedSince ? Date.now() - rec.disconnectedSince : LONG_DISCONNECT_MS;
    const human = fmtDuration(offlineMs);
    log("SUBBOT-LONG-DISCONNECT-CLEAR:" + id + " offlineMs=" + offlineMs);
    await closeRuntime(id);
    removeAuthDir(id);
    rec.enabled = false;
    rec.status = "needs_pairing";
    rec.disconnectedSince = null;
    rec.reconnectAttempts = 0;
    rec.pairedAt = null;
    rec.jid = "";
    rec.lid = "";
    rec.lastError = "Sesión eliminada automáticamente tras " + human + " desconectado sin poder reconectarse.";
    saveRegistry();
    notifyOwner(
      "🧹 El subbot *" + rec.label + "* (+" + rec.number + ") estuvo desconectado más de " + human +
      " y no pudo reconectarse.\n\n" +
      "Su sesión fue *eliminada automáticamente* y quedó desactivado.\n" +
      "Para volver a vincularlo: `#subbot reparar " + id + "` o `#subbot codigo " + id + "`."
    ).catch(() => {});
  }

  function checkLongDisconnects() {
    if (closing || !(LONG_DISCONNECT_MS > 0)) return;
    const now = Date.now();
    for (const rec of Object.values(data.subbots)) {
      if (!rec.disconnectedSince) continue;
      if (!rec.enabled && rec.status !== "error") continue;
      if (now - rec.disconnectedSince < LONG_DISCONNECT_MS) continue;
      if (clearingIds.has(rec.id)) continue;
      clearingIds.add(rec.id);
      clearLongDisconnectedSession(rec)
        .catch((e) => log("SUBBOT-LONG-DISCONNECT-ERROR:" + rec.id + " " + (e?.message || e)))
        .finally(() => clearingIds.delete(rec.id));
    }
  }

  // ---------- Conexión ----------
  function scheduleReconnect(rt, rec, reason, statusCode = null, { immediate = false } = {}) {
    if (closing || rt.manualStop || !rec.enabled || !data.subbots[rec.id]) return;
    if (rt.reconnectTimer) return;
    const id = rec.id;
    const quick = statusCode === DisconnectReason?.restartRequired;
    const attempt = (rec.reconnectAttempts || 0) + 1;
    rec.reconnectAttempts = attempt;
    if (attempt > MAX_ATTEMPTS) {
      rec.enabled = false;
      rec.status = "error";
      rec.lastError = "Demasiados intentos de reconexión (" + MAX_ATTEMPTS + "): " + (rec.lastError || reason || "sin detalle");
      rt.status = "error";
      saveRegistry();
      log("SUBBOT-GIVEUP:" + id + " attempts=" + attempt);
      notifyOwner(
        "❌ El subbot *" + rec.label + "* superó los intentos de reconexión y quedó detenido.\n" +
        "Último error: " + rec.lastError.slice(0, 180) + "\n" +
        "Para reintentar: `#subbot reconectar " + id + "`."
      ).catch(() => {});
      return;
    }
    let delayMs = immediate ? 250 : Math.min(MAX_BACKOFF, BASE_BACKOFF * Math.pow(2, Math.min(6, attempt - 1)));
    if (!immediate && !quick) delayMs += Math.floor(Math.random() * Math.max(50, Math.min(500, BASE_BACKOFF)));
    if (quick) delayMs = Math.min(delayMs, 800);
    rt.status = "reconnecting";
    rec.status = "reconnecting";
    saveRegistry();
    log("SUBBOT-RETRY:" + id + " attempt=" + attempt + " in=" + Math.round(delayMs) + "ms reason=" + String(reason || "").slice(0, 80));
    rt.reconnectTimer = setTimeout(async () => {
      rt.reconnectTimer = null;
      if (closing || rt.manualStop || !rec.enabled || runtimes.get(id) !== rt) return;
      try {
        await closeRuntime(id);
        await startSession(id, { notifyPairing: true });
      } catch (e) {
        log("SUBBOT-RECONNECT-ERROR:" + id + " " + (e?.stack || e?.message || e));
      }
    }, delayMs);
    rt.reconnectTimer.unref?.();
  }

  function bindEvents(rt, rec, sock, gen) {
    const id = rec.id;
    const alive = () => !closing && rt.gen === gen && runtimes.get(id) === rt;
    const saveCreds = rt.auth?.saveCreds;

    sock.ev.on("creds.update", () => {
      if (!alive()) return;
      Promise.resolve(saveCreds?.()).catch((e) => log("SUBBOT-CREDS-ERROR:" + id + " " + (e?.message || e)));
      if (!rec.pairedAt && rt.auth?.state?.creds?.registered) {
        rec.pairedAt = Date.now();
        saveRegistry();
      }
    });

    sock.ev.on("lid-mapping.update", (pair) => {
      if (alive()) rt.host?.storeLidMapping?.(pair);
    });

    sock.ev.on("messages.upsert", async (ev) => {
      if (!alive()) return;
      rt.lastActivityAt = Date.now();
      if (ev?.type !== "notify") return;
      for (const raw of ev.messages || []) {
        try {
          await rt.host.handleIncoming(raw);
        } catch (e) {
          log("SUBBOT-MSG-ERROR:" + id + " " + (e?.stack || e?.message || e));
        }
      }
    });

    sock.ev.on("group-participants.update", async (ev) => {
      if (!alive()) return;
      rt.lastActivityAt = Date.now();
      try {
        await rt.host.handleGroupEvent(ev);
      } catch (e) {
        log("SUBBOT-GROUP-ERROR:" + id + " " + (e?.stack || e?.message || e));
      }
    });

    sock.ev.on("groups.update", (list) => {
      if (!alive()) return;
      for (const g of list || []) if (g?.id) rt.host?.invalidateGroup?.(g.id);
    });

    sock.ev.on("connection.update", (update) => {
      if (!alive()) return;
      rt.lastActivityAt = Date.now();
      const { connection, lastDisconnect } = update || {};
      if (connection === "open") {
        rt.status = "open";
        rt.pairingCode = null;
        rt.pairingAt = 0;
        rt.openedAt = Date.now();
        rec.status = "open";
        rec.lastConnectedAt = Date.now();
        rec.lastError = "";
        rec.disconnectedSince = null;
        try { rt.host.attachSock(sock); } catch {}
        const creds = rt.host.getCredentials?.() || {};
        rec.jid = creds.meJid || "";
        rec.lid = creds.meLid || "";
        if (rt.auth?.state?.creds?.registered && !rec.pairedAt) rec.pairedAt = Date.now();
        saveRegistry();
        log("SUBBOT-CONN:" + JSON.stringify({
          id, status: "open", engine: "baileys", number: maskNumber(rec.number)
        }));
        if (rt.resetTimer) clearTimeout(rt.resetTimer);
        rt.resetTimer = setTimeout(() => {
          if (!alive() || rec.status !== "open") return;
          if (rec.reconnectAttempts) {
            rec.reconnectAttempts = 0;
            saveRegistry();
          }
        }, 10000);
        rt.resetTimer.unref?.();
        return;
      }
      if (connection === "close") {
        const statusCode = lastDisconnect?.error?.output?.statusCode ?? lastDisconnect?.error?.statusCode;
        const errMsg = lastDisconnect?.error?.message || "";
        const isLogout = statusCode === DisconnectReason?.loggedOut;
        const replaced = statusCode === DisconnectReason?.connectionReplaced;
        rec.lastDisconnectedAt = Date.now();
        rt.sock = null;
        rt.pairingCode = null;
        rt.pairingAt = 0;
        if (rt.resetTimer) { clearTimeout(rt.resetTimer); rt.resetTimer = null; }
        if (rt.watchdogTimer) { clearInterval(rt.watchdogTimer); rt.watchdogTimer = null; }
        log("SUBBOT-CONN:" + JSON.stringify({
          id, status: "close", code: statusCode ?? null,
          reason: String(errMsg || "connection closed").slice(0, 120), isLogout, replaced
        }));
        if (closing || rt.manualStop || !rec.enabled || !data.subbots[id]) return;
        if (isLogout) {
          rec.enabled = false;
          rec.status = "logged_out";
          rec.lastError = "Sesión cerrada por WhatsApp; hay que volver a vincular.";
          rec.reconnectAttempts = 0;
          rec.disconnectedSince = null;
          rt.status = "logged_out";
          saveRegistry();
          removeAuthDir(id);
          log("SUBBOT-LOGGED-OUT:" + id);
          notifyOwner(
            "⚠️ El subbot *" + rec.label + "* (" + rec.number + ") cerró su sesión de WhatsApp y quedó desactivado.\n" +
            "Para volver a vincularlo: `#subbot reparar " + id + "`."
          ).catch(() => {});
          return;
        }
        if (replaced) {
          rec.enabled = false;
          rec.status = "replaced";
          rec.lastError = "Sesión reemplazada por otra instancia.";
          rec.disconnectedSince = null;
          rt.status = "replaced";
          saveRegistry();
          log("SUBBOT-REPLACED:" + id);
          notifyOwner(
            "⚠️ La sesión del subbot *" + rec.label + "* fue reemplazada por otra instancia y se detuvo para evitar conflictos.\n" +
            "Cuando quieras retomarlo: `#subbot reconectar " + id + "`."
          ).catch(() => {});
          return;
        }
        rec.lastError = String(errMsg || "conexión cerrada").slice(0, 200);
        if (!rec.disconnectedSince) rec.disconnectedSince = Date.now();
        scheduleReconnect(rt, rec, "close", statusCode);
      }
    });
  }

  function watchdog(rt, rec, sock, gen) {
    if (rt.gen !== gen || runtimes.get(rec.id) !== rt || rt.status !== "open") return;
    try {
      const ws = sock?.ws;
      const open = ws && typeof ws.isOpen === "boolean" ? ws.isOpen : true;
      if (!open) {
        log("SUBBOT-WATCHDOG:" + rec.id + " socket cerrado detectado, reconectando");
        rt.sock = null;
        if (rt.watchdogTimer) { clearInterval(rt.watchdogTimer); rt.watchdogTimer = null; }
        rec.lastDisconnectedAt = Date.now();
        rec.lastError = "Conexión inactiva detectada por el watchdog.";
        if (!rec.disconnectedSince) rec.disconnectedSince = Date.now();
        scheduleReconnect(rt, rec, "watchdog", null, { immediate: true });
      }
    } catch {}
  }

  async function startSession(id, opts = {}) {
    if (closing) return null;
    const rec = data.subbots[id];
    if (!rec) throw new Error("subbot no encontrado");
    const existing = runtimes.get(id);
    if (existing) {
      if (ACTIVE_STATUSES.has(existing.status) && !opts.force) return existing;
      await closeRuntime(id);
    }
    const rt = createRuntime(id);
    runtimes.set(id, rt);
    rt.starting = true;
    rt.manualStop = false;
    rt.gen++;
    const gen = rt.gen;
    try {
      const dir = subbotDir(id);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(dir, 0o700); } catch {}
      if (opts.fresh) removeAuthDir(id);
      const authPath = ensureAuthIntegrity(id);
      if (gen !== rt.gen) return rt;
      const auth = await useMultiFileAuthState(authPath);
      if (gen !== rt.gen) return rt;
      rt.auth = auth;
      const inst = await createInstance(id, rec.label, { modeFile: modeFile(id), id });
      if (gen !== rt.gen) return rt;
      rt.host = inst.host;
      rt.plugins = inst.plugins;
      rt.registry = inst.registry;
      const version = await getVersion();
      if (gen !== rt.gen) return rt;

      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: auth.state,
        logger: makeLogger(),
        printQRInTerminal: false,
        browser: Browsers.ubuntu("Chrome"),
        syncFullHistory: false,
        markOnlineOnConnect: false,
        getMessage: async () => undefined,
        shouldIgnoreJid: (jid) => jid === "status@broadcast" || jid?.endsWith("@broadcast") || jid?.endsWith("@newsletter")
      });
      rt.sock = sock;
      rt.starting = false;
      rt.host.attachSock(sock);
      const registered = Boolean(auth.state?.creds?.registered);
      rt.status = registered ? "connecting" : "pairing";
      rec.status = rt.status;
      rec.reconnectAttempts = registered ? rec.reconnectAttempts : 0;
      if (registered) {
        if (!rec.disconnectedSince) rec.disconnectedSince = Date.now();
      } else {
        rec.disconnectedSince = null;
      }
      saveRegistry();
      bindEvents(rt, rec, sock, gen);
      rt.watchdogTimer = setInterval(() => watchdog(rt, rec, sock, gen), WATCHDOG_MS);
      rt.watchdogTimer.unref?.();

      if (!registered) {
        requestPairingCode(rt, rec, gen, { notify: opts.notifyPairing !== false })
          .catch((e) => log("SUBBOT-PAIRING-TASK-ERROR:" + id + " " + (e?.message || e)));
      }
      log("SUBBOT-START:" + id + " registered=" + registered + " label=" + rec.label);
      return rt;
    } catch (e) {
      rt.starting = false;
      rec.lastError = String(e?.message || e).slice(0, 300);
      log("SUBBOT-START-ERROR:" + id + " " + (e?.stack || e?.message || e));
      if (gen === rt.gen && !rt.manualStop && rec.enabled) {
        scheduleReconnect(rt, rec, "start-error", null);
      }
      return rt;
    }
  }

  // ---------- API administrativa ----------
  async function add(numberRaw, labelRaw) {
    const number = digitsOf(numberRaw);
    if (!/^\d{6,15}$/.test(number)) {
      throw new Error("Número inválido. Usa solo dígitos con código de país. Ejemplo: `#subbot agregar 5491112345678 Mi Subbot`.");
    }
    if (MAIN_NUMBER && number === MAIN_NUMBER) {
      throw new Error("Ese número es el del bot principal; no se puede agregar como subbot.");
    }
    if (data.subbots[number]) {
      const prev = data.subbots[number];
      throw new Error("Ya existe un subbot con ese número: *" + prev.label + "* (`" + prev.id + "`).");
    }
    if (Object.keys(data.subbots).length >= MAX_SUBBOTS) {
      throw new Error("Se alcanzó el límite de " + MAX_SUBBOTS + " subbots configurado en el host.");
    }
    const rec = normalizeRecord({
      id: number,
      number,
      label: labelRaw ? String(labelRaw).trim().slice(0, 40) : "Subbot " + number.slice(-4),
      enabled: true,
      status: "pairing",
      createdAt: Date.now()
    }, number);
    data.subbots[number] = rec;
    saveRegistry();
    log("SUBBOT-ADD:" + number + " label=" + rec.label);
    await startSession(number, { fresh: true, notifyPairing: false });
    const pairingCode = await waitForPairing(number, 20000);
    return { record: summary(rec), pairingCode, status: runtimes.get(number)?.status || rec.status };
  }

  async function reconnect(ref, { notifyPairing = false } = {}) {
    const rec = resolve(ref);
    if (!rec) throw new Error("Subbot no encontrado. Usa `#subbots` para ver la lista.");
    rec.enabled = true;
    rec.reconnectAttempts = 0;
    rec.lastError = "";
    rec.disconnectedSince = null;
    saveRegistry();
    await closeRuntime(rec.id);
    await startSession(rec.id, { notifyPairing });
    const settled = await waitForSettled(rec.id, 12000);
    return { record: summary(rec), ...settled };
  }

  async function repair(ref) {
    const rec = resolve(ref);
    if (!rec) throw new Error("Subbot no encontrado. Usa `#subbots` para ver la lista.");
    rec.enabled = true;
    rec.reconnectAttempts = 0;
    rec.lastError = "";
    rec.pairedAt = null;
    rec.status = "pairing";
    rec.disconnectedSince = null;
    rec.jid = "";
    rec.lid = "";
    saveRegistry();
    // Desvincula el dispositivo anterior (si está abierto) sin disparar el
    // manejador de loggedOut, y luego elimina la sesión vieja.
    await logoutAndClose(rec.id);
    await startSession(rec.id, { fresh: true, notifyPairing: false });
    const pairingCode = await waitForPairing(rec.id, 20000);
    return { record: summary(rec), pairingCode, status: runtimes.get(rec.id)?.status || rec.status };
  }

  async function stop(ref) {
    const rec = resolve(ref);
    if (!rec) throw new Error("Subbot no encontrado. Usa `#subbots` para ver la lista.");
    rec.enabled = false;
    rec.lastError = "";
    rec.disconnectedSince = null;
    await closeRuntime(rec.id);
    rec.status = "disabled";
    saveRegistry();
    log("SUBBOT-STOP:" + rec.id);
    return summary(rec);
  }

  async function remove(ref) {
    const rec = resolve(ref);
    if (!rec) throw new Error("Subbot no encontrado. Usa `#subbots` para ver la lista.");
    const id = rec.id;
    const snap = summary(rec);
    await logoutAndClose(id);
    delete data.subbots[id];
    saveRegistry();
    try { fs.rmSync(subbotDir(id), { recursive: true, force: true }); } catch (e) {
      log("SUBBOT-REMOVE-DIR-ERROR:" + id + " " + (e?.message || e));
    }
    log("SUBBOT-REMOVE:" + id);
    return snap;
  }

  function rename(ref, newLabel) {
    const rec = resolve(ref);
    if (!rec) throw new Error("Subbot no encontrado. Usa `#subbots` para ver la lista.");
    const label = String(newLabel || "").trim().slice(0, 40);
    if (!label) throw new Error("Uso: `#subbot renombrar <id> <nuevo nombre>`.");
    const old = rec.label;
    rec.label = label;
    saveRegistry();
    // La próxima reconexión usará el nuevo nombre en el host; en runtime actual no es crítico.
    return { record: summary(rec), old };
  }

  async function requestCode(ref) {
    const rec = resolve(ref);
    if (!rec) throw new Error("Subbot no encontrado. Usa `#subbots` para ver la lista.");
    const rt = runtimes.get(rec.id);
    if (rt && rt.status === "open") {
      throw new Error("El subbot *" + rec.label + "* ya está conectado; no necesita código.");
    }
    if (!rt || !rt.sock) {
      rec.enabled = true;
      rec.lastError = "";
      rec.disconnectedSince = null;
      saveRegistry();
      await closeRuntime(rec.id);
      await startSession(rec.id, { notifyPairing: false });
      const pairingCode = await waitForPairing(rec.id, 20000);
      return { record: summary(rec), pairingCode, status: runtimes.get(rec.id)?.status || rec.status, fresh: true };
    }
    if (rt.auth?.state?.creds?.registered) {
      return await reconnect(rec.id);
    }
    const code = await requestPairingCode(rt, rec, rt.gen, { notify: false, retries: 2 });
    return { record: summary(rec), pairingCode: code || rt.pairingCode || "", status: rt.status };
  }

  async function reconnectAll({ notifyPairing = true } = {}) {
    const recs = Object.values(data.subbots).filter((r) => r.enabled);
    for (const rec of recs) {
      rec.reconnectAttempts = 0;
      rec.lastError = "";
      rec.disconnectedSince = null;
    }
    saveRegistry();
    const started = [];
    for (const rec of recs) {
      await closeRuntime(rec.id);
    }
    for (const rec of recs) {
      startSession(rec.id, { notifyPairing }).catch((e) => log("SUBBOT-REALL-ERROR:" + rec.id + " " + (e?.message || e)));
      started.push(rec.id);
    }
    return { count: started.length, ids: started };
  }

  function stats() {
    const all = list();
    const counts = { total: all.length, open: 0, connecting: 0, pairing: 0, reconnecting: 0, disabled: 0, logged_out: 0, replaced: 0, needs_pairing: 0, error: 0, stopped: 0 };
    for (const s of all) {
      if (counts[s.status] !== undefined) counts[s.status]++;
      else counts.error++;
    }
    return {
      ...counts,
      enabled: all.filter((s) => s.enabled).length,
      limits: {
        max: MAX_SUBBOTS,
        maxReconnectAttempts: MAX_ATTEMPTS,
        longDisconnectMs: LONG_DISCONNECT_MS
      }
    };
  }

  function init() {
    const recs = Object.values(data.subbots);
    for (const rec of recs) {
      if (!rec.enabled && STALE_STATUSES.has(rec.status)) {
        rec.status = "disabled";
      }
    }
    const enabled = recs.filter((r) => r.enabled);
    log("SUBBOT-MANAGER:total=" + recs.length + " enabled=" + enabled.length);
    for (const rec of enabled) {
      startSession(rec.id, { notifyPairing: true }).catch((e) => {
        log("SUBBOT-AUTOSTART-ERROR:" + rec.id + " " + (e?.stack || e?.message || e));
      });
    }
  }

  function stopAll() {
    closing = true;
    if (longDisconnectTimer) {
      clearInterval(longDisconnectTimer);
      longDisconnectTimer = null;
    }
    for (const id of [...runtimes.keys()]) {
      closeRuntime(id).catch(() => {});
    }
    log("SUBBOT-MANAGER:stopped");
  }

  if (LONG_DISCONNECT_MS > 0) {
    longDisconnectTimer = setInterval(checkLongDisconnects, LONG_DISCONNECT_CHECK_MS);
    longDisconnectTimer.unref?.();
  }

  const api = {
    list,
    get: (ref) => {
      const rec = resolve(ref);
      return rec ? summary(rec) : null;
    },
    add,
    reconnect,
    repair,
    stop,
    remove,
    rename,
    requestCode,
    reconnectAll,
    stats,
    limits: () => ({ max: MAX_SUBBOTS, maxReconnectAttempts: MAX_ATTEMPTS }),
    init,
    stopAll
  };

  return { api, init, stopAll, runtimes };
}
