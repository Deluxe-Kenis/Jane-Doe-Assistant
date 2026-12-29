const BASE = "https://snaptik.fi";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const abs = (u) => typeof u === "string" && u ? u.startsWith("/") ? "https://f2.snaptik.fit" + u : u : null;
const one = (v) => abs(Array.isArray(v) ? v[0] : v);
async function expand(url, signal) {
  let target = url;
  for (let hop = 0; hop < 5 && /^https?:\/\/(vm|vt)\.tiktok\.com\//i.test(target); hop++) {
    try {
      const res = await fetch(target, { signal, redirect: "manual", maxBytes: 256 * 1024, timeoutMs: 15e3, headers: { "user-agent": UA, accept: "text/html", "accept-language": "en-US,en;q=0.9" } });
      const loc = res.headers.location || res.headers.get?.("location");
      if (!loc) break;
      target = new URL(loc, target).href;
    } catch {
      break;
    }
  }
  return target;
}
export async function resolveSnaptikFi(url, signal) {
  const target = await expand(url, signal);
  const res = await fetch(BASE + "/api/tiktok", {
    signal,
    method: "POST",
    headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9", "content-type": "application/json", accept: "application/json", origin: BASE, referer: BASE + "/id/download-tiktok-photo-slideshow" },
    body: JSON.stringify({ url: target }),
    maxBytes: 4 * 1024 * 1024,
    timeoutMs: 3e4
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.error) throw new Error("snaptik.fi: " + (data?.error || "HTTP " + res.status));
  const links = data.download_link || {};
  const proxied = Array.isArray(links.no_watermark) ? links.no_watermark.map(abs).filter(Boolean) : [];
  const photos = Array.isArray(data.photos) ? data.photos : [];
  const images = [];
  const size = Math.max(proxied.length, photos.length);
  for (let i = 0; i < size; i++) {
    const slide = proxied[i] || abs(photos[i]?.download_link) || photos[i]?.url || null;
    if (slide) images.push(slide);
  }
  const video = proxied.length ? null : one(links.no_watermark) || one(data.download_slideshow_link) || one(data.download_slideshow);
  const audio = one(links.mp3);
  if (!video && !images.length) throw new Error("snaptik.fi: no se encontró contenido (¿enlace privado o eliminado?)");
  return {
    title: data.title || data.description || null,
    author: data.author?.nickname || data.artist || null,
    video,
    audio,
    images: video ? [] : images,
    cover: data.cover || data.cover_alternates?.[0] || null,
    duration: data.duration || null
  };
}
