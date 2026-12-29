const FOLD = String.fromCharCode(8206).repeat(4001);
const LABELS = {
  general: "General",
  info: "Información",
  owner: "Dueño",
  group: "Grupo",
  download: "Descargas",
  maker: "Stickers"
};
const cap = (s) => LABELS[s] || s.charAt(0).toUpperCase() + s.slice(1);
function uptime(ms) {
  const s = Math.floor(ms / 1e3);
  const d = Math.floor(s / 86400);
  const h = Math.floor(s % 86400 / 3600);
  const m = Math.floor(s % 3600 / 60);
  const sec = s % 60;
  return [d && d + "D", h + "H", m + "M", sec + "S"].filter(Boolean).join(" ");
}
async function sendCategory(m, registry, prefix, tag, config) {
  const plugins = registry.byCategory(tag);
  if (!plugins.length) {
    const plugin = registry.find(tag);
    if (plugin) {
      const lines = ["*" + prefix + plugin.commands[0] + "*"];
      if (plugin.description) lines.push(plugin.description);
      if (plugin.usage) lines.push("Uso: " + prefix + plugin.usage);
      if (plugin.commands.length > 1) lines.push("Otros comandos: " + plugin.commands.slice(1).map((c) => prefix + c).join(", "));
      if (plugin.aliases?.length) lines.push("Aliases: " + plugin.aliases.map((c) => prefix + c).join(", "));
      lines.push("Categoría: " + cap(plugin.category));
      return m.reply(lines.join("\n"));
    }
    return m.reply("No se encontró la categoría de menú '" + tag + "'.\nUsa *" + prefix + "menu* sin categoría para ver todas.");
  }
  const rows = plugins.sort((a, b) => a.commands[0].localeCompare(b.commands[0])).flatMap((p) => p.commands.map((c) => "```\u203A " + prefix + c + "```")).join("\n");
  await m.buttons({
    media: "media/menu.jpg",
    title: "Menú " + cap(tag),
    footer: config.bot.name + " \u2014 " + (new Date()).getFullYear(),
    body: "*\u231C Menú " + cap(tag) + " \u231F*\n\n" + rows,
    buttons: [
      { type: "quick_reply", display_text: "Menú principal", id: prefix + "menu" },
      { type: "quick_reply", display_text: "Ping", id: prefix + "ping" },
      { type: "quick_reply", display_text: "Dueño", id: prefix + "owner" }
    ]
  }).catch((e) => { console.log("MENU-CATEGORY-MEDIA-ERROR:" + e.message); return m.buttons({ title: "Menú " + cap(tag), body: "*\u231C Menú " + cap(tag) + " \u231F*\n\n" + rows, buttons: [{ type: "quick_reply", display_text: "Menú principal", id: prefix + "menu" }, { type: "quick_reply", display_text: "Dueño", id: prefix + "owner" }] }); });
}
export default {
  name: "menu",
  commands: ["menu", "help"],
  aliases: ["commands"],
  category: "general",
  light: true,
  description: "Lista de todos los comandos",
  usage: "menu [categoría]",
  async run({ m, registry, argv, usedPrefix, uptimeMs, memory, config }) {
    const prefix = usedPrefix || "#";
    const tag = argv[0]?.toLowerCase();
    if (tag) return sendCategory(m, registry, prefix, tag, config);
    const categories = registry.visibleCategories();
    const visible = categories.reduce((n, c) => n + registry.byCategory(c).length, 0);
    const heapMb = (memory().memoryUsedSize / 1048576).toFixed(1);
    const caption = [
      "Hola " + (m.pushName || "amigo"),
      "Soy " + config.bot.name,
      "",
      "*\u231C Información del sistema \u231F*",
      "",
      "*\u25A7 Tiempo activo :* " + uptime(uptimeMs()),
      "*\u25A7 Motor :* MBJS (MochiBerry)",
      "*\u25A7 Memoria :* " + heapMb + " MB",
      "*\u25A7 Plugins :* " + visible,
      "",
      FOLD,
      "\u231C Lista de menú \u231F",
      "",
      categories.map((c) => "\u2022 Menú " + cap(c)).join("\n"),
      "",
      "*Ejemplo :* " + prefix + "menu " + (categories[0] || "general")
    ].join("\n");
    await m.buttons({
      media: "media/menu.jpg",
      title: config.bot.name,
      subtitle: "v" + config.bot.version + " \xB7 " + visible + " plugins",
      footer: config.bot.name + " \u2014 " + (new Date()).getFullYear(),
      body: caption,
      buttons: [
        {
          type: "single_select",
          title: "Lista de menú",
          sections: [{
            title: "Lista de menú",
            rows: categories.map((c) => ({
              title: "Menú " + cap(c),
              description: "Menú " + cap(c),
              id: prefix + "menu " + c
            }))
          }]
        },
        { type: "quick_reply", display_text: "Ping", id: prefix + "ping" },
        { type: "quick_reply", display_text: "Dueño", id: prefix + "owner" }
      ]
    }).catch((e) => {
      console.log("MENU-MEDIA-ERROR:" + e.message);
      return m.reply(caption);
    });
  }
};
