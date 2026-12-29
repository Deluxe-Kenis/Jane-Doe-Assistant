import { searchPinterest, resolvePinterestPin, downloadPinterestImage } from "../lib/pinterest.js";

function shuffle(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
function isPinterestUrl(text) {
  const s = String(text || "").trim();
  if (!s) return false;
  return /(?:^|\s)(?:https?:\/\/)?(?:[a-z0-9-]+\.)*pin\.it\/\S+/i.test(s)
    || /(?:^|\s)(?:https?:\/\/)?(?:[a-z0-9-]+\.)*pinterest\.[a-z.]+\/pin\/\S+/i.test(s);
}
function extractUrl(text) {
  const m = String(text || "").match(/https?:\/\/[^\s<>"']+|(?:[a-z0-9-]+\.)*(?:pin\.it|pinterest\.[a-z.]+)\/[^\s<>"']+/i);
  return m ? m[0] : String(text || "").trim();
}
function albumCount(config) {
  const n = Number(config?.pinterest?.albumCount ?? 6);
  if (!Number.isFinite(n)) return 6;
  return Math.max(2, Math.min(10, Math.floor(n)));
}

async function collectImages(fetch, signal, candidates, count) {
  const pool = shuffle(candidates);
  const results = [];
  let next = 0;
  async function worker() {
    while (next < pool.length && results.length < count) {
      const item = pool[next++];
      try {
        const img = await downloadPinterestImage(fetch, signal, item.url);
        if (img?.bytes?.length > 1000) {
          results.push({ bytes: img.bytes, mime: img.mime, title: item.title, page: item.page });
        }
      } catch (e) {
        if (signal?.aborted) throw e;
      }
    }
  }
  const workers = Math.min(3, pool.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results.slice(0, count);
}

async function cmdSearch(ctx, query) {
  const { m, fetch, signal, config } = ctx;
  const items = await searchPinterest(fetch, signal, query, { size: "736x" });
  if (!items.length) {
    await m.reply("No se encontraron imágenes en Pinterest para \"" + query + "\".");
    return;
  }
  const want = albumCount(config);
  const images = await collectImages(fetch, signal, items, want);
  if (!images.length) throw new Error("no se pudieron descargar las imágenes");
  const albumItems = images.map((img) => ({
    type: "image",
    media: img.bytes,
    mimetype: img.mime || "image/jpeg"
  }));
  const caption = "*📌 Pinterest · " + query + "*\n_" + images.length + " imagen" + (images.length === 1 ? "" : "es") + " aleatoria" + (images.length === 1 ? "" : "s") + "_";
  const res = await m.album(albumItems, { caption });
  if (!res || !res.sent) throw new Error("no se pudo enviar el álbum");
  if (res.failed) console.log("PINTEREST-ALBUM-PARCIAL:" + res.sent + "/" + (res.sent + res.failed));
}

async function cmdDownload(ctx, input) {
  const { m, fetch, signal } = ctx;
  const url = extractUrl(input);
  const pin = await resolvePinterestPin(fetch, signal, url);
  let downloaded = null;
  let lastErr = null;
  for (const imgUrl of pin.images) {
    try {
      const img = await downloadPinterestImage(fetch, signal, imgUrl);
      if (img?.bytes?.length) { downloaded = img; break; }
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e;
    }
  }
  if (!downloaded) throw lastErr || new Error("no se pudo descargar la imagen del pin");
  const lines = ["*📌 Pinterest*"];
  if (pin.title) lines.push("*" + pin.title + "*");
  if (pin.author) lines.push("_Autor: " + pin.author + "_");
  if (pin.description && pin.description !== pin.title) lines.push(pin.description.slice(0, 300));
  if (pin.hasVideo) lines.push("_Miniatura del video del pin_");
  lines.push(pin.page);
  const caption = lines.join("\n");
  await m.reply({
    type: "image",
    media: downloaded.bytes,
    mimetype: downloaded.mime || "image/jpeg",
    caption
  });
}

export default {
  name: "pinterest",
  commands: ["pinterest", "pindl"],
  aliases: ["pin", "pinterestdl", "pinsearch", "pint"],
  category: "download",
  description: "Busca imágenes en Pinterest (las envía en álbum) o descarga un pin por enlace",
  usage: "pinterest <búsqueda> | pinterest <enlace> | pindl <enlace>",
  cooldownMs: 8000,
  timeoutMs: 180000,
  async run(ctx) {
    const { m, argv, command, usedPrefix } = ctx;
    const prefix = usedPrefix || "#";
    const cmd = String(command || m.command || "").toLowerCase();
    const input = String(ctx.args ?? (Array.isArray(argv) ? argv.join(" ") : "")).trim();
    try {
      if (cmd === "pindl" || cmd === "pinterestdl") {
        if (!input) return m.reply("Uso: `" + prefix + "pindl <enlace de Pinterest>`");
        return await cmdDownload(ctx, input);
      }
      if (!input) {
        return m.reply(
          "Uso:\n" +
          "• `" + prefix + "pinterest <búsqueda>` — busca imágenes y las envía en un álbum\n" +
          "• `" + prefix + "pinterest <enlace>` o `" + prefix + "pindl <enlace>` — descarga un pin\n\n" +
          "Ejemplos: `" + prefix + "pinterest anime aesthetic` · `" + prefix + "pindl https://pin.it/...`"
        );
      }
      if (isPinterestUrl(input)) return await cmdDownload(ctx, input);
      return await cmdSearch(ctx, input);
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      console.log("PINTEREST-ERROR:" + cmd + " " + (e?.message || e));
      await m.reply("⚠️ Error en Pinterest: " + e.message);
    }
  }
};
