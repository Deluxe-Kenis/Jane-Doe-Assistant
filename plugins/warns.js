import * as os from "mbjs:os";
import * as std from "mbjs:std";

function userPart(jid) {
  return String(jid || "").split(":")[0].split("@")[0];
}
function digitsOf(v) {
  return String(v || "").replace(/\D/g, "");
}
function isAdminPart(p) {
  return Boolean(p && (p.isAdmin || p.isSuperAdmin || p.admin === "admin" || p.admin === "superadmin"));
}
function isSuperPart(p) {
  return Boolean(p && (p.isSuperAdmin || p.admin === "superadmin"));
}
function partIds(p) {
  return [p?.jid, p?.id, p?.lid, p?.phoneNumber, p?.phoneJid, p?.lidJid, p?.pn].filter(Boolean).map(userPart);
}
function warnsPath(baseDir) {
  return (baseDir || ".") + "/warns.json";
}
function loadWarns(baseDir) {
  try {
    const raw = std.loadFile(warnsPath(baseDir));
    if (!raw || !raw.trim()) return {};
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (e) {
    console.log("WARNS-STATE-ERROR:" + e.message);
    return {};
  }
}
function saveWarns(baseDir, state) {
  const path = warnsPath(baseDir);
  const tmp = path + ".tmp";
  std.writeFile(tmp, JSON.stringify(state) + "\n");
  const errno = os.rename(tmp, path);
  if (errno) {
    os.remove(tmp);
    throw new Error("no se pudo guardar warns.json (errno " + errno + ")");
  }
}
function compactState(state) {
  for (const chat of Object.keys(state)) {
    const users = state[chat];
    if (!users || typeof users !== "object") {
      delete state[chat];
      continue;
    }
    for (const uid of Object.keys(users)) {
      if (!Array.isArray(users[uid]) || !users[uid].length) delete users[uid];
    }
    if (!Object.keys(users).length) delete state[chat];
  }
  return state;
}
function fmtDate(ms) {
  try {
    return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  } catch {
    return "—";
  }
}
function findContextInfo(msg) {
  if (!msg || typeof msg !== "object") return null;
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
function ownerDigits(config) {
  const set = new Set();
  const add = (v) => {
    const d = digitsOf(v);
    if (d.length >= 6) set.add(d);
  };
  for (const jid of config?.ownerJids || []) add(userPart(jid));
  add(config?.owner?.number);
  const extras = Array.isArray(config?.owner?.extra) ? config.owner.extra : config?.owner?.extra ? [config.owner.extra] : [];
  for (const x of extras) add(x);
  return set;
}
async function getMeta(ctx) {
  try {
    return (await ctx.getGroupMetadata()) || null;
  } catch {
    return null;
  }
}
async function checkAdmin(ctx) {
  let info = null;
  try { info = await ctx.getAdminInfo(); } catch {}
  if (info && info.isAdmin !== undefined && info.isBotAdmin !== undefined) return info;
  try {
    const meta = info?.meta || (await getMeta(ctx));
    const participants = meta?.participants || [];
    const senderIds = new Set([ctx.m?.sender, ctx.m?.senderLid, ctx.m?.senderPn, ctx.m?.key?.participant, ctx.m?.key?.participantAlt, ctx.m?.participant].filter(Boolean).map(userPart));
    const sp = participants.find((x) => partIds(x).some((v) => senderIds.has(v)));
    const me = ctx.client?.getCredentials?.()?.meJid ?? "";
    const mp = participants.find((x) => partIds(x).includes(userPart(me)));
    return { ...(info || {}), meta, isAdmin: Boolean(info?.isAdmin || isAdminPart(sp)), isBotAdmin: Boolean(info?.isBotAdmin || isAdminPart(mp)) };
  } catch {
    return info || { isAdmin: false, isBotAdmin: false };
  }
}
function selfTarget(ctx) {
  const sender = ctx.m?.senderPn || ctx.m?.sender || "";
  const jid = String(sender).includes("@") ? sender : String(sender) + "@s.whatsapp.net";
  return { storageId: userPart(jid), mentionJid: jid, form: jid, label: userPart(jid), isAdmin: false, isSuper: false, isBot: false };
}
async function resolveTarget(ctx, argv = []) {
  const { m } = ctx;
  const ci = findContextInfo(m.message) || {};
  const raw = [];
  if (Array.isArray(ci.mentionedJid) && ci.mentionedJid.length) raw.push(...ci.mentionedJid);
  if (ci.participant) raw.push(ci.participant);
  for (const arg of argv) {
    const s = String(arg || "").trim();
    if (/^@?\+?[\d\s-]{6,20}$/.test(s)) {
      const d = digitsOf(s);
      if (d.length >= 6 && d.length <= 15) raw.push(d + "@s.whatsapp.net");
    }
  }
  const candidates = raw.filter(Boolean);
  if (!candidates.length) return null;
  const creds = ctx.client?.getCredentials?.() || {};
  const meIds = new Set([creds.meJid, creds.meLid, ctx.instance?.phone].filter(Boolean).map(userPart));
  const meta = await getMeta(ctx);
  const participants = meta?.participants || [];
  const lidMode = meta?.addressingMode === "lid" || participants.some((p) => p.lid && p.id && String(p.id).endsWith("@lid"));
  for (const cand of candidates) {
    const key = userPart(cand);
    if (!key) continue;
    const part = participants.find((p) => partIds(p).includes(key));
    if (part) {
      const pn = part.phoneNumber || part.phoneJid
        || (String(part.jid || "").endsWith("@s.whatsapp.net") ? part.jid : "")
        || (String(part.id || "").endsWith("@s.whatsapp.net") ? part.id : "");
      const storageId = userPart(pn || part.lid || part.jid || part.id || cand);
      const rawMention = lidMode ? (part.lid || part.lidJid || part.jid || part.id) : (pn || part.jid || part.id || part.lid);
      const mentionJid = rawMention && String(rawMention).includes("@") ? rawMention : (rawMention ? String(rawMention) + "@s.whatsapp.net" : cand);
      return {
        storageId,
        mentionJid,
        form: mentionJid,
        label: userPart(mentionJid),
        isAdmin: isAdminPart(part),
        isSuper: isSuperPart(part),
        isBot: meIds.has(storageId) || partIds(part).some((v) => meIds.has(v)),
        found: true
      };
    }
    const jid = key + "@s.whatsapp.net";
    return { storageId: key, mentionJid: jid, form: jid, label: key, isAdmin: false, isSuper: false, isBot: meIds.has(key), found: false };
  }
  return null;
}
function senderIdsOf(ctx) {
  return new Set([ctx.m?.sender, ctx.m?.senderPn, ctx.m?.senderLid, ctx.m?.key?.participant, ctx.m?.key?.participantAlt, ctx.m?.participant].filter(Boolean).map(userPart));
}
function mentionMsg(text, target) {
  return { type: "text", text, contextInfo: { mentionedJids: [target.mentionJid] } };
}
function reasonFromArgs(argv, target) {
  const parts = [...argv];
  if (parts.length && /^@?\+?[\d\s-]{6,20}$/.test(parts[0]) && digitsOf(parts[0]).length >= 6) parts.shift();
  const reason = parts.join(" ").trim();
  return (reason || "Sin motivo especificado").slice(0, 220);
}
function limitOf(config) {
  const n = Number(config?.warns?.limit ?? 3);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 3;
}

export default {
  name: "warns",
  commands: ["warn", "warns", "unwarn", "clearwarns"],
  aliases: ["advertir", "amonestar", "warnings", "perdonar", "borrarwarns"],
  category: "group",
  description: "Sistema de advertencias para miembros del grupo: warn, warns, unwarn y clearwarns (admin)",
  usage: "warn @miembro [motivo] | warns [@miembro] | unwarn @miembro | clearwarns @miembro",
  cooldownMs: 1200,
  timeoutMs: 45000,
  async run(ctx) {
    const { m, argv, command, isGroup, isOwner, config } = ctx;
    const prefix = ctx.usedPrefix || "#";
    const cmd = String(command || m.command || "").toLowerCase();
    if (!isGroup) {
      await m.reply("Este comando solo puede usarse en grupos.");
      return;
    }
    const baseDir = config?.baseDir || ".";
    const limit = limitOf(config);
    try {
      if (cmd === "warn" || cmd === "advertir" || cmd === "amonestar") {
        const info = await checkAdmin(ctx);
        if (!info.isAdmin && !isOwner) {
          await m.reply("Solo los administradores del grupo o el dueño pueden advertir miembros.");
          return;
        }
        const target = await resolveTarget(ctx, argv);
        if (!target) {
          await m.reply("Uso: `" + prefix + "warn @miembro [motivo]`\nTambién podés responder al mensaje del miembro con `" + prefix + "warn motivo`.");
          return;
        }
        const senderIds = senderIdsOf(ctx);
        if (target.isBot) {
          await m.reply("No puedo advertirme a mí mismo.");
          return;
        }
        if (senderIds.has(target.storageId)) {
          await m.reply("No podés advertirte a vos mismo.");
          return;
        }
        if (ownerDigits(config).has(target.storageId)) {
          await m.reply("El dueño del bot está protegido y no puede recibir advertencias.");
          return;
        }
        if (!isOwner && target.isSuper) {
          await m.reply("No se puede advertir a un superadministrador.");
          return;
        }
        if (!isOwner && target.isAdmin) {
          await m.reply("No se puede advertir a un administrador del grupo.");
          return;
        }
        const reason = reasonFromArgs(argv, target);
        const state = loadWarns(baseDir);
        if (!state[m.chat] || typeof state[m.chat] !== "object") state[m.chat] = {};
        const list = Array.isArray(state[m.chat][target.storageId]) ? state[m.chat][target.storageId] : [];
        list.push({ reason, by: userPart(m.sender), at: Date.now() });
        state[m.chat][target.storageId] = list;
        saveWarns(baseDir, state);
        const count = list.length;
        const mention = "@" + target.label;
        if (count < limit) {
          await m.reply(mentionMsg(
            "⚠️ " + mention + " recibió una advertencia.\n" +
            "*Advertencias:* " + count + " / " + limit + "\n" +
            "*Motivo:* " + reason,
            target
          ));
          return;
        }
        const action = String(config?.warns?.action || "kick").toLowerCase();
        if (!["kick", "remove", "expulsar", "kickear"].includes(action)) {
          await m.reply(mentionMsg(
            "⚠️ " + mention + " alcanzó el límite de advertencias (" + count + " / " + limit + ").\n" +
            "*Motivo:* " + reason + "\n_(Acción automática desactivada en la configuración.)_",
            target
          ));
          return;
        }
        if (!info.isBotAdmin) {
          await m.reply(mentionMsg(
            "⚠️ " + mention + " alcanzó el límite de advertencias (" + count + " / " + limit + "), pero el bot no es administrador y no pudo expulsarlo.",
            target
          ));
          return;
        }
        let results = [];
        try {
          results = await ctx.client.group.removeParticipants(m.chat, [target.form]);
        } catch (e) {
          console.log("WARNS-KICK-ERROR:" + (e?.message || e));
          await m.reply(mentionMsg(
            "⚠️ " + mention + " alcanzó el límite (" + count + " / " + limit + "), pero falló la expulsión: " + (e?.message || e),
            target
          ));
          return;
        }
        const ok = Array.isArray(results) && results.some((r) => r && (r.status === "ok" || r.status === "200"));
        if (!ok) {
          const code = Array.isArray(results) && results[0]?.code ? " (" + results[0].code + ")" : "";
          await m.reply(mentionMsg(
            "⚠️ " + mention + " alcanzó el límite (" + count + " / " + limit + "), pero no se pudo expulsar" + code + ".",
            target
          ));
          return;
        }
        delete state[m.chat][target.storageId];
        compactState(state);
        saveWarns(baseDir, state);
        await m.reply(mentionMsg(
          "🚫 " + mention + " fue expulsado del grupo por acumular " + limit + " advertencias.\n*Último motivo:* " + reason,
          target
        ));
        return;
      }

      if (cmd === "warns" || cmd === "warnings") {
        const info = await checkAdmin(ctx);
        let target = await resolveTarget(ctx, argv);
        const viewingSelf = !target;
        if (viewingSelf) target = selfTarget(ctx);
        const senderIds = senderIdsOf(ctx);
        const isSelf = viewingSelf || senderIds.has(target.storageId);
        if (!isSelf && !info.isAdmin && !isOwner) {
          await m.reply("Solo los administradores pueden ver las advertencias de otros miembros.");
          return;
        }
        const state = loadWarns(baseDir);
        const list = Array.isArray(state[m.chat]?.[target.storageId]) ? state[m.chat][target.storageId] : [];
        const mention = "@" + target.label;
        if (!list.length) {
          await m.reply(mentionMsg("✅ " + mention + " no tiene advertencias.", target));
          return;
        }
        const lines = [
          "⚠️ *Advertencias de* " + mention,
          "",
          "*Total:* " + list.length + " / " + limit
        ];
        list.slice(-10).forEach((w, i) => {
          lines.push((i + 1 + Math.max(0, list.length - 10)) + ". " + String(w.reason || "Sin motivo").slice(0, 160) + " — " + fmtDate(w.at));
        });
        if (list.length > 10) lines.push("_(mostrando las últimas 10)_");
        await m.reply(mentionMsg(lines.join("\n"), target));
        return;
      }

      if (cmd === "unwarn" || cmd === "perdonar") {
        const info = await checkAdmin(ctx);
        if (!info.isAdmin && !isOwner) {
          await m.reply("Solo los administradores del grupo o el dueño pueden quitar advertencias.");
          return;
        }
        const target = await resolveTarget(ctx, argv);
        if (!target) {
          await m.reply("Uso: `" + prefix + "unwarn @miembro` (quita la última advertencia).");
          return;
        }
        const state = loadWarns(baseDir);
        const list = Array.isArray(state[m.chat]?.[target.storageId]) ? state[m.chat][target.storageId] : [];
        const mention = "@" + target.label;
        if (!list.length) {
          await m.reply("✅ " + mention + " no tiene advertencias para quitar.");
          return;
        }
        list.pop();
        if (list.length) state[m.chat][target.storageId] = list;
        else delete state[m.chat][target.storageId];
        compactState(state);
        saveWarns(baseDir, state);
        await m.reply(mentionMsg(
          "✅ Se quitó una advertencia a " + mention + ".\n*Advertencias restantes:* " + list.length + " / " + limit,
          target
        ));
        return;
      }

      if (cmd === "clearwarns" || cmd === "borrarwarns") {
        const info = await checkAdmin(ctx);
        if (!info.isAdmin && !isOwner) {
          await m.reply("Solo los administradores del grupo o el dueño pueden borrar advertencias.");
          return;
        }
        const target = await resolveTarget(ctx, argv);
        if (!target) {
          await m.reply("Uso: `" + prefix + "clearwarns @miembro` (borra todas sus advertencias).");
          return;
        }
        const state = loadWarns(baseDir);
        const had = Array.isArray(state[m.chat]?.[target.storageId]) ? state[m.chat][target.storageId].length : 0;
        if (state[m.chat]?.[target.storageId]) delete state[m.chat][target.storageId];
        compactState(state);
        saveWarns(baseDir, state);
        await m.reply(mentionMsg(
          had ? "🧹 Se borraron todas las advertencias de @" + target.label + " (" + had + ")." : "✅ @" + target.label + " no tenía advertencias.",
          target
        ));
        return;
      }
    } catch (e) {
      console.log("WARNS-ERROR:" + cmd + " " + (e?.message || e));
      await m.reply("⚠️ Error en " + cmd + ": " + e.message);
    }
  }
};
