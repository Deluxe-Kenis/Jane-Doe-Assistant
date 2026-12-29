const BASE = "https://tiktokio.com";
const PREFIX = "tiktokio.com";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const HEADERS = {
  "user-agent": UA,
  "content-type": "application/json",
  origin: BASE,
  referer: `${BASE}/`
};
const fail = (code, message, extra = {}) => {
  throw Object.assign(new Error(message), { code, ...extra });
};
const decode = (text) => String(text || "").replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
const stripTags = (html) => decode(String(html || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const absolute = (url) => {
  try {
    return new URL(decode(url), BASE).href;
  } catch {
    return null;
  }
};
const allowedHost = (url) => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && (/(^|\.)tiktokio\.com$/.test(parsed.hostname) || /(^|\.)tiktokcdn(-us)?\.com$/.test(parsed.hostname));
  } catch {
    return false;
  }
};
const classify = (label) => {
  const text = label.toLowerCase();
  if (text.includes("mp3")) return "audio-mp3";
  if (text.includes("image")) return "image";
  if (text.includes("without watermark") && text.includes("hd")) return "video-no-watermark-hd";
  if (text.includes("without watermark")) return "video-no-watermark";
  if (text.includes("watermark")) return "video-watermark";
  return "download";
};
const postHtml = async (path, body, timeoutMs = 18e4, signal) => {
  const response = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify(body),
    timeoutMs,
    signal
  });
  const html = await response.text();
  const error = html.match(/<div class="tk-error">([\s\S]*?)<\/div>/);
  if (!response.ok || error) {
    fail("TIKTOKIO_NOT_LIVE", error ? stripTags(error[1]) : `HTTP ${response.status}`, { status: response.status });
  }
  if (!html.includes("tk-result-content") && !html.includes("tk-tab")) {
    fail("TIKTOKIO_NOT_LIVE", "Respuesta vacía inesperada (se requiere un User-Agent de navegador)", { status: response.status });
  }
  return html;
};
const parseDownloads = (html) => [...html.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map((match) => ({ label: stripTags(match[2]), url: absolute(match[1]) })).filter((item) => item.url && allowedHost(item.url) && (item.url.includes("/api-tik/download") || item.url.includes("/download?token="))).map((item) => ({ type: classify(item.label), label: item.label, downloadUrl: item.url }));
const parseImages = (html) => [...html.matchAll(/<div class="image-item">([\s\S]*?)<\/div>/g)].map((match, index) => {
  const image = match[1].match(/<img[^>]+src="([^"]+)"/);
  const link = match[1].match(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
  return {
    index: index + 1,
    imageUrl: image && allowedHost(absolute(image[1])) ? absolute(image[1]) : null,
    downloadUrl: link && allowedHost(absolute(link[1])) ? absolute(link[1]) : null,
    label: link ? stripTags(link[2]) : `Descargar imagen ${index + 1}`
  };
}).filter((item) => item.imageUrl || item.downloadUrl);
const parseResult = (html) => {
  const titleMatch = html.match(/<h3[^>]*>([\s\S]*?)<\/h3>/);
  const images2 = parseImages(html);
  const downloads = parseDownloads(html);
  const coverMatch = html.match(/<div class="video-info">[\s\S]*?<img[^>]+src="([^"]+)"/);
  const coverUrl = coverMatch ? absolute(coverMatch[1]) : null;
  const cover = images2.length || !allowedHost(coverUrl) ? null : coverUrl;
    return {
    title: titleMatch ? stripTags(titleMatch[1]) : null,
    cover,
    images: images2,
    video: downloads.filter((item) => item.type.startsWith("video")),
    audio: downloads.find((item) => item.type === "audio-mp3") || null
  };
};
export const resolve = async (input, options = {}) => {
  const value = String(input || "").trim();
  if (!value) fail("TIKTOKIO_NOT_LIVE", "Introduce un enlace de TikTok", { status: 400 });
  const html = await postHtml("/api-tik/html", { vid: value, prefix: PREFIX }, options.timeoutMs, options.signal);
  return parseResult(html);
};
