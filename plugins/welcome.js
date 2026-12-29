import * as os from "mbjs:os";
import * as std from "mbjs:std";
const MAX_MENTION = 10;
function statePath(baseDir) {
  return (baseDir || ".") + "/welcome.json";
}
function loadState(baseDir) {
  try {
    const raw = std.loadFile(statePath(baseDir));
    if (!raw || !raw.trim()) return {};
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (e) {
    console.log("WELCOME-STATE-ERROR:" + e.message);
    return {};
  }
}
function saveState(baseDir, state) {
  const path = statePath(baseDir);
  const tmp = path + ".tmp";
  std.writeFile(tmp, JSON.stringify(state) + "\n");
  const errno = os.rename(tmp, path);
  if (errno) {
    os.remove(tmp);
    throw new Error("no se pudo guardar welcome.json (errno " + errno + ")");
  }
}
function userPart(jid) {
  return String(jid || "").split(":")[0].split("@")[0];
}
export default {
  name: "welcome",
  commands: ["welcome", "goodbye"],
  category: "group",
  description: "Bienvenida y despedida de miembros del grupo (admin)",
  usage: "welcome on|off, goodbye on|off",
  async run(ctx) {
    const { m, argv, isGroup, isOwner, command, usedPrefix } = ctx;
    if (!isGroup) {
      await m.reply("Este comando solo puede usarse en grupos.");
      return;
    }
    const prefix = usedPrefix || "#";
    const baseDir = ctx.config?.baseDir || ".";
    const arg = (argv[0] || "").toLowerCase();
    const state = loadState(baseDir);
    const current = state[m.chat]?.[command] === true;
    if (!arg || arg === "status") {
      await m.reply(command + " en este grupo: *" + (current ? "ON" : "OFF") + "*\nLos administradores pueden cambiarlo con " + prefix + command + " on/off");
      return;
    }
    if (arg !== "on" && arg !== "off") {
      await m.reply("Uso: " + prefix + command + " on, " + prefix + command + " off, o sin argumentos para ver el estado.");
      return;
    }
    const { isAdmin } = await ctx.getAdminInfo();
    if (!isAdmin && !isOwner) {
      await m.reply("Lo sentimos, solo los administradores del grupo o el dueño pueden configurar " + command + ".");
      return;
    }
    try {
      const entry = { ...(state[m.chat] ?? {}) };
      if (arg === "on") entry[command] = true;
      else delete entry[command];
      if (Object.keys(entry).length) state[m.chat] = entry;
      else delete state[m.chat];
      saveState(baseDir, state);
    } catch (e) {
      console.log("WELCOME-SAVE-ERROR:" + e.message);
      await m.reply("No se pudo guardar la configuración de " + command + ": " + e.message);
      return;
    }
    await m.reply(command + " ahora está *" + arg.toUpperCase() + "* en este grupo.");
  },
  async onGroupEvent({ client, config, event }) {
    const chat = event?.groupJid;
    if (!chat || !chat.endsWith("@g.us")) return;
    const kind = event.action === "add" ? "welcome" : event.action === "remove" || event.action === "delete" ? "goodbye" : null;
    if (!kind) return;
    const state = loadState(config?.baseDir || ".");
    if (state[chat]?.[kind] !== true) return;
    const me = client.getCredentials?.()?.meJid ?? "";
    const seen = new Set();
    const targets = [];
    for (const p of event.participants ?? []) {
      const jid = p.jid || p.lidJid || p.phoneJid;
      if (!jid || userPart(jid) === userPart(me) || seen.has(userPart(jid))) continue;
      seen.add(userPart(jid));
      targets.push(jid);
    }
    if (!targets.length) return;
    const shown = targets.slice(0, MAX_MENTION);
    const tags = shown.map((jid) => "@" + userPart(jid)).join(" ");
    const extra = targets.length > shown.length ? " y " + (targets.length - shown.length) + " miembros más" : "";
    const text = kind === "welcome"
      ? "¡Bienvenido/a " + tags + extra + " al grupo! Esperamos que te sientas cómodo/a."
      : "¡Hasta luego " + tags + extra + ", gracias por pasar por aquí!";
    try {
      await client.message.send(chat, { type: "text", text, contextInfo: { mentionedJids: shown } });
    } catch (e) {
      console.log("WELCOME-SEND-ERROR:" + chat + ": " + e.message);
    }
  }
};
