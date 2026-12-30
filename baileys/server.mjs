// Host Jane Doe Assistant sobre Node + Baileys.
// Reemplaza al supervisor/binario Takashi (MBJS) manteniendo la misma API de plugins.
import "./register-loader.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createMbjsFetch } from "./shims/fetch.mjs";
import { setExitHandler } from "./shims/std.mjs";
import { createSubbotManager } from "./subbots-manager.mjs";
import { loadFeatures, isPluginDisabled } from "../lib/features.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CATEGORY_ORDER = ["general", "info", "owner", "group", "download", "tools", "ai", "logos", "anime", "fun", "maker"];
const MAX_MEDIA_BYTES_DEFAULT = 64 * 1024 * 1024;

// ---------- JID helpers ----------
function userPart(jid) {
  return String(jid || "").split("@")[0].split(":")[0];
}
function isPn(jid) {
  const s = String(jid || "");
  return s.endsWith("@s.whatsapp.net") || s.endsWith("@c.us");
}
function isLid(jid) {
  return String(jid || "").endsWith("@lid");
}
function barePn(jid) {
  const s = String(jid || "").trim();
  if (!s || isLid(s)) return "";
  const u = userPart(s);
  return u ? u + "@s.whatsapp.net" : "";
}
function bareLid(jid) {
  const s = String(jid || "").trim();
  if (!s || isPn(s)) return "";
  const u = userPart(s);
  return u ? u + "@lid" : "";
}
function bareJid(jid) {
  const s = String(jid || "").trim();
  if (!s) return "";
  const u = userPart(s);
  if (!u) return "";
  const at = s.indexOf("@");
  const dom = at >= 0 ? s.slice(at + 1) : "s.whatsapp.net";
  return u + "@" + dom;
}
function digitsOf(v) {
  return String(v || "").replace(/\D/g, "");
}

// ---------- Config / plugins ----------
export function loadConfig(baseDir) {
  const configPath = path.join(baseDir, "takashi.json");
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (e) {
    console.error("[Jane Doe/Baileys] No se pudo leer takashi.json en " + configPath + ": " + (e?.message || e));
    process.exit(1);
  }
  const cfg = { ...raw };
  cfg.baseDir = baseDir;
  cfg.bot = { name: "Jane Doe Assistant", version: "1.0.0", ...(raw.bot || {}) };
  cfg.owner = raw.owner || {};
  const prefixes = Array.isArray(raw.prefix) ? raw.prefix : raw.prefix ? [raw.prefix] : ["#"];
  cfg.prefix = prefixes.map(String).filter(Boolean);
  if (!cfg.prefix.length) cfg.prefix = ["#"];
  cfg.pluginsDir = raw.pluginsDir || "plugins";
  cfg.features = raw.features || {};
  cfg.host = "baileys";
  cfg.engine = "Baileys";
  cfg.capabilities = { soundSticker: true, buttons: true, ...(raw.capabilities || {}) };

  const ownerDigits = new Set();
  const addOwner = (v) => {
    const d = digitsOf(v);
    if (d.length >= 6) ownerDigits.add(d);
  };
  for (const jid of raw.ownerJids || []) addOwner(userPart(jid));
  addOwner(cfg.owner.number);
  const extras = Array.isArray(cfg.owner.extra) ? cfg.owner.extra : cfg.owner.extra ? [cfg.owner.extra] : [];
  for (const x of extras) addOwner(x);
  cfg.ownerJids = [...ownerDigits].map((d) => d + "@s.whatsapp.net");
  return cfg;
}

export async function loadPlugins(baseDir, config, log = console.log, instanceTag = "") {
  const dir = path.resolve(baseDir, config.pluginsDir || "plugins");
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".js")).sort();
  } catch (e) {
    log("PLUGIN-DIR-ERROR:" + (e?.message || e));
    return [];
  }
  const plugins = [];
  const seenCommands = new Map();
  for (const file of files) {
    const full = path.join(dir, file);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    let mod;
    try {
      const tag = instanceTag ? "&i=" + encodeURIComponent(instanceTag) : "";
      mod = await import(pathToFileURL(full).href + "?v=" + Math.floor(stat.mtimeMs) + tag);
    } catch (e) {
      log("PLUGIN-ERROR:" + file + ": " + (e?.message || e));
      continue;
    }
    const p = mod?.default;
    if (!p || typeof p !== "object" || (typeof p.run !== "function" && typeof p.before !== "function" && typeof p.onGroupEvent !== "function")) {
      log("PLUGIN-WARN:" + file + ": no exporta un plugin válido");
      continue;
    }
    p.__file = file;
    p.name = String(p.name || path.basename(file, ".js"));
    p.commands = Array.isArray(p.commands) ? p.commands.map((c) => String(c).toLowerCase()).filter(Boolean) : [];
    p.aliases = Array.isArray(p.aliases) ? p.aliases.map((c) => String(c).toLowerCase()).filter(Boolean) : [];
    p.category = String(p.category || "general");
    p.description = String(p.description || "");
    p.usage = String(p.usage || "");
    for (const name of [...p.commands, ...p.aliases]) {
      if (seenCommands.has(name)) {
        const prev = seenCommands.get(name);
        if (prev !== p) log("PLUGIN-WARN:" + file + ": comando \"" + name + "\" ya existe en " + prev.name + ", se conserva el primero");
        continue;
      }
      seenCommands.set(name, p);
    }
    plugins.push(p);
    const cmdSummary = p.commands.length > 30
      ? " (" + p.commands.length + " comandos)"
      : (p.commands.length ? " (" + p.commands.join(",") + ")" : "");
    log("PLUGIN-LOADED:" + p.name + cmdSummary);
  }
  return plugins;
}

export function createRegistry(plugins, { restrictOwner = false } = {}) {
  const allowed = (p) => !restrictOwner || !(p.owner || p.category === "owner");
  const byCommand = new Map();
  for (const p of plugins) {
    if (!allowed(p)) continue;
    for (const name of [...p.commands, ...p.aliases]) {
      const key = String(name).toLowerCase();
      if (!byCommand.has(key)) byCommand.set(key, p);
    }
  }
  const cats = new Set();
  for (const p of plugins) {
    if (allowed(p) && p.commands.length && !p.hidden) cats.add(p.category || "general");
  }
  const sortedCats = [...cats].sort((a, b) => {
    const ia = CATEGORY_ORDER.indexOf(a);
    const ib = CATEGORY_ORDER.indexOf(b);
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    return a.localeCompare(b);
  });
  return {
    plugins,
    find: (tag) => byCommand.get(String(tag || "").toLowerCase()) || null,
    byCategory: (tag) => plugins.filter((p) => allowed(p) && (p.category || "general") === tag && !p.hidden && p.commands.length > 0),
    visibleCategories: () => sortedCats.slice(),
    commands: byCommand,
    restrictOwner
  };
}

// ---------- Media helpers ----------
function mimeFromExt(ext) {
  switch (String(ext || "").toLowerCase()) {
    case ".jpg": case ".jpeg": return "image/jpeg";
    case ".png": return "image/png";
    case ".webp": return "image/webp";
    case ".gif": return "image/gif";
    case ".mp4": return "video/mp4";
    case ".webm": return "video/webm";
    case ".3gp": return "video/3gpp";
    case ".mp3": return "audio/mpeg";
    case ".ogg": case ".opus": return "audio/ogg";
    case ".m4a": return "audio/mp4";
    case ".pdf": return "application/pdf";
    default: return "";
  }
}
function sniffMime(buf) {
  if (!buf || buf.length < 12) return "";
  if (buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (String.fromCharCode(buf[0], buf[1], buf[2], buf[3]) === "RIFF" && String.fromCharCode(buf[8], buf[9], buf[10], buf[11]) === "WEBP") return "image/webp";
  if (String.fromCharCode(buf[0], buf[1], buf[2], buf[3]) === "GIF8") return "image/gif";
  if (buf.length > 8 && String.fromCharCode(buf[4], buf[5], buf[6], buf[7]) === "ftyp") return "video/mp4";
  if (buf[0] === 0x4f && buf[1] === 0x67 && buf[2] === 0x67 && buf[3] === 0x53) return "audio/ogg";
  return "";
}
function toBytes(value) {
  if (value == null) return null;
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (Array.isArray(value)) return Buffer.from(value);
  if (typeof value === "string") return Buffer.from(value, "base64");
  return value;
}

function normalizeKey(key) {
  if (!key || typeof key !== "object") return key;
  const out = { remoteJid: key.remoteJid, fromMe: Boolean(key.fromMe), id: key.id };
  if (key.participant) out.participant = key.participant;
  return out;
}

function contentTypeOf(msg) {
  if (!msg || typeof msg !== "object") return undefined;
  if (typeof msg.conversation === "string") return "conversation";
  const keys = Object.keys(msg).filter((k) => k !== "messageContextInfo" && msg[k] !== null && msg[k] !== undefined);
  return keys[0];
}
function unwrapMessage(msg) {
  let cur = msg;
  for (let i = 0; i < 5 && cur && typeof cur === "object"; i++) {
    const inner = cur.ephemeralMessage?.message
      ?? cur.viewOnceMessage?.message
      ?? cur.viewOnceMessageV2?.message
      ?? cur.viewOnceMessageV2Extension?.message
      ?? cur.documentWithCaptionMessage?.message;
    if (!inner || typeof inner !== "object") break;
    cur = inner;
  }
  return cur;
}

const SKIP_TYPES = new Set([
  "protocolMessage", "senderKeyDistributionMessage", "reactionMessage", "encReactionMessage",
  "pollUpdateMessage", "messageContextInfo", "keepInChatMessage", "pinInChatMessage"
]);

function extractContent(inner) {
  if (!inner || typeof inner !== "object") return { skip: true };
  if (typeof inner.conversation === "string") {
    return { text: inner.conversation, type: "conversation", node: null, ci: inner.messageContextInfo?.contextInfo || null };
  }
  const type = contentTypeOf(inner);
  if (!type || SKIP_TYPES.has(type)) return { skip: true, type };
  const node = inner[type];
  const ci = node?.contextInfo || inner.messageContextInfo?.contextInfo || null;
  let text = "";
  switch (type) {
    case "extendedTextMessage":
      text = node?.text || "";
      break;
    case "imageMessage":
    case "videoMessage":
    case "documentMessage":
      text = node?.caption || "";
      break;
    case "buttonsResponseMessage":
      text = node?.selectedButtonId || "";
      break;
    case "listResponseMessage":
      text = node?.singleSelectReply?.selectedRowId || node?.title || "";
      break;
    case "templateButtonReplyMessage":
      text = node?.selectedId || "";
      break;
    case "interactiveResponseMessage": {
      const nfr = node?.nativeFlowResponseMessage;
      const raw = nfr?.paramsJson != null ? String(nfr.paramsJson) : "";
      let id = "";
      if (raw) {
        try {
          const obj = JSON.parse(raw);
          id = obj?.id ?? obj?.selectedId ?? obj?.button_id ?? obj?.row_id ?? "";
          if (!id && Array.isArray(obj?.selected_rows) && obj.selected_rows[0]?.id) id = obj.selected_rows[0].id;
          if (!id && Array.isArray(obj?.selectedOptions) && obj.selectedOptions[0]?.id) id = obj.selectedOptions[0].id;
        } catch {
          if (!raw.startsWith("{")) id = raw;
        }
      }
      text = typeof id === "string" ? id : "";
      break;
    }
    default:
      text = "";
  }
  return { text, type, node, ci };
}

function isAdminPart(p) {
  return Boolean(p && (p.isAdmin || p.isSuperAdmin || p.admin === "admin" || p.admin === "superadmin"));
}

function mapButtons(buttons) {
  const out = [];
  for (const b of buttons || []) {
    if (!b || typeof b !== "object") continue;
    const type = String(b.type || "").toLowerCase();
    if (type === "quick_reply" || type === "reply" || type === "button") {
      const id = String(b.id ?? b.buttonId ?? b.display_text ?? b.text ?? "");
      if (!id) continue;
      out.push({ type: "quick_reply", id, text: String(b.display_text ?? b.text ?? b.title ?? id) });
    } else if (type === "cta_copy" || type === "copy") {
      const code = String(b.copy_code ?? b.code ?? b.id ?? "");
      if (!code) continue;
      out.push({ type: "cta_copy", text: String(b.display_text ?? b.text ?? "Copiar"), code });
    } else if (type === "cta_url" || type === "url") {
      if (!b.url) continue;
      out.push({ type: "cta_url", text: String(b.display_text ?? b.text ?? "Abrir"), url: String(b.url) });
    } else if (type === "cta_call" || type === "call") {
      const phone = String(b.phone_number ?? b.phoneNumber ?? b.number ?? "");
      if (!phone) continue;
      out.push({ type: "cta_call", text: String(b.display_text ?? b.text ?? "Llamar"), phoneNumber: phone });
    } else if (type === "single_select" || type === "list" || type === "select") {
      const sections = (b.sections || []).map((sec) => ({
        title: String(sec?.title || ""),
        rows: (sec?.rows || []).map((r) => ({
          id: String(r?.id ?? r?.rowId ?? r?.title ?? ""),
          title: String(r?.title ?? ""),
          ...(r?.description != null ? { description: String(r.description) } : {})
        })).filter((r) => r.id && r.title)
      })).filter((s) => s.rows.length);
      if (!sections.length) continue;
      out.push({ type: "single_select", title: String(b.title || b.display_text || "Opciones"), sections });
    } else if (b.name && b.buttonParamsJson) {
      out.push({ name: String(b.name), buttonParamsJson: String(b.buttonParamsJson) });
    }
  }
  return out;
}

function convertContextInfo(ci) {
  if (!ci || typeof ci !== "object") return { contextInfo: undefined, mentions: null };
  const out = { ...ci };
  let mentions = null;
  if (Array.isArray(ci.mentionedJids)) {
    mentions = ci.mentionedJids.filter(Boolean);
    out.mentionedJid = mentions;
    delete out.mentionedJids;
  } else if (Array.isArray(ci.mentionedJid)) {
    mentions = ci.mentionedJid.filter(Boolean);
  }
  return { contextInfo: Object.keys(out).length ? out : undefined, mentions: mentions && mentions.length ? mentions : null };
}

// ---------- Host ----------
export function createHost({ config, baseDir, plugins, registry, downloadContent, log = console.log, instance = null, modeFile = null, subbots = null, downloadGate = null }) {
  const mbFetch = createMbjsFetch({});
  const authDir = path.join(baseDir, config.authDir || "baileys-auth");

  let sock = null;
  let meJid = "";
  let meLid = "";
  let startedAt = Date.now();
  let activeRuns = 0;
  let shuttingDown = false;
  let subbotsApi = subbots;
  let instanceInfo = instance;
  let lastOwnerChat = "";
  let pluginsStarted = false;

  const isSubbot = Boolean(instanceInfo && instanceInfo.isMain === false);
  const allowOwnerOnSubbot = Boolean(config?.subbots?.allowOwnerCommands);
  const ownerBlockedOnSubbot = isSubbot && !allowOwnerOnSubbot;
  const downloadPolicy = String(config?.subbots?.downloadPolicy || "limited").toLowerCase();
  const downloadCfg = config?.subbots?.downloads || {};
  const downloadCooldownMs = Math.max(0, Number(downloadCfg.cooldownMs ?? 15000) || 0);
  const downloadDailyLimit = Math.max(0, Number(downloadCfg.dailyLimit ?? 25) || 0);
  const downloadGateObj = downloadGate || { active: 0, max: Math.max(1, Number(downloadCfg.maxConcurrent) || 1) };
  if (downloadGate && downloadCfg.maxConcurrent) {
    downloadGateObj.max = Math.max(1, Number(downloadCfg.maxConcurrent) || 1);
  }

  const metaCache = new Map(); // chat -> { meta, at }
  const lidToPnCache = new Map(); // lid user -> pn jid
  const pnToLidCache = new Map(); // pn user -> lid jid
  const cooldownMap = new Map();
  const chatQueues = new Map();

  const ownerDigits = new Set();
  const addOwnerDigits = (v) => {
    const d = digitsOf(v);
    if (d.length >= 6) ownerDigits.add(d);
  };
  for (const jid of config.ownerJids || []) addOwnerDigits(userPart(jid));
  addOwnerDigits(config.owner?.number);
  const ownerExtras = Array.isArray(config.owner?.extra) ? config.owner.extra : config.owner?.extra ? [config.owner.extra] : [];
  for (const x of ownerExtras) addOwnerDigits(x);

  // ----- mode.json (por instancia: principal o subbot) -----
  const modePath = modeFile ? path.resolve(modeFile) : path.join(baseDir, "mode.json");
  let modeState = { self: false, gconly: false, pconly: false };
  try {
    const raw = JSON.parse(fs.readFileSync(modePath, "utf8"));
    if (raw && typeof raw === "object") {
      modeState = { self: Boolean(raw.self), gconly: Boolean(raw.gconly), pconly: Boolean(raw.pconly) };
    }
  } catch {}
  function saveMode() {
    try {
      fs.mkdirSync(path.dirname(modePath), { recursive: true, mode: 0o700 });
      const tmp = modePath + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(modeState) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, modePath);
    } catch (e) {
      log("MODE-SAVE-ERROR:" + (e?.message || e));
      throw e;
    }
  }
  const modeApi = {
    get: () => ({ ...modeState }),
    set: (patch) => {
      if (patch && typeof patch === "object") {
        if ("self" in patch) modeState.self = Boolean(patch.self);
        if ("gconly" in patch) {
          modeState.gconly = Boolean(patch.gconly);
          if (modeState.gconly) modeState.pconly = false;
        }
        if ("pconly" in patch) {
          modeState.pconly = Boolean(patch.pconly);
          if (modeState.pconly) modeState.gconly = false;
        }
      }
      saveMode();
      return { ...modeState };
    }
  };

  // ----- LID mapping -----
  function storeLidMapping(lidRaw, pnRaw) {
    const lid = bareLid(lidRaw?.lid ?? lidRaw?.lidJid ?? lidRaw);
    const pn = barePn(pnRaw?.pn ?? pnRaw?.pnJid ?? pnRaw);
    if (lid && pn) {
      lidToPnCache.set(userPart(lid), pn);
      pnToLidCache.set(userPart(pn), lid);
    }
  }
  async function resolvePnFromLid(lidRaw, chat) {
    const lid = bareLid(lidRaw);
    if (!lid) return "";
    const cached = lidToPnCache.get(userPart(lid));
    if (cached) return cached;
    try {
      const pn = await sock?.signalRepository?.lidMapping?.getPNForLID?.(lid);
      const b = barePn(pn);
      if (b) {
        storeLidMapping(lid, b);
        return b;
      }
    } catch {}
    if (chat && chat.endsWith("@g.us")) {
      try {
        const meta = await getGroupMetadata(chat);
        const p = (meta?.participants || []).find((x) => userPart(x.lid) === userPart(lid) || userPart(x.id) === userPart(lid));
        if (p?.phoneNumber) {
          storeLidMapping(lid, p.phoneNumber);
          return p.phoneNumber;
        }
      } catch {}
    }
    return "";
  }
  async function resolveLidFromPn(pnRaw) {
    const pn = barePn(pnRaw);
    if (!pn) return "";
    const cached = pnToLidCache.get(userPart(pn));
    if (cached) return cached;
    try {
      const lid = await sock?.signalRepository?.lidMapping?.getLIDForPN?.(pn);
      const b = bareLid(lid);
      if (b) {
        storeLidMapping(b, pn);
        return b;
      }
    } catch {}
    return "";
  }

  function normalizeParticipant(p) {
    const out = { ...(p || {}) };
    const rawId = String(p?.id || "");
    const pnCandidates = [p?.phoneNumber, p?.jid, p?.phoneJid, p?.pn, rawId];
    let pn = "";
    for (const v of pnCandidates) {
      if (v && isPn(v)) { pn = barePn(v); break; }
    }
    const lidCandidates = [p?.lid, p?.lidJid, p?.jid, rawId];
    let lid = "";
    for (const v of lidCandidates) {
      if (v && isLid(v)) { lid = bareLid(v); break; }
    }
    if (!lid && pn) lid = pnToLidCache.get(userPart(pn)) || "";
    if (!pn && lid) pn = lidToPnCache.get(userPart(lid)) || "";
    if (pn) pn = barePn(pn);
    if (lid) lid = bareLid(lid);
    if (pn && lid) storeLidMapping(lid, pn);
    const admin = p?.admin ?? (p?.isSuperAdmin ? "superadmin" : p?.isAdmin ? "admin" : null);
    out.id = rawId || pn || lid;
    out.jid = pn || p?.jid || rawId || lid;
    out.phoneNumber = pn || undefined;
    out.phoneJid = pn || undefined;
    out.pn = pn || undefined;
    out.lid = lid || undefined;
    out.lidJid = lid || undefined;
    out.admin = admin;
    out.isAdmin = Boolean(p?.isAdmin || admin === "admin" || admin === "superadmin");
    out.isSuperAdmin = Boolean(p?.isSuperAdmin || admin === "superadmin");
    return out;
  }

  async function getGroupMetadata(chat) {
    if (!chat || !String(chat).endsWith("@g.us")) return null;
    if (!sock || typeof sock.groupMetadata !== "function") throw new Error("socket no conectado");
    const now = Date.now();
    const hit = metaCache.get(chat);
    if (hit && now - hit.at < 12000) return hit.meta;
    const raw = await sock.groupMetadata(chat);
    const participants = (raw?.participants || []).map(normalizeParticipant);
    for (const p of participants) {
      if (p.lid && p.phoneNumber) storeLidMapping(p.lid, p.phoneNumber);
    }
    const meta = {
      ...(raw || {}),
      participants,
      size: raw?.size ?? participants.length,
      totalParticipants: participants.length
    };
    metaCache.set(chat, { meta, at: now });
    return meta;
  }

  function invalidateGroup(chat) {
    if (chat) metaCache.delete(chat);
  }

  // ----- Mentions / LID rewriting -----
  function augmentMentions(chat, content) {
    if (!chat || !String(chat).endsWith("@g.us") || !content || typeof content !== "object") return content;
    const meta = metaCache.get(chat)?.meta;
    if (!meta) {
      getGroupMetadata(chat).catch(() => {});
      return content;
    }
    const participants = meta.participants || [];
    if (!participants.length) return content;
    const lidMode = meta.addressingMode === "lid" || participants.some((p) => p.lid && p.id && String(p.id).endsWith("@lid"));
    const byPn = new Map();
    const byLid = new Map();
    for (const p of participants) {
      if (p.phoneNumber) byPn.set(userPart(p.phoneNumber), p);
      if (p.lid) byLid.set(userPart(p.lid), p);
    }
    if (!byPn.size && !byLid.size) return content;

    const targetFor = (digits) => {
      const p = byPn.get(digits) || byLid.get(digits);
      if (!p) return null;
      if (lidMode && p.lid) return { jid: p.lid, fromPn: byPn.has(digits) };
      return { jid: p.phoneNumber || p.lid || (p.id && String(p.id).includes("@") ? p.id : p.id ? p.id + "@s.whatsapp.net" : ""), fromPn: false };
    };
    const mapJid = (jid) => {
      if (!jid) return jid;
      if (lidMode && isPn(jid)) {
        const p = byPn.get(userPart(jid));
        if (p?.lid) return p.lid;
      }
      return jid;
    };
    const ci = content.contextInfo || {};
    let explicit = Array.isArray(ci.mentionedJids) ? ci.mentionedJids.slice() : Array.isArray(ci.mentionedJid) ? ci.mentionedJid.slice() : [];
    explicit = explicit.map(mapJid).filter(Boolean);
    const auto = [];
    const scan = (s) => {
      if (typeof s !== "string") return s;
      return s.replace(/@(\d{5,20})(?![0-9])/g, (full, digits) => {
        const t = targetFor(digits);
        if (!t || !t.jid) return full;
        if (!explicit.some((j) => userPart(j) === userPart(t.jid)) && !auto.some((j) => userPart(j) === userPart(t.jid))) auto.push(t.jid);
        return t.fromPn && lidMode ? "@" + userPart(t.jid) : full;
      });
    };
    let next = { ...content };
    let touched = false;
    if (typeof next.text === "string") {
      const t = scan(next.text);
      if (t !== next.text) { next.text = t; touched = true; }
    }
    if (typeof next.caption === "string") {
      const c = scan(next.caption);
      if (c !== next.caption) { next.caption = c; touched = true; }
    }
    const all = [...explicit];
    for (const j of auto) {
      if (!all.some((x) => userPart(x) === userPart(j))) all.push(j);
    }
    if (all.length && (!Array.isArray(ci.mentionedJids) || all.length !== ci.mentionedJids.length || all.some((j, i) => j !== ci.mentionedJids[i]))) {
      next.contextInfo = { ...(next.contextInfo || {}), mentionedJids: all };
      delete next.contextInfo.mentionedJid;
      touched = true;
    }
    return touched ? next : content;
  }

  function applyContext(payload, content) {
    const converted = convertContextInfo(content.contextInfo || content.context);
    if (converted.contextInfo) payload.contextInfo = converted.contextInfo;
    if (converted.mentions) payload.mentions = converted.mentions;
  }

  function resolveMediaData(media) {
    if (media == null) throw new Error("falta el archivo multimedia");
    if (typeof media === "string") {
      let p = media;
      if (!path.isAbsolute(p)) p = path.resolve(baseDir, p);
      if (!fs.existsSync(p)) {
        const alt = path.resolve(process.cwd(), media);
        if (fs.existsSync(alt)) p = alt;
      }
      const st = fs.statSync(p);
      if (!st.isFile()) throw new Error("el archivo multimedia no es un archivo: " + media);
      const extMime = mimeFromExt(path.extname(p));
      return { buffer: fs.readFileSync(p), mime: extMime, fileName: path.basename(p), path: p };
    }
    if (Buffer.isBuffer(media)) return { buffer: media, mime: sniffMime(media) };
    if (ArrayBuffer.isView(media)) {
      const buffer = Buffer.from(media.buffer, media.byteOffset, media.byteLength);
      return { buffer, mime: sniffMime(buffer) };
    }
    if (media instanceof ArrayBuffer) {
      const buffer = Buffer.from(media);
      return { buffer, mime: sniffMime(buffer) };
    }
    if (media && typeof media === "object") {
      if (media.type === "Buffer" && Array.isArray(media.data)) {
        const buffer = Buffer.from(media.data);
        return { buffer, mime: sniffMime(buffer) };
      }
      if (typeof media.path === "string") return resolveMediaData(media.path);
      if (typeof media.file === "string") return resolveMediaData(media.file);
    }
    throw new Error("medio no soportado");
  }

  async function rawSend(chat, payload, opts = {}) {
    if (!sock) throw new Error("WhatsApp no está conectado");
    const jid = String(chat);
    const sendOpts = {};
    if (opts.quoted) sendOpts.quoted = opts.quoted;
    try {
      return await sock.sendMessage(jid, payload, sendOpts);
    } catch (e) {
      const kind = payload?.text !== undefined ? "text" : Object.keys(payload || {})[0];
      log("SEND-ERROR:kind=" + kind + " chat=" + jid + " err=" + (e?.message || e));
      throw e;
    }
  }

  async function sendContent(chat, content, opts = {}) {
    if (!sock) throw new Error("WhatsApp no está conectado");
    const quoted = opts.quoted;
    if (typeof content === "string") return rawSend(chat, { text: content }, { quoted });
    if (!content || typeof content !== "object") throw new Error("contenido inválido");
    if (content.interactive || content.contacts) return rawSend(chat, content, { quoted });
    content = augmentMentions(chat, content);
    const type = String(content.type || (content.text !== undefined ? "text" : "")).toLowerCase();
    let payload;
    switch (type) {
      case "text": {
        payload = { text: String(content.text ?? "") };
        applyContext(payload, content);
        break;
      }
      case "image": {
        const md = resolveMediaData(content.media);
        payload = { image: md.buffer, mimetype: content.mimetype || md.mime || sniffMime(md.buffer) || "image/jpeg" };
        if (content.caption != null) payload.caption = String(content.caption);
        if (content.jpegThumbnail) payload.jpegThumbnail = toBytes(content.jpegThumbnail);
        applyContext(payload, content);
        break;
      }
      case "video": {
        const md = resolveMediaData(content.media);
        payload = { video: md.buffer, mimetype: content.mimetype || md.mime || "video/mp4" };
        if (content.caption != null) payload.caption = String(content.caption);
        if (content.jpegThumbnail) payload.jpegThumbnail = toBytes(content.jpegThumbnail);
        if (content.ptv) payload.ptv = true;
        if (content.gifPlayback) payload.gifPlayback = true;
        if (content.seconds) payload.seconds = Number(content.seconds);
        applyContext(payload, content);
        break;
      }
      case "audio": {
        const md = resolveMediaData(content.media);
        payload = { audio: md.buffer, mimetype: content.mimetype || md.mime || "audio/mpeg", ptt: Boolean(content.ptt) };
        if (content.seconds) payload.seconds = Number(content.seconds);
        applyContext(payload, content);
        break;
      }
      case "sticker": {
        const md = resolveMediaData(content.media);
        payload = { sticker: md.buffer, isAnimated: Boolean(content.isAnimated) };
        if (content.width) payload.width = Number(content.width);
        if (content.height) payload.height = Number(content.height);
        if (content.sound) {
          try {
            const sd = resolveMediaData(content.sound);
            payload.sound = sd.buffer;
            log("STICKER-SOUND:size=" + sd.buffer.length);
          } catch (e) {
            log("STICKER-SOUND-ERROR:" + (e?.message || e));
          }
        }
        applyContext(payload, content);
        break;
      }
      case "document": {
        const md = resolveMediaData(content.media);
        payload = {
          document: md.buffer,
          mimetype: content.mimetype || md.mime || "application/octet-stream",
          fileName: content.fileName || md.fileName || "archivo"
        };
        if (content.caption != null) payload.caption = String(content.caption);
        applyContext(payload, content);
        break;
      }
      case "reaction": {
        payload = { react: { text: String(content.emoji ?? content.text ?? ""), key: normalizeKey(content.target) } };
        break;
      }
      case "revoke": {
        payload = { delete: normalizeKey(content.target) };
        break;
      }
      default:
        throw new Error("tipo de contenido no soportado: " + type);
    }
    return rawSend(chat, payload, { quoted });
  }

  function loadHeaderMedia(media) {
    if (!media) return null;
    try {
      const md = resolveMediaData(media);
      const mime = md.mime || sniffMime(md.buffer) || "image/jpeg";
      return { buffer: md.buffer, mime };
    } catch (e) {
      log("BUTTONS-MEDIA-ERROR:" + (e?.message || e));
      return null;
    }
  }

  async function sendButtons(chat, opts = {}) {
    const btns = mapButtons(opts.buttons);
    if (!btns.length) throw new Error("no hay botones compatibles para enviar");
    const aug = augmentMentions(chat, {
      text: String(opts.body ?? opts.text ?? ""),
      ...(opts.contextInfo ? { contextInfo: opts.contextInfo } : {})
    });
    const header = {};
    if (opts.title) header.title = String(opts.title);
    if (opts.subtitle) header.subtitle = String(opts.subtitle);
    const media = loadHeaderMedia(opts.media);
    if (media) {
      if (String(media.mime).startsWith("video/")) header.video = media.buffer;
      else header.image = media.buffer;
    }
    const interactive = { body: aug.text };
    if (opts.footer) interactive.footer = String(opts.footer);
    if (Object.keys(header).length) interactive.header = header;
    interactive.nativeFlow = { buttons: btns };
    const payload = { interactive };
    if (aug.contextInfo) {
      const converted = convertContextInfo(aug.contextInfo);
      if (converted.contextInfo) payload.contextInfo = converted.contextInfo;
      if (converted.mentions) payload.mentions = converted.mentions;
    }
    return rawSend(chat, payload, {});
  }

  function prepareAlbumPayload(item) {
    if (!item || typeof item !== "object") return null;
    const type = String(item.type || "").toLowerCase();
    if (type === "video") {
      const md = resolveMediaData(item.media);
      const payload = { video: md.buffer, mimetype: item.mimetype || md.mime || "video/mp4" };
      if (item.jpegThumbnail) payload.jpegThumbnail = toBytes(item.jpegThumbnail);
      if (item.caption != null) payload.caption = String(item.caption);
      return { kind: "video", payload };
    }
    if (type === "image" || !type) {
      const md = resolveMediaData(item.media);
      const payload = { image: md.buffer, mimetype: item.mimetype || md.mime || sniffMime(md.buffer) || "image/jpeg" };
      if (item.caption != null) payload.caption = String(item.caption);
      return { kind: "image", payload };
    }
    return null;
  }

  async function sendAlbumSequential(chat, list, caption) {
    let sent = 0;
    let failed = 0;
    for (let i = 0; i < list.length; i++) {
      const item = { ...(list[i] || {}) };
      if (i === 0 && caption) item.caption = caption;
      try {
        await sendContent(chat, item);
        sent++;
      } catch (e) {
        failed++;
        log("ALBUM-ITEM-ERROR:" + (e?.message || e));
      }
    }
    return { sent, failed };
  }

  async function sendAlbum(chat, items, opts = {}) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) return { sent: 0, failed: 0 };
    if (list.length < 2 || !sock) return sendAlbumSequential(chat, list, opts.caption);
    const prepared = [];
    for (const it of list) {
      try {
        const p = prepareAlbumPayload(it);
        if (!p) return sendAlbumSequential(chat, list, opts.caption);
        prepared.push(p);
      } catch (e) {
        log("ALBUM-PREP-ERROR:" + (e?.message || e));
        return sendAlbumSequential(chat, list, opts.caption);
      }
    }
    try {
      // Baileys 7: mensaje contenedor de álbum + hijos asociados con MEDIA_ALBUM.
      const albumMsg = await sock.sendMessage(chat, {
        album: {
          expectedImageCount: prepared.filter((p) => p.kind === "image").length,
          expectedVideoCount: prepared.filter((p) => p.kind === "video").length
        }
      }, {});
      const parent = albumMsg?.key || albumMsg;
      if (!parent || typeof parent !== "object") throw new Error("respuesta de álbum sin key");
      let sent = 0;
      let failed = 0;
      for (let i = 0; i < prepared.length; i++) {
        const payload = { ...prepared[i].payload };
        if (i === 0 && opts.caption && payload.caption == null) payload.caption = String(opts.caption);
        payload.association = { type: "MEDIA_ALBUM", parent };
        try {
          await rawSend(chat, payload, {});
          sent++;
        } catch (e) {
          log("ALBUM-CHILD-ERROR:" + (e?.message || e));
          try {
            const solo = { ...payload };
            delete solo.association;
            await rawSend(chat, solo, {});
            sent++;
          } catch (e2) {
            failed++;
            log("ALBUM-CHILD-FALLBACK-ERROR:" + (e2?.message || e2));
          }
        }
      }
      return { sent, failed };
    } catch (e) {
      log("ALBUM-FALLBACK:" + (e?.message || e));
      return sendAlbumSequential(chat, list, opts.caption);
    }
  }

  async function sendContact(chat, info = {}) {
    const name = String(info.name || info.number || "Contacto").trim();
    const digits = digitsOf(info.number);
    const lines = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:" + name,
      "N:;" + name + ";;;",
      "TEL;type=CELL;type=VOICE;waid=" + digits + ":+" + digits
    ];
    if (info.email) lines.push("EMAIL;type=INTERNET:" + String(info.email));
    if (info.location) lines.push("ADR;type=HOME:;;" + String(info.location).replace(/\r?\n/g, " ") + ";;;;");
    lines.push("END:VCARD");
    return rawSend(chat, {
      contacts: {
        displayName: name,
        contacts: [{ displayName: name, vcard: lines.join("\n") }]
      }
    }, {});
  }

  function getOwnerChat() {
    return lastOwnerChat || (config.ownerJids && config.ownerJids[0]) || "";
  }

  function shouldQuoteReply(raw) {
    const inner = unwrapMessage(raw?.message);
    const type = contentTypeOf(inner);
    return !["templateButtonReplyMessage", "buttonsResponseMessage", "listResponseMessage", "interactiveResponseMessage"].includes(type);
  }

  function makeOwnerMessenger() {
    return {
      chat: getOwnerChat(),
      send: (content) => sendContent(getOwnerChat(), content),
      reply: (content) => sendContent(getOwnerChat(), content),
      buttons: (opts) => sendButtons(getOwnerChat(), opts),
      text: (text) => sendContent(getOwnerChat(), { type: "text", text })
    };
  }

  function downloadStatePath() {
    return path.join(path.dirname(modePath), "downloads.json");
  }

  function checkDownloadPolicy() {
    if (!isSubbot) return { ok: true };
    if (["allow", "all", "off", "none"].includes(downloadPolicy)) return { ok: true };
    if (["block", "deny", "disabled", "denegado"].includes(downloadPolicy)) {
      return { ok: false, message: "🔒 Los comandos de descarga están deshabilitados en los subbots." };
    }
    // Política "limited": límites por subbot + cupo compartido entre subbots.
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const stateFile = downloadStatePath();
    let st = { day, count: 0, lastAt: 0 };
    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (raw && typeof raw === "object") {
        st = { day: String(raw.day || ""), count: Math.max(0, Number(raw.count) || 0), lastAt: Number(raw.lastAt) || 0 };
      }
    } catch {}
    if (st.day !== day) {
      st = { day, count: 0, lastAt: 0 };
    }
    if (downloadCooldownMs > 0 && st.lastAt && now - st.lastAt < downloadCooldownMs) {
      const wait = Math.max(1, Math.ceil((downloadCooldownMs - (now - st.lastAt)) / 1000));
      return { ok: false, message: "⏳ Esperá *" + wait + " s* antes de otra descarga en este subbot." };
    }
    if (downloadDailyLimit > 0 && st.count >= downloadDailyLimit) {
      return { ok: false, message: "📉 Límite diario de descargas alcanzado en este subbot (" + downloadDailyLimit + " por día). Se reinicia mañana." };
    }
    const gate = downloadGateObj || {};
    const maxConcurrent = Math.max(1, Number(gate.max) || 1);
    if ((gate.active || 0) >= maxConcurrent) {
      return { ok: false, message: "⏳ Ya hay una descarga en curso en los subbots (" + (gate.active || 0) + "/" + maxConcurrent + "). Probá de nuevo en unos segundos." };
    }
    gate.active = (gate.active || 0) + 1;
    st.count += 1;
    st.lastAt = now;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
      const tmp = stateFile + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(st) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, stateFile);
    } catch (e) {
      log("DOWNLOAD-STATE-ERROR:" + (e?.message || e));
    }
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        gate.active = Math.max(0, (gate.active || 0) - 1);
      }
    };
  }

  async function startPlugins() {
    if (pluginsStarted) return;
    pluginsStarted = true;
    if (isSubbot) return; // los "onStart" (auto-update, etc.) corren solo en el bot principal
    const startCtx = {
      config,
      client: clientApi,
      registry,
      mode: modeApi,
      subbots: subbotsApi,
      instance: instanceInfo || { id: "main", isMain: true, label: config.bot?.name || "Principal", phone: digitsOf(config.bot?.number || "") },
      fetch: mbFetch,
      owner: makeOwnerMessenger(),
      getOwnerChat,
      uptimeMs: () => Date.now() - startedAt,
      memory: () => ({ memoryUsedSize: process.memoryUsage().heapUsed, objCount: activeRuns }),
      processStats: () => ({
        rssKb: Math.round(process.memoryUsage().rss / 1024),
        cpuMs: Math.round((process.cpuUsage().user + process.cpuUsage().system) / 1000)
      })
    };
    for (const plugin of plugins) {
      if (typeof plugin.onStart !== "function") continue;
      try {
        await plugin.onStart(startCtx);
      } catch (e) {
        log("PLUGIN-START-ERROR:" + plugin.name + " " + (e?.stack || e?.message || e));
      }
    }
  }

  async function downloadMedia(protoObj, opts = {}, rawMsg, signal) {
    if (!sock) throw new Error("WhatsApp no está conectado");
    if (typeof downloadContent !== "function") throw new Error("descarga de medios no disponible");
    let type = "";
    let node = null;
    const map = { imageMessage: "image", videoMessage: "video", audioMessage: "audio", documentMessage: "document", stickerMessage: "sticker" };
    const candidates = [protoObj, protoObj?.message, rawMsg?.message].filter(Boolean);
    for (const cand of candidates) {
      const inner = unwrapMessage(cand);
      for (const key of Object.keys(map)) {
        if (inner?.[key]) { node = inner[key]; type = map[key]; break; }
      }
      if (node) break;
    }
    if (!node) throw new Error("no hay archivo multimedia para descargar");
    const maxBytes = Number(opts.maxBytes) || MAX_MEDIA_BYTES_DEFAULT;
    const declared = Number(node.fileLength || 0);
    if (declared > maxBytes) throw new Error("el archivo supera el límite de " + maxBytes + " bytes");
    const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || 60000);
    const ctrl = new AbortController();
    const onExternalAbort = () => ctrl.abort(signal?.reason instanceof Error ? signal.reason : new Error("descarga cancelada"));
    if (signal?.aborted) onExternalAbort();
    else signal?.addEventListener?.("abort", onExternalAbort, { once: true });
    const timer = setTimeout(() => ctrl.abort(new Error("tiempo agotado descargando el archivo")), timeoutMs);
    let tmpPath = null;
    try {
      const stream = await downloadContent(node, type, { signal: ctrl.signal });
      const chunks = [];
      let total = 0;
      for await (const chunk of stream) {
        if (signal?.aborted || ctrl.signal.aborted) {
          const reason = signal?.reason || ctrl.signal.reason;
          throw reason instanceof Error ? reason : new Error("descarga cancelada");
        }
        total += chunk.length;
        if (total > maxBytes) {
          try { stream.destroy?.(); } catch {}
          throw new Error("el archivo supera el límite de " + maxBytes + " bytes");
        }
        chunks.push(Buffer.from(chunk));
      }
      const buf = Buffer.concat(chunks);
      tmpPath = path.join(os.tmpdir(), "jane-doe-media-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + ".bin");
      fs.writeFileSync(tmpPath, buf);
      const head = new Uint8Array(buf.subarray(0, Math.min(4096, buf.length)));
      return {
        path: tmpPath,
        size: buf.length,
        head,
        mime: node.mimetype || "",
        fileName: node.fileName || node.title || "",
        bytes: buf.length <= 512 * 1024 ? new Uint8Array(buf) : undefined,
        release: () => {
          try { fs.rmSync(tmpPath, { force: true }); } catch {}
        }
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onExternalAbort);
    }
  }

  // ----- Identity / sender -----
  function ownIdentityFromUser(user) {
    const idRaw = user?.id || user?.jid || "";
    let pn = isPn(idRaw) ? barePn(idRaw) : "";
    if (!pn && user?.phoneNumber && isPn(user.phoneNumber)) pn = barePn(user.phoneNumber);
    let lid = "";
    const lidRaw = user?.lid || user?.lidJid || "";
    if (lidRaw) lid = bareLid(lidRaw);
    if (!lid && isLid(idRaw)) lid = bareLid(idRaw);
    return { pn, lid };
  }

  function attachSock(newSock) {
    sock = newSock;
    if (sock?.user) {
      const id = ownIdentityFromUser(sock.user);
      if (id.pn) meJid = id.pn;
      if (id.lid) meLid = id.lid;
      if (meJid && !meLid) {
        resolveLidFromPn(meJid).then((l) => { if (l) meLid = l; }).catch(() => {});
      }
      if (meLid && meJid) storeLidMapping(meLid, meJid);
    }
    return { meJid, meLid };
  }

  function clientCredentials() {
    return { meJid: meJid || barePn(sock?.user?.id) || "", meLid: meLid || "" };
  }

  async function fetchProfilePicture(jid) {
    if (!jid || !sock || typeof sock.profilePictureUrl !== "function") return null;
    let url = null;
    for (const type of ["image", "preview"]) {
      try {
        url = await sock.profilePictureUrl(String(jid), type, 6000);
      } catch {
        url = null;
      }
      if (url) break;
    }
    if (!url) return null;
    try {
      const res = await mbFetch(url, {
        maxBytes: 4 * 1024 * 1024,
        timeoutMs: 15000,
        headers: { "user-agent": "Mozilla/5.0" }
      });
      if (!res || !res.ok) return null;
      const bytes = res.bytes && res.bytes.length ? res.bytes : null;
      if (!bytes || bytes.length < 64) return null;
      const mime = (res.headers && res.headers["content-type"]) || "image/jpeg";
      return { bytes: Buffer.from(bytes), mime };
    } catch (e) {
      log("PROFILE-PIC-FETCH-ERROR:" + (e?.message || e));
      return null;
    }
  }

  const clientApi = {
    message: {
      send: (chat, content, opts) => sendContent(chat, content, opts || {}),
      reply: (chat, content, opts) => sendContent(chat, content, opts || {})
    },
    getCredentials: clientCredentials,
    getProfilePicture: (jid) => fetchProfilePicture(jid),
    getGroupMetadata: (chat) => getGroupMetadata(chat),
    group: {
      getGroupMetadata: (chat) => getGroupMetadata(chat),
      getMetadata: (chat) => getGroupMetadata(chat),
      metadata: (chat) => getGroupMetadata(chat),
      removeParticipants: (chat, jids) => groupUpdate(chat, jids, "remove"),
      promoteParticipants: (chat, jids) => groupUpdate(chat, jids, "promote"),
      demoteParticipants: (chat, jids) => groupUpdate(chat, jids, "demote"),
      addParticipants: (chat, jids) => groupUpdate(chat, jids, "add"),
      queryInviteCode: async (chat) => {
        if (!sock || typeof sock.groupInviteCode !== "function") throw new Error("socket no conectado");
        return await sock.groupInviteCode(chat);
      }
    }
  };

  async function groupUpdate(chat, jids, action) {
    if (!sock || typeof sock.groupParticipantsUpdate !== "function") throw new Error("socket no conectado");
    const res = await sock.groupParticipantsUpdate(chat, jids, action);
    metaCache.delete(chat);
    return (Array.isArray(res) ? res : []).map((r) => {
      const rawStatus = String(r?.status ?? "");
      const ok = rawStatus === "200" || rawStatus === "ok";
      return {
        status: ok ? "ok" : rawStatus || "error",
        ...(ok ? {} : { code: rawStatus || "error" }),
        jid: r?.jid || r?.phoneNumber || "",
        phoneNumber: r?.phoneNumber
      };
    });
  }

  async function resolveSender(raw, chat, isGroup) {
    const key = raw?.key || {};
    const rawParticipant = key.participant || "";
    const participantAlt = key.participantAlt || "";
    const remoteAlt = key.remoteJidAlt || "";
    let pn = "";
    let lid = "";
    const takePn = (v) => { if (!pn && v && isPn(v)) pn = barePn(v); };
    const takeLid = (v) => { if (!lid && v && isLid(v)) lid = bareLid(v); };
    if (isGroup) {
      takePn(participantAlt);
      takePn(rawParticipant);
      takeLid(rawParticipant);
      takeLid(participantAlt);
      if (!lid && pn) lid = pnToLidCache.get(userPart(pn)) || "";
      if (!pn && lid) pn = await resolvePnFromLid(lid, chat);
      if (!pn && rawParticipant && !isLid(rawParticipant)) {
        const b = barePn(rawParticipant);
        if (b) pn = b;
      }
    } else {
      if (isPn(chat)) pn = barePn(chat);
      else if (isLid(chat)) lid = bareLid(chat);
      takePn(remoteAlt);
      takeLid(remoteAlt);
      if (!lid && pn) lid = pnToLidCache.get(userPart(pn)) || "";
      if (!pn && lid) pn = await resolvePnFromLid(lid, chat);
      if (pn && !lid) lid = pnToLidCache.get(userPart(pn)) || "";
    }
    if (pn && lid) storeLidMapping(lid, pn);
    const sender = pn || lid || bareJid(rawParticipant) || bareJid(chat);
    return { chat, isGroup, sender, senderPn: pn || null, senderLid: lid || null, rawParticipant, participantAlt, remoteAlt };
  }

  function isOwnerIdentity(ident, key) {
    const candidates = [ident.senderPn, ident.sender, ident.senderLid, ident.rawParticipant, ident.participantAlt, key?.participant, key?.participantAlt, key?.remoteJidAlt];
    for (const c of candidates) {
      if (!c) continue;
      const d = digitsOf(userPart(c));
      if (d && ownerDigits.has(d) && (isPn(c) || c === ident.senderLid)) return true;
    }
    return false;
  }

  async function getAdminInfo(m) {
    const chat = m?.chat;
    if (!chat || !String(chat).endsWith("@g.us")) return { isAdmin: false, isBotAdmin: false, meta: null };
    const meta = await getGroupMetadata(chat);
    const participants = meta?.participants || [];
    const allIds = (p) => [p.jid, p.id, p.lid, p.phoneNumber, p.phoneJid, p.lidJid, p.pn].filter(Boolean).map(userPart);
    const senderIds = new Set([m.sender, m.senderPn, m.senderLid, m.key?.participant, m.key?.participantAlt, m.participant].filter(Boolean).map(userPart));
    const senderPart = participants.find((p) => allIds(p).some((v) => senderIds.has(v)));
    const creds = clientCredentials();
    const meIds = new Set([creds.meJid, creds.meLid, meJid, meLid, sock?.user?.id, sock?.user?.lid].filter(Boolean).map(userPart));
    const mePart = participants.find((p) => allIds(p).some((v) => meIds.has(v)));
    return {
      meta,
      isAdmin: isAdminPart(senderPart),
      isBotAdmin: isAdminPart(mePart),
      isSuperAdmin: Boolean(senderPart?.isSuperAdmin)
    };
  }

  function buildCtx(state, extra) {
    const { raw, chat, inner, text, isGroup, ident, key } = state;
    const sender = ident.sender;
    const m = {
      chat,
      sender,
      senderLid: ident.senderLid || null,
      senderPn: ident.senderPn || null,
      participant: key.participant || sender,
      key,
      message: inner,
      pushName: raw.pushName || "",
      text,
      command: extra.command || "",
      reply: (content) => sendContent(chat, content, shouldQuoteReply(raw) ? { quoted: raw } : {}),
      send: (content) => sendContent(chat, content, {}),
      buttons: (opts) => sendButtons(chat, opts),
      album: (items, opts) => sendAlbum(chat, items, opts),
      contact: (info) => sendContact(chat, info)
    };
    const ctx = {
      m,
      config,
      registry,
      client: clientApi,
      mode: modeApi,
      subbots: subbotsApi,
      owner: makeOwnerMessenger(),
      instance: instanceInfo || { id: "main", isMain: true, label: config.bot?.name || "Principal", phone: digitsOf(config.bot?.number || "") },
      fetch: mbFetch,
      downloadMedia: (protoObj, opts = {}) => downloadMedia(protoObj, opts, raw, opts.signal || ctx.signal),
      acquireDownloadSlot: () => checkDownloadPolicy(),
      signal: null,
      args: extra.args || "",
      argv: extra.argv || [],
      command: extra.command || "",
      usedPrefix: extra.usedPrefix || "",
      isGroup,
      isOwner: Boolean(extra.isOwner),
      startedAt: extra.startedAt || Date.now(),
      uptimeMs: () => Date.now() - startedAt,
      queuedMs: extra.queuedMs || 0,
      memory: () => ({ memoryUsedSize: process.memoryUsage().heapUsed, objCount: activeRuns }),
      processStats: () => ({
        rssKb: Math.round(process.memoryUsage().rss / 1024),
        cpuMs: Math.round((process.cpuUsage().user + process.cpuUsage().system) / 1000)
      }),
      getGroupMetadata: (chatJid) => getGroupMetadata(chatJid || chat),
      getAdminInfo: () => getAdminInfo(m),
      getProfilePicture: (jid) => fetchProfilePicture(jid || m.senderPn || m.sender)
    };
    return ctx;
  }

  function beforeFilterPass(filter, ctx) {
    if (!filter) return true;
    if (filter.group && !ctx.isGroup) return false;
    if (filter.private && ctx.isGroup) return false;
    if (filter.prefix) {
      const list = Array.isArray(filter.prefix) ? filter.prefix : [filter.prefix];
      const text = String(ctx.m?.text || "");
      if (!list.some((p) => p && text.startsWith(String(p)))) return false;
    }
    if (filter.textPattern) {
      const re = filter.textPattern;
      if (re instanceof RegExp) {
        try {
          re.lastIndex = 0;
          return re.test(String(ctx.m?.text || ""));
        } catch {
          return false;
        }
      }
    }
    return true;
  }

  function enqueue(chat, task, light) {
    if (light) return task();
    const prev = chatQueues.get(chat) || Promise.resolve();
    const next = prev.then(task, task).catch(() => {});
    chatQueues.set(chat, next);
    next.finally(() => {
      if (chatQueues.get(chat) === next) chatQueues.delete(chat);
    });
    return next;
  }

  async function handleIncoming(raw) {
    if (!raw || !raw.key) return;
    const key = raw.key;
    const chat = key.remoteJid || "";
    if (!chat) return;
    if (key.fromMe) return;
    if (chat === "status@broadcast" || chat.endsWith("@broadcast") || chat.endsWith("@newsletter")) return;
    const inner = unwrapMessage(raw.message);
    if (!inner) return;
    const parsed = extractContent(inner);
    if (parsed.skip) return;
    const text = typeof parsed.text === "string" ? parsed.text.trim() : "";
    const isGroup = chat.endsWith("@g.us");

    const ident = await resolveSender(raw, chat, isGroup);
    const receivedAt = Date.now();
    const preview = (text || parsed.type || "media").slice(0, 160).replace(/\s+/g, " ");
    log("MSG:" + chat + ":" + preview);

    if (config.features?.autoRead && typeof sock?.readMessages === "function") {
      try { await sock.readMessages([key]); } catch {}
    }

    const owner = isOwnerIdentity(ident, key);
    if (owner && !isGroup) lastOwnerChat = chat;
    const state = { raw, key, chat, inner, parsed, text, isGroup, ident };
    const baseCtx = buildCtx(state, { text, command: "", args: "", argv: [], usedPrefix: "", isOwner: owner, startedAt: receivedAt, queuedMs: 0 });
    const featState = loadFeatures(baseDir);
    const disabledInChat = (name) => name !== "features" && isPluginDisabled(featState, chat, name);

    // Hooks "before" (antilink, shell $, etc.)
    for (const plugin of plugins) {
      if (typeof plugin.before !== "function") continue;
      if (disabledInChat(plugin.name)) continue;
      if (ownerBlockedOnSubbot && (plugin.owner || plugin.category === "owner")) continue;
      if (!beforeFilterPass(plugin.beforeFilter, baseCtx)) continue;
      try {
        const handled = await plugin.before(baseCtx);
        if (handled) return;
      } catch (e) {
        log("BEFORE-ERROR:" + plugin.name + " " + (e?.message || e));
      }
    }

    if (!text) return;

    // Parse command with configured prefixes.
    let usedPrefix = "";
    let rest = "";
    for (const p of config.prefix || ["#"]) {
      if (p && text.startsWith(p)) {
        usedPrefix = p;
        rest = text.slice(p.length);
        break;
      }
    }
    if (!usedPrefix) return;
    const trimmedRest = rest.trim();
    if (!trimmedRest) return;
    const mm = trimmedRest.match(/^(\S+)(?:\s+([\s\S]*))?$/);
    const cmd = (mm?.[1] || "").toLowerCase();
    const args = (mm?.[2] || "").trim();
    const argv = args ? args.split(/\s+/).filter(Boolean) : [];
    if (!cmd) return;
    const plugin = registry.find(cmd);
    if (!plugin) {
      if (ownerBlockedOnSubbot) {
        const blocked = plugins.find((p) => (p.owner || p.category === "owner") && [...p.commands, ...p.aliases].includes(cmd));
        if (blocked) {
          await baseCtx.m.reply("🔒 Los comandos de dueño están deshabilitados en los subbots. Usalos desde el bot principal.").catch(() => {});
        }
      }
      return;
    }
    if (typeof plugin.run !== "function") return;
    if (disabledInChat(plugin.name)) {
      const globalOff = Array.isArray(featState?.global?.disabled) && featState.global.disabled.includes(plugin.name);
      const where = globalOff ? "globalmente" : "en este chat";
      await baseCtx.m.reply("🔒 La función *" + plugin.name + "* está desactivada " + where + ". Un administrador o el dueño puede activarla con *#enable*.").catch(() => {});
      return;
    }

    // Mode checks (el dueño siempre puede usar el bot y cambiar el modo).
    if (!owner) {
      if (modeState.self) return;
      if (!isGroup && modeState.gconly) {
        await baseCtx.m.reply("⚙️ El bot está en modo *solo grupos*.").catch(() => {});
        return;
      }
      if (isGroup && modeState.pconly) {
        await baseCtx.m.reply("⚙️ El bot está en modo *solo chat privado*.").catch(() => {});
        return;
      }
    }
    if (plugin.owner && !owner) {
      await baseCtx.m.reply("🔐 El comando *" + cmd + "* es solo para los creadores del bot.").catch(() => {});
      return;
    }

    // Cooldown por plugin + usuario. Las respuestas de botones/listas no se
    // descartan por cooldown (p. ej. tocar "Audio" justo después de #play).
    const isButtonReply = Boolean(inner.templateButtonReplyMessage || inner.buttonsResponseMessage || inner.listResponseMessage || inner.interactiveResponseMessage);
    const cd = Number(plugin.cooldownMs) || 0;
    const cdKey = plugin.name + "|" + userPart(ident.sender);
    const now = Date.now();
    if (cd > 0 && !isButtonReply) {
      const last = cooldownMap.get(cdKey) || 0;
      if (now - last < cd) return;
      cooldownMap.set(cdKey, now);
      if (cooldownMap.size > 800) {
        for (const [k, v] of cooldownMap) if (now - v > 600000) cooldownMap.delete(k);
      }
    }

    // Filtro de descargas para subbots (seguridad y carga del servidor).
    let releaseDownloadSlot = null;
    if (isSubbot && plugin.category === "download") {
      const dl = checkDownloadPolicy();
      if (!dl.ok) {
        await baseCtx.m.reply(dl.message).catch(() => {});
        return;
      }
      releaseDownloadSlot = dl.release || null;
    }

    const runCtx = buildCtx(state, {
      text,
      command: cmd,
      args,
      argv,
      usedPrefix,
      isOwner: owner,
      startedAt: now,
      queuedMs: Math.max(0, now - receivedAt)
    });
    runCtx.m.command = cmd;

    const task = async () => {
      const timeoutMs = Math.max(1000, Number(plugin.timeoutMs) || 90000);
      const ctrl = new AbortController();
      runCtx.signal = ctrl.signal;
      const taskStart = Date.now();
      runCtx.startedAt = taskStart;
      runCtx.queuedMs = Math.max(0, taskStart - receivedAt);
      const timer = setTimeout(() => ctrl.abort(new Error("tiempo agotado (" + timeoutMs + " ms)")), timeoutMs);
      timer.unref?.();
      activeRuns++;
      try {
        await plugin.run(runCtx);
      } catch (e) {
        if (ctrl.signal.aborted) {
          log("PLUGIN-TIMEOUT:" + plugin.name + " cmd=" + cmd + " " + (e?.message || e));
        } else {
          log("PLUGIN-ERROR:" + plugin.name + " cmd=" + cmd + " " + (e?.stack || e?.message || e));
          await runCtx.m.reply("⚠️ Error en *" + cmd + "*: " + String(e?.message || e).slice(0, 300)).catch(() => {});
        }
      } finally {
        clearTimeout(timer);
        activeRuns = Math.max(0, activeRuns - 1);
        try { releaseDownloadSlot?.(); } catch {}
      }
    };
    try {
      enqueue(chat, task, Boolean(plugin.light));
    } catch (e) {
      try { releaseDownloadSlot?.(); } catch {}
      throw e;
    }
  }

  async function handleGroupEvent(ev) {
    const chat = ev?.id;
    if (!chat || !String(chat).endsWith("@g.us")) return;
    metaCache.delete(chat);
    const rawParticipants = Array.isArray(ev.participants) ? ev.participants : [];
    let meta = null;
    try {
      meta = await getGroupMetadata(chat);
    } catch (e) {
      log("GROUP-EVENT-META-ERROR:" + (e?.message || e));
    }
    const norm = rawParticipants.map(normalizeParticipant);
    const byUser = new Map();
    for (const p of meta?.participants || []) {
      for (const v of [p.id, p.jid, p.lid, p.phoneNumber, p.phoneJid]) {
        if (v) byUser.set(userPart(v), p);
      }
    }
    const participants = norm.map((p) => {
      const mp = byUser.get(userPart(p.id)) || byUser.get(userPart(p.jid)) || byUser.get(userPart(p.lid)) || null;
      if (!mp) return p;
      return {
        ...mp,
        ...p,
        phoneNumber: p.phoneNumber || mp.phoneNumber,
        phoneJid: p.phoneJid || mp.phoneJid || mp.phoneNumber,
        lid: p.lid || mp.lid,
        lidJid: p.lidJid || mp.lidJid || mp.lid,
        id: p.id || mp.id,
        jid: p.phoneNumber || mp.phoneNumber || p.jid || mp.jid || p.id || mp.id,
        notify: p.notify || mp.notify || mp.name,
        name: mp.name || p.name
      };
    });
    const event = {
      groupJid: chat,
      groupName: meta?.subject || "",
      subject: meta?.subject || "",
      action: ev.action,
      participants,
      author: ev.author || null,
      authorPn: ev.authorPn || null,
      raw: ev
    };
    const ctx = {
      config,
      client: clientApi,
      registry,
      mode: modeApi,
      subbots: subbotsApi,
      owner: makeOwnerMessenger(),
      instance: instanceInfo || { id: "main", isMain: true, label: config.bot?.name || "Principal", phone: digitsOf(config.bot?.number || "") },
      event,
      isGroup: true,
      fetch: mbFetch,
      m: null,
      signal: null,
      getGroupMetadata: (jid) => getGroupMetadata(jid || chat),
      getProfilePicture: (jid) => fetchProfilePicture(jid)
    };
    const eventFeatState = loadFeatures(baseDir);
    for (const plugin of plugins) {
      if (typeof plugin.onGroupEvent !== "function") continue;
      if (plugin.name !== "features" && isPluginDisabled(eventFeatState, chat, plugin.name)) continue;
      try {
        await plugin.onGroupEvent(ctx);
      } catch (e) {
        log("GROUP-EVENT-PLUGIN-ERROR:" + plugin.name + " " + (e?.stack || e?.message || e));
      }
    }
  }

  return {
    attachSock,
    getSock: () => sock,
    getCredentials: clientCredentials,
    handleIncoming,
    handleGroupEvent,
    sendContent,
    sendButtons,
    sendAlbum,
    sendContact,
    downloadMedia,
    getGroupMetadata,
    getAdminInfo,
    invalidateGroup,
    storeLidMapping,
    registry,
    modeState: () => ({ ...modeState }),
    markStarted: () => { startedAt = Date.now(); },
    shutdown: () => { shuttingDown = true; },
    setSubbots: (api) => { subbotsApi = api; },
    setInstance: (info) => { instanceInfo = info; },
    getInstance: () => instanceInfo,
    getOwnerChat,
    startPlugins
  };
}

// ---------- Main (conexión Baileys) ----------
export async function main() {
  const baseDir = path.resolve(process.env.TAKASHI_BASE_DIR || path.join(HERE, ".."));
  process.chdir(baseDir);
  const config = loadConfig(baseDir);
  const plugins = await loadPlugins(baseDir, config, (m) => console.log(m));
  const registry = createRegistry(plugins);
  console.log("PLUGINS-READY:" + plugins.length);

  let baileys;
  try {
    baileys = await import("@whiskeysockets/baileys");
  } catch (e) {
    console.error("[Jane Doe/Baileys] Falta @whiskeysockets/baileys (" + (e?.message || e) + ").");
    console.error("[Jane Doe/Baileys] Instala dependencias: cd " + path.join(baseDir, "baileys") + " && npm install");
    process.exit(1);
  }
  const {
    makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion,
    Browsers, DisconnectReason, downloadContentFromMessage
  } = baileys;
  let pino = null;
  try {
    pino = (await import("pino")).default;
  } catch {}

  const host = createHost({
    config,
    baseDir,
    plugins,
    registry,
    downloadContent: downloadContentFromMessage,
    log: (m) => console.log(m),
    instance: {
      id: "main",
      isMain: true,
      label: config.bot?.name || "Principal",
      phone: digitsOf(config.bot?.number || config.pairing?.number || "")
    }
  });

  let closing = false;
  let reconnecting = false;
  let currentSock = null;
  let manager = null;
  const subbotDownloadGate = {
    active: 0,
    max: Math.max(1, Number(config.subbots?.downloads?.maxConcurrent) || 1)
  };

  function makeLogger() {
    if (!pino) return undefined;
    return pino({ level: process.env.BAILEYS_LOG_LEVEL || "silent" });
  }

  async function notifyOwner(text) {
    try {
      const jid = host.getOwnerChat?.() || (config.ownerJids && config.ownerJids[0]) || "";
      if (!jid || !host.getSock()) return;
      await host.sendContent(jid, { type: "text", text });
    } catch (e) {
      console.log("NOTIFY-OWNER-ERROR:" + (e?.message || e));
    }
  }

  async function createSubbotInstance(id, label, meta = {}) {
    const subLog = (m) => {
      if (/^PLUGIN-(ERROR|WARN)/.test(m)) console.log("SUBBOT-LOAD[" + id + "]:" + m);
    };
    const subPlugins = await loadPlugins(baseDir, config, subLog, "sub-" + id);
    const allowOwner = Boolean(config.subbots?.allowOwnerCommands);
    const subRegistry = createRegistry(subPlugins, { restrictOwner: !allowOwner });
    const subHost = createHost({
      config,
      baseDir,
      plugins: subPlugins,
      registry: subRegistry,
      downloadContent: downloadContentFromMessage,
      log: (m) => console.log("SUBBOT[" + id + "]:" + m),
      instance: { id, isMain: false, label, phone: id },
      modeFile: meta.modeFile || path.join(baseDir, (config.subbots?.dir) || "subbots", id, "mode.json"),
      subbots: manager?.api || null,
      downloadGate: subbotDownloadGate
    });
    return { host: subHost, plugins: subPlugins, registry: subRegistry };
  }

  manager = createSubbotManager({
    baseDir,
    config,
    baileys,
    createInstance: createSubbotInstance,
    makeLogger,
    log: (m) => console.log(m),
    notifyOwner
  });
  host.setSubbots(manager.api);

  setExitHandler((code) => {
    console.log("HOST-EXIT:" + code);
    closing = true;
    try { manager?.stopAll?.(); } catch {}
    try { currentSock?.end?.(undefined); } catch {}
    setTimeout(() => process.exit(Number(code) || 0), 800);
  });

  async function connect() {
    if (reconnecting || closing) return;
    reconnecting = true;
    try {
      const authDir = path.join(baseDir, config.authDir || "baileys-auth");
      fs.mkdirSync(authDir, { recursive: true });
      const { state, saveCreds } = await useMultiFileAuthState(authDir);
      let version;
      try {
        ({ version } = await fetchLatestBaileysVersion());
      } catch {}
      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: state,
        logger: makeLogger(),
        printQRInTerminal: false,
        browser: Browsers.ubuntu("Chrome"),
        syncFullHistory: false,
        markOnlineOnConnect: false,
        getMessage: async () => undefined,
        shouldIgnoreJid: (jid) => jid === "status@broadcast" || jid?.endsWith("@broadcast") || jid?.endsWith("@newsletter")
      });
      currentSock = sock;
      host.attachSock(sock);

      sock.ev.on("creds.update", saveCreds);
      sock.ev.on("lid-mapping.update", (pair) => host.storeLidMapping(pair));
      sock.ev.on("messages.upsert", async (ev) => {
        if (ev?.type !== "notify") return;
        for (const raw of ev.messages || []) {
          try {
            await host.handleIncoming(raw);
          } catch (e) {
            console.log("MESSAGE-ERROR:" + (e?.stack || e?.message || e));
          }
        }
      });
      sock.ev.on("group-participants.update", async (ev) => {
        try {
          await host.handleGroupEvent(ev);
        } catch (e) {
          console.log("GROUP-EVENT-ERROR:" + (e?.stack || e?.message || e));
        }
      });
      sock.ev.on("groups.update", (list) => {
        for (const g of list || []) if (g?.id) host.invalidateGroup(g.id);
      });

      if (!state.creds.registered) {
        const phone = digitsOf(config.pairing?.number || config.bot?.number || "");
        const mode = config.pairing?.mode || "code";
        if (mode === "code" && phone) {
          (async () => {
            for (let attempt = 1; attempt <= 4 && !closing && !state.creds.registered; attempt++) {
              await new Promise((r) => setTimeout(r, attempt === 1 ? 2000 : 5000));
              if (closing || state.creds.registered) break;
              try {
                const code = await sock.requestPairingCode(phone);
                console.log("PAIRING-CODE:" + code);
                break;
              } catch (e) {
                console.log("PAIRING-ERROR:" + (e?.message || e));
              }
            }
          })();
        } else {
          console.log("PAIRING-NEEDED: modo QR no soportado en log; usa pairing.mode=code y pairing.number en takashi.json");
        }
      }

      sock.ev.on("connection.update", (update) => {
        const { connection, lastDisconnect } = update || {};
        if (connection === "open") {
          reconnecting = false;
          host.attachSock(sock);
          console.log("CONN:" + JSON.stringify({
            status: "open", reason: "connected", code: null,
            isLogout: false, isNewLogin: false, engine: "baileys"
          }));
          host.startPlugins?.().catch((e) => console.log("PLUGIN-START-ERROR:" + (e?.message || e)));
        } else if (connection === "close") {
          const statusCode = lastDisconnect?.error?.output?.statusCode ?? lastDisconnect?.error?.statusCode;
          const errMsg = lastDisconnect?.error?.message || "";
          const isLogout = statusCode === DisconnectReason.loggedOut;
          console.log("CONN:" + JSON.stringify({
            status: "close", reason: String(errMsg || "connection closed"),
            code: statusCode ?? null, isLogout
          }));
          if (closing || currentSock !== sock) return;
          reconnecting = false;
          if (isLogout) {
            console.error("[Jane Doe/Baileys] La sesión se cerró (loggedOut). Borra la carpeta de sesión y vuelve a emparejar.");
            setTimeout(() => process.exit(1), 1000);
            return;
          }
          const wait = statusCode === DisconnectReason.restartRequired || statusCode === DisconnectReason.connectionReplaced ? 700 : 3000;
          setTimeout(() => {
            connect().catch((e) => {
              reconnecting = false;
              console.log("RECONNECT-ERROR:" + (e?.message || e));
            });
          }, wait);
        }
      });
    } catch (e) {
      reconnecting = false;
      console.log("SOCKET-ERROR:" + (e?.stack || e?.message || e));
      if (!closing) {
        setTimeout(() => {
          connect().catch(() => {});
        }, 4000);
      }
    }
  }

  const stop = (sig) => {
    if (closing) return;
    closing = true;
    console.log("[Jane Doe/Baileys] " + sig + " recibido, cerrando...");
    try { manager?.stopAll?.(); } catch {}
    try { currentSock?.end?.(undefined); } catch {}
    setTimeout(() => process.exit(0), 1500);
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("uncaughtException", (e) => {
    console.log("UNCAUGHT:" + (e?.stack || e));
  });
  process.on("unhandledRejection", (e) => {
    console.log("UNHANDLED:" + (e?.stack || e));
  });

  await connect();
  manager.init();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    console.error("[Jane Doe/Baileys] Error fatal: " + (e?.stack || e));
    process.exit(1);
  });
}
