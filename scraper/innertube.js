const CLIENTS = [
  {
    name: "VISIONOS",
    version: "1.02",
    id: "101",
    ua: "com.google.ios.youtube/1.02 (RealityDevice14,1; U; CPU visionOS 26_0 like Mac OS X)",
    client: { clientName: "VISIONOS", clientVersion: "1.02", deviceMake: "Apple", deviceModel: "RealityDevice14,1", osName: "visionOS", osVersion: "26.0.23M336", hl: "id", gl: "ID" }
  },
  {
    name: "ANDROID_VR",
    version: "1.65.10",
    id: "28",
    ua: "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; en_US; Quest 3) gzip",
    client: { clientName: "ANDROID_VR", clientVersion: "1.65.10", deviceMake: "Oculus", deviceModel: "Quest 3", androidSdkVersion: 32, osName: "Android", osVersion: "12L", hl: "id", gl: "ID" }
  }
];
let visitorCache = null;
async function visitorData(fetch, signal, force) {
  if (!force && visitorCache && Date.now() - visitorCache.at < 1800000) return visitorCache.value;
  const res = await fetch("https://www.youtube.com/", {
    signal,
    maxBytes: 2 * 1024 * 1024,
    timeoutMs: 15000,
    headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36", "accept-language": "id-ID,id;q=0.9,en;q=0.8" }
  });
  if (!res.ok) throw new Error("visitorData HTTP " + res.status);
  const html = await res.text();
  const match = html.match(/"visitorData":"([^"]+)"/);
  if (!match) throw new Error("no se encontró visitorData");
  visitorCache = { value: match[1], at: Date.now() };
  return match[1];
}
async function innertube(fetch, signal, path, body, client, vd) {
  const res = await fetch("https://www.youtube.com/youtubei/v1/" + path + "?prettyPrint=false", {
    signal,
    method: "POST",
    maxBytes: 4 * 1024 * 1024,
    timeoutMs: 20000,
    headers: {
      "content-type": "application/json",
      "user-agent": client.ua,
      "x-youtube-client-name": client.id,
      "x-youtube-client-version": client.version,
      "x-goog-visitor-id": vd,
      origin: "https://www.youtube.com"
    },
    body: JSON.stringify({ ...body, context: { client: { ...client.client, visitorData: vd } } })
  });
  if (!res.ok) throw new Error("Innertube HTTP " + res.status);
  return JSON.parse(await res.text());
}
export function parseVideoId(input) {
  const text = String(input || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
  const match = text.match(/(?:youtube\.com\/(?:watch\?[^#]*v=|shorts\/|live\/|embed\/|v\/)|youtu\.be\/|music\.youtube\.com\/watch\?[^#]*v=)([A-Za-z0-9_-]{11})/i);
  return match ? match[1] : null;
}
function textOf(node) {
  if (!node) return "";
  if (node.simpleText) return node.simpleText;
  if (Array.isArray(node.runs)) return node.runs.map((r) => r.text || "").join("");
  return "";
}
function humanError(status, reason) {
  const r = String(reason || "");
  if (status === "LOGIN_REQUIRED") return "YouTube está pidiendo verificación de bot desde la IP del servidor, inténtalo más tarde.";
  if (/private/i.test(r)) return "Ese video es privado y no se puede descargar.";
  if (/age|confirm your age/i.test(r)) return "Ese video tiene restricción de edad y no se puede descargar sin iniciar sesión.";
  if (/not available in your country|region/i.test(r)) return "Ese video no está disponible en la región del servidor.";
  if (/live stream recording is not available/i.test(r)) return "Es una transmisión en vivo que aún no ha terminado y no se puede descargar.";
  if (/copyright|removed/i.test(r)) return "Ese video fue eliminado o bloqueado por derechos de autor.";
  if (status === "UNPLAYABLE" || status === "ERROR") return "No se pudo reproducir el video: " + (r || status);
  return "YouTube rechazó la solicitud: " + (r || status || "desconocido");
}
export async function resolveVideo(fetch, signal, videoId) {
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const vd = await visitorData(fetch, signal, attempt > 0);
    for (const client of CLIENTS) {
      const data = await innertube(fetch, signal, "player", { videoId, racyCheckOk: true, contentCheckOk: true }, client, vd);
      const status = data.playabilityStatus?.status;
      if (status === "OK") {
        const det = data.videoDetails || {};
        const adaptive = data.streamingData?.adaptiveFormats || [];
        const audio = adaptive.find((f) => f.itag === 140 && f.url) || adaptive.find((f) => String(f.mimeType || "").startsWith("audio/mp4") && f.url) || null;
        const videos = adaptive.filter((f) => String(f.mimeType || "").startsWith("video/mp4") && f.url && f.height).sort((a, b) => b.height - a.height);
        const thumbs = det.thumbnail?.thumbnails || [];
        return {
          client: client.name,
          ua: client.ua,
          id: videoId,
          title: det.title || "YouTube",
          author: det.author || "",
          duration: Number(det.lengthSeconds || 0),
          views: Number(det.viewCount || 0),
          isLive: Boolean(det.isLiveContent && !det.lengthSeconds),
          thumbnail: thumbs.length ? thumbs[thumbs.length - 1].url : "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg",
          audio: audio ? { url: audio.url, size: Number(audio.contentLength || 0), bitrate: audio.bitrate || 0 } : null,
          videos: videos.map((f) => ({ url: f.url, height: f.height, width: f.width, size: Number(f.contentLength || 0), label: f.qualityLabel || f.height + "p" }))
        };
      }
      lastError = new Error(humanError(status, data.playabilityStatus?.reason));
      lastError.status = status;
      if (status !== "LOGIN_REQUIRED") throw lastError;
    }
  }
  throw lastError || new Error("YouTube rechazó la solicitud");
}
export async function searchVideos(fetch, signal, query) {
  const vd = await visitorData(fetch, signal, false);
  let data = null;
  let lastError = null;
  for (const client of CLIENTS) {
    try {
      data = await innertube(fetch, signal, "search", { query }, client, vd);
      break;
    } catch (e) {
      lastError = e;
    }
  }
  if (!data) throw lastError || new Error("falló la búsqueda");
  const out = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node || out.length >= 10) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (typeof node === "object") {
      const r = node.compactVideoRenderer || node.videoRenderer;
      if (r?.videoId && !seen.has(r.videoId)) {
        seen.add(r.videoId);
        const thumbs = r.thumbnail?.thumbnails || [];
        out.push({
          id: r.videoId,
          title: textOf(r.title),
          author: textOf(r.shortBylineText) || textOf(r.longBylineText) || textOf(r.ownerText),
          durationText: textOf(r.lengthText),
          viewsText: textOf(r.viewCountText) || textOf(r.shortViewCountText),
          publishedText: textOf(r.publishedTimeText),
          thumbnail: thumbs.length ? thumbs[thumbs.length - 1].url : "https://i.ytimg.com/vi/" + r.videoId + "/hqdefault.jpg"
        });
      }
      for (const value of Object.values(node)) walk(value);
    }
  };
  walk(data);
  return out;
}
export default { parseVideoId, resolveVideo, searchVideos };
