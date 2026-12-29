function pickMime(bytes) {
  if (!bytes || bytes.length < 4) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49) return "image/webp";
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return "image/gif";
  return "image/jpeg";
}
async function fetchText(fetch, signal, url, opts = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        signal,
        maxBytes: opts.maxBytes || 1024 * 1024,
        timeoutMs: opts.timeoutMs || 30000,
        headers: opts.headers || {}
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.text();
    } catch (e) {
      lastErr = e;
      if (signal?.aborted) throw e;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 700));
    }
  }
  throw lastErr;
}
async function fetchImage(fetch, signal, url, opts = {}) {
  const res = await fetch(url, {
    signal,
    maxBytes: opts.maxBytes || 15 * 1024 * 1024,
    timeoutMs: opts.timeoutMs || 60000,
    headers: { accept: "image/*,*/*;q=0.8", "user-agent": "Mozilla/5.0" }
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  if (!res.bytes?.length) throw new Error("la imagen llegó vacía");
  return res.bytes;
}
function decodeHtml(s) {
  return String(s || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'");
}
async function cmdMeme(ctx) {
  const { m, fetch, signal } = ctx;
  const data = JSON.parse(await fetchText(fetch, signal, "https://meme-api.com/gimme/wholesomememes", { headers: { accept: "application/json", "user-agent": "Mozilla/5.0" } }));
  if (!data?.url) throw new Error("respuesta inválida");
  const bytes = await fetchImage(fetch, signal, data.url, { maxBytes: 12 * 1024 * 1024 });
  await m.reply({
    type: "image",
    media: bytes,
    mimetype: pickMime(bytes),
    caption: "*😂 " + (data.title || "Meme") + "*\n\n_r/" + (data.subreddit || "memes") + " · ⬆ " + (data.ups ?? 0) + "_" + (data.postLink ? "\n" + data.postLink : "")
  });
}
async function cmdCat(ctx) {
  const { m, fetch, signal } = ctx;
  const data = JSON.parse(await fetchText(fetch, signal, "https://api.thecatapi.com/v1/images/search", { headers: { accept: "application/json", "user-agent": "JaneDoeAssistant/1.0" } }));
  const url = Array.isArray(data) && data[0]?.url;
  if (!url) throw new Error("no se encontró imagen de gato");
  const bytes = await fetchImage(fetch, signal, url, { maxBytes: 12 * 1024 * 1024 });
  await m.reply({ type: "image", media: bytes, mimetype: pickMime(bytes), caption: "*🐱 Gatito aleatorio*" });
}
async function cmdDog(ctx) {
  const { m, fetch, signal } = ctx;
  const data = JSON.parse(await fetchText(fetch, signal, "https://dog.ceo/api/breeds/image/random", { headers: { accept: "application/json", "user-agent": "JaneDoeAssistant/1.0" } }));
  const url = data?.message;
  if (!url || data.status !== "success") throw new Error("no se encontró imagen de perro");
  const bytes = await fetchImage(fetch, signal, url, { maxBytes: 12 * 1024 * 1024 });
  await m.reply({ type: "image", media: bytes, mimetype: pickMime(bytes), caption: "*🐶 Perrito aleatorio*" });
}
async function cmdImgSearch(ctx, query) {
  const { m, fetch, signal } = ctx;
  if (!query) return m.reply("Uso: #imgsearch <búsqueda>\nEjemplo: #imgsearch gato astronauta");
  const url = "https://www.bing.com/images/search?q=" + encodeURIComponent(query) + "&form=HDRSC2&first=1&safeSearch=Strict";
  const html = await fetchText(fetch, signal, url, {
    maxBytes: 3 * 1024 * 1024,
    timeoutMs: 35000,
    headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36", accept: "text/html", "accept-language": "es-ES,es;q=0.9" }
  });
  const urls = [];
  const re = /murl&quot;:&quot;(https?:\/\/[^&]+)/g;
  let mm;
  while ((mm = re.exec(html)) && urls.length < 15) {
    const u = decodeHtml(mm[1]);
    if (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(u) || /pinimg|ytimg|cdn/i.test(u)) {
      if (!urls.includes(u)) urls.push(u);
    }
  }
  if (!urls.length) return m.reply("No se encontraron imágenes para \"" + query + "\".");
  const pool = urls.slice(0, 8).sort(() => Math.random() - 0.5);
  let bytes = null, lastErr = null;
  for (const u of pool.slice(0, 3)) {
    try {
      bytes = await fetchImage(fetch, signal, u, { maxBytes: 12 * 1024 * 1024, timeoutMs: 30000 });
      if (bytes?.length) break;
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e;
    }
  }
  if (!bytes?.length) throw lastErr || new Error("no se pudo descargar la imagen");
  await m.reply({
    type: "image",
    media: bytes,
    mimetype: pickMime(bytes),
    caption: "*🖼️ " + query + "*\n\n_Búsqueda de imágenes en Bing_"
  });
}
export default {
  name: "images",
  commands: ["meme", "cat", "dog", "imgsearch"],
  aliases: ["gato", "perro", "imagenes", "imgs"],
  category: "tools",
  description: "Memes, fotos de gatos/perros y búsqueda de imágenes",
  usage: "meme | cat | dog | imgsearch <búsqueda>",
  cooldownMs: 2500,
  timeoutMs: 90000,
  async run(ctx) {
    const cmd = String(ctx.m.command || "").toLowerCase();
    const input = String(ctx.args ?? (Array.isArray(ctx.argv) ? ctx.argv.join(" ") : "")).trim();
    try {
      if (cmd === "meme") return await cmdMeme(ctx);
      if (cmd === "cat" || cmd === "gato") return await cmdCat(ctx);
      if (cmd === "dog" || cmd === "perro") return await cmdDog(ctx);
      if (cmd === "imgsearch" || cmd === "imagenes" || cmd === "imgs") return await cmdImgSearch(ctx, input);
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      console.log("IMAGES-ERROR:" + cmd + " " + e.message);
      await ctx.m.reply("⚠️ Error en " + cmd + ": " + e.message);
    }
  }
};
