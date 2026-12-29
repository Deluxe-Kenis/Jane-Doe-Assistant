import * as std from "mbjs:std";

function pickMime(bytes) {
  if (!bytes || bytes.length < 4) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49) return "image/webp";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  return "image/jpeg";
}
async function fetchImageBytes(fetch, signal, url, opts = {}) {
  const res = await fetch(url, {
    signal,
    maxBytes: opts.maxBytes || 12 * 1024 * 1024,
    timeoutMs: opts.timeoutMs || 90000,
    headers: { accept: "image/*,*/*;q=0.8", "user-agent": "Mozilla/5.0" }
  });
  if (!res.ok) throw new Error("el generador devolvió HTTP " + res.status);
  if (res.bytes?.length) return res.bytes;
  if (res.path) {
    const file = std.open(res.path, "rb");
    if (!file) throw new Error("no se pudo leer la imagen");
    try {
      // leer hasta 12 MB en trozos
      const chunks = [];
      let total = 0;
      while (total < 12 * 1024 * 1024) {
        const buf = new Uint8Array(file.readAsArrayBuffer(256 * 1024));
        if (!buf.length) break;
        chunks.push(buf);
        total += buf.length;
      }
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { out.set(c, off); off += c.length; }
      return out;
    } finally { file.close(); res.release?.(); }
  }
  throw new Error("la respuesta no contenía una imagen");
}
export default {
  name: "ai",
  commands: ["ai", "img"],
  aliases: ["ia", "ask", "preguntar", "imagen", "image"],
  category: "tools",
  description: "Charla con IA y genera imágenes con IA",
  usage: "ai <pregunta> | img <descripción de la imagen>",
  cooldownMs: 5000,
  timeoutMs: 150000,
  async run(ctx) {
    const { m, fetch, signal } = ctx;
    const cmd = String(m.command || "").toLowerCase();
    const input = String(ctx.args ?? (Array.isArray(ctx.argv) ? ctx.argv.join(" ") : "")).trim();
    try {
      if (cmd === "img" || cmd === "imagen" || cmd === "image") {
        if (!input) return m.reply("Uso: #img <descripción>\nEjemplo: #img un gato astronauta estilo pixar");
        const seed = Math.floor(Math.random() * 1e6);
        const url = "https://image.pollinations.ai/prompt/" + encodeURIComponent(input.slice(0, 500)) + "?width=1024&height=1024&nologo=true&seed=" + seed;
        await m.reply("🎨 Generando imagen…");
        const bytes = await fetchImageBytes(fetch, signal, url, { timeoutMs: 100000 });
        if (!bytes?.length) throw new Error("la imagen llegó vacía");
        await m.reply({ type: "image", media: bytes, mimetype: pickMime(bytes), caption: "🎨 *" + input.slice(0, 200) + "*" });
        return;
      }
      if (cmd === "ai" || cmd === "ia" || cmd === "ask" || cmd === "preguntar") {
        if (!input) return m.reply("Uso: #ai <pregunta>\nEjemplo: #ai explícame la teoría de la relatividad en 3 frases");
        const url = "https://text.pollinations.ai/" + encodeURIComponent(input.slice(0, 900)) + "?model=openai";
        const res = await fetch(url, {
          signal,
          maxBytes: 256 * 1024,
          timeoutMs: 60000,
          headers: { accept: "text/plain", "user-agent": "Mozilla/5.0" }
        });
        if (!res.ok) throw new Error("la IA devolvió HTTP " + res.status);
        let text = String(await res.text()).trim();
        if (!text) throw new Error("la IA no devolvió texto");
        if (text.length > 3900) text = text.slice(0, 3900).trimEnd() + "…";
        await m.reply(text);
        return;
      }
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log("AI-ERROR:" + cmd + " " + e.message);
      await m.reply("⚠️ Error con la IA: " + e.message);
    }
  }
};
