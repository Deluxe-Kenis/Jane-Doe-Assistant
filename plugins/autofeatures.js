import * as os from "mbjs:os";
import * as std from "mbjs:std";

const FEATURES = ["autodownload", "autosticker", "autoia"];
const FEATURE_LABELS = {
  autodownload: "Auto-descarga",
  autosticker: "Auto-sticker",
  autoia: "Auto-IA"
};
const DEFAULT_OFF = { autodownload: false, autosticker: false, autoia: false };
const lastRun = new Map();

function userPart(jid) {
  return String(jid || "").split(":")[0].split("@")[0];
}
function isAdminPart(p) {
  return Boolean(p && (p.isAdmin || p.isSuperAdmin || p.admin === "admin" || p.admin === "superadmin"));
}
function partIds(x) {
  return [x?.jid, x?.id, x?.lid, x?.phoneNumber, x?.phoneJid, x?.lidJid, x?.pn].filter(Boolean).map(userPart);
}
function statePath(baseDir) {
  return (baseDir || ".") + "/autofeatures.json";
}
function loadAll(baseDir) {
  try {
    const raw = std.loadFile(statePath(baseDir));
    if (!raw || !raw.trim()) return {};
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (e) {
    console.log("AUTOFEATURES-STATE-ERROR:" + e.message);
    return {};
  }
}
function saveAll(baseDir, state) {
  const path = statePath(baseDir);
  const tmp = path + ".tmp";
  std.writeFile(tmp, JSON.stringify(state) + "\n");
  const errno = os.rename(tmp, path);
  if (errno) {
    os.remove(tmp);
    throw new Error("no se pudo guardar autofeatures.json (errno " + errno + ")");
  }
}
function groupState(baseDir, _config, chat) {
  // Estrictamente por chat: sin valores globales; si el chat no tiene
  // configuración guardada, todas las automatizaciones están OFF.
  const all = loadAll(baseDir);
  const entry = all[chat] && typeof all[chat] === "object" ? all[chat] : {};
  const out = { ...DEFAULT_OFF };
  for (const f of FEATURES) if (entry[f] !== undefined) out[f] = Boolean(entry[f]);
  return out;
}
function setFeature(baseDir, chat, feature, value) {
  const all = loadAll(baseDir);
  const entry = all[chat] && typeof all[chat] === "object" ? { ...all[chat] } : {};
  entry[feature] = Boolean(value);
  all[chat] = entry;
  saveAll(baseDir, all);
}
function cooldownMs(config, key, fallback) {
  const v = config?.autofeatures?.[key];
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, n) : fallback;
}
function allowCooldown(feature, key, ms) {
  if (!(ms > 0)) return true;
  const k = feature + "|" + key;
  const now = Date.now();
  const last = lastRun.get(k) || 0;
  if (now - last < ms) return false;
  lastRun.set(k, now);
  if (lastRun.size > 600) {
    for (const [kk, v] of lastRun) if (now - v > 600000) lastRun.delete(kk);
  }
  return true;
}
async function checkAdmin(ctx) {
  try {
    const info = await ctx.getAdminInfo();
    if (info?.isAdmin) return info;
  } catch {}
  try {
    const meta = await ctx.getGroupMetadata();
    const ids = new Set([ctx.m?.sender, ctx.m?.senderLid, ctx.m?.senderPn, ctx.m?.key?.participant, ctx.m?.key?.participantAlt, ctx.m?.participant].filter(Boolean).map(userPart));
    const p = (meta?.participants || []).find((x) => partIds(x).some((v) => ids.has(v)));
    if (isAdminPart(p)) return { isAdmin: true, meta };
  } catch {}
  return { isAdmin: false };
}
function statusText(ctx, baseDir) {
  const st = groupState(baseDir, ctx.config, ctx.m.chat);
  const prefix = ctx.usedPrefix || "#";
  const lines = ["*⌜ Automatizaciones de este chat ⌟*", ""];
  for (const f of FEATURES) lines.push("• " + FEATURE_LABELS[f] + ": *" + (st[f] ? "ON" : "OFF") + "*");
  lines.push("");
  lines.push("Activa o desactiva con (solo afecta a este chat):");
  lines.push("`" + prefix + "autodownload on|off` — descarga enlaces de TikTok y YouTube");
  lines.push("`" + prefix + "autosticker on|off` — convierte imágenes/videos en sticker");
  if (ctx.isGroup) {
    lines.push("`" + prefix + "autoia on|off` — responde con IA a menciones, respuestas al bot o mensajes que empiezan con \"ia \"");
  } else {
    lines.push("`" + prefix + "autoia on|off` — responde con IA a todos los mensajes de este chat privado");
  }
  return lines.join("\n");
}
function contentKind(msg) {
  if (!msg || typeof msg !== "object") return null;
  if (msg.imageMessage) return "image";
  if (msg.videoMessage) return "video";
  if (msg.documentMessage) {
    const mime = String(msg.documentMessage.mimetype || "");
    if (mime.startsWith("image/")) return "image";
    if (mime.startsWith("video/")) return "video";
  }
  return null;
}
function findDownloadLink(text) {
  const clean = (u) => String(u || "").trim().replace(/[.,!?;:)\]]+$/g, "");
  const tt = clean(text).match(/https?:\/\/(?:[a-z0-9-]+\.)*(?:tiktok\.com|douyin\.com)\/[^\s<>"']+/i);
  if (tt) return { kind: "tiktok", url: clean(tt[0]) };
  const yt = text.match(/https?:\/\/(?:[a-z0-9-]+\.)*(?:youtube\.com|youtu\.be)\/[^\s<>"']+/i);
  if (yt) {
    const url = clean(yt[0]);
    if (/list=|playlist/i.test(url) && !/(?:v=|youtu\.be\/|shorts\/|live\/|embed\/)/i.test(url)) return null;
    return { kind: "youtube", url };
  }
  return null;
}
function findContextInfo(msg) {
  if (!msg || typeof msg !== "object") return null;
  if (typeof msg.conversation === "string") return msg.messageContextInfo?.contextInfo || null;
  for (const val of Object.values(msg)) {
    if (val && typeof val === "object") {
      if (val.contextInfo && typeof val.contextInfo === "object") return val.contextInfo;
      if (val.message && typeof val.message === "object") {
        const inner = findContextInfo(val.message);
        if (inner) return inner;
      }
    }
  }
  return null;
}
function botIdentities(ctx) {
  const set = new Set();
  try {
    const creds = ctx.client?.getCredentials?.() || {};
    if (creds.meJid) set.add(userPart(creds.meJid));
    if (creds.meLid) set.add(userPart(creds.meLid));
  } catch {}
  if (!set.size) {
    const phone = ctx.instance?.phone || ctx.config?.bot?.number || ctx.config?.pairing?.number || "";
    const d = String(phone).replace(/\D/g, "");
    if (d) set.add(d);
  }
  return set;
}
function autoIaInput(ctx, text) {
  const botIds = botIdentities(ctx);
  const ci = findContextInfo(ctx.m.message);
  let triggered = false;
  let input = String(text || "").trim();
  if (!ctx.isGroup) {
    // En chat privado, con auto-IA activada, responde a todos los mensajes.
    triggered = true;
  } else {
    if (ci && ci.quotedMessage && ci.participant && botIds.has(userPart(ci.participant))) triggered = true;
    if (ci && Array.isArray(ci.mentionedJid) && ci.mentionedJid.some((j) => botIds.has(userPart(j)))) triggered = true;
  }
  const tm = input.match(/^!?(?:ia|ai)(?:[\s:,-]+)([\s\S]+)$/i);
  if (tm) {
    triggered = true;
    input = tm[1].trim();
  }
  if (!triggered) return null;
  for (const id of botIds) {
    if (!id) continue;
    input = input.replace(new RegExp("@" + id + "(?![0-9])", "g"), " ");
  }
  input = input.replace(/\s+/g, " ").trim();
  if (!input) return null;
  return input.slice(0, 1500);
}
function pluginRun(ctx, plugin, cmd, args, timeoutMs, label) {
  const run = async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error("tiempo agotado")), Math.max(1000, timeoutMs));
    timer.unref?.();
    const m = { ...ctx.m, command: cmd };
    const subCtx = {
      ...ctx,
      m,
      signal: ctrl.signal,
      command: cmd,
      args,
      argv: args ? String(args).split(/\s+/).filter(Boolean) : []
    };
    try {
      await plugin.run(subCtx);
    } catch (e) {
      console.log(label + "-ERROR:" + (e?.message || e));
    } finally {
      clearTimeout(timer);
    }
  };
  return run();
}
function runDetached(ctx, plugin, cmd, args, timeoutMs, label, release) {
  Promise.resolve()
    .then(() => pluginRun(ctx, plugin, cmd, args, timeoutMs, label))
    .catch((e) => console.log(label + "-ERROR:" + (e?.message || e)))
    .finally(() => { try { release?.(); } catch {} });
}
function triggerAutoDownload(ctx, link) {
  const registry = ctx.registry;
  let cmd;
  let plugin;
  if (link.kind === "tiktok") {
    cmd = "ttdl";
    plugin = registry?.find?.("ttdl") || registry?.find?.("tiktok");
  } else {
    const ytMode = String(ctx.config?.autofeatures?.youtubeMode || "audio").toLowerCase();
    cmd = ytMode === "video" || ytMode === "vid" ? "ytv" : "yta";
    plugin = registry?.find?.(cmd) || registry?.find?.("yta");
  }
  if (!plugin || typeof plugin.run !== "function") return;
  let release = null;
  if (typeof ctx.acquireDownloadSlot === "function") {
    let slot = null;
    try { slot = ctx.acquireDownloadSlot(); } catch { slot = null; }
    if (slot && slot.ok === false) return; // bloqueado o sin cupo (subbots)
    release = slot?.release || null;
  }
  const timeout = Math.max(60000, Number(plugin.timeoutMs) || 180000);
  const label = link.kind === "tiktok" ? "AUTODOWNLOAD-TIKTOK" : "AUTODOWNLOAD-YOUTUBE";
  runDetached(ctx, plugin, cmd, link.url, timeout, label, release);
}
async function handleAuto(ctx, text, st, baseDir) {
  const { m, config } = ctx;
  // 1) Auto-sticker para imágenes/videos enviados al grupo
  if (st.autosticker) {
    const kind = contentKind(m.message);
    if (kind) {
      const cd = cooldownMs(config, "autoStickerCooldownMs", 4000);
      if (allowCooldown("autosticker", m.chat, cd)) {
        const sticker = ctx.registry?.find?.("s");
        if (sticker && typeof sticker.run === "function") {
          runDetached(ctx, sticker, "s", "", 95000, "AUTOSTICKER");
        }
      }
      return;
    }
  }
  if (!text) return;
  // 2) Auto-descarga de enlaces soportados
  if (st.autodownload) {
    const link = findDownloadLink(text);
    if (link) {
      const cd = cooldownMs(config, "autoDownloadCooldownMs", 15000);
      if (allowCooldown("autodownload", m.chat, cd)) triggerAutoDownload(ctx, link);
      return;
    }
  }
  // 3) Auto-IA por mención, respuesta al bot o prefijo "ia "
  if (st.autoia) {
    const input = autoIaInput(ctx, text);
    if (input) {
      const cd = cooldownMs(config, "autoIaCooldownMs", 8000);
      if (allowCooldown("autoia", m.chat + "|" + userPart(m.sender), cd)) {
        const ai = ctx.registry?.find?.("ai");
        if (ai && typeof ai.run === "function") {
          runDetached(ctx, ai, "ai", input, 150000, "AUTOIA");
        }
      }
    }
  }
}

export default {
  name: "autofeatures",
  commands: ["autodownload", "autosticker", "autoia", "autos"],
  aliases: ["autodescarga", "autoai", "autofeatures"],
  category: "group",
  description: "Automatizaciones por chat: auto-descarga de TikTok/YouTube, auto-sticker y auto-IA (en grupos admin, en privado dueño)",
  usage: "autodownload on|off | autosticker on|off | autoia on|off | autos",
  cooldownMs: 1200,
  timeoutMs: 30000,
  async before(ctx) {
    try {
      if (!ctx.m || !ctx.m.message) return false;
      const text = String(ctx.m.text || "").trim();
      const prefixes = [...(ctx.config?.prefix || ["#"]), "$"];
      if (prefixes.some((p) => p && text.startsWith(p))) return false;
      const baseDir = ctx.config?.baseDir || ".";
      const st = groupState(baseDir, ctx.config, ctx.m.chat);
      if (!st.autodownload && !st.autosticker && !st.autoia) return false;
      await handleAuto(ctx, text, st, baseDir);
    } catch (e) {
      console.log("AUTOFEATURES-ERROR:" + (e?.message || e));
    }
    return false;
  },
  async run(ctx) {
    const { m, argv, command, isGroup, isOwner, config } = ctx;
    const prefix = ctx.usedPrefix || "#";
    const cmd = String(command || m.command || "").toLowerCase();
    const baseDir = config?.baseDir || ".";
    if (cmd === "autos" || cmd === "autofeatures") {
      await m.reply(statusText(ctx, baseDir));
      return;
    }
    let feat = null;
    if (cmd === "autodownload" || cmd === "autodescarga") feat = "autodownload";
    else if (cmd === "autosticker") feat = "autosticker";
    else if (cmd === "autoia" || cmd === "autoai") feat = "autoia";
    if (!feat) return;
    const arg = String(argv[0] || "").toLowerCase();
    const st = groupState(baseDir, config, m.chat);
    const label = FEATURE_LABELS[feat];
    if (!arg || ["status", "estado"].includes(arg)) {
      await m.reply("*" + label + ":* " + (st[feat] ? "ON" : "OFF") + "\n\nCambia con: `" + prefix + cmd + " on|off`\n_(Solo afecta a este chat.)_");
      return;
    }
    if (!["on", "off", "activar", "desactivar", "enable", "disable", "1", "0"].includes(arg)) {
      await m.reply("Uso: `" + prefix + cmd + " on|off`");
      return;
    }
    let allowed = false;
    if (isGroup) {
      const info = await checkAdmin(ctx);
      allowed = Boolean(info.isAdmin || isOwner);
    } else {
      allowed = Boolean(isOwner);
    }
    if (!allowed) {
      await m.reply(isGroup
        ? "Solo los administradores del grupo o el dueño pueden cambiar esta automatización."
        : "En un chat privado solo el dueño puede cambiar las automatizaciones.");
      return;
    }
    const value = ["on", "activar", "enable", "1"].includes(arg);
    try {
      setFeature(baseDir, m.chat, feat, value);
    } catch (e) {
      await m.reply("No se pudo guardar la configuración: " + e.message);
      return;
    }
    const scope = isGroup ? "este grupo" : "este chat privado";
    const extra = feat === "autodownload" && value
      ? "\n_Los enlaces de TikTok y YouTube se descargarán automáticamente en " + scope + " (máx. cada " + Math.round(cooldownMs(config, "autoDownloadCooldownMs", 15000) / 1000) + " s)._"
      : feat === "autosticker" && value
        ? "\n_Convierte automáticamente en sticker las imágenes y videos que se envíen a " + scope + "._"
        : feat === "autoia" && value
          ? (isGroup
            ? "\n_Responderá con IA cuando mencionen al bot, respondan a un mensaje suyo o escriban empezando con \"ia \"._"
            : "\n_Responderá con IA a todos los mensajes de este chat privado._")
          : "";
    await m.reply("✅ *" + label + "* ahora está *" + (value ? "ON" : "OFF") + "* en " + scope + "." + extra);
  }
};
