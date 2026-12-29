import * as os from "mbjs:os";
import * as std from "mbjs:std";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (p) => "'" + String(p).replace(/'/g, "'\\''") + "'";

function makeTempDir(baseDir) {
  for (const base of [baseDir || ".", std.getenv?.("TMPDIR"), "/tmp"]) {
    if (!base) continue;
    const [dir] = os.mkdtemp(String(base).replace(/\/+$/, "") + "/.takashi-tools-XXXXXX");
    if (dir) return dir;
  }
  throw new Error("no se pudo crear carpeta temporal");
}
async function curlText(ctx, { method = "GET", url, headers = {}, body = null, timeoutMs = 45000, maxBytes = 2 * 1024 * 1024 }) {
  const dir = makeTempDir(ctx.config?.baseDir || ".");
  const cfg = dir + "/curl.cfg", out = dir + "/out", err = dir + "/err", exit = dir + "/exit";
  try {
    const lines = ["request = " + JSON.stringify(method), "url = " + JSON.stringify(url), "location", "silent", "show-error", "connect-timeout = 15", "max-time = " + Math.max(5, Math.round(timeoutMs / 1000))];
    for (const [k, v] of Object.entries(headers)) lines.push("header = " + JSON.stringify(k + ": " + v));
    if (body != null) {
      const bp = dir + "/body";
      std.writeFile(bp, body);
      lines.push("data-binary = " + JSON.stringify("@" + bp));
    }
    std.writeFile(cfg, lines.join("\n") + "\n");
    const args = [cfg, out, err, exit].map(q).join(" ");
    const wrapper = "sh -c '(command -v curl >/dev/null 2>&1 || exit 127; curl -K \"$1\" -o \"$2\" 2>\"$3\"); echo $? > \"$4\"' _ " + args + " >/dev/null 2>&1 &";
    const proc = std.popen(wrapper, "r");
    if (!proc) throw new Error("no se pudo iniciar curl");
    proc.readAsString();
    proc.close();
    const deadline = Date.now() + timeoutMs + 10000;
    let codeRaw = null;
    while (Date.now() < deadline) {
      if (ctx.signal?.aborted) throw ctx.signal.reason instanceof Error ? ctx.signal.reason : new Error("cancelado");
      codeRaw = std.loadFile(exit);
      if (codeRaw != null && String(codeRaw).trim() !== "") break;
      codeRaw = null;
      await sleep(120);
    }
    if (codeRaw == null) throw new Error("tiempo agotado en la petición");
    const code = Number.parseInt(String(codeRaw).trim(), 10);
    if (code === 127) throw new Error("falta curl en el servidor");
    if (code !== 0) throw new Error("curl falló (código " + code + ") " + String(std.loadFile(err) || "").trim().slice(0, 150));
    const raw = std.loadFile(out);
    if (raw == null) throw new Error("respuesta vacía");
    if (raw.length > maxBytes) throw new Error("la respuesta es demasiado grande");
    return raw;
  } finally {
    for (const n of ["curl.cfg", "out", "err", "exit", "body"]) os.remove(dir + "/" + n);
    os.remove(dir);
  }
}
async function fetchText(fetch, signal, url, opts = {}) {
  const res = await fetch(url, {
    signal,
    maxBytes: opts.maxBytes || 1024 * 1024,
    timeoutMs: opts.timeoutMs || 30000,
    headers: opts.headers || {}
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return await res.text();
}
async function fetchImage(fetch, signal, url, opts = {}) {
  const res = await fetch(url, {
    signal,
    maxBytes: opts.maxBytes || 12 * 1024 * 1024,
    timeoutMs: opts.timeoutMs || 60000,
    headers: { ...opts.headers, accept: opts.accept || "image/*,*/*;q=0.8" }
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  if (res.bytes?.length) return { bytes: res.bytes, type: res.headers?.["content-type"] || opts.mime || "image/png" };
  if (res.path) {
    const [st] = os.stat(res.path);
    const file = std.open(res.path, "rb");
    if (!file) throw new Error("no se pudo leer la imagen descargada");
    try {
      const bytes = new Uint8Array(file.readAsArrayBuffer(st.size));
      return { bytes, type: opts.mime || "image/png" };
    } finally { file.close(); res.release?.(); }
  }
  throw new Error("la respuesta no contenía una imagen");
}
function normalizeUrl(raw) {
  let u = String(raw || "").trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try { new URL(u); } catch { return ""; }
  return u;
}
async function cmdSsweb(ctx, input) {
  const { m, fetch, signal } = ctx;
  const url = normalizeUrl(input);
  if (!url) return m.reply("Uso: #ssweb <enlace>\nEjemplo: #ssweb https://example.com");
  const api = "https://api.microlink.io/?url=" + encodeURIComponent(url) + "&screenshot=true&meta=false&embed=screenshot.url&viewport.width=1280&viewport.height=720";
  const img = await fetchImage(fetch, signal, api, { mime: "image/png", timeoutMs: 60000 });
  await m.reply({ type: "image", media: img.bytes, mimetype: img.type.startsWith("image/") ? img.type : "image/png", caption: "*📸 Captura de:* " + url });
}
async function cmdTranslate(ctx, input) {
  const { m, fetch, signal } = ctx;
  if (!input) return m.reply("Uso: #tr <texto> (traduce al español)\nO: #tr <idioma> <texto> (ej: #tr en hola mundo)");
  const LANGS = new Set(["es", "en", "pt", "fr", "it", "de", "ja", "ko", "ru", "zh", "ar", "hi", "id", "tr", "nl", "pl", "sv", "uk"]);
  let target = "es", text = input;
  const first = input.match(/^([a-zA-Z]{2})(?:\s+([\s\S]+))?$/);
  if (first && LANGS.has(first[1].toLowerCase()) && first[2]) {
    target = first[1].toLowerCase();
    text = first[2].trim();
  }
  if (!text) return m.reply("Escribe el texto a traducir.");
  const explicitLang = !!first && LANGS.has(first[1].toLowerCase()) && !!first[2];
  const query = text.slice(0, 1200);
  const ask = async (lp) => {
    const url = "https://api.mymemory.translated.net/get?q=" + encodeURIComponent(query) + "&langpair=" + encodeURIComponent(lp);
    const data = JSON.parse(await fetchText(fetch, signal, url, { headers: { accept: "application/json", "user-agent": "JaneDoeAssistant/1.0" } }));
    const translated = String(data?.responseData?.translatedText || "");
    if (!translated || /SELECT TWO DISTINCT|INVALID LANGUAGE|MYMEMORY WARNING/i.test(translated)) {
      throw new Error(translated || String(data?.responseDetails || "sin respuesta de traducción"));
    }
    return { translated, detected: data?.responseData?.detectedLanguage || "" };
  };
  let res;
  let usedTarget = target;
  try {
    res = await ask("Autodetect|" + target);
  } catch (e) {
    if (explicitLang) throw e;
    usedTarget = target === "es" ? "en" : "es";
    res = await ask("Autodetect|" + usedTarget);
  }
  await m.reply("*🌐 Traducción*" + (res.detected ? " (" + res.detected + " → " + usedTarget + ")" : " (→ " + usedTarget + ")") + "\n\n" + res.translated);
}
async function cmdQr(ctx, input) {
  const { m, fetch, signal } = ctx;
  if (!input) return m.reply("Uso: #qr <texto o enlace>\nEjemplo: #qr https://example.com");
  const url = "https://api.qrserver.com/v1/create-qr-code/?size=600x600&margin=16&data=" + encodeURIComponent(input);
  const img = await fetchImage(fetch, signal, url, { mime: "image/png", maxBytes: 2 * 1024 * 1024 });
  await m.reply({ type: "image", media: img.bytes, mimetype: "image/png", caption: "*🔳 Código QR*\n" + input.slice(0, 200) });
}
async function cmdShort(ctx, input) {
  const { m, fetch, signal } = ctx;
  const url = normalizeUrl(input);
  if (!url) return m.reply("Uso: #shorturl <enlace>\nEjemplo: #shorturl https://example.com");
  const out = String(await fetchText(fetch, signal, "https://tinyurl.com/api-create.php?url=" + encodeURIComponent(url), { maxBytes: 4096, timeoutMs: 20000 })).trim();
  if (!/^https?:\/\//i.test(out)) throw new Error(out.slice(0, 120) || "respuesta inválida");
  await m.reply("*🔗 Enlace acortado*\n" + out + "\n\n_Original:_ " + url);
}
async function cmdTempMail(ctx) {
  const { m } = ctx;
  const raw = await curlText(ctx, {
    method: "POST",
    url: "https://api.internal.temp-mail.io/api/v3/email/new",
    headers: {
      "content-type": "application/json",
      origin: "https://temp-mail.io",
      referer: "https://temp-mail.io/",
      "user-agent": "Mozilla/5.0"
    },
    body: JSON.stringify({ min_name_length: 10, max_name_length: 10 }),
    timeoutMs: 30000
  });
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error("respuesta inválida de TempMail"); }
  if (!data?.email) throw new Error("no se pudo crear el correo temporal");
  await m.reply([
    "*📧 Correo temporal*",
    "",
    "`" + data.email + "`",
    "",
    "Usa *#inbox " + data.email + "* para ver los mensajes recibidos.",
    "El correo es temporal: no lo uses para cuentas importantes."
  ].join("\n"));
}
async function cmdInbox(ctx, input) {
  const { m, fetch, signal } = ctx;
  const email = String(input || "").trim();
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) return m.reply("Uso: #inbox <correo>\nCrea uno con #tempmail");
  const url = "https://api.internal.temp-mail.io/api/v3/email/" + email + "/messages";
  const raw = await fetchText(fetch, signal, url, {
    headers: { origin: "https://temp-mail.io", referer: "https://temp-mail.io/", "user-agent": "Mozilla/5.0", accept: "application/json" }
  });
  let list;
  try { list = JSON.parse(raw); } catch { throw new Error("respuesta inválida de TempMail"); }
  if (!Array.isArray(list) || !list.length) return m.reply("*📭 Bandeja vacía*\nNo hay mensajes para `" + email + "`.");
  const lines = ["*📬 Bandeja de " + email + "* (" + list.length + ")", ""];
  for (const msg of list.slice(0, 5)) {
    const from = msg.from || msg.from_address || "Desconocido";
    const subject = msg.subject || "(sin asunto)";
    const body = String(msg.body_text || msg.body_preview || msg.body_html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    lines.push("*De:* " + from);
    lines.push("*Asunto:* " + subject);
    if (body) lines.push(body.slice(0, 300));
    lines.push("");
  }
  await m.reply(lines.join("\n").trim());
}
export default {
  name: "tools",
  commands: ["ssweb", "translate", "qr", "shorturl", "tempmail", "inbox"],
  aliases: ["ss", "tr", "short", "tinyurl"],
  category: "tools",
  description: "Capturas web, traductor, código QR, acortador y correo temporal",
  usage: "ssweb <url> | translate <texto> | qr <texto> | shorturl <url> | tempmail | inbox <correo>",
  cooldownMs: 2500,
  timeoutMs: 90000,
  async run(ctx) {
    const cmd = String(ctx.m.command || "").toLowerCase();
    const input = String(ctx.args ?? (Array.isArray(ctx.argv) ? ctx.argv.join(" ") : "")).trim();
    try {
      if (cmd === "ssweb" || cmd === "ss") return await cmdSsweb(ctx, input);
      if (cmd === "translate" || cmd === "tr") return await cmdTranslate(ctx, input);
      if (cmd === "qr") return await cmdQr(ctx, input);
      if (cmd === "shorturl" || cmd === "short" || cmd === "tinyurl") return await cmdShort(ctx, input);
      if (cmd === "tempmail") return await cmdTempMail(ctx);
      if (cmd === "inbox") return await cmdInbox(ctx, input);
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      console.log("TOOLS-ERROR:" + cmd + " " + e.message);
      await ctx.m.reply("⚠️ Error en " + cmd + ": " + e.message);
    }
  }
};
