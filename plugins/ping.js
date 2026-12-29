const MB = 1024 * 1024;
function runtime(seconds) {
  seconds = Math.floor(seconds);
  const d = Math.floor(seconds / 86400);
  const h = Math.floor(seconds % 86400 / 3600);
  const m = Math.floor(seconds % 3600 / 60);
  const s = seconds % 60;
  const parts = [];
  if (d) parts.push(d + "d");
  if (h) parts.push(h + "h");
  if (m) parts.push(m + "m");
  parts.push(s + "s");
  return parts.join(" ");
}
export default {
  name: "ping",
  commands: ["ping", "speed"],
  category: "info",
  light: true,
  description: "Comprueba el tiempo de respuesta y estadísticas del bot",
  usage: "ping",
  async run({ m, uptimeMs, memory, processStats, startedAt, queuedMs, config }) {
    const mem = memory();
    const proc = processStats();
    const now = Date.now();
    const antreMs = Math.max(0, Math.round(queuedMs ?? 0));
    const prosesMs = Math.max(0, now - (startedAt ?? now));
    const lines = [
      "*" + config.bot.name + "*",
      "",
      "Cola         : " + antreMs + " ms",
      "Proceso local: " + prosesMs + " ms",
      "Tiempo activo: " + runtime(uptimeMs() / 1e3)
    ];
    if (proc.rssKb != null) lines.push("RAM (RSS)    : " + (proc.rssKb / 1024).toFixed(1) + " MB");
    lines.push(
      "Memoria      : " + (mem.memoryUsedSize / MB).toFixed(1) + " MB",
      "Objetos      : " + mem.objCount
    );
    if (proc.cpuMs != null) lines.push("CPU          : " + (proc.cpuMs / 1e3).toFixed(1) + "s total");
    lines.push("Motor        : MBJS (MochiBerry) + zapo");
    await m.reply(lines.join("\n"));
  }
};
