// Fuente compartida de imágenes aleatorias de anime para el menú y plugins.
const API_UA = "JaneDoeAssistant/1.0 (https://github.com/Deluxe-Kenis/Jane-Doe-Assistant)";
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
const NEKOS_TAGS = ["neko", "waifu", "husbando", "kitsune"];

function shuffle(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function pickMime(bytes, contentType = "") {
  const ct = String(contentType || "").toLowerCase();
  if (!bytes || bytes.length < 4) return ct.startsWith("image/") ? ct.split(";")[0] : "image/png";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "RIFF" && String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === "WEBP") return "image/webp";
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "GIF8") return "image/gif";
  return ct.startsWith("image/") ? ct.split(";")[0] : "image/png";
}

async function fetchJson(fetch, signal, url, timeoutMs = 15000) {
  const res = await fetch(url, {
    signal,
    maxBytes: 512 * 1024,
    timeoutMs,
    headers: { accept: "application/json", "user-agent": API_UA }
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return JSON.parse(await res.text());
}

async function downloadImage(fetch, signal, url, referer = "") {
  const headers = { accept: "image/*,*/*;q=0.8", "user-agent": BROWSER_UA };
  if (referer) headers.referer = referer;
  const res = await fetch(url, { signal, maxBytes: 12 * 1024 * 1024, timeoutMs: 25000, headers });
  if (!res.ok) throw new Error("HTTP " + res.status);
  if (!res.bytes?.length) throw new Error("la imagen llegó vacía");
  const mime = pickMime(res.bytes, res.headers?.["content-type"] || "");
  if (!mime.startsWith("image/")) throw new Error("la respuesta no es una imagen");
  return { bytes: res.bytes, mime };
}

async function fromNekosBest(fetch, signal) {
  let lastErr = null;
  for (const tag of shuffle(NEKOS_TAGS)) {
    try {
      const data = await fetchJson(fetch, signal, "https://nekos.best/api/v2/" + tag);
      const item = data?.results?.[0];
      if (!item?.url) throw new Error("respuesta sin imagen");
      const img = await downloadImage(fetch, signal, item.url);
      return {
        ...img,
        source: "nekos.best",
        title: "Anime aleatorio",
        artist: item.artist_name || "",
        page: item.source_url || item.artist_href || ""
      };
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e;
    }
  }
  throw lastErr || new Error("nekos.best no disponible");
}

async function fromNekosApi(fetch, signal) {
  const data = await fetchJson(fetch, signal, "https://api.nekosapi.com/v4/images/random?limit=8&rating=safe", 15000);
  const list = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
  const safe = list.filter((x) => x && x.url && (!x.rating || x.rating === "safe"));
  if (!safe.length) throw new Error("sin imágenes seguras");
  const item = safe[Math.floor(Math.random() * safe.length)];
  const img = await downloadImage(fetch, signal, item.url);
  return {
    ...img,
    source: "nekosapi.com",
    title: "Anime aleatorio",
    artist: item.artist_name || "",
    page: item.source_url || ""
  };
}

async function fromAnimeAV1(fetch, signal) {
  const res = await fetch("https://animeav1.com/", {
    signal,
    maxBytes: 2 * 1024 * 1024,
    timeoutMs: 20000,
    headers: { "user-agent": BROWSER_UA, accept: "text/html,application/xhtml+xml" }
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const html = await res.text();
  const urls = [...new Set([...html.matchAll(/https:\/\/cdn\.animeav1\.com\/(?:covers|backdrops)\/\d+\.jpg/g)].map((x) => x[0]))];
  if (!urls.length) throw new Error("sin portadas");
  let lastErr = null;
  for (const url of shuffle(urls).slice(0, 4)) {
    try {
      const img = await downloadImage(fetch, signal, url, "https://animeav1.com/");
      return { ...img, source: "AnimeAV1", title: "Portada de anime aleatoria", artist: "", page: url };
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e;
    }
  }
  throw lastErr || new Error("no se pudo descargar la portada");
}

export async function fetchRandomAnimeImage(fetch, signal, { preferCovers = false } = {}) {
  const order = preferCovers ? [fromAnimeAV1, fromNekosBest, fromNekosApi] : [fromNekosBest, fromNekosApi, fromAnimeAV1];
  let lastErr = null;
  for (const source of order) {
    try {
      const result = await source(fetch, signal);
      if (result?.bytes?.length) return result;
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e;
    }
  }
  throw lastErr || new Error("no hay fuentes de imágenes de anime disponibles");
}
