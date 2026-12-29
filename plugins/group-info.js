const cache = new Map();
const TTL_MS = 5 * 60 * 1e3;
const MAX_ENTRIES = 32;
function cached(chat) {
  const hit = cache.get(chat);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) {
    cache.delete(chat);
    return null;
  }
  cache.delete(chat);
  cache.set(chat, hit);
  return hit.meta;
}
function store(chat, meta) {
  cache.delete(chat);
  cache.set(chat, { meta, at: Date.now() });
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
}
function isAdminPart(p) {
  return Boolean(p && (p.isAdmin || p.isSuperAdmin || p.admin === "admin" || p.admin === "superadmin"));
}
function adminOf(meta, jid) {
  if (!jid) return false;
  const pn = String(jid).endsWith("@s.whatsapp.net") ? String(jid).split(":")[0] + "@s.whatsapp.net" : null;
  const base = (v) => String(v || "").split(":")[0].split("@")[0];
  const wanted = [base(jid), base(pn)].filter(Boolean);
  const p = (meta.participants ?? []).find((x) => [x.jid, x.id, x.lid, x.phoneNumber, x.phoneJid, x.lidJid, x.pn].filter(Boolean).some((v) => wanted.includes(base(v))));
  return isAdminPart(p);
}
export default {
  name: "group-info",
  commands: ["groupinfo", "ginfo"],
  category: "group",
  description: "Información de este grupo (miembros, admins, descripción)",
  usage: "groupinfo",
  async run(ctx) {
    const { m, client, isGroup, isOwner } = ctx;
    if (!isGroup) {
      await m.reply("Group info solo puede usarse en grupos.");
      return;
    }
    let meta = cached(m.chat);
    if (!meta) {
      try {
        meta = await ctx.getGroupMetadata();
      } catch (e) {
        console.log("GROUPINFO-ERROR:" + e.message);
      }
      if (meta) store(m.chat, meta);
    }
    if (!meta) {
      await m.reply("No se pudo obtener la información del grupo, inténtalo de nuevo en un momento.");
      return;
    }
    const participants = meta.participants ?? [];
    const admins = participants.filter(isAdminPart);
    const created = meta.creation ? new Date(meta.creation * 1e3).toISOString().slice(0, 10) : "-";
    const mode = meta.addressingMode || (participants.some((p) => p.lid || String(p.jid || "").endsWith("@lid")) ? "lid" : "pn");
    const lines = [
      "*" + (meta.subject || "Grupo") + "*",
      "",
      "Miembros : " + (meta.size ?? participants.length),
      "Admins   : " + admins.length,
      "Modo     : " + mode,
      "Creado   : " + created,
      "Anuncios : " + (meta.announce ? "sí" : "no"),
      "Bloqueado: " + (meta.restrict ? "sí" : "no")
    ];
    if (meta.ephemeral) lines.push("Temporal : " + Math.round(meta.ephemeral / 3600) + " horas");
    const me = client.getCredentials?.()?.meJid ?? "";
    if (adminOf(meta, me) && (adminOf(meta, m.sender) || isOwner)) {
      try {
        const code = await client.group.queryInviteCode(m.chat);
        if (code) lines.push("Enlace   : chat.whatsapp.com/" + code);
      } catch (e) {
        console.log("GROUPINFO-INVITE-ERROR:" + e.message);
      }
    }
    if (meta.desc) lines.push("", "Descripción:", String(meta.desc).slice(0, 1000));
    await m.reply(lines.join("\n"));
  }
};
