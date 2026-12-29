import * as os from "mbjs:os";
import * as std from "mbjs:std";

function userPart(jid) {
  return String(jid || "").split(":")[0].split("@")[0];
}
function isAdminPart(p) {
  return Boolean(p && (p.isAdmin || p.isSuperAdmin || p.admin === "admin" || p.admin === "superadmin"));
}
function participantJid(p) {
  let jid = p?.phoneNumber || p?.phoneJid || p?.jid || p?.lidJid || p?.id || p?.lid || p?.phoneNumber || null;
  if (jid && !String(jid).includes("@")) jid = String(jid) + "@s.whatsapp.net";
  return jid;
}
async function checkAdmin(ctx) {
  let info = null;
  try { info = await ctx.getAdminInfo(); } catch {}
  if (info?.isAdmin) return info;
  try {
    const meta = await ctx.getGroupMetadata();
    const ids = new Set([ctx.m?.sender, ctx.m?.senderLid, ctx.m?.senderPn, ctx.m?.key?.participant, ctx.m?.participant].filter(Boolean).map(userPart));
    const p = (meta?.participants || []).find((x) => [x.jid, x.id, x.lid, x.phoneNumber, x.phoneJid, x.lidJid].filter(Boolean).some((v) => ids.has(userPart(v))));
    if (isAdminPart(p)) return { ...(info || {}), isAdmin: true, meta };
  } catch {}
  return info || { isAdmin: false };
}
function rulesPath(baseDir) {
  return (baseDir || ".") + "/group-rules.json";
}
function loadRules(baseDir) {
  try {
    const raw = std.loadFile(rulesPath(baseDir));
    if (!raw || !raw.trim()) return {};
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
function saveRules(baseDir, state) {
  const path = rulesPath(baseDir);
  const tmp = path + ".tmp";
  std.writeFile(tmp, JSON.stringify(state) + "\n");
  const err = os.rename(tmp, path);
  if (err) { os.remove(tmp); throw new Error("no se pudo guardar group-rules.json (errno " + err + ")"); }
}
async function sendMention(ctx, text, jids) {
  const { m, client } = ctx;
  if (typeof m.send === "function") return await m.send({ type: "text", text, contextInfo: { mentionedJids: jids } });
  return await client.message.send(m.chat, { type: "text", text, contextInfo: { mentionedJids: jids } });
}
export default {
  name: "group-extra",
  commands: ["tagall", "tagadmins", "linkgrupo", "reglas"],
  aliases: ["todos", "mencionar", "admins", "link", "reglasgrupo"],
  category: "group",
  description: "Mencionar a todos/admins, enlace del grupo y reglas (admin)",
  usage: "tagall [mensaje] | tagadmins [mensaje] | linkgrupo | reglas | reglas set <texto> | reglas off",
  cooldownMs: 3000,
  timeoutMs: 45000,
  async run(ctx) {
    const { m, command, isGroup, isOwner, usedPrefix, client } = ctx;
    const cmd = String(command || "").toLowerCase();
    const input = String(ctx.args ?? (Array.isArray(ctx.argv) ? ctx.argv.join(" ") : "")).trim();
    const prefix = usedPrefix || "#";
    if (!isGroup) return m.reply("Este comando solo puede usarse en grupos.");
    try {
      if (cmd === "tagall" || cmd === "todos" || cmd === "mencionar" || cmd === "tagadmins" || cmd === "admins") {
        const { isAdmin } = await checkAdmin(ctx);
        if (!isAdmin && !isOwner) return m.reply("Solo los administradores del grupo o el dueño pueden mencionar a todos.");
        const meta = await ctx.getGroupMetadata();
        if (!meta) return m.reply("No se pudo obtener la lista de miembros.");
        const onlyAdmins = cmd === "tagadmins" || cmd === "admins";
        const members = (meta.participants ?? []).filter((p) => !onlyAdmins || isAdminPart(p));
        const seen = new Set();
        const jids = [];
        for (const p of members) {
          const jid = participantJid(p);
          if (!jid || seen.has(userPart(jid))) continue;
          seen.add(userPart(jid));
          jids.push(jid);
        }
        if (!jids.length) return m.reply(onlyAdmins ? "No se encontraron administradores." : "No hay miembros para mencionar.");
        const capped = jids.slice(0, 80);
        const tags = capped.map((j) => "@" + userPart(j)).join(" ");
        const extra = jids.length > capped.length ? " y " + (jids.length - capped.length) + " más" : "";
        const head = input || (onlyAdmins ? "📢 Atención administradores:" : "📢 Atención a todos:");
        await sendMention(ctx, head + "\n\n" + tags + extra, capped);
        return;
      }
      if (cmd === "linkgrupo" || cmd === "link") {
        const { isAdmin } = await checkAdmin(ctx);
        if (!isAdmin && !isOwner) return m.reply("Solo los administradores del grupo o el dueño pueden obtener el enlace.");
        try {
          const code = await client.group.queryInviteCode(m.chat);
          if (!code) return m.reply("El grupo no tiene un enlace de invitación disponible.");
          return m.reply("*🔗 Enlace del grupo*\nhttps://chat.whatsapp.com/" + code);
        } catch (e) {
          return m.reply("No se pudo obtener el enlace. Verifica que el bot sea administrador del grupo. (" + e.message + ")");
        }
      }
      if (cmd === "reglas" || cmd === "reglasgrupo") {
        const baseDir = ctx.config?.baseDir || ".";
        const state = loadRules(baseDir);
        const lower = input.toLowerCase();
        if (!input || lower === "ver") {
          const rules = state[m.chat];
          if (!rules) return m.reply("Este grupo no tiene reglas configuradas.\nUn administrador puede ponerlas con: *" + prefix + "reglas set <texto>*");
          return m.reply("*📜 Reglas del grupo*\n\n" + rules);
        }
        const { isAdmin } = await checkAdmin(ctx);
        if (!isAdmin && !isOwner) return m.reply("Solo los administradores del grupo o el dueño pueden cambiar las reglas.");
        if (lower === "off" || lower === "borrar") {
          delete state[m.chat];
          saveRules(baseDir, state);
          return m.reply("Reglas del grupo eliminadas.");
        }
        if (lower.startsWith("set")) {
          const text = input.slice(3).trim();
          if (!text) return m.reply("Uso: " + prefix + "reglas set <texto de las reglas>");
          state[m.chat] = text.slice(0, 2000);
          saveRules(baseDir, state);
          return m.reply("✅ Reglas guardadas. Los miembros pueden verlas con *" + prefix + "reglas*.");
        }
        state[m.chat] = input.slice(0, 2000);
        saveRules(baseDir, state);
        return m.reply("✅ Reglas guardadas. Los miembros pueden verlas con *" + prefix + "reglas*.");
      }
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      console.log("GROUP-EXTRA-ERROR:" + cmd + " " + e.message);
      await m.reply("⚠️ Error en " + cmd + ": " + e.message);
    }
  }
};
