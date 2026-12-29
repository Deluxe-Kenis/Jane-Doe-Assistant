function pickMime(bytes) {
  if (!bytes || bytes.length < 4) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49) return "image/webp";
  return "image/jpeg";
}
async function fetchText(fetch, signal, url, opts = {}) {
  const res = await fetch(url, {
    signal,
    maxBytes: opts.maxBytes || 512 * 1024,
    timeoutMs: opts.timeoutMs || 30000,
    headers: opts.headers || {}
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return await res.text();
}
export default {
  name: "wallhaven",
  commands: ["wall", "wallpaper"],
  aliases: ["fondo", "wallhaven"],
  category: "download",
  description: "Busca y descarga fondos de pantalla desde Wallhaven",
  usage: "wall <búsqueda>",
  cooldownMs: 3000,
  timeoutMs: 120000,
  async run({ m, fetch, signal, args, argv }) {
    const query = String(args ?? (Array.isArray(argv) ? argv.join(" ") : "")).trim();
    try {
      const params = "purity=100&categories=111&ratios=16x9&resolutions=1920x1080&sorting=" + (query ? "relevance" : "random") + "&page=1";
      const api = "https://wallhaven.cc/api/v1/search?" + params + (query ? "&q=" + encodeURIComponent(query) : "");
      let data = JSON.parse(await fetchText(fetch, signal, api, { headers: { accept: "application/json", "user-agent": "JaneDoeAssistant/1.0" } }));
      let list = Array.isArray(data?.data) ? data.data : [];
      if (!list.length) {
        const api2 = "https://wallhaven.cc/api/v1/search?purity=100&categories=111&ratios=16x9&sorting=" + (query ? "relevance" : "random") + "&page=1" + (query ? "&q=" + encodeURIComponent(query) : "");
        data = JSON.parse(await fetchText(fetch, signal, api2, { headers: { accept: "application/json", "user-agent": "JaneDoeAssistant/1.0" } }));
        list = Array.isArray(data?.data) ? data.data : [];
      }
      if (!list.length) return m.reply(query ? "No se encontraron fondos para \"" + query + "\"." : "No se encontraron fondos.");
      const pick = list[Math.floor(Math.random() * Math.min(list.length, 8))];
      const imgUrl = pick.path;
      if (!imgUrl) throw new Error("el resultado no tiene enlace de imagen");
      const caption = [
        "*🖼️ Fondo" + (query ? ": " + query : "") + "*",
        "",
        pick.resolution ? "*Resolución:* " + pick.resolution : "",
        pick.category ? "*Categoría:* " + pick.category : "",
        "*Fuente:* " + (pick.url || "https://wallhaven.cc"),
        "",
        "_Usa:_ #wall " + (query || "aleatorio")
      ].filter(Boolean).join("\n");
      await m.reply("🖼️ Buscando y descargando fondo…");
      let bytes = null;
      try {
        const res = await fetch(imgUrl, {
          signal,
          maxBytes: 20 * 1024 * 1024,
          timeoutMs: 90000,
          headers: { accept: "image/*,*/*;q=0.8", "user-agent": "Mozilla/5.0" }
        });
        if (res.ok && res.bytes?.length) bytes = res.bytes;
      } catch (e) {
        if (signal?.aborted) throw e;
        console.log("WALL-IMG-ERROR:" + e.message);
      }
      if (!bytes?.length) {
        await m.reply(caption + "\n\n*Descarga directa:*\n" + imgUrl);
        return;
      }
      await m.reply({ type: "image", media: bytes, mimetype: pickMime(bytes), caption });
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log("WALL-ERROR:" + e.message);
      await m.reply("⚠️ No se pudo obtener el fondo: " + e.message);
    }
  }
};
