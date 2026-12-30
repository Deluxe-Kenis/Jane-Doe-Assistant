import { BASE_GROUPS, EXTRA_CASES, EXTRA_PATTERNS, TOTAL } from "../lib/tools-simple-groups.js";

const GROUP_ORDER = ["text", "math", "random", "date", "encode", "validate", "color", "format", "convert"];
const GROUP_LABEL = {
  text: "Texto",
  math: "Matemáticas",
  random: "Aleatorios y contraseñas",
  date: "Fechas y horas",
  encode: "Codificación y hashes",
  validate: "Validaciones",
  color: "Colores",
  format: "Formato / JSON / CSV",
  convert: "Conversiones de unidades",
  extra: "Extra (variantes por tamaño/número)",
  extras: "Extras (100 utilidades)"
};
const GROUP_ALIASES = {
  texto: "text", text: "text",
  mate: "math", matematicas: "math", matemáticas: "math", math: "math",
  random: "random", aleatorio: "random", aleatorios: "random", password: "random", claves: "random",
  date: "date", fecha: "date", fechas: "date", hora: "date", horas: "date",
  encode: "encode", codificar: "encode", codigo: "encode", códigos: "encode", hash: "encode", hashes: "encode",
  validate: "validate", validar: "validate", validacion: "validate", validación: "validate", validaciones: "validate",
  color: "color", colores: "color",
  format: "format", formato: "format", json: "format", csv: "format",
  convert: "convert", convertir: "convert", conversion: "convert", conversión: "convert", conversiones: "convert", unidades: "convert",
  extra: "extra", extras: "extras", extra100: "extras", avanzado: "extra", advanced: "extra"
};

function chunkLines(items, perLine = 5) {
  const lines = [];
  for (let i = 0; i < items.length; i += perLine) {
    lines.push(items.slice(i, i + perLine).map((c) => "`#" + c + "`").join(" · "));
  }
  return lines;
}

function groupHelp(tag, prefix) {
  if (tag === "extra") {
    const lines = [
      "*⌜ Herramientas · Extra (" + Object.values(EXTRA_PATTERNS).reduce((n, p) => n + p.count, 0) + ") ⌟*",
      "",
      "Variantes generadas con tamaños/números en el nombre:",
      ""
    ];
    for (const [kind, info] of Object.entries(EXTRA_PATTERNS)) {
      lines.push("• *" + kind + "* (" + info.count + "): `" + prefix + info.first + "` … `" + prefix + info.last + "`");
    }
    lines.push("", "_Ejemplos:_ `" + prefix + "txtpotong100 hola mundo` · `" + prefix + "randpassword16` · `" + prefix + "dateplus7` · `" + prefix + "txtbungkus80 texto largo...`");
    lines.push("_Usa_ `" + prefix + "tools1500 extras` _para ver los otros 100 comandos extra._");
    return lines.join("\n");
  }
  if (tag === "extras") {
    const lines = ["*⌜ Herramientas · Extras (" + EXTRA_CASES.length + ") ⌟*", ""];
    lines.push(...chunkLines(EXTRA_CASES, 5));
    lines.push("", "_Ejemplos:_ `" + prefix + "base64encode hola` · `" + prefix + "sha256 texto` · `" + prefix + "formatjson {\"a\":1}` · `" + prefix + "hitungumur 1990-05-20`");
    return lines.join("\n");
  }
  const list = BASE_GROUPS[tag] || [];
  const lines = ["*⌜ Herramientas · " + (GROUP_LABEL[tag] || tag) + " (" + list.length + ") ⌟*", ""];
  lines.push(...chunkLines(list, 5));
  return lines.join("\n");
}

export default {
  name: "tools-simple-help",
  commands: ["tools1500", "herramientas1500"],
  aliases: ["tsimples", "toolssimples", "t1500", "t1500ayuda"],
  category: "tools",
  description: "Ayuda de las 1600+ herramientas simples portadas de Deluxe Assistant (texto, matemática, fechas, códigos y más)",
  usage: "tools1500 [grupo]",
  cooldownMs: 0,
  timeoutMs: 30000,
  async run(ctx) {
    const { m, argv, usedPrefix } = ctx;
    const prefix = usedPrefix || "#";
    const raw = String(argv[0] || "").toLowerCase();
    if (raw) {
      const key = GROUP_ALIASES[raw] || raw;
      if (key === "extra" || key === "extras" || BASE_GROUPS[key]) {
        await m.reply(groupHelp(key, prefix));
        return;
      }
      await m.reply("Grupo no encontrado: *" + raw + "*\nGrupos: " + [...GROUP_ORDER, "extra", "extras"].join(", ") + "\nUsa `" + prefix + "tools1500` para ver la ayuda.");
      return;
    }
    const lines = [
      "*⌜ Herramientas simples (" + TOTAL + ") ⌟*",
      "",
      "Comandos portados de Deluxe Assistant, en español y con prefijo *" + prefix + "*.",
      "",
      "*Grupos:*"
    ];
    for (const g of GROUP_ORDER) {
      const list = BASE_GROUPS[g] || [];
      const sample = list.slice(0, 3).map((c) => "`" + prefix + c + "`").join(", ");
      lines.push("• *" + GROUP_LABEL[g] + "* (" + list.length + "): " + sample + " …");
    }
    lines.push("• *Extra* (" + Object.values(EXTRA_PATTERNS).reduce((n, p) => n + p.count, 0) + "): `" + prefix + "txtawal10`, `" + prefix + "txtpotong100`, `" + prefix + "randpassword16`, `" + prefix + "dateplus7` …");
    lines.push("• *Extras* (" + EXTRA_CASES.length + "): `" + prefix + "demorse`, `" + prefix + "base64encode`, `" + prefix + "sha256`, `" + prefix + "formatjson`, `" + prefix + "hitungumur` …");
    lines.push("");
    lines.push("*Ver comandos de un grupo:* `" + prefix + "tools1500 <grupo>`");
    lines.push("_Ejemplos:_ `" + prefix + "tools1500 math` · `" + prefix + "txtbesar hola mundo` · `" + prefix + "mathjumlah 1 2 3` · `" + prefix + "validemail correo@example.com` · `" + prefix + "convkmhm 5`");
    await m.reply(lines.join("\n"));
  }
};
