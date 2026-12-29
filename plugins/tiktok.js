import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { resolveSnaptikFi } from "../scraper/snaptikfi.js";
import { resolveSsstik } from "../scraper/ssstik.js";
import { resolveSnaptik } from "../scraper/snaptik.js";
import { download } from "../scraper/tiktok.js";
import { resolve as tiktokioResolve } from "../scraper/tiktokio.js";
const MAX_BYTES = 16 * 1024 * 1024;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
function looksLike(bytes, kind) {
  if (!bytes?.length) return false;
  if (kind === "video") return bytes.length > 8 && String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]) === "ftyp";
  if (kind === "audio") return (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
  if (kind === "image") return (bytes[0] === 0xff && bytes[1] === 0xd8) || (bytes[0] === 0x89 && bytes[1] === 0x50) || (bytes.length > 12 && String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "RIFF" && String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === "WEBP");
  return true;
}
const TRANSIENT_CODES = new Set(["ECONNRESET", "ECONNABORTED", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "ENOTCONN", "ENETUNREACH", "EHOSTUNREACH", "ENOTFOUND", "TLS_TRUNCATED", "TLS_HANDSHAKE", "TLS_ERROR", "STALL"]);
function transient(e) {
  const status = Number(e?.status ?? String(e?.code ?? "").match(/^HTTP_(\d{3})$/)?.[1]);
  if (status === 408 || status === 429 || (status >= 500 && status < 600)) return true;
  return TRANSIENT_CODES.has(e?.code) || TRANSIENT_CODES.has(e?.cause?.code);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let convSeq = 0;
function isWebp(bytes) {
  return bytes?.length > 12 && String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "RIFF" && String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === "WEBP";
}
async function convertWebpToJpeg(bytes) {
  const id = Date.now().toString(36) + "-" + (++convSeq) + "-" + Math.floor(Math.random() * 1e9).toString(36);
  const inPath = "/tmp/takashi-tt-" + id + ".webp";
  const outPath = "/tmp/takashi-tt-" + id + ".jpg";
  const thumbPath = "/tmp/takashi-tt-" + id + "-thumb.jpg";
  const exitPath = "/tmp/takashi-tt-" + id + ".exit";
  const temps = [inPath, outPath, thumbPath, exitPath];
  try {
    const file = std.open(inPath, "wb");
    if (!file) throw new Error("no se pudo escribir el archivo temporal");
    try {
      file.write(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    } finally {
      file.close();
    }
    const wrapper = "bash -c 'dwebp -quiet \"$1\" -ppm -o - | cjpeg -quality 85 -outfile \"$2\" && djpeg -scale 1/8 -ppm \"$2\" | cjpeg -quality 60 -outfile \"$3\"; echo $? > \"$4\"' _ " + inPath + " " + outPath + " " + thumbPath + " " + exitPath + " >/dev/null 2>&1 &";
    const proc = std.popen(wrapper, "r");
    if (!proc) throw new Error("no se pudo iniciar la conversión");
    proc.readAsString();
    proc.close();
    const deadline = Date.now() + 2e4;
    let exitRaw = null;
    while (Date.now() < deadline) {
      exitRaw = std.loadFile(exitPath);
      if (exitRaw != null && String(exitRaw).trim() !== "") break;
      exitRaw = null;
      await sleep(50);
    }
    if (exitRaw == null || Number.parseInt(String(exitRaw).trim(), 10) !== 0) throw new Error("falló la conversión de WebP");
    const [st] = os.stat(outPath);
    if (!st || !st.size) throw new Error("el resultado de la conversión está vacío");
    let thumb = null;
    const [thumbStat] = os.stat(thumbPath);
    if (thumbStat?.size) {
      const thumbFile = std.open(thumbPath, "rb");
      if (thumbFile) {
        try {
          thumb = new Uint8Array(thumbFile.readAsArrayBuffer(thumbStat.size));
        } finally {
          thumbFile.close();
        }
      }
    }
    return { path: outPath, jpegThumbnail: thumb, temps };
  } catch (e) {
    for (const path of temps) os.remove(path);
    throw e;
  }
}
async function fetchOnce(fetch, url, signal, kind, timeoutMs) {
  const spool = kind === "video" || kind === "audio";
  const res = await fetch(url, {
    signal,
    maxBytes: kind === "image" ? 8 * 1024 * 1024 : MAX_BYTES,
    spool,
    timeoutMs,
    minSpeedBps: kind === "video" ? 128 * 1024 : kind === "audio" ? 64 * 1024 : 0,
    stallGraceMs: 2000,
    headers: {
      "user-agent": UA,
      referer: "https://www.tiktok.com/",
      accept: "*/*",
      "accept-language": "en-US,en;q=0.9",
      "sec-fetch-site": "same-site",
      "sec-fetch-mode": "no-cors",
      "sec-fetch-dest": kind === "audio" ? "audio" : "video",
      "sec-ch-ua": "\"Google Chrome\";v=\"131\", \"Chromium\";v=\"131\"",
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": "\"Windows\""
    }
  });
  if (!res.ok) {
    res.release?.();
    throw Object.assign(new Error("HTTP " + res.status), { code: "HTTP_" + res.status, status: res.status });
  }
  if (!looksLike(spool ? res.head : res.bytes, kind)) {
    res.release?.();
    throw Object.assign(new Error("la descarga no contiene un archivo " + kind + " válido"), { code: "ERR_INVALID_CONTENT" });
  }
  return spool ? res : res.bytes;
}
async function fetchRound(fetch, url, signal, kind, timeoutMs) {
  const racers = [0, 1].map(() => {
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    if (signal?.aborted) controller.abort(signal.reason);
    else signal?.addEventListener?.("abort", onAbort, { once: true });
    return { controller, onAbort, promise: fetchOnce(fetch, url, controller.signal, kind, timeoutMs) };
  });
  try {
    const winner = await Promise.any(racers.map((r) => r.promise));
    for (const r of racers) r.controller.abort(new Error("perdió la carrera"));
    for (const r of racers) r.promise.then((loser) => {
      if (loser !== winner) loser?.release?.();
    }, () => {});
    return winner;
  } catch (e) {
    const errors = e?.errors ?? [e];
    throw errors.find((err) => transient(err)) ?? errors[0];
  } finally {
    for (const r of racers) signal?.removeEventListener?.("abort", r.onAbort);
  }
}
async function fetchBytes(fetch, url, signal, kind, timing, key) {
  const urls = (Array.isArray(url) ? url : [url]).filter(Boolean);
  const timeoutMs = kind === "video" ? 6e4 : 3e4;
  const t0 = Date.now();
  let last = null;
  const race = kind === "video" || kind === "audio";
  const maxRounds = kind === "video" ? 4 : kind === "audio" ? 3 : 3;
  for (let round = 1; round <= maxRounds; round++) {
    const current = urls[(round - 1) % urls.length];
    try {
      const bytes = race ? await fetchRound(fetch, current, signal, kind, timeoutMs) : await fetchOnce(fetch, current, signal, kind, timeoutMs);
      timing[key] = Date.now() - t0;
      timing[key + "Bytes"] = bytes.length ?? bytes.size;
      timing[key + "Attempts"] = race ? round * 2 : round;
      return bytes;
    } catch (e) {
      last = e;
      if (signal?.aborted || round === maxRounds || !transient(e)) break;
      console.log("TT-RETRY:" + kind + " round=" + round + " host=" + new URL(current).hostname + " err=" + e.message);
      await sleep(300);
    }
  }
  timing[key] = Date.now() - t0;
  throw last;
}
async function fetchCover(fetch, pageUrl, coverUrl, signal) {
  let imageUrl = coverUrl || null;
  if (!imageUrl) {
    try {
      const api = await fetch("https://www.tikwm.com/api/?url=" + encodeURIComponent(pageUrl), { signal, maxBytes: 256 * 1024, timeoutMs: 3e4, headers: { "user-agent": UA, referer: "https://www.tikwm.com/", accept: "application/json" } });
      if (api.ok) imageUrl = JSON.parse(await api.text())?.data?.cover || null;
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log("TT-COVER-TIKWM-ERROR:" + e.message);
    }
  }
  if (!imageUrl) {
    const page = await fetch(pageUrl, { signal, maxBytes: 2 * 1024 * 1024, timeoutMs: 15e3, headers: { "user-agent": UA, accept: "text/html", "accept-language": "en-US,en;q=0.9" } });
    if (!page.ok) throw new Error("cover page HTTP " + page.status);
    const html = await page.text();
    imageUrl = (html.match(/property="og:image"\s+content="([^"]+)"/) || html.match(/content="([^"]+)"\s+property="og:image"/) || [])[1]?.replace(/&amp;/g, "&") || null;
    if (!imageUrl) throw new Error("no se encontró og:image");
  }
  const res = await fetch(imageUrl, { signal, maxBytes: 1024 * 1024, timeoutMs: 15e3, headers: { "user-agent": UA, referer: "https://www.tiktok.com/", accept: "image/*" } });
  if (!res.ok) throw new Error("portada HTTP " + res.status);
  if (!looksLike(res.bytes, "image")) throw new Error("la portada no es una imagen válida");
  return res.bytes;
}
const titleCaption = (title) => title ? "*" + title.slice(0, 500) + "*" : "";
export const RESOLVERS = [
  { source: "snaptikfi", log: "SNAPTIKFI", resolve: (url, signal) => resolveSnaptikFi(url, signal), map: (r) => ({ caption: titleCaption(r.title), videoUrl: r.video, videoAltUrl: null, audioUrl: r.audio, imageUrls: r.images, coverUrl: r.cover || null }) },
  { source: "ssstik", log: "SSSTIK", resolve: (url, signal) => resolveSsstik(url, signal), map: (r) => ({ caption: titleCaption(r.title), videoUrl: r.video, videoAltUrl: r.videoAlt || null, audioUrl: r.audio, imageUrls: r.images, coverUrl: null }) },
  { source: "snaptik", log: "SNAPTIK", resolve: (url, signal) => resolveSnaptik(url, signal), map: (r) => ({ caption: r.title && !/snaptik/i.test(r.title) ? titleCaption(r.title) : "", videoUrl: r.video, videoAltUrl: null, audioUrl: r.audio, imageUrls: r.images, coverUrl: null }) },
  { source: "direct", log: "DIRECT", resolve: (url, signal) => download(url, signal), map: (r) => ({ caption: titleCaption(r.desc), videoUrl: r.video?.url || null, videoAltUrl: null, audioUrl: r.music?.title?.startsWith("http") ? r.music.title : r.music?.url || null, imageUrls: (r.images || []).map((i) => typeof i === "string" ? i : i.url).filter(Boolean), coverUrl: r.video?.cover || null }) },
  { source: "tiktokio", log: "TIKTOKIO", resolve: (url, signal) => tiktokioResolve(url, { signal }), map: (r) => ({ caption: titleCaption(r.title), videoUrl: (r.video.find((v) => v.type === "video-no-watermark") || r.video[0])?.downloadUrl || null, videoAltUrl: null, audioUrl: r.audio?.downloadUrl || null, imageUrls: r.images.map((i) => i.downloadUrl || i.imageUrl).filter(Boolean), coverUrl: r.cover || null }) }
];
export async function resolveChain(url, signal, pick, logPrefix, resolvers = RESOLVERS) {
  let last = null;
  for (let i = 0; i < resolvers.length; i++) {
    const entry = resolvers[i];
    try {
      const mapped = { ...entry.map(await entry.resolve(url, signal)), source: entry.source };
      const picked = pick(mapped);
      if (picked) return picked;
    } catch (e) {
      if (signal?.aborted || i === resolvers.length - 1) throw e;
      last = e;
      console.log(logPrefix + entry.log + "-ERROR:" + e.message);
    }
  }
  throw last ?? new Error("ningún proveedor devolvió contenido multimedia");
}
export default {
  name: "tiktok",
  commands: ["ttdl", "tiktok", "tt"],
  category: "download",
  description: "Descarga videos/fotos de TikTok sin marca de agua + MP3",
  usage: "ttdl <enlace de tiktok>",
  cooldownMs: 1e4,
  timeoutMs: 18e4,
  async run({ m, args, fetch, signal }) {
    const url = (args || "").trim().split(/\s+/)[0];
    if (!url || !/tiktok\.com|douyin\.com/i.test(url)) {
      return m.reply("Envía el enlace de TikTok. Ejemplo: #ttdl https://www.tiktok.com/@user/video/123");
    }
    const timing = {};
    const tStart = Date.now();
    const logTiming = (stage) => console.log("TT-TIMING:" + stage + " " + Object.entries(timing).map(([k, v]) => k + "=" + v).join(" ") + " total=" + (Date.now() - tStart));
    try {
      const tResolve = Date.now();
      const { caption, videoUrl, videoAltUrl, audioUrl, imageUrls, coverUrl, source } = await resolveChain(url, signal, (r) => r, "TIKTOK-");
      timing.source = source;
      timing.resolve = Date.now() - tResolve;
      let audioPromise = null;
      const startAudio = () => {
        if (audioUrl && !audioPromise) {
          audioPromise = fetchBytes(fetch, audioUrl, signal, "audio", timing, "dlAudio");
          audioPromise.catch(() => {});
        }
      };
      if (imageUrls.length && !videoUrl) {
        startAudio();
        const tSend = Date.now();
        const items = [];
        const temps = [];
        try {
          for (const imageUrl of imageUrls.slice(0, 30)) {
            const bytes = await fetchBytes(fetch, imageUrl, signal, "image", timing, "dlImage");
            if (isWebp(bytes)) {
              try {
                const converted = await convertWebpToJpeg(bytes);
                temps.push(...converted.temps);
                items.push({ media: converted.path, type: "image", mimetype: "image/jpeg", ...converted.jpegThumbnail ? { jpegThumbnail: converted.jpegThumbnail } : {} });
                continue;
              } catch (e) {
                console.log("TT-WEBP-CONVERT-ERROR:" + e.message);
              }
            }
            items.push({ media: bytes, type: "image", mimetype: isWebp(bytes) ? "image/webp" : bytes[0] === 0x89 ? "image/png" : "image/jpeg" });
          }
          timing.slideItems = items.length;
          timing.slideJpeg = items.filter((item) => item.mimetype === "image/jpeg").length;
          if (items.length >= 2) {
            const album = await m.album(items, { caption });
            if (album.failed) await m.reply("Álbum enviado parcialmente: " + album.sent + " enviadas, " + album.failed + " fallidas.");
          }
          else await m.send({ type: "image", media: items[0].media, mimetype: items[0].mimetype, ...items[0].jpegThumbnail ? { jpegThumbnail: items[0].jpegThumbnail } : {}, caption });
        } finally {
          for (const path of temps) os.remove(path);
        }
        timing.sendMain = Date.now() - tSend;
      } else if (videoUrl) {
        const coverPromise = fetchCover(fetch, url, coverUrl, signal).catch((e) => { console.log("TT-COVER-ERROR:" + e.message); return null; });
        const videoBytes = await fetchBytes(fetch, [videoUrl, videoAltUrl], signal, "video", timing, "dlVideo");
        startAudio();
        const cover = await coverPromise;
        timing.coverBytes = cover?.length ?? 0;
        const tSend = Date.now();
        try {
          await m.send({ type: "video", media: videoBytes, mimetype: "video/mp4", caption, ...cover ? { jpegThumbnail: cover } : {} });
        } finally {
          videoBytes.release?.();
        }
        timing.sendVideo = Date.now() - tSend;
      } else {
        throw new Error("No se encontró contenido multimedia");
      }
      logTiming("main-sent");
      if (audioPromise) {
        try {
          let audioBytes;
          try {
            audioBytes = await audioPromise;
          } catch (e) {
            if (signal?.aborted) throw e;
            console.log("TT-AUDIO-FALLBACK:re-resolve err=" + e.message);
            const fresh = await resolveChain(url, signal, (r) => r.audioUrl && r.audioUrl !== audioUrl ? r.audioUrl : null, "TT-AUDIO-FALLBACK-").catch(() => null);
            if (!fresh) throw e;
            console.log("TT-AUDIO-FALLBACK:host=" + new URL(fresh).hostname);
            audioBytes = await fetchBytes(fetch, fresh, signal, "audio", timing, "dlAudioFallback");
          }
          const tSend = Date.now();
          try {
            await m.send({ type: "audio", media: audioBytes, mimetype: "audio/mpeg", ptt: false });
          } finally {
            audioBytes.release?.();
          }
          timing.sendAudio = Date.now() - tSend;
        } catch (e) {
          if (signal?.aborted) throw e;
          console.log("TIKTOK-AUDIO-ERROR:" + e.message);
          await m.reply("El video se envió, pero el audio falló: " + e.message);
        }
      }
      logTiming("done");
    } catch (e) {
      logTiming("failed");
      console.log("TIKTOK-ERROR:" + (e.stack || e.message));
      const msg = signal?.aborted || /aborted|timeout/i.test(e.message) ? "La descarga de TikTok tardó demasiado desde el servidor de origen, vuelve a enviar el enlace." : "No se pudo descargar TikTok: " + e.message;
      await m.reply(msg).catch(() => {});
    }
  }
};
