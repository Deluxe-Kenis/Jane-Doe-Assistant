const STATUS_LABEL = {
  open: "🟢 Conectado",
  connecting: "🟡 Conectando…",
  pairing: "🔑 Esperando vinculación",
  reconnecting: "🟠 Reconectando…",
  disabled: "⚪ Detenido",
  stopped: "⚪ Detenido",
  logged_out: "🔴 Sesión cerrada (reparar)",
  needs_pairing: "🔴 Sesión eliminada (revincular)",
  replaced: "🔴 Reemplazado por otra instancia",
  error: "❌ Error"
};
const STATUS_ICON = {
  open: "🟢",
  connecting: "🟡",
  pairing: "🔑",
  reconnecting: "🟠",
  disabled: "⚪",
  stopped: "⚪",
  logged_out: "🔴",
  needs_pairing: "🔴",
  replaced: "🔴",
  error: "❌"
};

function statusLabel(status) {
  return STATUS_LABEL[status] || ("⚙️ " + (status || "desconocido"));
}
function statusIcon(status) {
  return STATUS_ICON[status] || "⚙️";
}
function fmtDate(ms) {
  if (!ms) return "—";
  try {
    return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  } catch {
    return "—";
  }
}
function fmtAge(ms) {
  if (!ms) return "";
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  return s < 60 ? "hace " + s + " s" : "hace " + Math.floor(s / 60) + " min";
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
function clean(s) {
  return String(s ?? "").replace(/`/g, "'").trim();
}
function usage(prefix) {
  const p = prefix || "#";
  return [
    "*⌜ Administración de Subbots ⌟*",
    "",
    "*Panel:* `" + p + "subbots`",
    "*Agregar:* `" + p + "subbot agregar <número> [nombre]`",
    "*Ver uno:* `" + p + "subbot ver <id>`",
    "*Nuevo código:* `" + p + "subbot codigo <id>`",
    "*Reparar / revincular:* `" + p + "subbot reparar <id>`",
    "*Reconectar:* `" + p + "subbot reconectar <id|todos>`",
    "*Iniciar / detener:* `" + p + "subbot iniciar <id>` · `" + p + "subbot detener <id>`",
    "*Renombrar:* `" + p + "subbot renombrar <id> <nombre>`",
    "*Eliminar:* `" + p + "subbot eliminar <id> confirmar`",
    "*Estado general:* `" + p + "subbot estado`",
    "",
    "_Los subbots comparten los plugins del bot principal y tienen su propia sesión, modo y código de vinculación._"
  ].join("\n");
}
function subLine(s, index) {
  const code = s.pairingCode ? " · 🔑 `" + s.pairingCode + "`" : "";
  if (s.status === "pairing") return (s.label || s.id) + " · +" + s.number + " · " + statusLabel(s.status) + code;
  return s.label + " · +" + s.number + " · " + statusLabel(s.status);
}
async function react(ctx, emoji) {
  try {
    await ctx.client.message.send(ctx.m.chat, { type: "reaction", emoji, target: ctx.m.key });
  } catch {}
}

async function sendPanel(ctx, list, stats) {
  const { m, config, usedPrefix, instance } = ctx;
  const prefix = usedPrefix || "#";
  const mainPhone = instance?.phone ? "+" + instance.phone : (String(config?.bot?.number || "").replace(/\D/g, "") ? "+" + String(config.bot.number).replace(/\D/g, "") : "—");
  const lines = [
    "*⌜ Panel de Subbots ⌟*",
    "",
    "*Bot actual:* " + (instance?.isMain === false ? clean(instance.label) + " (subbot)" : "Principal") + " · " + mainPhone,
    "*Subbots:* " + stats.total + " · 🟢 " + stats.open + " conectados · ⏳ " + (stats.connecting + stats.pairing + stats.reconnecting) + " en proceso",
    "*Límite:* " + stats.limits.max + " subbots",
    ""
  ];
  if (!list.length) {
    lines.push("_Todavía no hay subbots configurados._");
    lines.push("");
    lines.push("Agrega uno con:");
    lines.push("`" + prefix + "subbot agregar <número> [nombre]`");
  } else {
    lines.push("*Tus subbots:*");
    list.forEach((s, i) => lines.push((i + 1) + ". " + subLine(s, i)));
    lines.push("");
    lines.push("Usa `" + prefix + "subbot ver <id>` para administrar uno.");
  }
  const body = lines.join("\n");
  const buttons = [];
  if (list.length) {
    const rows = list.slice(0, 15).map((s) => ({
      id: prefix + "subbot ver " + s.id,
      title: "👤 " + clean(s.label).slice(0, 40),
      description: "+" + s.number + " · " + statusLabel(s.status).replace(/^[^\s]+\s/, "")
    }));
    buttons.push({
      type: "single_select",
      title: "Ver subbot",
      sections: [{ title: "Subbots", rows }]
    });
  }
  buttons.push({ type: "quick_reply", display_text: "➕ Agregar", id: prefix + "subbot agregar" });
  buttons.push({ type: "quick_reply", display_text: "🔄 Reconectar todos", id: prefix + "subbot reconectar todos" });
  buttons.push({ type: "quick_reply", display_text: "📊 Estado", id: prefix + "subbot estado" });
  try {
    await m.buttons({
      title: (config?.bot?.name || "Jane Doe Assistant") + " · Subbots",
      subtitle: stats.total + " subbots · " + stats.open + " conectados",
      footer: config?.bot?.name || "Jane Doe Assistant",
      body,
      buttons
    });
  } catch {
    await m.reply(body);
  }
}

async function showSub(ctx, api, rec, prefix) {
  const { m } = ctx;
  const lines = [
    "*⌜ Subbot: " + clean(rec.label) + " ⌟*",
    "",
    "*ID:* `" + rec.id + "`",
    "*Número:* +" + rec.number,
    "*Estado:* " + statusLabel(rec.status),
    "*Activo:* " + (rec.enabled ? "Sí" : "No"),
    "*Creado:* " + fmtDate(rec.createdAt),
    "*Vinculado:* " + fmtDate(rec.pairedAt),
    "*Última conexión:* " + fmtDate(rec.lastConnectedAt),
    "*Última desconexión:* " + fmtDate(rec.lastDisconnectedAt),
    "*Intentos de reconexión:* " + (rec.reconnectAttempts || 0)
  ];
  if (rec.disconnectedSince) {
    lines.push("*Desconectado desde:* " + fmtDate(rec.disconnectedSince) + " (" + fmtDuration(rec.offlineMs || (Date.now() - rec.disconnectedSince)) + ")");
  }
  if (rec.lastError) lines.push("*Último error:* " + clean(rec.lastError).slice(0, 240));
  if (rec.pairingCode) {
    lines.push("");
    lines.push("*🔑 Código de vinculación:*");
    lines.push("*" + rec.pairingCode + "*");
    const age = rec.pairingAt ? " (" + fmtAge(rec.pairingAt) + ")" : "";
    lines.push("_Generado" + age + ". Si venció, pide otro con `" + prefix + "subbot codigo " + rec.id + "`._");
    lines.push("En el WhatsApp de +" + rec.number + ": Dispositivos vinculados → Vincular con número de teléfono.");
  }
  const body = lines.join("\n");
  let buttons;
  if (rec.status === "open") {
    buttons = [
      { type: "quick_reply", display_text: "🔄 Reconectar", id: prefix + "subbot reconectar " + rec.id },
      { type: "quick_reply", display_text: "⏹️ Detener", id: prefix + "subbot detener " + rec.id },
      { type: "quick_reply", display_text: "📋 Panel", id: prefix + "subbots" }
    ];
  } else if (rec.status === "pairing") {
    buttons = [
      { type: "quick_reply", display_text: "🔑 Nuevo código", id: prefix + "subbot codigo " + rec.id },
      { type: "quick_reply", display_text: "⏹️ Detener", id: prefix + "subbot detener " + rec.id },
      { type: "quick_reply", display_text: "📋 Panel", id: prefix + "subbots" }
    ];
  } else if (rec.status === "disabled" || rec.status === "stopped") {
    buttons = [
      { type: "quick_reply", display_text: "▶️ Iniciar", id: prefix + "subbot iniciar " + rec.id },
      { type: "quick_reply", display_text: "🔑 Reparar", id: prefix + "subbot reparar " + rec.id },
      { type: "quick_reply", display_text: "🗑️ Eliminar", id: prefix + "subbot eliminar " + rec.id },
      { type: "quick_reply", display_text: "📋 Panel", id: prefix + "subbots" }
    ];
  } else if (rec.status === "logged_out" || rec.status === "replaced" || rec.status === "error" || rec.status === "needs_pairing") {
    buttons = [
      { type: "quick_reply", display_text: "🔑 Reparar", id: prefix + "subbot reparar " + rec.id },
      { type: "quick_reply", display_text: "🔄 Reconectar", id: prefix + "subbot reconectar " + rec.id },
      { type: "quick_reply", display_text: "🗑️ Eliminar", id: prefix + "subbot eliminar " + rec.id },
      { type: "quick_reply", display_text: "📋 Panel", id: prefix + "subbots" }
    ];
  } else {
    buttons = [
      { type: "quick_reply", display_text: "🔄 Reconectar", id: prefix + "subbot reconectar " + rec.id },
      { type: "quick_reply", display_text: "⏹️ Detener", id: prefix + "subbot detener " + rec.id },
      { type: "quick_reply", display_text: "📋 Panel", id: prefix + "subbots" }
    ];
  }
  try {
    await m.buttons({
      title: "Subbot · " + clean(rec.label),
      footer: ctx.config?.bot?.name || "Jane Doe Assistant",
      body,
      buttons
    });
  } catch {
    await m.reply(body);
  }
}

function pairingReply(res) {
  const rec = res.record;
  const lines = ["*✅ Subbot listo para vincular*", "", "*Nombre:* " + clean(rec.label), "*Número:* +" + rec.number, "*ID:* `" + rec.id + "`"];
  if (res.pairingCode) {
    lines.push("*Estado:* " + statusLabel(res.status || "pairing"));
    lines.push("");
    lines.push("*🔑 Código de vinculación:*");
    lines.push("*" + res.pairingCode + "*");
    lines.push("");
    lines.push("En el WhatsApp de +" + rec.number + ":");
    lines.push("1. *Dispositivos vinculados* → *Vincular dispositivo* → *Vincular con número de teléfono*.");
    lines.push("2. Ingresá el código `" + res.pairingCode + "`.");
    lines.push("");
    lines.push("_Si el código vence:_ `#subbot codigo " + rec.id + "`");
  } else {
    lines.push("*Estado:* " + statusLabel(res.status || rec.status));
    lines.push("");
    if (rec.lastError) lines.push("⚠️ " + clean(rec.lastError));
    lines.push("_Espera unos segundos y revisa el estado con_ `#subbot ver " + rec.id + "`.");
  }
  return lines.filter((x) => x !== undefined && x !== null).join("\n");
}

export default {
  name: "subbots",
  commands: ["subbots", "subbot"],
  aliases: ["bots", "subbotpanel"],
  category: "owner",
  owner: true,
  description: "Administra subbots (sesiones Baileys adicionales) con vinculación, reconexión y panel del dueño",
  usage: "subbots | subbot agregar <número> [nombre] | subbot ver <id> | subbot codigo <id> | subbot reparar <id> | subbot reconectar <id|todos> | subbot detener <id> | subbot eliminar <id> confirmar",
  cooldownMs: 800,
  timeoutMs: 150000,
  async run(ctx) {
    const { m, argv, command, usedPrefix } = ctx;
    const prefix = usedPrefix || "#";
    const api = ctx.subbots;
    if (!api) {
      await m.reply("El host actual no tiene el gestor de subbots habilitado.");
      return;
    }
    if (!ctx.isOwner) {
      await m.reply("🔐 Solo el dueño puede administrar los subbots.");
      return;
    }
    const sub = String(argv[0] || "").toLowerCase();
    const input = String(ctx.args ?? "").trim();
    const cmd = String(command || m.command || "").toLowerCase();

    try {
      if (cmd === "subbots" || !sub || ["panel", "menu", "lista", "list"].includes(sub)) {
        await sendPanel(ctx, api.list(), api.stats());
        return;
      }

      if (["ayuda", "help", "comandos", "?"].includes(sub)) {
        await m.reply(usage(prefix));
        return;
      }

      if (["estado", "stats", "resumen"].includes(sub) && !argv[1]) {
        const st = api.stats();
        const mem = typeof ctx.memory === "function" ? ctx.memory() : null;
        const uptime = typeof ctx.uptimeMs === "function" ? Math.floor(ctx.uptimeMs() / 1000) : null;
        const lines = [
          "*⌜ Estado de Subbots ⌟*",
          "",
          "*Total:* " + st.total + " / " + st.limits.max,
          "*Habilitados:* " + st.enabled,
          "🟢 Conectados: " + st.open,
          "🟡 Conectando: " + st.connecting,
          "🔑 Esperando código: " + st.pairing,
          "🟠 Reconectando: " + st.reconnecting,
          "⚪ Detenidos: " + st.disabled,
          "🔴 Sesión cerrada: " + st.logged_out,
          "🔴 Sin sesión (revincular): " + (st.needs_pairing || 0),
          "🔴 Reemplazados: " + st.replaced,
          "❌ Con error: " + st.error,
          "",
          "*Reintentos máx. por subbot:* " + st.limits.maxReconnectAttempts,
          "*Limpieza por desconexión larga:* " + (st.limits.longDisconnectMs > 0 ? "a los " + fmtDuration(st.limits.longDisconnectMs) : "desactivada")
        ];
        if (mem) lines.push("*RAM del host:* " + (mem.memoryUsedSize / 1048576).toFixed(1) + " MB");
        if (uptime != null) lines.push("*Uptime del host:* " + Math.floor(uptime / 60) + " min");
        await m.reply(lines.join("\n"));
        return;
      }

      if (["agregar", "add", "añadir", "anadir", "nuevo", "nueva"].includes(sub)) {
        const number = String(argv[1] || "").replace(/\D/g, "");
        const label = argv.slice(2).join(" ").trim();
        if (!number) {
          await m.reply("Uso: `" + prefix + "subbot agregar <número> [nombre]`\nEjemplo: `" + prefix + "subbot agregar 5491112345678 Ventas`\n\n_Usa el número completo con código de país, solo dígitos._");
          return;
        }
        const res = await api.add(number, label || undefined);
        await react(ctx, res.pairingCode ? "✅" : "⏳");
        const body = pairingReply(res);
        if (res.pairingCode) {
          try {
            await m.buttons({
              title: "Subbot · " + clean(res.record.label),
              footer: ctx.config?.bot?.name || "Jane Doe Assistant",
              body,
              buttons: [
                { type: "quick_reply", display_text: "🔄 Ver estado", id: prefix + "subbot ver " + res.record.id },
                { type: "quick_reply", display_text: "📋 Panel", id: prefix + "subbots" }
              ]
            });
            return;
          } catch {}
        }
        await m.reply(body);
        return;
      }

      if (["codigo", "code", "código", "paircode"].includes(sub)) {
        const ref = argv[1];
        if (!ref) {
          await m.reply("Uso: `" + prefix + "subbot codigo <id>`");
          return;
        }
        const res = await api.requestCode(ref);
        await react(ctx, res.pairingCode ? "🔑" : "✅");
        if (!res.pairingCode) {
          if (res.status === "open") await m.reply("*" + clean(res.record.label) + "* ya está conectado.");
          else await m.reply("*" + clean(res.record.label) + "* · " + statusLabel(res.status) + (res.record.lastError ? "\n⚠️ " + clean(res.record.lastError) : "") + "\n\nSi el problema continúa, usa `" + prefix + "subbot reparar " + res.record.id + "`.");
          return;
        }
        await m.reply(
          "*🔑 Nuevo código para " + clean(res.record.label) + "*\n" +
          "Número: +" + res.record.number + "\n\n" +
          "*" + res.pairingCode + "*\n\n" +
          "WhatsApp → Dispositivos vinculados → Vincular con número de teléfono.\n" +
          "_Si vence, pedí otro con `" + prefix + "subbot codigo " + res.record.id + "`._"
        );
        return;
      }

      if (["reparar", "pair", "vincular", "relink", "relinkar", "reparar-sesion"].includes(sub)) {
        const ref = argv[1];
        if (!ref) {
          await m.reply("Uso: `" + prefix + "subbot reparar <id>`\nBorra la sesión actual de ese subbot y genera un código nuevo.");
          return;
        }
        await react(ctx, "🔑");
        const res = await api.repair(ref);
        await m.reply(pairingReply(res));
        return;
      }

      if (["reconectar", "reconnect", "reiniciar"].includes(sub)) {
        const ref = argv[1] || "todos";
        if (["todos", "todo", "all", "*"].includes(String(ref).toLowerCase())) {
          const res = await api.reconnectAll({ notifyPairing: false });
          await react(ctx, "🔄");
          await m.reply(res.count
            ? "🔄 Reconectando *" + res.count + "* subbot(s)…\nUsa `" + prefix + "subbots` para ver el estado."
            : "No hay subbots habilitados para reconectar.");
          return;
        }
        const res = await api.reconnect(ref, { notifyPairing: false });
        await react(ctx, "🔄");
        if (res.pairingCode) await m.reply(pairingReply(res));
        else if (res.status === "open") await m.reply("🟢 *" + clean(res.record.label) + "* reconectado y en línea.");
        else await m.reply("🔄 *" + clean(res.record.label) + "* · " + statusLabel(res.status) + (res.record.lastError ? "\n⚠️ " + clean(res.record.lastError) : ""));
        return;
      }

      if (["iniciar", "start", "activar", "encender"].includes(sub)) {
        const ref = argv[1];
        if (!ref) {
          await m.reply("Uso: `" + prefix + "subbot iniciar <id>`");
          return;
        }
        const res = await api.reconnect(ref, { notifyPairing: false });
        await react(ctx, "▶️");
        if (res.pairingCode) await m.reply(pairingReply(res));
        else if (res.status === "open") await m.reply("🟢 *" + clean(res.record.label) + "* está en línea.");
        else await m.reply("▶️ *" + clean(res.record.label) + "* · " + statusLabel(res.status) + (res.record.lastError ? "\n⚠️ " + clean(res.record.lastError) : ""));
        return;
      }

      if (["detener", "stop", "desactivar", "apagar"].includes(sub)) {
        const ref = argv[1];
        if (!ref) {
          await m.reply("Uso: `" + prefix + "subbot detener <id>`");
          return;
        }
        const rec = await api.stop(ref);
        await react(ctx, "⏹️");
        await m.reply("⏹️ *" + clean(rec.label) + "* detenido y desactivado.\nPara retomarlo: `" + prefix + "subbot iniciar " + rec.id + "`");
        return;
      }

      if (["renombrar", "rename", "nombre"].includes(sub)) {
        const ref = argv[1];
        const label = argv.slice(2).join(" ").trim();
        if (!ref || !label) {
          await m.reply("Uso: `" + prefix + "subbot renombrar <id> <nuevo nombre>`");
          return;
        }
        const res = api.rename(ref, label);
        await react(ctx, "✅");
        await m.reply("✅ Renombrado: *" + clean(res.old) + "* → *" + clean(res.record.label) + "*");
        return;
      }

      if (["eliminar", "remove", "borrar", "delete"].includes(sub)) {
        const ref = argv[1];
        if (!ref) {
          await m.reply("Uso: `" + prefix + "subbot eliminar <id> confirmar`");
          return;
        }
        const rec = api.get(ref);
        if (!rec) {
          await m.reply("Subbot no encontrado. Usa `" + prefix + "subbots` para ver la lista.");
          return;
        }
        const confirm = String(argv[2] || "").toLowerCase();
        if (!["confirmar", "confirm", "si", "sí", "yes", "ok"].includes(confirm)) {
          const body = [
            "⚠️ *¿Eliminar el subbot " + clean(rec.label) + "?*",
            "",
            "Número: +" + rec.number,
            "Se cerrará su sesión (se desvincula el dispositivo en WhatsApp si está conectado) y se borrarán su carpeta y credenciales del servidor.",
            "",
            "Para confirmar: `" + prefix + "subbot eliminar " + rec.id + " confirmar`"
          ].join("\n");
          try {
            await m.buttons({
              title: "Eliminar subbot",
              footer: ctx.config?.bot?.name || "Jane Doe Assistant",
              body,
              buttons: [
                { type: "quick_reply", display_text: "🗑️ Confirmar eliminar", id: prefix + "subbot eliminar " + rec.id + " confirmar" },
                { type: "quick_reply", display_text: "Cancelar", id: prefix + "subbot ver " + rec.id }
              ]
            });
          } catch {
            await m.reply(body);
          }
          return;
        }
        const snap = await api.remove(ref);
        await react(ctx, "🗑️");
        await m.reply("🗑️ Subbot eliminado: *" + clean(snap.label) + "* (+" + snap.number + ").\nSu sesión y archivos fueron borrados.");
        return;
      }

      if (["ver", "info", "estado", "status"].includes(sub)) {
        const ref = argv[1];
        if (!ref) {
          await sendPanel(ctx, api.list(), api.stats());
          return;
        }
        const rec = api.get(ref);
        if (!rec) {
          await m.reply("Subbot no encontrado. Usa `" + prefix + "subbots` para ver la lista.");
          return;
        }
        await showSub(ctx, api, rec, prefix);
        return;
      }

      await m.reply("Subcomando no reconocido.\n\n" + usage(prefix));
    } catch (e) {
      console.log("SUBBOTS-ERROR:" + cmd + " " + (e?.message || e));
      await react(ctx, "❌").catch(() => {});
      await m.reply("⚠️ " + clean(e?.message || e)).catch(() => {});
    }
  }
};
