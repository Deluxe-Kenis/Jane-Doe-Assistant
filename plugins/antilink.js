import * as os from "mbjs:os";
import * as std from "mbjs:std";
const lastWarnAt = new Map();
const lastLogAt = new Map();
function statePath(ctx) {
  return (ctx.config?.baseDir || ".") + "/antilink.json";
}
function loadState(ctx) {
  try {
    const raw = std.loadFile(statePath(ctx));
    if (!raw || !raw.trim()) return {};
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (e) {
    console.log("ANTILINK-STATE-ERROR:" + e.message);
    return {};
  }
}
function saveState(ctx, state) {
  const path = statePath(ctx);
  const tmp = path + ".tmp";
  std.writeFile(tmp, JSON.stringify(state) + "\n");
  const errno = os.rename(tmp, path);
  if (errno) {
    os.remove(tmp);
    throw new Error("no se pudo guardar antilink.json (errno " + errno + ")");
  }
}
function isEnabled(ctx, chat) {
  return loadState(ctx)[chat] === true;
}
function userPart(jid) {
  return String(jid || "").split(":")[0].split("@")[0];
}
function isAdminPart(p) {
  return Boolean(p && (p.isAdmin || p.isSuperAdmin || p.admin === "admin" || p.admin === "superadmin"));
}
function partIds(x) {
  return [x?.jid, x?.id, x?.lid, x?.phoneNumber, x?.phoneJid, x?.lidJid, x?.pn].filter(Boolean).map(userPart);
}
async function adminFlags(ctx) {
  let info = null;
  try { info = await ctx.getAdminInfo(); } catch (e) { console.log("ANTILINK-ADMIN-INFO-ERROR:" + e.message); }
  if (info?.isAdmin && info?.isBotAdmin) return info;
  let meta = info?.meta;
  try { if (!meta && typeof ctx.getGroupMetadata === "function") meta = await ctx.getGroupMetadata(); } catch {}
  const participants = meta?.participants ?? [];
  const senderIds = [ctx.m?.sender, ctx.m?.senderLid, ctx.m?.senderPn, ctx.m?.key?.participant, ctx.m?.participant].filter(Boolean).map(userPart);
  const senderPart = participants.find((x) => partIds(x).some((v) => senderIds.includes(v)));
  const me = ctx.client?.getCredentials?.()?.meJid ?? "";
  const mePart = participants.find((x) => partIds(x).includes(userPart(me)));
  return { ...(info || {}), meta, isAdmin: Boolean(info?.isAdmin || isAdminPart(senderPart)), isBotAdmin: Boolean(info?.isBotAdmin || isAdminPart(mePart)) };
}
function logThrottled(chat, message) {
  const now = Date.now();
  if (now - (lastLogAt.get(chat) ?? 0) < 60000) return;
  lastLogAt.set(chat, now);
  console.log(message);
}
export default {
  name: "antilink",
  commands: ["antilink"],
  category: "group",
  description: "Elimina enlaces automáticamente en grupos (admin)",
  usage: "antilink on|off",
  beforeFilter: { group: true, textPattern: /(https?:\/\/|www\.)[^\s]+|chat\.whatsapp\.com\/[A-Za-z0-9]+/i },
  async run(ctx) {
    const { m, argv, isGroup, isOwner, usedPrefix } = ctx;
    if (!isGroup) {
      await m.reply("Antilink solo puede usarse en grupos.");
      return;
    }
    const prefix = usedPrefix || "#";
    const arg = (argv[0] || "").toLowerCase();
    if (!arg || arg === "status") {
      await m.reply("Antilink en este grupo: *" + (isEnabled(ctx, m.chat) ? "ON" : "OFF") + "*\nLos administradores pueden cambiarlo con " + prefix + "antilink on/off");
      return;
    }
    if (arg !== "on" && arg !== "off") {
      await m.reply("Uso: " + prefix + "antilink on, " + prefix + "antilink off, o sin argumentos para ver el estado.");
      return;
    }
    const { isAdmin, isBotAdmin } = await adminFlags(ctx);
    if (!isAdmin && !isOwner) {
      await m.reply("Lo sentimos, solo los administradores del grupo o el dueño pueden configurar antilink.");
      return;
    }
    try {
      const state = loadState(ctx);
      if (arg === "on") state[m.chat] = true;
      else delete state[m.chat];
      saveState(ctx, state);
    } catch (e) {
      console.log("ANTILINK-SAVE-ERROR:" + e.message);
      await m.reply("No se pudo guardar la configuración de antilink: " + e.message);
      return;
    }
    if (arg === "on" && !isBotAdmin) {
      await m.reply("Antilink *ON*, pero el bot aún no es administrador del grupo, así que no puede borrar los enlaces. Hazlo administrador primero.");
      return;
    }
    await m.reply("Antilink ahora está *" + arg.toUpperCase() + "* en este grupo.");
  },
  async before(ctx) {
    const { m, client, isOwner } = ctx;
    if (!isEnabled(ctx, m.chat)) return false;
    if (isOwner) return false;
    const { isAdmin, isBotAdmin } = await adminFlags(ctx);
    if (isAdmin) return false;
    if (!isBotAdmin) {
      logThrottled(m.chat, "ANTILINK-SKIP:" + m.chat + " el bot no es admin, no se borró el enlace");
      return false;
    }
    try {
      await client.message.send(m.chat, { type: "revoke", target: m.key });
    } catch (e) {
      logThrottled(m.chat, "ANTILINK-DELETE-ERROR:" + m.chat + ": " + e.message);
      return true;
    }
    const now = Date.now();
    if (now - (lastWarnAt.get(m.chat) ?? 0) >= 10000) {
      lastWarnAt.set(m.chat, now);
      const who = String(m.sender || "").split(":")[0].split("@")[0];
      try {
        await m.send({ type: "text", text: "@" + who + " los enlaces no están permitidos en este grupo.", contextInfo: { mentionedJids: [m.sender] } });
      } catch (e) {
        logThrottled(m.chat, "ANTILINK-WARN-ERROR:" + m.chat + ": " + e.message);
      }
    }
    return true;
  }
};
