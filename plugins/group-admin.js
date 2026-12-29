const MAX_TARGETS = 10;
function userPart(jid) {
  return String(jid || "").split(":")[0].split("@")[0];
}
function isAdminPart(p) {
  return Boolean(p && (p.isAdmin || p.isSuperAdmin || p.admin === "admin" || p.admin === "superadmin"));
}
function isSuperPart(p) {
  return Boolean(p && (p.isSuperAdmin || p.admin === "superadmin"));
}
function partIds(x) {
  return [x?.jid, x?.id, x?.lid, x?.phoneNumber, x?.phoneJid, x?.lidJid, x?.pn].filter(Boolean).map(userPart);
}
function findPart(participants, jid) {
  const key = userPart(jid);
  return participants.find((x) => partIds(x).includes(key));
}
async function adminInfo(ctx) {
  let info = null;
  try { info = await ctx.getAdminInfo(); } catch (e) { console.log("GROUP-ADMIN-INFO-ERROR:" + e.message); }
  if (info?.isAdmin && info?.isBotAdmin && info?.meta) return info;
  let meta = info?.meta;
  try { if (!meta && typeof ctx.getGroupMetadata === "function") meta = await ctx.getGroupMetadata(); } catch {}
  const participants = meta?.participants ?? [];
  const senderIds = [ctx.m?.sender, ctx.m?.senderLid, ctx.m?.senderPn, ctx.m?.key?.participant, ctx.m?.participant].filter(Boolean).map(userPart);
  const senderPart = participants.find((x) => partIds(x).some((v) => senderIds.includes(v)));
  const me = ctx.client?.getCredentials?.()?.meJid ?? "";
  const mePart = participants.find((x) => partIds(x).includes(userPart(me)));
  return {
    ...(info || {}),
    meta,
    isAdmin: Boolean(info?.isAdmin || isAdminPart(senderPart)),
    isBotAdmin: Boolean(info?.isBotAdmin || isAdminPart(mePart))
  };
}
function groupForm(jid, participants) {
  const part = findPart(participants, jid);
  if (!part) return jid;
  const lidMode = participants.some((p) => p.lid || String(p.jid || "").endsWith("@lid"));
  return lidMode && part.lid ? part.lid : part.jid || part.id || jid;
}
function rawTargets(ctx) {
  const { m, argv } = ctx;
  const mentioned = m.message?.extendedTextMessage?.contextInfo?.mentionedJid ?? [];
  const quoted = m.message?.extendedTextMessage?.contextInfo?.participant ?? null;
  const list = [...mentioned];
  if (quoted) list.push(quoted);
  for (const arg of argv) {
    const digits = String(arg).replace(/\D/g, "");
    if (digits.length >= 6 && digits.length <= 15) list.push(digits + "@s.whatsapp.net");
  }
  const self = new Set([m.sender, m.key?.participant, m.key?.participantAlt, m.key?.remoteJidAlt].filter(Boolean).map(userPart));
  const seen = new Set();
  return list.filter((jid) => {
    const key = userPart(jid);
    if (!key || self.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
const LABEL = { kick: "Expulsar", promote: "Ascender", demote: "Descender", add: "Añadir" };
export default {
  name: "group-admin",
  commands: ["kick", "promote", "demote", "add"],
  category: "group",
  description: "Gestiona miembros del grupo: expulsar/ascender/descender/añadir (admin)",
  usage: "kick|promote|demote|add @usuario",
  async run(ctx) {
    const { m, client, isGroup, isOwner, command, usedPrefix } = ctx;
    if (!isGroup) {
      await m.reply("Este comando solo puede usarse en grupos.");
      return;
    }
    const prefix = usedPrefix || "#";
    const raw = rawTargets(ctx);
    if (!raw.length) {
      await m.reply("Uso: " + prefix + command + " @usuario, o responde al mensaje del destinatario, o " + prefix + command + " 5491112345678.");
      return;
    }
    const { isAdmin, isBotAdmin, meta } = await adminInfo(ctx);
    if (!isAdmin && !isOwner) {
      await m.reply("Lo sentimos, solo los administradores del grupo o el dueño pueden usar este comando.");
      return;
    }
    if (!isBotAdmin) {
      await m.reply("El bot aún no es administrador del grupo, así que no puede " + command + " a los miembros. Hazlo administrador primero.");
      return;
    }
    const participants = meta?.participants ?? [];
    const me = client.getCredentials?.()?.meJid ?? "";
    const ownerJids = new Set((ctx.config?.ownerJids ?? []).map(userPart));
    const targets = [];
    const skipped = [];
    for (const jid of raw.slice(0, MAX_TARGETS)) {
      const part = findPart(participants, jid);
      const form = groupForm(jid, participants);
      if (userPart(form) === userPart(me)) {
        skipped.push("@" + userPart(jid) + " (el propio bot)");
        continue;
      }
      if ((command === "kick" || command === "demote") && ownerJids.has(userPart(jid))) {
        skipped.push("@" + userPart(jid) + " (dueño protegido)");
        continue;
      }
      if (command === "kick" && isAdminPart(part) && !isOwner) {
        skipped.push("@" + userPart(jid) + " (administrador protegido)");
        continue;
      }
      if (command === "demote" && isSuperPart(part)) {
        skipped.push("@" + userPart(jid) + " (superadmin protegido)");
        continue;
      }
      if (!targets.includes(form)) targets.push(form);
    }
    if (raw.length > MAX_TARGETS) skipped.push((raw.length - MAX_TARGETS) + " destinatarios más (máximo " + MAX_TARGETS + " por vez)");
    if (!targets.length) {
      await m.reply(LABEL[command] + " cancelado, se omitieron todos los destinatarios: " + skipped.join(", ") + ".");
      return;
    }
    const action = {
      kick: () => client.group.removeParticipants(m.chat, targets),
      promote: () => client.group.promoteParticipants(m.chat, targets),
      demote: () => client.group.demoteParticipants(m.chat, targets),
      add: () => client.group.addParticipants(m.chat, targets)
    }[command];
    let results;
    try {
      results = await action();
    } catch (e) {
      console.log("GROUPADMIN-ERROR:" + command + ":" + e.message);
      await m.reply(LABEL[command] + " falló: " + e.message);
      return;
    }
    const list = Array.isArray(results) ? results : [];
    const ok = list.filter((r) => r.status === "ok");
    const failed = list.filter((r) => r.status !== "ok");
    const lines = [LABEL[command] + ": " + ok.length + " exitoso(s)" + (failed.length ? ", " + failed.length + " fallido(s)" : "") + "."];
    if (failed.length) lines.push("Fallidos: " + failed.map((r) => "@" + userPart(r.jid) + (r.code ? " (" + r.code + ")" : "")).join(", "));
    if (skipped.length) lines.push("Omitidos: " + skipped.join(", "));
    const mentions = [...ok, ...failed].map((r) => r.jid).filter(Boolean);
    await m.reply({ type: "text", text: lines.join("\n"), contextInfo: { mentionedJids: mentions } });
  }
};
