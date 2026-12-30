import * as os from "mbjs:os";
import * as std from "mbjs:std";
import { weatherByCity } from "../lib/google-weather.js";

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
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        signal,
        maxBytes: opts.maxBytes || 1024 * 1024,
        timeoutMs: opts.timeoutMs || 30000,
        headers: opts.headers || {}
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

function calcEval(expr) {
  const s = String(expr || "").replace(/,/g, ".").replace(/\s+/g, "").replace(/×/g, "*").replace(/÷/g, "/").replace(/π/g, "pi");
  let i = 0;
  const peek = () => s[i];
  const fnMap = { sqrt: Math.sqrt, sin: Math.sin, cos: Math.cos, tan: Math.tan, log: Math.log10, ln: Math.log, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil };
  function parseExpr() {
    let v = parseTerm();
    while (peek() === "+" || peek() === "-") { const op = s[i++]; const r = parseTerm(); v = op === "+" ? v + r : v - r; }
    return v;
  }
  function parseTerm() {
    let v = parsePower();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = s[i++]; const r = parsePower();
      if (op === "*") v *= r;
      else if (op === "/") { if (r === 0) throw new Error("división por cero"); v /= r; }
      else v %= r;
    }
    return v;
  }
  function parsePower() {
    let v = parseUnary();
    if (peek() === "^") { i++; v = Math.pow(v, parsePower()); }
    return v;
  }
  function parseUnary() {
    if (peek() === "+") { i++; return parseUnary(); }
    if (peek() === "-") { i++; return -parseUnary(); }
    return parsePrimary();
  }
  function parsePrimary() {
    if (peek() === "(") {
      i++; const v = parseExpr();
      if (s[i] !== ")") throw new Error("falta cerrar paréntesis");
      i++; return v;
    }
    const num = s.slice(i).match(/^(?:\d+\.?\d*|\.\d+)/);
    if (num) { i += num[0].length; return parseFloat(num[0]); }
    const fn = s.slice(i).match(/^([a-zA-Z]+)\(/);
    if (fn) {
      i += fn[1].length + 1; const arg = parseExpr();
      if (s[i] !== ")") throw new Error("falta cerrar paréntesis");
      i++;
      const f = fnMap[fn[1].toLowerCase()];
      if (!f) throw new Error("función desconocida: " + fn[1]);
      return f(arg);
    }
    const c = s.slice(i).match(/^(pi|e)/i);
    if (c) { i += c[1].length; return c[1].toLowerCase() === "pi" ? Math.PI : Math.E; }
    throw new Error("expresión inválida");
  }
  const v = parseExpr();
  if (i !== s.length) throw new Error("expresión inválida");
  if (!Number.isFinite(v)) throw new Error("resultado inválido");
  return v;
}
function weatherEmoji(type) {
  switch (String(type || "")) {
    case "CLEAR": return "☀️";
    case "SUNNY": return "🌤️";
    case "PARTLY_CLOUDY": return "⛅";
    case "CLOUDY": return "☁️";
    case "FOG": case "MIST": return "🌫️";
    case "RAIN": case "LIGHT_RAIN": case "HEAVY_RAIN": return "🌧️";
    case "THUNDERSTORM": return "⛈️";
    case "SNOW": case "LIGHT_SNOW": case "HEAVY_SNOW": case "SLEET": return "❄️";
    case "WINDY": return "💨";
    default: return "🌡️";
  }
}
function fmtWeather1(n) {
  return n === null || n === undefined || !Number.isFinite(Number(n)) ? "-" : Number(n).toFixed(1);
}
function fmtUtcHour(iso) {
  try { return new Date(iso).toISOString().slice(11, 16) + " UTC"; } catch { return "-"; }
}
function fmtDayMonth(dateStr) {
  const m = String(dateStr || "").match(/^\d{4}-(\d{2})-(\d{2})$/);
  return m ? m[2] + "/" + m[1] : (dateStr || "-");
}
function fmtNowUtc(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toISOString().slice(11, 16) + " UTC";
}
async function cmdClimaWttrFallback(ctx, city) {
  const { m, fetch, signal } = ctx;
  const url = "https://wttr.in/" + encodeURIComponent(city) + "?format=j1&lang=es";
  const data = JSON.parse(await fetchText(fetch, signal, url, { maxBytes: 512 * 1024, timeoutMs: 30000, headers: { "user-agent": "curl", accept: "application/json" } }));
  const c = data?.current_condition?.[0];
  if (!c) throw new Error("no se encontraron datos del clima");
  const area = data?.nearest_area?.[0];
  const place = [area?.name?.[0]?.value, area?.region?.[0]?.value, area?.country?.[0]?.value].filter(Boolean).join(", ") || city;
  const desc = c.lang_es?.[0]?.value || c.weatherDesc?.[0]?.value || "";
  await m.reply([
    "*🌤️ Clima · " + place + "*",
    "",
    "*Temperatura:* " + c.temp_C + "°C (sensación " + c.FeelsLikeC + "°C)",
    "*Estado:* " + desc,
    "*Humedad:* " + c.humidity + "%",
    "*Viento:* " + c.windspeedKmph + " km/h",
    "*Presión:* " + c.pressure + " hPa",
    "*Visibilidad:* " + c.visibility + " km"
  ].join("\n"));
}
async function cmdClima(ctx, input) {
  const { m, fetch, signal } = ctx;
  const parts = String(input || "").trim().split(/\s+/).filter(Boolean);
  let mode = "full";
  const maybeOpt = (parts[parts.length - 1] || "").toLowerCase();
  if (["ahora", "actual", "now"].includes(maybeOpt)) { mode = "now"; parts.pop(); }
  else if (["horas", "horario", "hourly", "hours"].includes(maybeOpt)) { mode = "hourly"; parts.pop(); }
  else if (["dias", "días", "pronostico", "pronóstico", "daily", "days"].includes(maybeOpt)) { mode = "daily"; parts.pop(); }
  const city = parts.join(" ").trim() || "Buenos Aires";
  let data;
  try {
    data = await weatherByCity(fetch, signal, city, { language: "es" });
  } catch (e) {
    if (signal?.aborted) throw e;
    if (e?.code === "LOCATION_NOT_FOUND") {
      await m.reply("🔍 No se encontró la ubicación *" + city + "*.\nProbá con otro nombre, por ejemplo: `#clima Buenos Aires` o `#clima Madrid, España`.");
      return;
    }
    console.log("CLIMA-GOOGLE-ERROR:" + (e?.message || e));
    return await cmdClimaWttrFallback(ctx, city);
  }
  const cur = data.current;
  const place = data.location?.name || city;
  const lines = ["*🌤️ Clima · " + place + "*"];
  if (data.provider) lines.push("_" + data.provider + "_");
  lines.push("");
  if (cur) {
    const f = cur.temperatureF != null ? " (" + fmtWeather1(cur.temperatureF) + "°F)" : "";
    lines.push(weatherEmoji(cur.condition?.type) + " *Ahora:* " + fmtWeather1(cur.temperatureC) + "°C" + f + " · " + (cur.condition?.label || "—"));
    if (cur.precipitationChance != null) lines.push("💧 *Prob. de precipitación:* " + cur.precipitationChance + "%");
    if (cur.uvIndex != null) lines.push("🔆 *Índice UV:* " + cur.uvIndex);
    if (cur.updatedAt) lines.push("🕒 *Actualizado:* " + fmtNowUtc(cur.updatedAt));
  }
  if (mode === "full" || mode === "hourly") {
    const minTime = Date.now() - 30 * 60 * 1000;
    const hours = (data.hourly || [])
      .filter((h) => !h.time || new Date(h.time).getTime() >= minTime)
      .slice(0, mode === "hourly" ? 12 : 6);
    if (hours.length) {
      lines.push("", "*⏱️ Próximas horas (UTC):*");
      for (const h of hours) {
        const cond = h.condition?.label || "—";
        const rain = h.precipitationChance != null ? " · 💧" + h.precipitationChance + "%" : "";
        lines.push("• " + fmtUtcHour(h.time) + " · " + fmtWeather1(h.temperatureC) + "°C · " + weatherEmoji(h.condition?.type) + " " + cond + rain);
      }
    }
  }
  if (mode === "full" || mode === "daily") {
    const days = (data.daily || []).slice(0, mode === "daily" ? 7 : 5);
    if (days.length) {
      lines.push("", "*📅 Próximos días:*");
      for (const d of days) {
        const cond = d.condition?.label || "—";
        const rain = d.precipitationChance != null ? " · 💧" + d.precipitationChance + "%" : "";
        const uv = d.maxUvIndex != null ? " · UV " + d.maxUvIndex : "";
        lines.push("• " + fmtDayMonth(d.date) + " · " + weatherEmoji(d.condition?.type) + " " + cond + " · " + fmtWeather1(d.highC) + "° / " + fmtWeather1(d.lowC) + "°C" + rain + uv);
      }
    }
  }
  if (data.alert) {
    const a = data.alert;
    const title = String(a.title || a.detail?.headline || "Alerta meteorológica").slice(0, 120);
    const summary = String(a.summary || a.detail?.description || "").slice(0, 220);
    lines.push("", "⚠️ *Alerta:* " + title + (summary ? "\n" + summary : ""));
  }
  lines.push("", "_Fuente: Google Weather · `#clima <ciudad> [ahora|horas|días]`_");
  await m.reply(lines.join("\n"));
}
async function cmdIp(ctx, input) {
  const { m, fetch, signal } = ctx;
  const target = input ? "/" + encodeURIComponent(input) : "/";
  const data = JSON.parse(await fetchText(fetch, signal, "https://ipwho.is" + target, { headers: { accept: "application/json", "user-agent": "JaneDoeAssistant/1.0" } }));
  if (data?.success === false) return m.reply("No se pudo consultar la IP: " + (data.message || "inválida"));
  await m.reply([
    "*🌐 Información de IP*",
    "",
    "*IP:* " + data.ip,
    "*País:* " + [data.country, data.flag?.emoji].filter(Boolean).join(" "),
    "*Región:* " + (data.region || "-"),
    "*Ciudad:* " + (data.city || "-"),
    "*ISP:* " + (data.connection?.isp || data.connection?.org || "-"),
    "*ASN:* " + (data.connection?.asn || "-"),
    "*Zona horaria:* " + (data.timezone?.id || "-")
  ].join("\n"));
}
async function cmdCalc(ctx, input) {
  const { m } = ctx;
  if (!input) return m.reply("Uso: #calc <operación>\nEjemplo: #calc (12 + 8) * 3 / 2");
  const v = calcEval(input);
  const out = Number.isInteger(v) ? String(v) : String(Number(v.toFixed(10)));
  await m.reply("*🧮 " + input + "* = *" + out + "*");
}
async function cmdPassword(ctx, input) {
  const { m } = ctx;
  let len = parseInt(input, 10);
  if (!Number.isFinite(len)) len = 16;
  len = Math.max(6, Math.min(64, len));
  const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789", "!@#$%&*?-_"];
  const all = sets.join("");
  const chars = [];
  for (const set of sets) chars.push(set[Math.floor(Math.random() * set.length)]);
  while (chars.length < len) chars.push(all[Math.floor(Math.random() * all.length)]);
  for (let i = chars.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  await m.reply("*🔐 Contraseña segura (" + len + ")*\n\n`" + chars.join("") + "`\n\n_No la compartas ni la reutilices._");
}
async function cmdCoin(ctx) {
  const r = Math.random() < 0.5 ? "🪙 Cara" : "🪙 Cruz";
  await ctx.m.reply("*Moneda:* " + r);
}
async function cmdDado(ctx, input) {
  let sides = parseInt(input, 10);
  if (!Number.isFinite(sides) || sides < 2) sides = 6;
  sides = Math.min(1000, sides);
  const n = 1 + Math.floor(Math.random() * sides);
  await ctx.m.reply("*🎲 Dado de " + sides + "* → *" + n + "*");
}
async function cmdGithub(ctx, input) {
  const { m, fetch, signal } = ctx;
  const repo = String(input || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\/+$/, "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return m.reply("Uso: #github <usuario/repositorio>\nEjemplo: #github torvalds/linux");
  const data = JSON.parse(await fetchText(fetch, signal, "https://api.github.com/repos/" + repo, { headers: { accept: "application/vnd.github+json", "user-agent": "JaneDoeAssistant" } }));
  if (data?.message) throw new Error(data.message);
  await m.reply([
    "*🐙 GitHub · " + data.full_name + "*",
    "",
    data.description ? data.description : "_Sin descripción_",
    "",
    "*⭐ Estrellas:* " + data.stargazers_count,
    "*🍴 Forks:* " + data.forks_count,
    "*👀 Issues:* " + data.open_issues_count,
    "*💻 Lenguaje:* " + (data.language || "-"),
    "*Licencia:* " + (data.license?.spdx_id || "-"),
    "*Actualizado:* " + String(data.pushed_at || "").slice(0, 10),
    "",
    data.html_url
  ].join("\n"));
}
const CRYPTO_IDS = {
  btc: "bitcoin", bitcoin: "bitcoin", eth: "ethereum", ethereum: "ethereum",
  sol: "solana", solana: "solana", doge: "dogecoin", dogecoin: "dogecoin",
  bnb: "binancecoin", xrp: "ripple", ada: "cardano", cardano: "cardano",
  dot: "polkadot", ltc: "litecoin", trx: "tron", shib: "shiba-inu", avax: "avalanche-2"
};
async function cmdCrypto(ctx, input) {
  const { m, fetch, signal } = ctx;
  const key = String(input || "btc").toLowerCase().trim();
  const id = CRYPTO_IDS[key] || CRYPTO_IDS[key.replace(/[^a-z]/g, "")];
  if (!id) return m.reply("Uso: #crypto <moneda>\nDisponibles: btc, eth, sol, doge, bnb, xrp, ada, dot, ltc, trx, shib, avax");
  const url = "https://api.coingecko.com/api/v3/simple/price?ids=" + id + "&vs_currencies=usd&include_24hr_change=true";
  const data = JSON.parse(await fetchText(fetch, signal, url, { headers: { accept: "application/json", "user-agent": "JaneDoeAssistant/1.0" } }));
  const info = data?.[id];
  if (!info) throw new Error("sin datos para " + input);
  const chg = typeof info.usd_24h_change === "number" ? info.usd_24h_change : null;
  await m.reply("*🪙 " + input.toUpperCase() + "*\n\n*Precio:* $" + Number(info.usd).toLocaleString("en-US") + " USD" + (chg != null ? "\n*24h:* " + (chg >= 0 ? "📈 +" : "📉 ") + chg.toFixed(2) + "%" : ""));
}
async function cmdCambio(ctx, input) {
  const { m, fetch, signal } = ctx;
  const cmd = String(ctx.m.command || "").toLowerCase();
  const parts = String(input || "").trim().split(/\s+/).filter(Boolean);
  let amount = 1, from = "USD", to = "ARS";
  if (cmd === "dolar") {
    if (parts[0]) from = parts[0].toUpperCase();
    if (parts[1]) to = parts[1].toUpperCase();
  } else {
    amount = parseFloat(parts[0]);
    if (!Number.isFinite(amount)) return m.reply("Uso: #cambio <monto> <moneda> [a moneda]\nEjemplo: #cambio 100 USD ARS");
    if (parts[1]) from = parts[1].toUpperCase();
    if (parts[2]) to = parts[2].toUpperCase();
  }
  const data = JSON.parse(await fetchText(fetch, signal, "https://open.er-api.com/v6/latest/" + encodeURIComponent(from), { headers: { accept: "application/json", "user-agent": "JaneDoeAssistant/1.0" } }));
  if (data?.result !== "success" || !data.rates) throw new Error("moneda no encontrada: " + from);
  const rate = data.rates[to];
  if (!rate) throw new Error("moneda no encontrada: " + to);
  const total = amount * rate;
  await m.reply("*💱 Conversión*\n" + amount.toLocaleString("en-US") + " " + from + " = *" + total.toLocaleString("en-US", { maximumFractionDigits: 2 }) + " " + to + "*\n_1 " + from + " = " + Number(rate).toFixed(4) + " " + to + "_");
}

export default {
  name: "tools",
  commands: ["ssweb", "translate", "qr", "shorturl", "tempmail", "inbox", "clima", "ip", "calc", "password", "coin", "dado", "github", "crypto", "cambio", "dolar"],
  aliases: ["ss", "tr", "short", "tinyurl", "weather", "calculadora", "pass", "moneda", "cripto"],
  category: "tools",
  description: "Capturas web, traductor, QR, acortador, correo temporal, clima (Google Weather), IP, calculadora, GitHub, cripto y cambio",
  usage: "ssweb <url> | translate <texto> | qr <texto> | shorturl <url> | tempmail | inbox <correo> | clima <ciudad> [ahora|horas|días] | ip [ip] | calc <operación> | password [largo] | coin | dado [caras] | github <user/repo> | crypto <moneda> | cambio <monto> <de> [a]",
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
      if (cmd === "clima" || cmd === "weather") return await cmdClima(ctx, input);
      if (cmd === "ip") return await cmdIp(ctx, input);
      if (cmd === "calc" || cmd === "calculadora") return await cmdCalc(ctx, input);
      if (cmd === "password" || cmd === "pass") return await cmdPassword(ctx, input);
      if (cmd === "coin" || cmd === "moneda") return await cmdCoin(ctx);
      if (cmd === "dado") return await cmdDado(ctx, input);
      if (cmd === "github") return await cmdGithub(ctx, input);
      if (cmd === "crypto" || cmd === "cripto") return await cmdCrypto(ctx, input);
      if (cmd === "cambio" || cmd === "dolar") return await cmdCambio(ctx, input);
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      console.log("TOOLS-ERROR:" + cmd + " " + e.message);
      await ctx.m.reply("⚠️ Error en " + cmd + ": " + e.message);
    }
  }
};
