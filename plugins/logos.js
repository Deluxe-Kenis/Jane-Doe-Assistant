import * as os from "mbjs:os";
import * as std from "mbjs:std";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shellQ = (p) => "'" + String(p).replace(/'/g, "'\\''") + "'";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

const EFFECTS = {
  matrix: { src: "textpro", slug: "/matrix-style-text-effect-online-884.html", label: "Matrix", emoji: "🟩" },
  candy: { src: "textpro", slug: "/online-cute-3d-candy-text-effect-generator-1192.html", label: "3D Candy", emoji: "🍬" },
  crystal: { src: "textpro", slug: "/luxurious-and-creative-sparkling-colored-crystal-text-effect-1190.html", label: "Crystal", emoji: "💎" },
  chrome: { src: "textpro", slug: "/glossy-metallic-chrome-3d-text-effect-1185.html", label: "Chrome 3D", emoji: "🪩" },
  neon: { src: "textpro", slug: "/create-a-mystical-neon-blackpink-logo-text-effect-1180.html", label: "Neon Logo", emoji: "🌌" },
  blue3d: { src: "textpro", slug: "/create-3d-cold-blue-metallic-text-effects-online-1179.html", label: "Cold Blue 3D", emoji: "🧊" },
  marble: { src: "textpro", slug: "/create-a-luxurious-blue-marble-text-effect-1176.html", label: "Blue Marble", emoji: "🌊" },
  pearl: { src: "textpro", slug: "/create-elegant-3d-pearl-text-effects-online-1168.html", label: "3D Pearl", emoji: "🫧" },
  glass: { src: "textpro", slug: "/create-online-3d-hologram-glass-text-effect-1163.html", label: "Hologram Glass", emoji: "🔮" },
  reflect: { src: "textpro", slug: "/create-online-reflected-neon-text-effect-1157.html", label: "Reflected Neon", emoji: "✨" },
  thunder: { src: "textpro", slug: "/create-3d-thunder-text-effects-online-1147.html", label: "3D Thunder", emoji: "⚡" },
  pokemon: { src: "textpro", slug: "/create-pokemon-logo-style-text-effect-online-1134.html", label: "Pokemon Logo", emoji: "⚡" },
  naruto: { src: "textpro", slug: "/create-naruto-logo-style-text-effect-online-1125.html", label: "Naruto Logo", emoji: "🍥" },
  metal: { src: "textpro", slug: "/create-3d-liquid-metal-text-effect-1112.html", label: "Liquid Metal", emoji: "🪙" },
  shadow: { src: "textpro", slug: "/create-a-gradient-text-shadow-effect-online-1141.html", label: "Gradient Shadow", emoji: "🎨" },
  comic: { src: "ephoto", slug: "/create-online-3d-comic-style-text-effects-817.html", label: "3D Comic", emoji: "💥" },
  dball: { src: "ephoto", slug: "/create-dragon-ball-style-text-effects-online-809.html", label: "Dragon Ball", emoji: "🐉" },
  silver: { src: "ephoto", slug: "/create-glossy-silver-3d-text-effect-online-802.html", label: "Silver 3D", emoji: "🥈" },
  eneon: { src: "ephoto", slug: "/create-colorful-neon-light-text-effects-online-797.html", label: "Colorful Neon", emoji: "🌈" },
  glitch: { src: "ephoto", slug: "/create-digital-glitch-text-effects-online-767.html", label: "Digital Glitch", emoji: "📺" },
  pavement: { src: "ephoto", slug: "/create-typography-text-effect-on-pavement-online-774.html", label: "Pavement", emoji: "🛣️" }
};
const SOURCES = {
  textpro: { base: "https://textpro.me", name: "TextPro" },
  ephoto: { base: "https://en.ephoto360.com", name: "Ephoto360" }
};

async function reactTo(client, m, emoji) {
  try {
    if (!client?.message?.send || !m?.key) return;
    await client.message.send(m.chat, { type: "reaction", emoji, target: m.key });
  } catch (e) {
    console.log("LOGOS-REACT-ERROR:" + e.message);
  }
}
function makeTempDir(baseDir) {
  for (const base of [baseDir || ".", std.getenv?.("TMPDIR"), "/tmp"]) {
    if (!base) continue;
    const [dir] = os.mkdtemp(String(base).replace(/\/+$/, "") + "/.takashi-logos-XXXXXX");
    if (dir) return dir;
  }
  throw new Error("no se pudo crear carpeta temporal");
}
function formEncode(pairs) {
  return pairs.map(([k, v]) => encodeURIComponent(String(k)) + "=" + encodeURIComponent(String(v ?? "")).replace(/%20/g, "+")).join("&");
}
function htmlDecode(s) {
  return String(s || "").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
function attr(html, name) {
  const m = html.match(new RegExp('name="' + name + '"[^>]*value="([^"]*)"')) || html.match(new RegExp('value="([^"]*)"[^>]*name="' + name + '"'));
  return m ? htmlDecode(m[1]) : "";
}
function pickMime(b) {
  if (!b || b.length < 4) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50) return "image/png";
  if (b[0] === 0x52 && b[1] === 0x49) return "image/webp";
  return "image/jpeg";
}

async function curlStep(ctx, dir, opts) {
  const cfg = dir + "/curl.cfg", out = dir + "/out.dat", err = dir + "/err.txt", exit = dir + "/exit.txt", status = dir + "/status.txt", bodyPath = dir + "/body.txt";
  for (const f of [cfg, out, err, exit, status, bodyPath]) os.remove(f);
  const lines = [
    "silent", "show-error", "location",
    "connect-timeout = 15", "max-time = 50",
    "user-agent = " + JSON.stringify(UA),
    "cookie = " + JSON.stringify(opts.cookie),
    "cookie-jar = " + JSON.stringify(opts.cookie),
    "url = " + JSON.stringify(opts.url),
    "output = " + JSON.stringify(out),
    "write-out = \"%{http_code}\""
  ];
  if (opts.referer) lines.push("referer = " + JSON.stringify(opts.referer));
  for (const [k, v] of Object.entries(opts.headers || {})) lines.push("header = " + JSON.stringify(k + ": " + v));
  if (opts.method === "POST") {
    lines.push('request = "POST"');
    lines.push('header = "content-type: application/x-www-form-urlencoded"');
    std.writeFile(bodyPath, opts.body || "");
    lines.push("data-binary = " + JSON.stringify("@" + bodyPath));
  }
  std.writeFile(cfg, lines.join("\n") + "\n");
  const script = "curl -K " + shellQ(cfg) + " > " + shellQ(status) + " 2> " + shellQ(err) + "; echo $? > " + shellQ(exit);
  const wrapper = "sh -c " + shellQ(script) + " >/dev/null 2>&1 &";
  const proc = std.popen(wrapper, "r");
  if (!proc) throw new Error("no se pudo iniciar curl");
  proc.readAsString(); proc.close();
  const deadline = Date.now() + 65000;
  let raw = null;
  while (Date.now() < deadline) {
    if (ctx.signal?.aborted) throw ctx.signal.reason instanceof Error ? ctx.signal.reason : new Error("cancelado");
    raw = std.loadFile(exit);
    if (raw != null && String(raw).trim() !== "") break;
    raw = null;
    await sleep(120);
  }
  if (raw == null) throw new Error("tiempo agotado en la petición");
  const code = Number.parseInt(String(raw).trim(), 10);
  if (code === 127) throw new Error("falta curl en el servidor");
  if (code !== 0) throw new Error("curl falló (código " + code + ") " + String(std.loadFile(err) || "").trim().slice(0, 120));
  const http = Number.parseInt(String(std.loadFile(status) || "").trim() || "0", 10);
  const text = std.loadFile(out) || "";
  if (http < 200 || http >= 400) throw new Error("el servidor respondió HTTP " + http);
  return text;
}

async function generateEffect(ctx, effect, text) {
  const { config, signal } = ctx;
  const src = SOURCES[effect.src];
  const base = src.base;
  const pageUrl = base + effect.slug;
  const dir = makeTempDir(config?.baseDir || ".");
  const cookie = dir + "/cookies.txt";
  try {
    const page = await curlStep(ctx, dir, { url: pageUrl, cookie });
    const token = attr(page, "token");
    const buildServer = attr(page, "build_server") || base;
    const buildServerId = attr(page, "build_server_id") || "1";
    if (!token) throw new Error("no se encontró el token del efecto");
    const fieldCount = (page.match(/name="text\[\]"/g) || []).length || 1;
    const values = [];
    for (let i = 0; i < fieldCount; i++) values.push(text);
    const postPairs = values.map((v) => ["text[]", v]);
    postPairs.push(["token", token], ["build_server", buildServer], ["build_server_id", buildServerId]);
    const step1 = await curlStep(ctx, dir, {
      url: pageUrl, method: "POST", body: formEncode(postPairs), cookie, referer: pageUrl
    });
    let raw = null;
    const m1 = step1.match(/id="form_value"[^>]*>([\s\S]*?)<\/div>/);
    if (m1) raw = m1[1].trim();
    else {
      const m2 = step1.match(/name="form_value_input"[^>]*value="([^"]+)"/);
      if (m2) raw = htmlDecode(m2[1]);
    }
    if (!raw) throw new Error("el servidor no devolvió los datos del efecto");
    let payload;
    try { payload = JSON.parse(raw); } catch { throw new Error("respuesta del efecto inválida"); }
    const createPairs = [["id", payload.id]];
    for (const v of (payload.text || [])) createPairs.push(["text[]", v]);
    createPairs.push(["token", payload.token], ["build_server", payload.build_server || buildServer], ["build_server_id", String(payload.build_server_id ?? buildServerId)]);
    if (payload.sign) createPairs.push(["sign", payload.sign]);
    const createBody = formEncode(createPairs);
    const createUrl = base + "/effect/create-image";
    let imageUrl = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const resText = await curlStep(ctx, dir, {
        url: createUrl, method: "POST", body: createBody, cookie, referer: pageUrl,
        headers: { "x-requested-with": "XMLHttpRequest", accept: "application/json, text/javascript, */*; q=0.01" }
      });
      let j = null;
      try { j = JSON.parse(resText); } catch {}
      if (j?.success && j.image) {
        imageUrl = (payload.build_server || buildServer).replace(/\/+$/, "") + j.image;
        break;
      }
      await sleep(1200);
    }
    if (!imageUrl) throw new Error("el servidor no pudo generar la imagen, intenta de nuevo");
    const res = await ctx.fetch(imageUrl, {
      signal, maxBytes: 15 * 1024 * 1024, timeoutMs: 60000,
      headers: { accept: "image/*,*/*;q=0.8", "user-agent": UA, referer: base + "/" }
    });
    if (!res.ok) throw new Error("la imagen devolvió HTTP " + res.status);
    let bytes = res.bytes;
    if (!bytes?.length && res.path) {
      const file = std.open(res.path, "rb");
      if (file) {
        try {
          const [st] = os.stat(res.path);
          bytes = new Uint8Array(file.readAsArrayBuffer(st.size));
        } finally { file.close(); res.release?.(); }
      }
    }
    if (!bytes?.length) throw new Error("la imagen llegó vacía");
    return { bytes, mime: pickMime(bytes), url: imageUrl };
  } finally {
    for (const n of ["cookies.txt", "curl.cfg", "out.dat", "err.txt", "exit.txt", "status.txt", "body.txt"]) os.remove(dir + "/" + n);
    os.remove(dir);
  }
}

function listText() {
  const tp = Object.entries(EFFECTS).filter(([, e]) => e.src === "textpro").map(([k, e]) => "#" + k + " → " + e.label).join("\n");
  const ep = Object.entries(EFFECTS).filter(([, e]) => e.src === "ephoto").map(([k, e]) => "#" + k + " → " + e.label).join("\n");
  return [
    "*✨ Logos y efectos de texto*",
    "",
    "*TextPro:*",
    tp,
    "",
    "*Ephoto360:*",
    ep,
    "",
    "Uso: *#<efecto> <texto>* — ejemplo: #chrome Jane Doe"
  ].join("\n");
}

export default {
  name: "logos",
  commands: Object.keys(EFFECTS).concat(["logos"]),
  aliases: ["efectos", "logolist", "textpro", "ephoto"],
  category: "logos",
  description: "Genera logos y efectos de texto con TextPro y Ephoto360",
  usage: "logos | matrix <texto> | chrome <texto> | comic <texto> | ...",
  cooldownMs: 4000,
  timeoutMs: 150000,
  async run(ctx) {
    const { m, config, client } = ctx;
    const cmd = String(m.command || "").toLowerCase();
    const input = String(ctx.args ?? (Array.isArray(ctx.argv) ? ctx.argv.join(" ") : "")).trim();
    if (cmd === "logos" || cmd === "efectos" || cmd === "logolist") {
      await m.reply(listText());
      return;
    }
    const effect = EFFECTS[cmd];
    if (!effect) return;
    if (!input) {
      await m.reply("Uso: *" + (ctx.usedPrefix || "#") + cmd + " <texto>*\n_Efecto:_ " + effect.emoji + " " + effect.label + " (" + SOURCES[effect.src].name + ")");
      return;
    }
    const text = input.slice(0, 40);
    try {
      await reactTo(client, m, "🎨");
      const out = await generateEffect(ctx, effect, text);
      await m.reply({
        type: "image",
        media: out.bytes,
        mimetype: out.mime,
        caption: "*" + effect.emoji + " " + effect.label + "*\n*Texto:* " + text + "\n_Fuente: " + SOURCES[effect.src].name + "_"
      });
      await reactTo(client, m, "✅");
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      console.log("LOGOS-ERROR:" + cmd + " " + e.message);
      await reactTo(client, m, "❌");
      await m.reply("⚠️ No se pudo generar el logo: " + e.message);
    }
  }
};
