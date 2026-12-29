const BASE = "https://www.tiktok.com";
const TIKWM = "https://www.tikwm.com/api";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const SCRIPT = /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application\/json">([\s\S]*?)<\/script>/;
const VIDEO = /\/video\/(\d{6,25})/;
let cookie = null;
const sleep = (ms) => new Promise((resolve2) => setTimeout(resolve2, ms));
const clean = (value) => typeof value === "string" ? value.replace(/\\u002F/g, "/").replace(/\\\//g, "/") : value;
async function request(url, options = {}) {
  const response = await fetch(url, {
    redirect: "follow",
    ...options,
    headers: {
      "user-agent": UA,
      "accept-language": "en-US,en;q=0.9",
      accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      ...cookie ? { cookie } : {},
      ...options.headers || {}
    },
    timeoutMs: options.timeout || 2e4,
    signal: options.signal
  });
  return response;
}
async function ttwid(signal) {
  if (cookie) return cookie;
  cookie = "";
  try {
    const response = await request(`${BASE}/`, { signal });
    const list = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
    const value = list.map((item) => item.split(";")[0]).find((item) => item.startsWith("ttwid="));
    if (value) cookie = value;
  } catch {
    cookie = "";
  }
  return cookie;
}
async function html(url, signal) {
  let last;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await ttwid(signal);
      const response = await request(url, { signal });
      if (response.status === 404) throw Object.assign(new Error("not found"), { code: 404 });
      if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { code: response.status });
      return await response.text();
    } catch (error) {
      last = error;
      if (signal?.aborted || error.code === 404) throw error;
      if (attempt < 2) await sleep(600 * (attempt + 1));
    }
  }
  throw last;
}
function universal(source) {
  const match = SCRIPT.exec(source);
  if (!match) throw new Error("page data not found");
  return JSON.parse(match[1])["__DEFAULT_SCOPE__"];
}
const urls = (list) => {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((item) => clean(typeof item === "string" ? item : item?.url || item?.Url)).filter((item) => typeof item === "string" && /^https?:\/\//.test(item)))];
};
function videoInfo(item) {
  const video = item.video || {};
  const images = Array.isArray(item.imagePost?.images) ? item.imagePost.images.map((image) => ({ url: urls(image?.imageURL?.urlList)[0] || null })).filter((image) => image.url) : [];
  return {
    desc: item.desc || "",
    music: item.music ? { title: item.music.title || null, url: clean(item.music.playUrl) || null } : null,
    video: {
      url: null,
      cover: urls(video.cover ? [video.cover] : [])[0] || null
    },
    images
  };
}
async function resolve(url, signal) {
  const value = String(url).trim();
  if (/^https?:\/\/(vm|vt)\.tiktok\.com\//i.test(value)) {
    const response = await request(value, { method: "GET", signal });
    return response.url || value;
  }
  return value;
}
const tikwmRequest = async (target, signal) => {
  const response = await request(`${TIKWM}/?url=${encodeURIComponent(target)}`, {
    headers: { referer: "https://www.tikwm.com/", accept: "application/json" },
    timeout: 3e4,
    signal
  });
  if (!response.ok) throw new Error(`tikwm HTTP ${response.status}`);
  const payload = await response.json();
  if (Number(payload.code || 0) !== 0 || !payload.data) throw new Error(payload.msg || "falló tikwm");
  return payload.data;
};
async function mirrorVideo(url, signal) {
  try {
    const data = await tikwmRequest(url, signal);
    const play = typeof data.play === "string" ? data.play : typeof data.hdplay === "string" ? data.hdplay : typeof data.wmplay === "string" ? data.wmplay : null;
    return { play };
  } catch {
    return null;
  }
}
export async function download(url, signal) {
  const target = await resolve(url, signal);
  const idMatch = target.match(VIDEO) || target.match(/[?&](?:item_id|itemId|video_id)=(\d{6,25})/);
  const id = idMatch ? idMatch[1] : null;
  if (!id) throw new Error("no se encontró el ID del video");
  let item = null;
  try {
    const scope = universal(await html(`${BASE}/@i/video/${id}?lang=en`, signal));
    const detail = scope["webapp.video-detail"];
    if (detail && Number(detail.statusCode || 0) === 0 && detail.itemInfo?.itemStruct) item = detail.itemInfo.itemStruct;
  } catch {
  }
  if (!item) {
    const mirror2 = await tikwmRequest(target, signal);
    const info2 = mirror2 || {};
    return {
      desc: info2.title || "",
      music: info2.music ? { title: info2.music, url: typeof info2.music === "string" ? info2.music : null } : null,
      video: {
        url: info2.play || null,
        cover: info2.cover || null
      },
      images: []
    };
  }
  const info = videoInfo(item);
  const mirror = await mirrorVideo(target, signal);
  if (mirror?.play) info.video.url = mirror.play;
  return info;
}
