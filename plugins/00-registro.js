import { loadRegistro, recordPrivateChat, saveUser } from "../lib/registro.js";
import { renderRegisterCard } from "../lib/registro-card.js";

const pending = new Map(); // key -> { step: "name"|"age", name?, at }
const PENDING_TTL_MS = 5 * 60 * 1000;
const NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M}\s.'-]{1,39}$/u;

function userPart(jid) {
  return String(jid || "").split(":")[0].split("@")[0];
}
function senderKey(m) {
  return userPart(m?.senderPn || m?.sender || m?.key?.participantAlt || m?.key?.participant || m?.key?.remoteJid);
}
function cleanName(raw) {
  return String(raw || "").replace(/\s+/g, " ").trim();
}
function validName(name) {
  const n = cleanName(name);
  if (n.length < 2 || n.length > 40) return false;
  if (!NAME_RE.test(n)) return false;
  if (/^[\d\s.'-]+$/.test(n)) return false;
  return true;
}
function parseAge(raw) {
  const s = String(raw || "").trim();
  if (!/^\d{1,3}$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 5 || n > 120) return null;
  return n;
}
function fmtDate(ms) {
  try {
    return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  } catch {
    return "—";
  }
}
function profileText(user) {
  if (!user) return "Todavía no estás registrado.\nUsá *#registro* para crear tu perfil.";
  return [
    "*⌜ Perfil de usuario ⌟*",
    "",
    "👤 *Nombre:* " + user.name,
    "🎂 *Edad:* " + user.age + " años",
    "📅 *Registrado:* " + fmtDate(user.registeredAt),
    "",
    "_Para actualizar tus datos:_ `#registro Nombre Edad`",
    "_Próximamente: ciudad y aviso diario del clima por privado._"
  ].join("\n");
}
function usageText(prefix) {
  return [
    "*📝 Registro*",
    "",
    "• `" + prefix + "registro Nombre Edad` — registrarte directo (ej: `" + prefix + "registro Juan Pérez 25`)",
    "• `" + prefix + "registro` — registro guiado paso a paso (en privado)",
    "• `" + prefix + "perfil` — ver tus datos",
    "",
    "Solo pedimos *nombre* y *edad* por ahora; la ciudad se agregará después."
  ].join("\n");
}
function parseDirect(input) {
  const text = String(input || "").trim();
  if (!text) return null;
  const m = text.match(/^(.*?)[\s,]+(\d{1,3})\s*(?:años?|anos?)?$/i);
  if (!m) return null;
  return { name: cleanName(m[1]), age: Number(m[2]) };
}
function dmChatFor(ctx, key) {
  const state = loadRegistro(ctx.config?.baseDir || ".");
  return state.dm?.[key]?.chat || (!ctx.isGroup ? ctx.m.chat : null);
}
function registerUser(ctx, key, name, age) {
  const baseDir = ctx.config?.baseDir || ".";
  const jid = ctx.m.senderPn || ctx.m.sender || key + "@s.whatsapp.net";
  const dmChat = dmChatFor(ctx, key);
  const user = saveUser(baseDir, key, {
    jid,
    name,
    age,
    ...(dmChat ? { dmChat } : {})
  });
  return user;
}
const AVATAR_TTL_MS = 10 * 60 * 1000;
const AVATAR_FAIL_TTL_MS = 2 * 60 * 1000;
const avatarCache = new Map();
async function resolveAvatar(ctx, card, opts) {
  const getter = ctx?.getProfilePicture || ctx?.client?.getProfilePicture;
  if (typeof getter !== "function") return null;
  const jid = opts?.avatarJid || card?.jid || ctx?.m?.senderPn || ctx?.m?.sender || null;
  if (!jid) return null;
  const key = String(jid);
  const now = Date.now();
  const cached = avatarCache.get(key);
  if (cached) {
    if (cached.bytes && now - cached.at < AVATAR_TTL_MS) return cached.bytes;
    if (!cached.bytes && now - cached.at < AVATAR_FAIL_TTL_MS) return null;
  }
  try {
    const res = await getter(key);
    const raw = res && res.bytes ? res.bytes : null;
    const bytes = raw
      ? (raw instanceof Uint8Array ? raw : (ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : new Uint8Array(raw)))
      : null;
    if (bytes && bytes.length > 64) {
      avatarCache.set(key, { bytes, at: now });
      if (avatarCache.size > 80) {
        const oldest = avatarCache.keys().next().value;
        if (oldest !== undefined) avatarCache.delete(oldest);
      }
      return bytes;
    }
    avatarCache.set(key, { bytes: null, at: now });
    return null;
  } catch (e) {
    console.log("REGISTRO-AVATAR-FETCH-ERROR:" + (e?.message || e));
    avatarCache.set(key, { bytes: null, at: now });
    return null;
  }
}
async function sendRegisterCard(ctx, card, opts = {}) {
  const { m, config, signal } = ctx;
  const baseDir = config?.baseDir || ".";
  const botName = config?.bot?.name || "Jane Doe Assistant";
  const body = String(opts.body || "");
  const buttons = Array.isArray(opts.buttons) ? opts.buttons : [];
  const title = opts.title || "Registro";
  const footer = opts.footer || botName;
  let bytes = null;
  try {
    const avatarBytes = await resolveAvatar(ctx, card, opts);
    bytes = await renderRegisterCard(
      { mode: "profile", botName, ...card, ...(avatarBytes ? { avatarBytes } : {}) },
      baseDir,
      signal
    );
  } catch (e) {
    if (signal?.aborted) throw e;
    console.log("REGISTRO-CANVAS-ERROR:" + (e?.message || e));
  }
  if (bytes && buttons.length) {
    try {
      await m.buttons({
        media: bytes,
        title,
        ...(opts.subtitle ? { subtitle: opts.subtitle } : {}),
        footer,
        body,
        buttons
      });
      return;
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log("REGISTRO-BUTTONS-ERROR:" + (e?.message || e));
    }
  }
  if (bytes) {
    try {
      await m.reply({
        type: "image",
        media: bytes,
        mimetype: "image/jpeg",
        caption: body
      });
      return;
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log("REGISTRO-IMAGE-ERROR:" + (e?.message || e));
    }
  }
  if (buttons.length) {
    try {
      await m.buttons({
        title,
        ...(opts.subtitle ? { subtitle: opts.subtitle } : {}),
        footer,
        body,
        buttons
      });
      return;
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log("REGISTRO-BUTTONS-TEXT-ERROR:" + (e?.message || e));
    }
  }
  await m.reply(body || opts.fallbackText || "Registro");
}
function cardData(user) {
  return {
    mode: "profile",
    jid: user?.jid || "",
    name: user?.name || "",
    age: user?.age || "",
    registeredAt: user?.registeredAt || 0
  };
}
const BTN_PERFIL = { type: "quick_reply", display_text: "👤 Mi perfil", id: "#perfil" };
const BTN_MENU = { type: "quick_reply", display_text: "🏠 Menú", id: "#menu" };
const BTN_CANCELAR = { type: "quick_reply", display_text: "❌ Cancelar", id: "#registro cancelar" };

export default {
  name: "registro",
  commands: ["registro", "perfil"],
  aliases: ["registrar", "register", "reg", "misdatos"],
  category: "general",
  description: "Registro básico de usuarios: nombre y edad con perfil personal",
  usage: "registro | registro <nombre> <edad> | perfil",
  cooldownMs: 0,
  timeoutMs: 20000,
  async before(ctx) {
    try {
      const { m, isGroup, config } = ctx;
      if (!m || !m.sender) return false;
      const key = senderKey(m);
      if (!key) return false;
      const baseDir = config?.baseDir || ".";
      // Guardar el chat privado cuando el usuario escribe primero al bot en privado.
      if (!isGroup && m.chat) {
        recordPrivateChat(baseDir, {
          key,
          jid: m.senderPn || m.sender,
          chat: m.chat,
          pushName: m.pushName
        });
      }
      if (isGroup) return false;
      const session = pending.get(key);
      if (!session) return false;
      if (Date.now() - session.at > PENDING_TTL_MS) {
        pending.delete(key);
        return false;
      }
      const text = String(m.text || "").trim();
      if (!text) return false;
      const prefixes = [...(config?.prefix || ["#"]), "$"];
      if (prefixes.some((p) => p && text.startsWith(p))) {
        pending.delete(key);
        return false;
      }
      if (/^(cancelar|salir|cancel)$/i.test(text)) {
        pending.delete(key);
        await m.reply("❌ Registro cancelado.");
        return true;
      }
      if (session.step === "name") {
        const name = cleanName(text);
        if (!validName(name)) {
          await m.reply("❌ Nombre inválido. Escribí solo tu nombre (2 a 40 letras).\nEjemplo: *Juan Pérez*\n_(o escribí *cancelar* para salir)_");
          return true;
        }
        session.name = name;
        session.step = "age";
        session.at = Date.now();
        pending.set(key, session);
        await sendRegisterCard({ ...ctx, m, config, signal: ctx.signal }, {
          mode: "age",
          name,
          age: ""
        }, {
          title: "Registro de usuario",
          subtitle: "Paso 2 de 2 · Edad",
          body: "¡Gracias, *" + name + "*! 👋\nAhora escribí tu *edad* (número entre 5 y 120):\n_Escribí *cancelar* para salir._",
          buttons: [
            { type: "quick_reply", display_text: "↩️ Cambiar nombre", id: "#registro" },
            BTN_CANCELAR
          ]
        });
        return true;
      }
      if (session.step === "age") {
        const age = parseAge(text);
        if (age === null) {
          await m.reply("❌ Edad inválida. Escribí solo un número entre 5 y 120.\nEjemplo: *25*\n_(o escribí *cancelar* para salir)_");
          return true;
        }
        pending.delete(key);
        const user = registerUser(ctx, key, session.name, age);
        await sendRegisterCard({ ...ctx, m, config, signal: ctx.signal }, {
          mode: "done",
          ...cardData(user)
        }, {
          title: "Registro completado",
          subtitle: "Perfil guardado",
          body: "✅ *¡Registro completado!*\n\n" + profileText(user),
          buttons: [BTN_PERFIL, BTN_MENU]
        });
        return true;
      }
    } catch (e) {
      console.log("REGISTRO-BEFORE-ERROR:" + (e?.message || e));
    }
    return false;
  },
  async run(ctx) {
    const { m, argv, command, isGroup, usedPrefix, config } = ctx;
    const prefix = usedPrefix || "#";
    const cmd = String(command || m.command || "").toLowerCase();
    const baseDir = config?.baseDir || ".";
    const key = senderKey(m);
    const input = String(ctx.args ?? (Array.isArray(argv) ? argv.join(" ") : "")).trim();
    try {
      if (!key) {
        await m.reply("No pude identificar tu usuario. Intentá de nuevo.");
        return;
      }
      if (cmd === "perfil" || cmd === "misdatos") {
        const state = loadRegistro(baseDir);
        const existing = state.users?.[key];
        if (!existing) {
          await sendRegisterCard(ctx, { mode: "name", name: "", age: "" }, {
            title: "Registro de usuario",
            subtitle: "Sin registro",
            body: "Todavía no estás registrado.\nUsá *#registro* para crear tu perfil.",
            buttons: [
              { type: "quick_reply", display_text: "📝 Registrarme", id: "#registro" },
              BTN_MENU
            ]
          });
          return;
        }
        await sendRegisterCard(ctx, cardData(existing), {
          title: "Mi perfil",
          subtitle: "Perfil de usuario",
          body: profileText(existing),
          buttons: [BTN_MENU]
        });
        return;
      }
      // Comando #registro
      const low = input.toLowerCase();
      if (!input || ["ver", "perfil", "estado"].includes(low)) {
        const state = loadRegistro(baseDir);
        const existing = state.users?.[key];
        if (existing) {
          await sendRegisterCard(ctx, cardData(existing), {
            title: "Mi perfil",
            subtitle: "Perfil de usuario",
            body: profileText(existing),
            buttons: [BTN_MENU]
          });
          return;
        }
        if (!isGroup) {
          pending.set(key, { step: "name", at: Date.now() });
          await sendRegisterCard(ctx, { mode: "name", name: "", age: "" }, {
            title: "Registro de usuario",
            subtitle: "Paso 1 de 2 · Nombre",
            body:
              "📝 *Registro de usuario*\n\n" +
              "Te voy a pedir tu *nombre* y *edad* (solo eso por ahora).\n" +
              "_Escribí *cancelar* para salir._\n\n" +
              "¿Cuál es tu *nombre*?",
            buttons: [BTN_CANCELAR, BTN_MENU]
          });
          return;
        }
        await m.reply(usageText(prefix));
        return;
      }
      if (low === "cancelar" || low === "salir") {
        pending.delete(key);
        await m.reply("❌ Registro cancelado.");
        return;
      }
      const parsed = parseDirect(input);
      if (!parsed) {
        await m.reply("Uso: `" + prefix + "registro Nombre Edad`\nEjemplo: `" + prefix + "registro Juan Pérez 25`");
        return;
      }
      if (!validName(parsed.name)) {
        await m.reply("❌ Nombre inválido. Escribí tu nombre (2 a 40 letras) antes de la edad.\nEjemplo: `" + prefix + "registro Juan Pérez 25`");
        return;
      }
      const age = parseAge(String(parsed.age));
      if (age === null) {
        await m.reply("❌ Edad inválida. Debe ser un número entre 5 y 120.\nEjemplo: `" + prefix + "registro Juan Pérez 25`");
        return;
      }
      pending.delete(key);
      const user = registerUser(ctx, key, parsed.name, age);
      await sendRegisterCard(ctx, {
        mode: "done",
        ...cardData(user)
      }, {
        title: "Registro guardado",
        subtitle: "Perfil actualizado",
        body: "✅ *¡Registro guardado!*\n\n" + profileText(user),
        buttons: [BTN_PERFIL, BTN_MENU]
      });
    } catch (e) {
      console.log("REGISTRO-ERROR:" + cmd + " " + (e?.message || e));
      await m.reply("⚠️ Error en el registro: " + e.message);
    }
  }
};
