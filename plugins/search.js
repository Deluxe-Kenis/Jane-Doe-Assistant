function decodeHtml(s) {
  return String(s || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ").trim();
}
function cleanUrl(raw) {
  let u = String(raw || "");
  const m = u.match(/[?&]uddg=([^&]+)/);
  if (m) {
    try { u = decodeURIComponent(m[1]); } catch {}
  }
  if (u.startsWith("//")) u = "https:" + u;
  return u;
}
async function fetchText(fetch, signal, url, opts = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        signal,
        maxBytes: opts.maxBytes || 512 * 1024,
        timeoutMs: opts.timeoutMs || 25000,
        headers: opts.headers || {}
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.text();
    } catch (e) {
      lastErr = e;
      if (signal?.aborted) throw e;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 700));
    }
  }
  throw lastErr;
}
async function cmdGoogle(ctx, query) {
  const { m, fetch, signal } = ctx;
  if (!query) return m.reply("Uso: #google <búsqueda>\nEjemplo: #google inteligencia artificial");
  const url = "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query);
  const html = await fetchText(fetch, signal, url, {
    maxBytes: 1024 * 1024,
    headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36", accept: "text/html" }
  });
  const re = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  const items = [];
  let m0;
  while ((m0 = re.exec(html)) && items.length < 6) {
    const link = cleanUrl(m0[1]);
    const title = decodeHtml(m0[2]);
    const snippet = decodeHtml(m0[3]);
    if (title && link) items.push({ title, snippet, link });
  }
  if (!items.length) return m.reply("No se encontraron resultados para \"" + query + "\".");
  const lines = ["*🔎 Búsqueda:* " + query, ""];
  items.forEach((it, i) => {
    lines.push((i + 1) + ". *" + it.title + "*");
    if (it.snippet) lines.push(it.snippet.slice(0, 220));
    lines.push(it.link);
    lines.push("");
  });
  await m.reply(lines.join("\n").trim());
}
async function cmdWiki(ctx, query) {
  const { m, fetch, signal } = ctx;
  if (!query) return m.reply("Uso: #wiki <tema>\nEjemplo: #wiki agujero negro");
  const url = "https://es.wikipedia.org/w/api.php?action=query&list=search&srsearch=" + encodeURIComponent(query) + "&format=json&srlimit=5&utf8=1";
  const data = JSON.parse(await fetchText(fetch, signal, url, { headers: { accept: "application/json", "user-agent": "JaneDoeAssistant/1.0" } }));
  const items = data?.query?.search || [];
  if (!items.length) return m.reply("No se encontraron artículos en Wikipedia para \"" + query + "\".");
  const lines = ["*📚 Wikipedia · " + query + "*", ""];
  items.forEach((it, i) => {
    lines.push((i + 1) + ". *" + it.title + "*");
    const snip = decodeHtml(String(it.snippet || "").replace(/<span class="searchmatch">|<\/span>/g, ""));
    if (snip) lines.push(snip.slice(0, 200));
    lines.push("https://es.wikipedia.org/wiki/" + encodeURIComponent(String(it.title).replace(/ /g, "_")));
    lines.push("");
  });
  await m.reply(lines.join("\n").trim());
}
async function cmdImdb(ctx, query) {
  const { m, fetch, signal } = ctx;
  if (!query) return m.reply("Uso: #imdb <película o serie>\nEjemplo: #imdb Interstellar");
  const url = "https://v3.sg.media-imdb.com/suggestion/x/" + encodeURIComponent(query.toLowerCase()) + ".json";
  const data = JSON.parse(await fetchText(fetch, signal, url, { headers: { accept: "application/json", "user-agent": "Mozilla/5.0" } }));
  const items = (data?.d || []).filter((x) => x && x.l).slice(0, 5);
  if (!items.length) return m.reply("No se encontraron resultados en IMDb para \"" + query + "\".");
  const lines = ["*🎬 IMDb · " + query + "*", ""];
  items.forEach((it, i) => {
    const parts = [it.y ? "(" + it.y + ")" : "", it.q || "", it.s || ""].filter(Boolean);
    lines.push((i + 1) + ". *" + it.l + "*" + (parts.length ? "\n" + parts.join(" · ") : ""));
    if (it.id && String(it.id).startsWith("tt")) lines.push("https://www.imdb.com/title/" + it.id + "/");
    lines.push("");
  });
  await m.reply(lines.join("\n").trim());
}
async function cmdLyrics(ctx, query) {
  const { m, fetch, signal } = ctx;
  if (!query) return m.reply("Uso: #letra <canción o artista>\nEjemplo: #letra bohemian rhapsody");
  const url = "https://lrclib.net/api/search?q=" + encodeURIComponent(query);
  const data = JSON.parse(await fetchText(fetch, signal, url, { maxBytes: 1024 * 1024, headers: { accept: "application/json", "user-agent": "JaneDoeAssistant/1.0" } }));
  const list = Array.isArray(data) ? data : [];
  const best = list.find((x) => x && x.plainLyrics) || list[0];
  if (!best) return m.reply("No se encontró la letra de \"" + query + "\".");
  const title = best.trackName || best.name || query;
  const artist = best.artistName || "";
  let lyrics = String(best.plainLyrics || "").trim();
  if (!lyrics) return m.reply("Se encontró *" + title + "* pero no tiene letra disponible.");
  const MAX = 3800;
  if (lyrics.length > MAX) lyrics = lyrics.slice(0, MAX).trimEnd() + "\n\n…(letra recortada)";
  await m.reply("*🎵 " + title + "*" + (artist && artist !== title ? "\n*Artista:* " + artist : "") + "\n\n" + lyrics);
}

function cleanCdata(s) {
  return String(s || "").replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "").trim();
}
async function cmdAnime(ctx, query) {
  const { m, fetch, signal } = ctx;
  if (!query) return m.reply("Uso: #anime <nombre>\nEjemplo: #anime naruto");
  const url = "https://kitsu.io/api/edge/anime?filter%5Btext%5D=" + encodeURIComponent(query) + "&page%5Blimit%5D=5";
  const data = JSON.parse(await fetchText(fetch, signal, url, { maxBytes: 1024 * 1024, headers: { accept: "application/vnd.api+json", "user-agent": "JaneDoeAssistant/1.0" } }));
  const items = Array.isArray(data?.data) ? data.data : [];
  if (!items.length) return m.reply("No se encontraron animes para \"" + query + "\".");
  const lines = ["*🌸 Anime · " + query + "*", ""];
  items.forEach((it, i) => {
    const a = it.attributes || {};
    const title = a.canonicalTitle || a.titles?.en_jp || a.titles?.en || "Sin título";
    const meta = [a.startDate ? a.startDate.slice(0, 4) : "", a.episodeCount ? a.episodeCount + " eps" : "", a.averageRating ? "★ " + a.averageRating : ""].filter(Boolean).join(" · ");
    lines.push((i + 1) + ". *" + title + "*" + (meta ? " (" + meta + ")" : ""));
    if (a.synopsis) lines.push(a.synopsis.replace(/\s+/g, " ").slice(0, 180) + (a.synopsis.length > 180 ? "…" : ""));
    lines.push("https://kitsu.io/anime/" + (a.slug || it.id));
    lines.push("");
  });
  await m.reply(lines.join("\n").trim());
}
async function cmdLibros(ctx, query) {
  const { m, fetch, signal } = ctx;
  if (!query) return m.reply("Uso: #libros <título o autor>\nEjemplo: #libros harry potter");
  const url = "https://openlibrary.org/search.json?q=" + encodeURIComponent(query) + "&limit=5&fields=title,author_name,first_publish_year,key,edition_count";
  const data = JSON.parse(await fetchText(fetch, signal, url, { maxBytes: 1024 * 1024, headers: { accept: "application/json", "user-agent": "JaneDoeAssistant/1.0" } }));
  const items = Array.isArray(data?.docs) ? data.docs : [];
  if (!items.length) return m.reply("No se encontraron libros para \"" + query + "\".");
  const lines = ["*📖 Libros · " + query + "*", ""];
  items.forEach((it, i) => {
    const authors = Array.isArray(it.author_name) ? it.author_name.slice(0, 2).join(", ") : "";
    const meta = [authors, it.first_publish_year ? String(it.first_publish_year) : "", it.edition_count ? it.edition_count + " ediciones" : ""].filter(Boolean).join(" · ");
    lines.push((i + 1) + ". *" + (it.title || "Sin título") + "*" + (meta ? "\n" + meta : ""));
    if (it.key) lines.push("https://openlibrary.org" + it.key);
    lines.push("");
  });
  await m.reply(lines.join("\n").trim());
}
async function cmdNoticias(ctx, query) {
  const { m, fetch, signal } = ctx;
  const q = query || "actualidad";
  const url = "https://news.google.com/rss/search?q=" + encodeURIComponent(q) + "&hl=es&gl=ES&ceid=ES:es";
  const xml = await fetchText(fetch, signal, url, { maxBytes: 1024 * 1024, headers: { accept: "application/rss+xml,application/xml,text/xml", "user-agent": "Mozilla/5.0" } });
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let mm;
  while ((mm = re.exec(xml)) && items.length < 6) {
    const it = mm[1];
    const title = decodeHtml(cleanCdata((it.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || ""));
    const link = cleanCdata((it.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || "");
    const src = decodeHtml(cleanCdata((it.match(/<source[^>]*>([\s\S]*?)<\/source>/) || [])[1] || ""));
    if (title) items.push({ title, link, src });
  }
  if (!items.length) return m.reply("No se encontraron noticias para \"" + q + "\".");
  const lines = ["*📰 Noticias · " + q + "*", ""];
  items.forEach((it, i) => {
    lines.push((i + 1) + ". *" + it.title + "*" + (it.src ? "\n_" + it.src + "_" : ""));
    if (it.link) lines.push(it.link);
    lines.push("");
  });
  await m.reply(lines.join("\n").trim());
}
async function cmdSignificado(ctx, query) {
  const { m, fetch, signal } = ctx;
  if (!query) return m.reply("Uso: #significado <palabra>\nEjemplo: #significado casa");
  const url = "https://es.wiktionary.org/w/api.php?action=query&prop=extracts&explaintext=1&titles=" + encodeURIComponent(query) + "&format=json&utf8=1&redirects=1";
  const data = JSON.parse(await fetchText(fetch, signal, url, { headers: { accept: "application/json", "user-agent": "JaneDoeAssistant/1.0" } }));
  const pages = data?.query?.pages || {};
  const page = Object.values(pages)[0];
  let text = String(page?.extract || "").trim();
  if (!text || text.includes("puede referirse a")) return m.reply("No se encontró el significado de \"" + query + "\" en Wikcionario.");
  text = text.replace(/\n{2,}/g, "\n").replace(/\n(={2,}[^\n]+={2,})\n/g, "\n*$1*\n").trim();
  if (text.length > 1600) text = text.slice(0, 1600).trimEnd() + "…";
  await m.reply("*📚 " + (page?.title || query) + "*\n\n" + text);
}

export default {
  name: "search",
  commands: ["google", "wiki", "imdb", "letra", "anime", "libros", "noticias", "significado"],
  aliases: ["buscar", "search", "wikipedia", "lyrics", "libro", "noticia"],
  category: "tools",
  description: "Búsquedas web, Wikipedia, IMDb, letras, anime, libros, noticias y diccionario",
  usage: "google <texto> | wiki <tema> | imdb <título> | letra <canción> | anime <nombre> | libros <título> | noticias <tema> | significado <palabra>",
  cooldownMs: 2500,
  timeoutMs: 60000,
  async run(ctx) {
    const cmd = String(ctx.m.command || "").toLowerCase();
    const input = String(ctx.args ?? (Array.isArray(ctx.argv) ? ctx.argv.join(" ") : "")).trim();
    try {
      if (cmd === "google" || cmd === "buscar" || cmd === "search") return await cmdGoogle(ctx, input);
      if (cmd === "wiki" || cmd === "wikipedia") return await cmdWiki(ctx, input);
      if (cmd === "imdb") return await cmdImdb(ctx, input);
      if (cmd === "letra" || cmd === "lyrics") return await cmdLyrics(ctx, input);
      if (cmd === "anime") return await cmdAnime(ctx, input);
      if (cmd === "libros" || cmd === "libro") return await cmdLibros(ctx, input);
      if (cmd === "noticias" || cmd === "noticia") return await cmdNoticias(ctx, input);
      if (cmd === "significado") return await cmdSignificado(ctx, input);
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      console.log("SEARCH-ERROR:" + cmd + " " + e.message);
      await ctx.m.reply("⚠️ No se pudo completar la búsqueda: " + e.message);
    }
  }
};
