// Pinterest: búsqueda de imágenes y resolución/descarga de pines (API web no oficial).
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
const BASE_HEADERS = {
  "user-agent": UA,
  "accept-language": "es-ES,es;q=0.9,en;q=0.8"
};

function pickMime(bytes, contentType = "") {
  const ct = String(contentType || "").toLowerCase();
  if (!bytes || bytes.length < 4) return ct.startsWith("image/") ? ct.split(";")[0] : "image/jpeg";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "RIFF" && String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === "WEBP") return "image/webp";
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "GIF8") return "image/gif";
  return ct.startsWith("image/") ? ct.split(";")[0] : "image/jpeg";
}

function pinHeaders(referer = "") {
  return {
    ...BASE_HEADERS,
    accept: "application/json, text/javascript, */*; q=0.01",
    "x-pinterest-appstate": "active",
    "x-requested-with": "XMLHttpRequest",
    ...(referer ? { referer } : {})
  };
}

async function fetchJson(fetch, signal, url, headers) {
  const res = await fetch(url, {
    signal,
    maxBytes: 2 * 1024 * 1024,
    timeoutMs: 25000,
    headers
  });
  if (!res.ok) throw new Error("Pinterest HTTP " + res.status);
  return JSON.parse(await res.text());
}

function cleanText(value, max = 160) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

export async function searchPinterest(fetch, signal, query, { size = "736x" } = {}) {
  const q = String(query || "").trim();
  if (!q) throw new Error("búsqueda vacía");
  const options = {
    article: "",
    appliedProductFilters: "---",
    price_max: null,
    price_min: null,
    query: q,
    scope: "pins",
    auto_correction_disabled: "",
    top_pin_id: "",
    filters: "",
    page_size: 25,
    bookmarks: [""]
  };
  const sourceUrl = "/search/pins/?q=" + encodeURIComponent(q);
  const url = "https://www.pinterest.com/resource/BaseSearchResource/get/?source_url="
    + encodeURIComponent(sourceUrl)
    + "&data=" + encodeURIComponent(JSON.stringify({ options, context: {} }));
  const json = await fetchJson(fetch, signal, url, {
    ...pinHeaders("https://www.pinterest.com" + sourceUrl),
    "x-pinterest-pws-handler": "www/search/[scope].js"
  });
  const results = json?.resource_response?.data?.results;
  if (!Array.isArray(results)) throw new Error("respuesta inválida de Pinterest");
  const items = [];
  const seen = new Set();
  for (const it of results) {
    if (!it || it.type !== "pin") continue;
    if (it.videos && it.videos.video_list && Object.keys(it.videos.video_list).length) continue;
    const imgs = it.images || {};
    const preferred = imgs[size] || imgs["736x"] || imgs["564x"] || imgs["474x"] || imgs["orig"];
    let imgUrl = preferred?.url || "";
    if (!imgUrl && imgs.orig?.url) imgUrl = imgs.orig.url;
    if (!/^https:\/\/i\.pinimg\.com\//.test(imgUrl)) continue;
    if (seen.has(imgUrl)) continue;
    seen.add(imgUrl);
    const id = String(it.id || "");
    items.push({
      id,
      url: imgUrl,
      width: Number(preferred?.width) || 0,
      height: Number(preferred?.height) || 0,
      title: cleanText(it.title || it.grid_title || it.description, 140),
      page: id ? "https://www.pinterest.com/pin/" + encodeURIComponent(id) + "/" : "https://www.pinterest.com/"
    });
  }
  return items;
}

export async function downloadPinterestImage(fetch, signal, url) {
  const res = await fetch(url, {
    signal,
    maxBytes: 12 * 1024 * 1024,
    timeoutMs: 25000,
    headers: {
      ...BASE_HEADERS,
      accept: "image/*,*/*;q=0.8",
      referer: "https://www.pinterest.com/"
    }
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  if (!res.bytes?.length) throw new Error("la imagen llegó vacía");
  return { bytes: res.bytes, mime: pickMime(res.bytes, res.headers?.["content-type"] || "") };
}

function extractPinId(raw) {
  const s = String(raw || "");
  let m = s.match(/\/pin\/(?:[^/?#]*--)?(\d{6,25})(?:[/?#]|$)/i);
  if (m) return m[1];
  m = s.match(/[?&](?:id|pin_id)=(\d{6,25})/i);
  if (m) return m[1];
  return "";
}

export async function resolvePinterestPin(fetch, signal, inputUrl) {
  let raw = String(inputUrl || "").trim();
  if (!raw) throw new Error("enlace vacío");
  if (!/^https?:\/\//i.test(raw)) raw = "https://" + raw;
  let id = extractPinId(raw);
  if (!id) {
    // Enlaces cortos (pin.it) o URLs con slug: seguir redirecciones.
    try {
      const res = await fetch(raw, {
        signal,
        redirect: "follow",
        maxBytes: 2 * 1024 * 1024,
        timeoutMs: 20000,
        headers: { ...BASE_HEADERS, accept: "text/html,application/xhtml+xml" }
      });
      const finalUrl = res.url || raw;
      id = extractPinId(finalUrl);
      if (!id) {
        const html = await res.text().catch(() => "");
        const link = html.match(/https?:\/\/(?:[a-z0-9-]+\.)?pinterest\.[a-z.]+\/pin\/[^"'\s<>]+/i);
        if (link) id = extractPinId(link[0]);
      }
    } catch (e) {
      if (signal?.aborted) throw e;
    }
  }
  if (!id) throw new Error("No se pudo leer el enlace del pin de Pinterest.");
  const pageUrl = "https://www.pinterest.com/pin/" + id + "/";
  let data = null;
  try {
    const url = "https://www.pinterest.com/resource/PinResource/get/?source_url="
      + encodeURIComponent("/pin/" + id + "/")
      + "&data=" + encodeURIComponent(JSON.stringify({ options: { id, field_set_key: "detailed" }, context: {} }));
    const json = await fetchJson(fetch, signal, url, {
      ...pinHeaders(pageUrl),
      "x-pinterest-pws-handler": "www/pin/[id].js"
    });
    const resp = json?.resource_response;
    if (resp?.error) throw new Error(resp.error.message || "Pin no encontrado");
    data = resp?.data || null;
  } catch (e) {
    if (signal?.aborted) throw e;
  }
  let title = "";
  let description = "";
  let author = "";
  let hasVideo = false;
  const images = [];
  if (data && data.id) {
    title = cleanText(data.title || data.grid_title, 160);
    description = cleanText(data.description || data.seo_alt_text, 400);
    author = cleanText(data.pinner?.full_name || data.pinner?.username, 80);
    if (data.videos && data.videos.video_list && Object.keys(data.videos.video_list).length) hasVideo = true;
    const imgs = data.images || {};
    for (const key of ["orig", "736x", "564x", "474x", "600x315", "236x"]) {
      const u = imgs[key]?.url;
      if (u && /^https:\/\/i\.pinimg\.com\//.test(u) && !images.includes(u)) images.push(u);
    }
  }
  if (!images.length) {
    // Respaldo con oEmbed público
    try {
      const url = "https://www.pinterest.com/oembed.json?url=" + encodeURIComponent(pageUrl);
      const json = await fetchJson(fetch, signal, url, { ...BASE_HEADERS, accept: "application/json" });
      if (json?.thumbnail_url) {
        images.push(json.thumbnail_url);
        if (!title) title = cleanText(json.title, 160);
        if (!author) author = cleanText(json.author_name, 80);
      }
    } catch (e) {
      if (signal?.aborted) throw e;
    }
  }
  if (!images.length) throw new Error("No se encontraron imágenes en ese pin de Pinterest.");
  return { id, page: pageUrl, title, description, author, images, hasVideo };
}
