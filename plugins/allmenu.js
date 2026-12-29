const LABELS = {
  general: "General",
  info: "Información",
  owner: "Dueño",
  group: "Grupo",
  download: "Descargas",
  maker: "Stickers"
};
const cap = (s) => LABELS[s] || s.charAt(0).toUpperCase() + s.slice(1);
export default {
  name: "allmenu",
  commands: ["allmenu"],
  category: "general",
  light: true,
  description: "Todos los comandos en un solo mensaje",
  usage: "allmenu",
  async run({ m, registry, usedPrefix, config }) {
    const prefix = usedPrefix || "#";
    const lines = ["*\u231C Todo el menú \u231F*", ""];
    for (const category of registry.visibleCategories()) {
      lines.push("*\u231C Menú " + cap(category) + " \u231F*");
      const plugins = registry.byCategory(category).sort((a, b) => a.commands[0].localeCompare(b.commands[0]));
      for (const p of plugins) {
        for (const c of p.commands) lines.push("```\u203A " + prefix + c + "```");
      }
      lines.push("");
    }
    await m.buttons({
      title: config.bot.name,
      footer: config.bot.name + " \u2014 " + (new Date()).getFullYear(),
      body: lines.join("\n").trim(),
      buttons: [
        { type: "quick_reply", display_text: "Menú principal", id: prefix + "menu" },
        { type: "quick_reply", display_text: "Ping", id: prefix + "ping" },
        { type: "quick_reply", display_text: "Dueño", id: prefix + "owner" }
      ]
    });
  }
};
