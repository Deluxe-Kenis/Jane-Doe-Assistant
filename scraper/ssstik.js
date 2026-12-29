const BASE = "https://ssstik.io";
const HEADERS = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  referer: BASE + "/",
  "accept-language": "en-US,en;q=0.9",
  "sec-fetch-site": "same-origin",
  "sec-fetch-mode": "cors",
  "sec-fetch-dest": "empty",
  "sec-ch-ua": '"Google Chrome";v="131", "Chromium";v="131"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"'
};
const decode = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
const textOf = (html) => decode(String(html || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
export async function resolveSsstik(url, signal) {
  const homeRes = await fetch(BASE + "/", { signal, headers: { ...HEADERS, accept: "text/html" }, timeoutMs: 3e4 });
  const home = await homeRes.text();
  if (!homeRes.ok) throw new Error("ssstik HTTP " + homeRes.status);
  const tt = (home.match(/s_tt\s*=\s*'([^']+)'/) || [])[1];
  const furl = (home.match(/s_furl\s*=\s*'([^']+)'/) || [])[1] || "abc";
  if (!tt) throw new Error("ssstik: no se encontró el token");
  const body = "id=" + encodeURIComponent(url) + "&locale=en&tt=" + encodeURIComponent(tt);
  const res = await fetch(BASE + "/" + furl + "?url=dl", {
    signal,
    method: "POST",
    headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded", "hx-request": "true", "hx-target": "target", "hx-current-url": BASE + "/" },
    body,
    timeoutMs: 9e4
  });
  const html = await res.text();
  if (!res.ok) throw new Error("ssstik HTTP " + res.status);
  let video = null;
  let videoHd = null;
  let audio = null;
  const images = [];
  for (const m of html.matchAll(/<a[^>]*href="([^"]+)"[^>]*class="([^"]*)"[^>]*>/g)) {
    const href = decode(m[1]);
    const cls = m[2];
    if (!/^https?:\/\//.test(href)) continue;
    if (cls.includes("without_watermark_hd")) videoHd = videoHd || href;
    else if (cls.includes("without_watermark")) video = video || href;
    else if (cls.includes("music") || cls.includes("mp3")) audio = audio || href;
    else if (/\bslide\b/.test(cls) && !cls.includes("zip")) images.push(href);
  }
  if (!video && !videoHd && !images.length) throw new Error("ssstik: no se encontró contenido (¿enlace privado o eliminado?)");
  const caption = textOf((html.match(/class="ssr-caption"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || "");
  const author = textOf((html.match(/class="ssr-author"[^>]*>[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/) || [])[1] || "");
  return { title: caption || author || null, author: author || null, video: videoHd || video, videoAlt: videoHd && video && video !== videoHd ? video : null, audio, images };
}
