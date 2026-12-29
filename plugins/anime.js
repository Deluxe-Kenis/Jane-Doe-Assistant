import { fetchRandomAnimeImage } from "../lib/anime-img.js";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
const A_BASE = "https://animeav1.com";
const JK_BASE = "https://jkanime.net";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function decodeHtml(s) {
  return String(s || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ").trim();
}
function slugFrom(input) {
  let s = String(input || "").trim();
  s = s.replace(/^https?:\/\/[^/]+\/media\//i, "").replace(/^\/+|\/+$/g, "");
  s = s.split(/[/?#]/)[0];
  return s.toLowerCase();
}
async function fetchText(fetch, signal, url, opts = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        signal,
        maxBytes: opts.maxBytes || 3 * 1024 * 1024,
        timeoutMs: opts.timeoutMs || 35000,
        headers: { "user-agent": UA, accept: opts.accept || "text/html,application/xhtml+xml", "accept-language": "es-ES,es;q=0.9,en;q=0.8", ...(opts.headers || {}) }
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.text();
    } catch (e) {
      lastErr = e;
      if (signal?.aborted) throw e;
      if (attempt === 0) await sleep(700);
    }
  }
  throw lastErr;
}
async function fetchImage(fetch, signal, url) {
  try {
    const res = await fetch(url, { signal, maxBytes: 8 * 1024 * 1024, timeoutMs: 30000, headers: { "user-agent": UA, accept: "image/*,*/*;q=0.8", referer: A_BASE + "/" } });
    if (res.ok && res.bytes?.length) return res.bytes;
  } catch (e) {
    if (signal?.aborted) throw e;
  }
  return null;
}
function parseBlocks(section) {
  const out = {};
  const reLang = /(SUB|DUB):\[([\s\S]*?)\]/g;
  let m;
  while ((m = reLang.exec(section))) {
    const arr = [];
    const reSrv = /\{server:"([^"]+)",url:"([^"]+)"\}/g;
    let s;
    while ((s = reSrv.exec(m[2]))) arr.push({ server: s[1], url: s[2].replace(/\\\//g, "/") });
    out[m[1]] = arr;
  }
  return out;
}
async function cmdAnimeSearch(ctx, q) {
  const { m, fetch, signal, usedPrefix } = ctx;
  if (!q) return m.reply("Uso: #anime <nombre>\nEjemplo: #anime naruto");
  const html = await fetchText(fetch, signal, A_BASE + "/catalogo?search=" + encodeURIComponent(q));
  const items = [];
  const seen = new Set();
  const re = /href="(\/media\/[^"#?]+)"[^>]*><span class="sr-only">Ver ([^<]+)<\/span>/g;
  let mm;
  while ((mm = re.exec(html)) && items.length < 8) {
    const slug = mm[1].split("/").pop();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    items.push({ slug, title: decodeHtml(mm[2]) });
  }
  if (!items.length) return m.reply("No se encontraron animes para \"" + q + "\".");
  const p = usedPrefix || "#";
  const lines = ["*🌸 Anime · " + q + "*", ""];
  items.forEach((it, i) => {
    lines.push((i + 1) + ". *" + it.title + "*");
    lines.push("`" + p + "animeinfo " + it.slug + "`");
    lines.push("");
  });
  lines.push("_Usa la info para ver episodios y descargas._");
  await m.reply(lines.join("\n"));
}
async function cmdAnimeInfo(ctx, input) {
  const { m, fetch, signal, usedPrefix } = ctx;
  const slug = slugFrom(input);
  if (!slug) return m.reply("Uso: #animeinfo <slug>\nEjemplo: #animeinfo naruto");
  const url = A_BASE + "/media/" + slug;
  const html = await fetchText(fetch, signal, url);
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
  const title = h1 ? decodeHtml(h1[1]) : slug;
  const jp = html.match(/<h2[^>]*>([\s\S]*?)<\/h2>/);
  const metaMatch = html.match(/<div class="flex flex-wrap items-center gap-2 text-sm">([\s\S]*?)<\/div>/);
  const metaParts = metaMatch ? [...metaMatch[1].matchAll(/<span>([^<]+)<\/span>/g)].map((x) => decodeHtml(x[1])).filter((x) => x !== "•") : [];
  const genres = [...html.matchAll(/href="\/catalogo\?genre=[^"]+"[^>]*>([^<]+)<\/a>/g)].map((x) => decodeHtml(x[1])).slice(0, 6);
  const syn = html.match(/class="entry[^"]*"[^>]*>([\s\S]*?)<\/div>/);
  const synopsis = syn ? decodeHtml(syn[1]).slice(0, 600) : "";
  const epM = html.match(/episodesCount:(\d+)/);
  const scoreM = html.match(/score:([\d.]+)/);
  const coverM = html.match(/src="(https:\/\/cdn\.animeav1\.com\/covers\/[^"]+)"/) || html.match(/src="(https:\/\/cdn\.animeav1\.com\/backdrops\/[^"]+)"/);
  const p = usedPrefix || "#";
  const lines = [
    "*🌸 " + title + "*" + (jp ? "\n_" + decodeHtml(jp[1]) + "_" : ""),
    "",
    metaParts.length ? "*Datos:* " + metaParts.join(" · ") : "",
    epM ? "*Episodios:* " + epM[1] : "",
    scoreM ? "*Puntuación:* ★ " + scoreM[1] : "",
    genres.length ? "*Géneros:* " + genres.join(", ") : "",
    "",
    synopsis || "_Sin sinopsis._",
    "",
    "*Ver online:* " + url,
    "*Episodios:* `" + p + "animeeps " + slug + "`",
    "*Episodio 1:* `" + p + "animeep " + slug + " 1`"
  ].filter((x) => x !== undefined && x !== null).join("\n").replace(/\n{3,}/g, "\n\n");
  const bytes = coverM ? await fetchImage(fetch, signal, coverM[1]) : null;
  if (bytes) await m.reply({ type: "image", media: bytes, mimetype: "image/jpeg", caption: lines });
  else await m.reply(lines);
}
async function cmdAnimeEps(ctx, input) {
  const { m, fetch, signal, usedPrefix } = ctx;
  const parts = String(input || "").trim().split(/\s+/);
  const slug = slugFrom(parts[0]);
  const page = Math.max(1, parseInt(parts[1], 10) || 1);
  if (!slug) return m.reply("Uso: #animeeps <slug> [página]\nEjemplo: #animeeps naruto");
  const html = await fetchText(fetch, signal, A_BASE + "/media/" + slug);
  const titleM = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
  const title = titleM ? decodeHtml(titleM[1]) : slug;
  const nums = [];
  for (const mm of html.matchAll(/\{id:\d+,number:(\d+)\}/g)) nums.push(Number(mm[1]));
  let total = Number((html.match(/episodesCount:(\d+)/) || [])[1] || 0);
  if (!nums.length && total > 0) for (let i = 1; i <= total; i++) nums.push(i);
  const uniq = [...new Set(nums)].sort((a, b) => a - b);
  if (!uniq.length) return m.reply("No se encontraron episodios para *" + title + "*.");
  const PAGE = 50;
  const pages = Math.max(1, Math.ceil(uniq.length / PAGE));
  const pg = Math.min(page, pages);
  const slice = uniq.slice((pg - 1) * PAGE, pg * PAGE);
  const p = usedPrefix || "#";
  const lines = [
    "*📺 " + title + " · Episodios* (" + uniq.length + ")",
    "Página " + pg + "/" + pages,
    "",
    slice.join(", "),
    "",
    "Usa: `" + p + "animeep " + slug + " <número>`",
    pages > 1 ? "Otra página: `" + p + "animeeps " + slug + " " + (pg < pages ? pg + 1 : 1) + "`" : ""
  ].filter(Boolean);
  await m.reply(lines.join("\n"));
}
async function cmdAnimeEp(ctx, input) {
  const { m, fetch, signal } = ctx;
  const parts = String(input || "").trim().split(/\s+/);
  let slug = slugFrom(parts[0]);
  let ep = parts[1];
  if (!ep) {
    const urlM = String(input || "").match(/\/media\/([^/]+)\/(\d+)/);
    if (urlM) { slug = urlM[1]; ep = urlM[2]; }
  }
  if (!slug || !ep) return m.reply("Uso: #animeep <slug> <episodio>\nEjemplo: #animeep naruto 1");
  const url = A_BASE + "/media/" + encodeURIComponent(slug) + "/" + encodeURIComponent(ep);
  const html = await fetchText(fetch, signal, url);
  const titleM = html.match(/<title>([^<]+)<\/title>/);
  const title = titleM ? decodeHtml(titleM[1]).replace(/\s*-\s*AnimeAV1\s*$/i, "") : slug + " " + ep;
  const embM = html.match(/embeds:\{([\s\S]*?)\},downloads:\{([\s\S]*?)\}\},uses:/);
  if (!embM) return m.reply("No se encontraron servidores para ese episodio.");
  const embeds = parseBlocks(embM[1]);
  const downloads = parseBlocks(embM[2]);
  const lines = ["*▶️ " + title + "*", ""];
  for (const lang of ["SUB", "DUB"]) {
    if (embeds[lang]?.length) {
      lines.push("*Ver " + lang + ":*");
      embeds[lang].slice(0, 5).forEach((s) => lines.push("• " + s.server + ": " + s.url));
      lines.push("");
    }
  }
  for (const lang of ["SUB", "DUB"]) {
    if (downloads[lang]?.length) {
      lines.push("*Descargar " + lang + ":*");
      downloads[lang].slice(0, 4).forEach((s) => lines.push("• " + s.server + ": " + s.url));
      lines.push("");
    }
  }
  lines.push("_Fuente: AnimeAV1_");
  await m.reply(lines.join("\n").trim());
}
async function cmdAnimeLatest(ctx) {
  const { m, fetch, signal, usedPrefix } = ctx;
  const html = await fetchText(fetch, signal, A_BASE + "/");
  const items = [];
  const seen = new Set();
  const re = /href="(\/media\/[^"#?]+\/\d+)"[^>]*><span class="sr-only">Ver ([^<]+)<\/span>/g;
  let mm;
  while ((mm = re.exec(html)) && items.length < 10) {
    const href = mm[1];
    if (seen.has(href)) continue;
    seen.add(href);
    const mSlugEp = href.match(/\/media\/([^/]+)\/(\d+)/);
    if (!mSlugEp) continue;
    items.push({ slug: mSlugEp[1], ep: mSlugEp[2], title: decodeHtml(mm[2]) });
  }
  if (!items.length) return m.reply("No se encontraron episodios recientes.");
  const p = usedPrefix || "#";
  const lines = ["*🆕 Últimos episodios · AnimeAV1*", ""];
  items.forEach((it, i) => {
    lines.push((i + 1) + ". *" + it.title + "*");
    lines.push("`" + p + "animeep " + it.slug + " " + it.ep + "`");
  });
  await m.reply(lines.join("\n"));
}
async function cmdJkSearch(ctx, q) {
  const { m, fetch, signal } = ctx;
  if (!q) return m.reply("Uso: #jkanime <nombre>\nEjemplo: #jkanime naruto");
  const html = await fetchText(fetch, signal, JK_BASE + "/buscar/" + encodeURIComponent(q));
  const items = [];
  const seen = new Set();
  const re = /<h5><a[^>]*href="https:\/\/jkanime\.net\/([^"\/]+)\/"[^>]*>([^<]+)<\/a><\/h5>/g;
  let mm;
  while ((mm = re.exec(html)) && items.length < 8) {
    if (seen.has(mm[1])) continue;
    seen.add(mm[1]);
    items.push({ slug: mm[1], title: decodeHtml(mm[2]) });
  }
  if (!items.length) return m.reply("No se encontraron resultados en JKAnime para \"" + q + "\".");
  const lines = ["*🌸 JKAnime · " + q + "*", ""];
  items.forEach((it, i) => {
    lines.push((i + 1) + ". *" + it.title + "*");
    lines.push(JK_BASE + "/" + it.slug + "/");
  });
  lines.push("", "_Usa:_ #jkep <slug> <episodio>");
  await m.reply(lines.join("\n"));
}
async function cmdJkEp(ctx, input) {
  const { m, fetch, signal } = ctx;
  const parts = String(input || "").trim().split(/\s+/);
  const slug = slugFrom(parts[0]);
  const ep = parts[1];
  if (!slug || !ep) return m.reply("Uso: #jkep <slug> <episodio>\nEjemplo: #jkep naruto 1");
  const url = JK_BASE + "/" + encodeURIComponent(slug) + "/" + encodeURIComponent(ep) + "/";
  const html = await fetchText(fetch, signal, url);
  const urls = [];
  const seen = new Set();
  const re = /<iframe[^>]+src="(https:\/\/jkanime\.net\/jkplayer\/[^"]+)"/g;
  let mm;
  while ((mm = re.exec(html)) && urls.length < 6) {
    const u = mm[1].replace(/&amp;/g, "&");
    if (seen.has(u)) continue;
    seen.add(u);
    urls.push(u);
  }
  if (!urls.length) return m.reply("No se encontraron reproductores para ese episodio.");
  const lines = ["*▶️ JKAnime · " + slug + " ep " + ep + "*", ""];
  urls.forEach((u, i) => lines.push((i + 1) + ". " + u));
  lines.push("", "_Fuente: JKAnime_");
  await m.reply(lines.join("\n"));
}

const ANIME_IMG_CMDS = {
  waifu: { category: "waifu", label: "Waifu", next: "waifu" },
  neko: { category: "neko", label: "Neko", next: "neko" },
  loli: { category: "loli", label: "Loli", next: "loli" },
  tomboy: { category: "tomboy", label: "Tomboy", next: "tomboy" },
  femboy: { category: "femboy", label: "Femboy", next: "femboy" },
  animefoto: { category: "random", label: "Anime aleatorio", next: "animefoto" },
  imganime: { category: "random", label: "Anime aleatorio", next: "animefoto" },
  randomanime: { category: "random", label: "Anime aleatorio", next: "animefoto" },
  randomwaifu: { category: "waifu", label: "Waifu", next: "waifu" }
};

async function cmdAnimeImage(ctx, spec) {
  const { m, fetch, signal, usedPrefix, config } = ctx;
  const prefix = usedPrefix || "#";
  const info = spec || ANIME_IMG_CMDS.animefoto;
  const img = await fetchRandomAnimeImage(fetch, signal, { category: info.category });
  const caption = [
    "*🌸 Imagen aleatoria · " + info.label + "*",
    img.artist ? "_Artista:_ " + img.artist : "",
    img.source ? "_Fuente:_ " + img.source : "",
    "",
    "Toca *⏭️ Siguiente* para ver otra."
  ].filter((x) => x !== "").join("\n");
  const buttons = [
    { type: "quick_reply", display_text: "⏭️ Siguiente", id: prefix + info.next },
    { type: "quick_reply", display_text: "📋 Menú anime", id: prefix + "menu anime" }
  ];
  try {
    await m.buttons({
      media: img.bytes,
      title: info.label,
      subtitle: img.source ? "Imagen de " + img.source : "",
      footer: config?.bot?.name || "Jane Doe Assistant",
      body: caption,
      buttons
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    await m.reply({
      type: "image",
      media: img.bytes,
      mimetype: img.mime || "image/png",
      caption: caption + "\n\n_Otra:_ `" + prefix + info.next + "`"
    });
  }
}

export default {
  name: "anime",
  commands: ["anime", "animeinfo", "animeeps", "animeep", "animelatest", "jkanime", "jkep", "waifu", "neko", "loli", "tomboy", "femboy", "animefoto"],
  aliases: ["animesearch", "animever", "animeepisodios", "animelatino", "jks", "jke", "imganime", "randomanime", "randomwaifu"],
  category: "anime",
  description: "Búsqueda, información, episodios, descargas e imágenes aleatorias de anime (AnimeAV1 y JKAnime)",
  usage: "anime <nombre> | animeinfo <slug> | animeeps <slug> [pág] | animeep <slug> <ep> | animelatest | jkanime <nombre> | jkep <slug> <ep> | waifu | neko | loli | tomboy | femboy | animefoto",
  cooldownMs: 2500,
  timeoutMs: 90000,
  async run(ctx) {
    const cmd = String(ctx.m.command || "").toLowerCase();
    const input = String(ctx.args ?? (Array.isArray(ctx.argv) ? ctx.argv.join(" ") : "")).trim();
    try {
      if (ANIME_IMG_CMDS[cmd]) return await cmdAnimeImage(ctx, ANIME_IMG_CMDS[cmd]);
      if (cmd === "anime" || cmd === "animesearch" || cmd === "buscanime") return await cmdAnimeSearch(ctx, input);
      if (cmd === "animeinfo" || cmd === "animever") return await cmdAnimeInfo(ctx, input);
      if (cmd === "animeeps" || cmd === "animeepisodios") return await cmdAnimeEps(ctx, input);
      if (cmd === "animeep" || cmd === "animeverep" || cmd === "animeplay") return await cmdAnimeEp(ctx, input);
      if (cmd === "animelatest" || cmd === "animelatino" || cmd === "animenew") return await cmdAnimeLatest(ctx);
      if (cmd === "jkanime" || cmd === "jks") return await cmdJkSearch(ctx, input);
      if (cmd === "jkep" || cmd === "jke") return await cmdJkEp(ctx, input);
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      console.log("ANIME-ERROR:" + cmd + " " + e.message);
      await ctx.m.reply("⚠️ Error en " + cmd + ": " + e.message);
    }
  }
};
