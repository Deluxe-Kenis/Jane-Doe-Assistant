import { loadFeatures, setPluginDisabled, scopeDisabledList } from "../lib/features.js";

const MEDIA = "media/features.jpg";
const CATEGORY_ORDER = ["general", "info", "group", "download", "tools", "ai", "logos", "anime", "fun", "maker"];
const CATEGORY_LABELS = {
  general: "General",
  info: "Información",
  group: "Grupo",
  download: "Descargas",
  tools: "Herramientas",
  ai: "IA",
  logos: "Logos",
  anime: "Anime",
  fun: "Juegos",
  maker: "Stickers"
};
const CATEGORY_ALIASES = {
  general: "general", info: "info", informacion: "info", información: "info",
  grupo: "group", group: "group", groups: "group",
  descarga: "download", descargas: "download", download: "download",
  herramienta: "tools", herramientas: "tools", tools: "tools",
  ia: "ai", ai: "ai",
  logo: "logos", logos: "logos",
  anime: "anime",
  juego: "fun", juegos: "fun", fun: "fun",
  sticker: "maker", stickers: "maker", maker: "maker"
};
const PLUGIN_LABELS = {
  ai: "IA",
  allmenu: "Todo el menú",
  anime: "Anime",
  antilink: "Antilink",
  autofeatures: "Automatizaciones",
  downloader: "Fondos Wallhaven",
  games: "Juegos",
  goalcmd: "Meta de comandos",
  "group-admin": "Admin de miembros",
  "group-extra": "Menciones y reglas",
  "group-info": "Info del grupo",
  images: "Memes y fotos",
  logos: "Logos",
  menu: "Menú",
  owner: "Contacto del dueño",
  ping: "Ping",
  pinterest: "Pinterest",
  search: "Búsquedas",
  sticker: "Stickers",
  tiktok: "TikTok",
  tools: "Herramientas",
  "tools-simple": "Herramientas 1500",
  "tools-simple-help": "Ayuda 1500",
  upload: "Subir archivos",
  warns: "Advertencias",
  welcome: "Bienvenida/despedida",
  youtube: "YouTube"
};
const SCOPE_GLOBAL_TOKENS = new Set(["global", "glob", "todo", "todos", "bot"]);
const SCOPE_GROUP_TOKENS = new Set(["grupo", "group", "chat", "aqui", "aquí"]);

function userPart(jid) {
  return String(jid || "").split(":")[0].split("@")[0];
}
function isAdminPart(p) {
  return Boolean(p && (p.isAdmin || p.isSuperAdmin || p.admin === "admin" || p.admin === "superadmin"));
}
function partIds(p) {
  return [p?.jid, p?.id, p?.lid, p?.phoneNumber, p?.phoneJid, p?.lidJid, p?.pn].filter(Boolean).map(userPart);
}
function pluginLabel(p) {
  if (typeof p === "string") return PLUGIN_LABELS[p] || p;
  return PLUGIN_LABELS[p?.name] || String(p?.name || "");
}
function truncate(s, max) {
  const str = String(s || "");
  return str.length > max ? str.slice(0, max - 1) + "…" : str;
}
function isToggleable(p) {
  if (!p || !p.name || p.name === "features") return false;
  if (p.owner || p.category === "owner") return false;
  if (p.hidden && !(Array.isArray(p.commands) && p.commands.length)) return false;
  return (Array.isArray(p.commands) && p.commands.length > 0) || typeof p.before === "function" || typeof p.onGroupEvent === "function";
}
function allPlugins(ctx) {
  return Array.isArray(ctx.registry?.plugins) ? ctx.registry.plugins : [];
}
function eligiblePlugins(ctx) {
  return allPlugins(ctx).filter(isToggleable);
}
function resolveCategory(raw) {
  const key = String(raw || "").toLowerCase();
  return CATEGORY_ALIASES[key] || (CATEGORY_ORDER.includes(key) ? key : null);
}
function categoriesWithPlugins(ctx) {
  const set = new Set(eligiblePlugins(ctx).map((p) => p.category || "general").filter((c) => CATEGORY_ORDER.includes(c)));
  return CATEGORY_ORDER.filter((c) => set.has(c));
}
function resolvePlugin(ctx, token) {
  const key = String(token || "").toLowerCase();
  if (!key) return null;
  const list = allPlugins(ctx);
  const byName = list.find((p) => String(p.name || "").toLowerCase() === key);
  if (byName) return byName;
  const byCmd = list.find((p) => [...(p.commands || []), ...(p.aliases || [])].some((c) => String(c).toLowerCase() === key));
  return byCmd || null;
}
function isOffInState(state, ctx, scope, name) {
  const globalOff = Array.isArray(state?.global?.disabled) && state.global.disabled.includes(name);
  if (scope === "global") return globalOff;
  const groupOff = Array.isArray(state?.groups?.[ctx.m.chat]?.disabled) && state.groups[ctx.m.chat].disabled.includes(name);
  return globalOff || groupOff;
}
function offText(disabled) {
  return disabled ? "Desactivada" : "Activa";
}
async function checkAdmin(ctx) {
  try {
    const info = await ctx.getAdminInfo();
    if (info) return info;
  } catch {}
  try {
    const meta = await ctx.getGroupMetadata();
    const ids = new Set([ctx.m?.sender, ctx.m?.senderLid, ctx.m?.senderPn, ctx.m?.key?.participant, ctx.m?.key?.participantAlt, ctx.m?.participant].filter(Boolean).map(userPart));
    const p = (meta?.participants || []).find((x) => partIds(x).some((v) => ids.has(v)));
    if (isAdminPart(p)) return { isAdmin: true, meta };
  } catch {}
  return { isAdmin: false };
}
async function ensurePermission(ctx, scope) {
  if (scope === "global") {
    if (!ctx.isOwner) {
      await ctx.m.reply("🔐 Solo el dueño puede cambiar funciones globales.");
      return false;
    }
    if (ctx.instance && ctx.instance.isMain === false) {
      await ctx.m.reply("Los cambios globales solo pueden hacerse desde el bot principal.");
      return false;
    }
    return true;
  }
  if (!ctx.isGroup) {
    await ctx.m.reply("El alcance *grupo* solo se puede usar dentro de un grupo.\nEn privado podés usar `#enable global` o `#disable global`.");
    return false;
  }
  const info = await checkAdmin(ctx);
  if (!info.isAdmin && !ctx.isOwner) {
    await ctx.m.reply("Solo los administradores del grupo o el dueño pueden activar o desactivar funciones.");
    return false;
  }
  return true;
}
function parseArgs(argv, isGroup) {
  let scope = isGroup ? "group" : "global";
  let scopeSet = false;
  const rest = [];
  for (const raw of argv || []) {
    const tok = String(raw || "").toLowerCase();
    if (!scopeSet && SCOPE_GLOBAL_TOKENS.has(tok)) {
      scope = "global";
      scopeSet = true;
      continue;
    }
    if (!scopeSet && SCOPE_GROUP_TOKENS.has(tok)) {
      scope = "group";
      scopeSet = true;
      continue;
    }
    rest.push(tok);
  }
  return { scope, rest };
}
function scopeLabel(scope) {
  return scope === "global" ? "🌐 Global (todo el bot)" : "👥 Este grupo";
}
function disabledNamesText(ctx, state, list) {
  if (!list.length) return "ninguna";
  return list.map((name) => pluginLabel(resolvePlugin(ctx, name) || name)).join(", ");
}
function mainBody(ctx, action, scope, state) {
  const actionTitle = action === "enable" ? "Activar funciones" : "Desactivar funciones";
  const lines = [
    "*⌜ " + actionTitle + " ⌟*",
    "",
    "*Alcance:* " + scopeLabel(scope)
  ];
  if (ctx.isGroup && scope === "group") {
    lines.push("*Desactivadas en este grupo:* " + disabledNamesText(ctx, state, scopeDisabledList(state, "group", ctx.m.chat)));
  }
  lines.push("*Desactivadas globalmente:* " + disabledNamesText(ctx, state, scopeDisabledList(state, "global")));
  lines.push("");
  lines.push(action === "enable"
    ? "Elegí una categoría de la lista para activar una función."
    : "Elegí una categoría de la lista para desactivar una función.");
  lines.push("_Los cambios de grupo solo afectan a este grupo; los globales afectan a todo el bot._");
  return lines.join("\n");
}
function scopeButtons(ctx, action, scope, prefix) {
  const buttons = [];
  if (scope === "group" && ctx.isOwner && (ctx.instance?.isMain !== false)) {
    buttons.push({ type: "quick_reply", display_text: "🌐 Global", id: prefix + action + " global" });
  }
  if (scope === "global" && ctx.isGroup) {
    buttons.push({ type: "quick_reply", display_text: "👥 Este grupo", id: prefix + action + " grupo" });
  }
  buttons.push({ type: "quick_reply", display_text: "📋 Estado", id: prefix + "features" });
  buttons.push({ type: "quick_reply", display_text: "🏠 Menú", id: prefix + "menu" });
  return buttons;
}
async function sendCard(ctx, prefix, opts) {
  const { m, config } = ctx;
  try {
    await m.buttons({
      media: MEDIA,
      title: opts.title,
      ...(opts.subtitle ? { subtitle: opts.subtitle } : {}),
      footer: config?.bot?.name || "Jane Doe Assistant",
      body: opts.body,
      buttons: opts.buttons
    });
  } catch (e) {
    if (ctx.signal?.aborted) throw e;
    console.log("FEATURES-BUTTONS-ERROR:" + (e?.message || e));
    await m.reply(opts.body);
  }
}
async function openMainCard(ctx, action, scope, baseDir, prefix) {
  const state = loadFeatures(baseDir);
  const cats = categoriesWithPlugins(ctx);
  const stateNow = loadFeatures(baseDir);
  const rows = cats.map((cat) => {
    const count = eligiblePlugins(ctx).filter((p) => (p.category || "general") === cat).length;
    return {
      id: prefix + action + " cat " + cat + " " + scope,
      title: "📂 Menú " + (CATEGORY_LABELS[cat] || cat),
      description: count + " función" + (count === 1 ? "" : "es")
    };
  });
  const body = mainBody(ctx, action, scope, stateNow);
  const buttons = [];
  if (rows.length) {
    buttons.push({
      type: "single_select",
      title: "Elegir categoría",
      sections: [{ title: "Categorías", rows }]
    });
  }
  buttons.push(...scopeButtons(ctx, action, scope, prefix));
  await sendCard(ctx, prefix, {
    title: (action === "enable" ? "Activar" : "Desactivar") + " funciones",
    subtitle: scope === "global" ? "Alcance global" : "Alcance de este grupo",
    body,
    buttons
  });
}
async function openCategoryCard(ctx, action, scope, category, baseDir, prefix) {
  const state = loadFeatures(baseDir);
  const plugins = eligiblePlugins(ctx)
    .filter((p) => (p.category || "general") === category)
    .sort((a, b) => {
      const ao = isOffInState(state, ctx, scope, a.name) ? 0 : 1;
      const bo = isOffInState(state, ctx, scope, b.name) ? 0 : 1;
      const oa = action === "enable" ? ao : 1 - ao;
      const ob = action === "enable" ? bo : 1 - bo;
      if (oa !== ob) return oa - ob;
      return pluginLabel(a).localeCompare(pluginLabel(b));
    });
  const catLabel = CATEGORY_LABELS[category] || category;
  if (!plugins.length) {
    await ctx.m.reply("No hay funciones disponibles en la categoría *" + catLabel + "*.");
    return;
  }
  const rows = plugins.map((p) => {
    const off = isOffInState(state, ctx, scope, p.name);
    const globalOff = Array.isArray(state?.global?.disabled) && state.global.disabled.includes(p.name);
    let st;
    if (scope === "global") st = off ? "🌐 Desactivada globalmente" : "🌐 Activa globalmente";
    else if (globalOff) st = "🌐 Desactivada globalmente";
    else st = off ? "🚫 Desactivada en este grupo" : "✅ Activa en este grupo";
    const cmds = (p.commands || []).slice(0, 2).map((c) => "#" + c).join(" ");
    return {
      id: prefix + action + " " + p.name + " " + scope,
      title: (off ? "❌ " : "✅ ") + truncate(pluginLabel(p), 30),
      description: truncate(st + (cmds ? " · " + cmds : ""), 72)
    };
  });
  const body = [
    "*⌜ " + (action === "enable" ? "Activar" : "Desactivar") + " · " + catLabel + " ⌟*",
    "",
    "*Alcance:* " + scopeLabel(scope),
    "*Funciones:* " + plugins.length,
    "",
    action === "enable"
      ? "Elegí de la lista la función que querés activar."
      : "Elegí de la lista la función que querés desactivar.",
    "_Las que ya tienen ❌ aparecen primero cuando estás activando._"
  ].join("\n");
  const buttons = [
    { type: "single_select", title: "Elegir función", sections: [{ title: catLabel, rows }] },
    { type: "quick_reply", display_text: "↩️ Volver", id: prefix + action + " " + scope },
    { type: "quick_reply", display_text: "📋 Estado", id: prefix + "features" }
  ];
  if (scope === "group" && ctx.isOwner && ctx.instance?.isMain !== false) {
    buttons.push({ type: "quick_reply", display_text: "🌐 Global", id: prefix + action + " cat " + category + " global" });
  } else if (scope === "global" && ctx.isGroup) {
    buttons.push({ type: "quick_reply", display_text: "👥 Este grupo", id: prefix + action + " cat " + category + " grupo" });
  }
  await sendCard(ctx, prefix, {
    title: "Funciones · " + catLabel,
    subtitle: scope === "global" ? "Alcance global" : "Alcance de este grupo",
    body,
    buttons
  });
}
async function toggleAndConfirm(ctx, action, scope, plugin, baseDir, prefix) {
  const label = pluginLabel(plugin);
  let res;
  try {
    res = setPluginDisabled(baseDir, scope, ctx.m.chat, plugin.name, action === "disable");
  } catch (e) {
    await ctx.m.reply("No se pudo guardar la configuración: " + e.message);
    return;
  }
  if (res.protected) {
    await ctx.m.reply("La función *" + label + "* está protegida y no se puede desactivar.");
    return;
  }
  const where = scope === "global" ? "globalmente" : "en este grupo";
  if (!res.changed) {
    await ctx.m.reply("ℹ️ La función *" + label + "* ya está " + (action === "disable" ? "desactivada" : "activa") + " " + where + ".");
    return;
  }
  const title = action === "disable" ? "Función desactivada" : "Función activada";
  const body = [
    (action === "disable" ? "🚫" : "✅") + " *" + label + "* ahora está *" + (action === "disable" ? "desactivada" : "activa") + "* " + where + ".",
    "",
    "*Comandos:* " + ((plugin.commands || []).slice(0, 5).map((c) => "`#" + c + "`").join(", ") || "—"),
    "_Podés revertirlo desde #enable / #disable o ver el estado con #features._"
  ].join("\n");
  const buttons = [
    { type: "quick_reply", display_text: "⚙️ Seguir configurando", id: prefix + action + " " + scope },
    { type: "quick_reply", display_text: "📋 Estado", id: prefix + "features" },
    { type: "quick_reply", display_text: "🏠 Menú", id: prefix + "menu" }
  ];
  await sendCard(ctx, prefix, {
    title,
    subtitle: scope === "global" ? "Alcance global" : "Alcance de este grupo",
    body,
    buttons
  });
}
async function openStatus(ctx, baseDir, prefix) {
  const scope = ctx.isGroup ? "group" : "global";
  if (!(await ensurePermission(ctx, scope))) return;
  const state = loadFeatures(baseDir);
  const globalList = scopeDisabledList(state, "global");
  const groupList = ctx.isGroup ? scopeDisabledList(state, "group", ctx.m.chat) : [];
  const lines = [
    "*⌜ Estado de funciones ⌟*",
    "",
    ctx.isGroup ? "*Desactivadas en este grupo:* " + disabledNamesText(ctx, state, groupList) : "",
    "*Desactivadas globalmente:* " + disabledNamesText(ctx, state, globalList),
    "",
    "*Total de funciones configurables:* " + eligiblePlugins(ctx).length
  ].filter((x, i) => x !== "" || i === 1);
  const buttons = [
    { type: "quick_reply", display_text: "⚙️ Activar", id: prefix + "enable " + (ctx.isGroup && !ctx.isOwner ? "grupo" : scope) },
    { type: "quick_reply", display_text: "🚫 Desactivar", id: prefix + "disable " + (ctx.isGroup && !ctx.isOwner ? "grupo" : scope) }
  ];
  if (ctx.isGroup && ctx.isOwner && ctx.instance?.isMain !== false) {
    buttons.push({ type: "quick_reply", display_text: "🌐 Global", id: prefix + "enable global" });
  }
  buttons.push({ type: "quick_reply", display_text: "🏠 Menú", id: prefix + "menu" });
  await sendCard(ctx, prefix, {
    title: "Estado de funciones",
    subtitle: ctx.isGroup ? "Grupo y global" : "Global",
    body: lines.join("\n"),
    buttons
  });
}

export default {
  name: "features",
  commands: ["enable", "disable", "features"],
  aliases: ["activar", "desactivar", "funciones", "habilitar", "deshabilitar", "toggles"],
  category: "group",
  description: "Activa o desactiva funciones del bot por grupo o globalmente mediante listas (admin/dueño)",
  usage: "enable | disable | enable global | disable grupo | enable <función> | disable <función> global | features",
  cooldownMs: 400,
  timeoutMs: 30000,
  async run(ctx) {
    const { m, argv, command, config } = ctx;
    const prefix = ctx.usedPrefix || "#";
    const cmd = String(command || m.command || "").toLowerCase();
    const baseDir = config?.baseDir || ".";
    try {
      if (["features", "funciones", "toggles"].includes(cmd)) {
        await openStatus(ctx, baseDir, prefix);
        return;
      }
      let action = null;
      if (["enable", "activar", "habilitar"].includes(cmd)) action = "enable";
      else if (["disable", "desactivar", "deshabilitar"].includes(cmd)) action = "disable";
      if (!action) return;
      const { scope, rest } = parseArgs(argv, ctx.isGroup);
      if (!(await ensurePermission(ctx, scope))) return;
      if (!rest.length) {
        await openMainCard(ctx, action, scope, baseDir, prefix);
        return;
      }
      if (["cat", "categoria", "categoría", "categorias", "categorías", "lista", "list"].includes(rest[0])) {
        const catTok = rest[1];
        if (!catTok) {
          await openMainCard(ctx, action, scope, baseDir, prefix);
          return;
        }
        const cat = resolveCategory(catTok);
        if (!cat) {
          await m.reply("Categoría no encontrada: *" + catTok + "*.\nUsá `" + prefix + action + "` para ver las categorías.");
          return;
        }
        await openCategoryCard(ctx, action, scope, cat, baseDir, prefix);
        return;
      }
      const plugin = resolvePlugin(ctx, rest[0]);
      if (!plugin) {
        const cat = resolveCategory(rest[0]);
        if (cat) {
          await openCategoryCard(ctx, action, scope, cat, baseDir, prefix);
          return;
        }
        await m.reply("Función no encontrada: *" + rest[0] + "*.\nUsá `" + prefix + action + "` para elegir de la lista.");
        return;
      }
      if (!isToggleable(plugin)) {
        await m.reply("La función *" + pluginLabel(plugin) + "* está protegida y no se puede activar ni desactivar.");
        return;
      }
      await toggleAndConfirm(ctx, action, scope, plugin, baseDir, prefix);
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      console.log("FEATURES-ERROR:" + cmd + " " + (e?.message || e));
      await m.reply("⚠️ Error en " + cmd + ": " + (e?.message || e));
    }
  }
};
