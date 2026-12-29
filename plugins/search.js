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
  const res = await fetch(url, {
    signal,
    maxBytes: opts.maxBytes || 512 * 1024,
    timeoutMs: opts.timeoutMs || 25000,
    headers: opts.headers || {}
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return await res.text();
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
export default {
  name: "search",
  commands: ["google", "wiki", "imdb", "letra"],
  aliases: ["buscar", "search", "wikipedia", "lyrics"],
  category: "tools",
  description: "Búsquedas web, Wikipedia, IMDb y letras de canciones",
  usage: "google <texto> | wiki <tema> | imdb <título> | letra <canción>",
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
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      console.log("SEARCH-ERROR:" + cmd + " " + e.message);
      await ctx.m.reply("⚠️ No se pudo completar la búsqueda: " + e.message);
    }
  }
};
