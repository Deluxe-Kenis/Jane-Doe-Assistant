const BASE = "https://snaptik.gd";
const HEADERS = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  referer: BASE + "/",
  origin: BASE,
  "sec-fetch-site": "same-origin",
  "sec-fetch-mode": "cors",
  "sec-fetch-dest": "empty",
  "sec-ch-ua": '"Google Chrome";v="131", "Chromium";v="131"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"'
};
const decode = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
export async function resolveSnaptik(url, signal) {
  const tokenRes = await fetch(BASE + "/", {
    signal,
    method: "POST",
    headers: { ...HEADERS, accept: "application/json", "content-type": "application/x-www-form-urlencoded;charset=UTF-8", "x-snaptik-form-token": "1" },
    body: "_csrf_refresh=1",
    timeoutMs: 3e4
  });
  const tokenJson = await tokenRes.json().catch(() => null);
  if (!tokenRes.ok || !tokenJson?.token) throw new Error("falló el token de snaptik: HTTP " + tokenRes.status);
  const body = "_csrf=" + encodeURIComponent(tokenJson.token) + "&url=" + encodeURIComponent(url);
  const res = await fetch(BASE + "/", {
    signal,
    method: "POST",
    headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded" },
    body,
    timeoutMs: 12e4
  });
  const html = await res.text();
  if (!res.ok) throw new Error("snaptik HTTP " + res.status);
  const direct = (u) => {
    const m = u.match(/[?&]u=([^&]+)/);
    if (!m) return u;
    const b64 = decodeURIComponent(m[1]).replace(/-/g, "+").replace(/_/g, "/");
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let out = "";
    let buf = 0;
    let bits = 0;
    for (const c of b64) {
      if (c === "=") break;
      const v = chars.indexOf(c);
      if (v < 0) continue;
      buf = (buf << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out += String.fromCharCode((buf >> bits) & 255);
      }
    }
    return out.startsWith("http") ? out : u;
  };
  const links = [...html.matchAll(/href="([^"]+)"/g)].map((m) => decode(m[1])).filter((u) => u.includes("tikcdn") || /format=(mp4|mp3)/.test(u)).map((u) => direct(u) + "#format=" + ((u.match(/format=(\w+)/) || [])[1] || ""));
  const video = links.find((u) => u.includes("#format=mp4")) || null;
  const audio = links.find((u) => u.includes("#format=mp3")) || null;
  const images = links.filter((u) => /#format=(jpg|jpeg|png)/.test(u));
  const titleMatch = html.match(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/);
  const title = titleMatch ? decode(titleMatch[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() : null;
  if (!video && !images.length) throw new Error("snaptik: no se encontró contenido (¿enlace privado o eliminado?)");
  return { title, video, audio, images };
}
