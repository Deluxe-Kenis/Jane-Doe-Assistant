import * as os from "mbjs:os";
import * as std from "mbjs:std";

const MB = 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shellQuote = (p) => "'" + String(p).replace(/'/g, "'\\''") + "'";

function runtime(seconds) {
  seconds = Math.floor(seconds);
  const d = Math.floor(seconds / 86400);
  const h = Math.floor(seconds % 86400 / 3600);
  const m = Math.floor(seconds % 3600 / 60);
  const s = seconds % 60;
  const parts = [];
  if (d) parts.push(d + "d");
  if (h) parts.push(h + "h");
  if (m) parts.push(m + "m");
  parts.push(s + "s");
  return parts.join(" ");
}

// ---------- Fuente bitmap 5x7 ----------
const GLYPHS = {
  A: ".###./#...#/#...#/#####/#...#/#...#/#...#",
  B: "####./#...#/#...#/####./#...#/#...#/####.",
  C: ".###./#...#/#..../#..../#..../#...#/.###.",
  D: "####./#...#/#...#/#...#/#...#/#...#/####.",
  E: "#####/#..../#..../####./#..../#..../#####",
  F: "#####/#..../#..../####./#..../#..../#....",
  G: ".###./#...#/#..../#.###/#...#/#...#/.###.",
  H: "#...#/#...#/#...#/#####/#...#/#...#/#...#",
  I: ".###./..#../..#../..#../..#../..#../.###.",
  J: "..###/...#./...#./...#./...#./#..#./.##..",
  K: "#...#/#..#./#.#../##.../#.#../#..#./#...#",
  L: "#..../#..../#..../#..../#..../#..../#####",
  M: "#...#/##.##/#.#.#/#.#.#/#...#/#...#/#...#",
  N: "#...#/##..#/#.#.#/#..##/#...#/#...#/#...#",
  O: ".###./#...#/#...#/#...#/#...#/#...#/.###.",
  P: "####./#...#/#...#/####./#..../#..../#....",
  Q: ".###./#...#/#...#/#...#/#.#.#/#..#./.##.#",
  R: "####./#...#/#...#/####./#.#../#..#./#...#",
  S: ".####/#..../#..../.###./....#/....#/####.",
  T: "#####/..#../..#../..#../..#../..#../..#..",
  U: "#...#/#...#/#...#/#...#/#...#/#...#/.###.",
  V: "#...#/#...#/#...#/#...#/#...#/.#.#./..#..",
  W: "#...#/#...#/#...#/#.#.#/#.#.#/##.##/#...#",
  X: "#...#/#...#/.#.#./..#../.#.#./#...#/#...#",
  Y: "#...#/#...#/.#.#./..#../..#../..#../..#..",
  Z: "#####/....#/...#./..#../.#.../#..../#####",
  "0": ".###./#...#/#..##/#.#.#/##..#/#...#/.###.",
  "1": "..#../.##../..#../..#../..#../..#../.###.",
  "2": ".###./#...#/....#/...#./..#../.#.../#####",
  "3": "#####/...#./..#../...#./....#/#...#/.###.",
  "4": "...#./..##./.#.#./#..#./#####/...#./...#.",
  "5": "#####/#..../####./....#/....#/#...#/.###.",
  "6": ".###./#..../#..../####./#...#/#...#/.###.",
  "7": "#####/....#/...#./..#../.#.../.#.../.#...",
  "8": ".###./#...#/#...#/.###./#...#/#...#/.###.",
  "9": ".###./#...#/#...#/.####/....#/....#/.###.",
  " ": "...../...../...../...../...../...../.....",
  ".": "...../...../...../...../...../.##../.##..",
  ",": "...../...../...../...../.##../.##../.#...",
  ":": "...../.##../.##../...../.##../.##../.....",
  "-": "...../...../...../#####/...../...../.....",
  "+": "...../..#../..#../#####/..#../..#../.....",
  "/": "....#/....#/...#./..#../.#.../#..../#....",
  "(": "...#./..#../.#.../.#.../.#.../..#../...#.",
  ")": ".#.../..#../...#./...#./...#./..#../.#...",
  "!": "..#../..#../..#../..#../..#../...../..#..",
  "?": ".###./#...#/....#/...#./..#../...../..#..",
  "%": "##..#/##..#/...#./..#../.#.../#..##/#..##",
  "_": "...../...../...../...../...../...../#####",
  "=": "...../...../#####/...../#####/...../.....",
  "@": ".###./#...#/#.###/#.#.#/#.###/#..../.###.",
  "*": "...../#.#.#/.###./#####/.###./#.#.#/....."
};

const GLYPH_CACHE = new Map();
function glyph(ch) {
  let g = GLYPH_CACHE.get(ch);
  if (g) return g;
  const raw = GLYPHS[ch] || GLYPHS["?"];
  const rows = raw.split("/");
  g = rows.map((row) => {
    const cols = [];
    for (let i = 0; i < 5; i++) if (row[i] === "#") cols.push(i);
    return cols;
  });
  GLYPH_CACHE.set(ch, g);
  return g;
}

function cleanText(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 .,:+\-/()!?%_=@*]/g, "?");
}

function parseColor(hex) {
  const h = String(hex).replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function mix(a, b, t) {
  return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
}

// ---------- Lienzo RGB ----------
class Canvas {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.px = new Uint8Array(w * h * 3);
  }
  set(x, y, c, a = 1) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    if (a >= 1) {
      this.px[i] = c[0]; this.px[i + 1] = c[1]; this.px[i + 2] = c[2];
    } else {
      this.px[i] = Math.round(this.px[i] + (c[0] - this.px[i]) * a);
      this.px[i + 1] = Math.round(this.px[i + 1] + (c[1] - this.px[i + 1]) * a);
      this.px[i + 2] = Math.round(this.px[i + 2] + (c[2] - this.px[i + 2]) * a);
    }
  }
  fill(c, a = 1) {
    for (let y = 0; y < this.h; y++) this.hline(0, this.w - 1, y, c, a);
  }
  hline(x0, x1, y, c, a = 1) {
    if (y < 0 || y >= this.h) return;
    x0 = Math.max(0, Math.floor(x0)); x1 = Math.min(this.w - 1, Math.floor(x1));
    for (let x = x0; x <= x1; x++) this.set(x, y, c, a);
  }
  rect(x, y, w, h, c, a = 1) {
    for (let yy = y; yy < y + h; yy++) this.hline(x, x + w - 1, yy, c, a);
  }
  roundRect(x, y, w, h, r, c, a = 1) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    for (let yy = 0; yy < h; yy++) {
      let inset = 0;
      if (yy < r) inset = r - Math.sqrt(Math.max(0, r * r - (r - yy) * (r - yy)));
      else if (yy >= h - r) { const d = yy - (h - r - 1); inset = r - Math.sqrt(Math.max(0, r * r - d * d)); }
      const px = Math.round(x + inset);
      const pw = Math.round(w - inset * 2);
      this.hline(px, px + pw - 1, y + yy, c, a);
    }
  }
  roundRectGradient(x, y, w, h, r, c1, c2) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    const cx = this;
    for (let yy = 0; yy < h; yy++) {
      let inset = 0;
      if (yy < r) inset = r - Math.sqrt(Math.max(0, r * r - (r - yy) * (r - yy)));
      else if (yy >= h - r) { const d = yy - (h - r - 1); inset = r - Math.sqrt(Math.max(0, r * r - d * d)); }
      const left = Math.round(x + inset);
      const right = Math.round(x + w - inset) - 1;
      for (let xx = left; xx <= right; xx++) {
        const t = Math.max(0, Math.min(1, (xx - x) / Math.max(1, w - 1)));
        cx.set(xx, y + yy, mix(c1, c2, t), 1);
      }
    }
  }
  text(str, x, y, scale, c, opts = {}) {
    const text = opts.raw ? String(str) : cleanText(str);
    const spacing = opts.spacing ?? 1;
    const alpha = opts.alpha ?? 1;
    let cx = x;
    for (const ch of text) {
      const g = glyph(ch);
      for (let ry = 0; ry < 7; ry++) {
        const cols = g[ry];
        if (!cols || !cols.length) continue;
        // agrupar columnas contiguas en un solo rect
        let start = cols[0], prev = cols[0];
        for (let i = 1; i <= cols.length; i++) {
          const cur = cols[i];
          if (cur !== prev + 1) {
            this.rect(cx + start * scale, y + ry * scale, (prev - start + 1) * scale, scale, c, alpha);
            start = cur;
          }
          prev = cur;
        }
      }
      cx += (5 + spacing) * scale;
    }
    return cx - spacing * scale;
  }
  textWidth(str, scale, spacing = 1) {
    const text = cleanText(str);
    return Math.max(0, text.length * (5 + spacing) * scale - spacing * scale);
  }
  textCenter(str, cx, y, scale, c, opts = {}) {
    const w = this.textWidth(str, scale, opts.spacing ?? 1);
    this.text(str, Math.round(cx - w / 2), y, scale, c, opts);
  }
  diamond(cx, cy, size, c) {
    for (let dy = -size; dy <= size; dy++) {
      const span = size - Math.abs(dy);
      this.hline(cx - span, cx + span, cy + dy, c, 1);
    }
  }
}

function drawPingCanvas(data) {
  const W = 960, H = 540;
  const cv = new Canvas(W, H);
  const C = {
    bgTop: parseColor("#0a1120"), bgBot: parseColor("#101c33"),
    card: parseColor("#151f35"), card2: parseColor("#1b2842"),
    border: parseColor("#2c3e5f"), borderHi: parseColor("#3b5480"),
    white: parseColor("#f1f5f9"), muted: parseColor("#8fa3bf"),
    dim: parseColor("#5f7696"), cyan: parseColor("#38bdf8"),
    violet: parseColor("#a78bfa"), green: parseColor("#34d399"),
    amber: parseColor("#fbbf24"), red: parseColor("#f87171"),
    dark: parseColor("#060b14")
  };
  const ms = data.prosesMs;
  const latColor = ms <= 150 ? C.green : ms <= 400 ? C.cyan : ms <= 1000 ? C.amber : C.red;
  const latLabel = ms <= 150 ? "RAPIDO" : ms <= 400 ? "NORMAL" : ms <= 1000 ? "LENTO" : "MUY LENTO";
  const barRatio = Math.max(0.04, Math.min(1, ms / 1000));

  // Fondo degradado vertical
  for (let y = 0; y < H; y++) {
    const c = mix(C.bgTop, C.bgBot, y / (H - 1));
    cv.hline(0, W - 1, y, c, 1);
  }
  // Grilla sutil de puntos
  for (let gy = 18; gy < H; gy += 28) {
    for (let gx = 18; gx < W; gx += 28) {
      cv.set(gx, gy, C.border, 0.35);
      cv.set(gx + 1, gy, C.border, 0.35);
    }
  }
  // Bandas de acento difuminadas
  for (let i = 0; i < 120; i++) {
    const y = 60 + i;
    const w = Math.round((1 - i / 120) * 300);
    cv.hline(W - w, W - 1, y, C.cyan, 0.035);
  }

  const card = (x, y, w, h, r = 18) => {
    cv.roundRect(x, y + 5, w, h, r, C.dark, 0.55);
    cv.roundRect(x, y, w, h, r, C.border, 1);
    cv.roundRect(x + 2, y + 2, w - 4, h - 4, r - 2, C.card, 1);
  };

  // Header: pill del bot + estado online
  cv.roundRect(40, 28, 304, 36, 18, C.borderHi, 1);
  cv.roundRect(42, 30, 300, 32, 16, C.card2, 1);
  cv.diamond(64, 46, 5, C.cyan);
  cv.text("JANE DOE ASSISTANT", 82, 39, 2, C.white);
  cv.roundRect(W - 188, 28, 148, 36, 18, C.borderHi, 1);
  cv.roundRect(W - 186, 30, 144, 32, 16, C.card2, 1);
  cv.diamond(W - 162, 46, 5, C.green);
  cv.text("ONLINE", W - 144, 39, 2, C.green);

  // Titulo
  cv.text("PING", 40, 88, 7, C.white);
  cv.rect(40, 145, 128, 6, C.cyan, 1);
  cv.rect(176, 145, 52, 6, C.violet, 1);
  cv.roundRect(262, 92, 266, 40, 12, C.border, 1);
  cv.roundRect(264, 94, 262, 36, 10, C.card2, 1);
  cv.text("LATENCIA DEL BOT", 280, 106, 2, C.muted);

  // Tarjeta principal: tiempo de respuesta
  card(40, 168, 880, 140, 20);
  cv.text("TIEMPO DE RESPUESTA", 68, 188, 2, C.muted);
  const msText = String(ms);
  const bigScale = msText.length <= 3 ? 12 : msText.length === 4 ? 10 : 8;
  const endX = cv.text(msText, 68, 218, bigScale, latColor);
  cv.text("MS", endX + 18, 274, 4, C.muted);

  // Columna derecha de la tarjeta principal
  const rx = 648;
  cv.rect(rx - 22, 186, 2, 100, C.border, 1);
  cv.text("COLA", rx, 182, 2, C.muted);
  cv.text(String(data.antreMs) + " MS", rx, 198, 3, C.white);
  cv.text("OBJETOS", rx, 230, 2, C.muted);
  cv.text(String(data.objCount), rx, 246, 3, C.white);
  cv.text("HORA UTC", rx, 278, 2, C.muted);
  cv.text(data.time, rx + 124, 278, 2, C.white);

  // Tarjeta de barra de progreso
  card(40, 322, 880, 104, 20);
  cv.text("NIVEL DE LATENCIA", 68, 342, 2, C.muted);
  const latW = cv.textWidth(latLabel, 2);
  cv.text(latLabel, 892 - latW, 342, 2, latColor);
  const barX = 68, barY = 370, barW = 824, barH = 24;
  cv.roundRect(barX, barY, barW, barH, 12, C.border, 1);
  cv.roundRect(barX + 2, barY + 2, barW - 4, barH - 4, 10, parseColor("#0c1526"), 1);
  const fillW = Math.max(12, Math.round((barW - 4) * barRatio));
  const g1 = ms <= 400 ? C.green : ms <= 1000 ? C.amber : C.red;
  const g2 = ms <= 400 ? C.cyan : ms <= 1000 ? C.amber : C.red;
  cv.roundRectGradient(barX + 2, barY + 2, fillW, barH - 4, 10, g1, g2);
  // Marcas de la barra
  for (const tick of [0.25, 0.5, 0.75]) {
    const tx = Math.round(barX + 2 + (barW - 4) * tick);
    cv.rect(tx, barY + 4, 1, barH - 8, C.dark, 0.25);
  }
  cv.text("0 MS", barX, 400, 2, C.dim);
  const midLabel = "500 MS";
  cv.textCenter(midLabel, barX + barW / 2, 400, 2, C.dim);
  cv.text("1000+ MS", barX + barW - cv.textWidth("1000+ MS", 2), 400, 2, C.dim);

  // Tarjetas de detalles
  const items = [
    ["TIEMPO ACTIVO", data.uptime],
    ["RAM RSS", data.rss],
    ["MEMORIA", data.memory],
    ["CPU", data.cpu]
  ];
  const gap = 18;
  const cw = Math.floor((880 - gap * 3) / 4);
  for (let i = 0; i < items.length; i++) {
    const x = 40 + i * (cw + gap);
    card(x, 434, cw, 68, 14);
    cv.text(items[i][0], x + 16, 444, 2, C.muted);
    const valScale = items[i][1].length > 9 ? 2 : 3;
    cv.text(items[i][1], x + 16, 468, valScale, C.white);
  }

  // Pie
  cv.text("MOTOR: MBJS (MOCHIBERRY) + ZAPO", 40, 514, 2, C.dim);
  const foot = "JANE DOE ASSISTANT";
  cv.text(foot, W - 40 - cv.textWidth(foot, 2), 514, 2, C.dim);

  return cv;
}

function writePpm(path, cv) {
  const file = std.open(path, "wb");
  if (!file) throw new Error("no se pudo abrir el archivo temporal del ping");
  try {
    const header = new Uint8Array([80, 54, 10, ...String(cv.w).split("").map((d) => d.charCodeAt(0)), 32, ...String(cv.h).split("").map((d) => d.charCodeAt(0)), 10, 50, 53, 53, 10]);
    file.write(header.buffer, header.byteOffset, header.byteLength);
    let off = 0;
    const total = cv.px.length;
    while (off < total) {
      const len = Math.min(256 * 1024, total - off);
      file.write(cv.px.buffer, cv.px.byteOffset + off, len);
      off += len;
    }
  } finally {
    file.close();
  }
}

function makeTempDir(baseDir) {
  for (const base of [baseDir || ".", std.getenv?.("TMPDIR"), "/tmp"]) {
    if (!base) continue;
    const [dir] = os.mkdtemp(String(base).replace(/\/+$/, "") + "/.takashi-ping-XXXXXX");
    if (dir) return dir;
  }
  throw new Error("no se pudo crear la carpeta temporal del ping");
}

function ensureMediaDir(baseDir) {
  try {
    const [st] = os.stat(baseDir + "/media");
    if (!st) os.mkdir(baseDir + "/media");
  } catch {}
}

async function convertToJpg(inPath, outPath, dir, signal) {
  const exitPath = dir + "/ff.exit";
  const errPath = dir + "/ff.err";
  const script = "command -v ffmpeg >/dev/null 2>&1 || exit 127; ffmpeg -v error -y -i \"$1\" -q:v 4 \"$2\" 2>\"$3\"";
  const args = [inPath, outPath, errPath, exitPath].map(shellQuote).join(" ");
  const wrapper = "sh -c '(" + script + "); echo $? > \"$4\"' _ " + args + " >/dev/null 2>&1 &";
  const proc = std.popen(wrapper, "r");
  if (!proc) throw new Error("no se pudo iniciar la conversión del ping");
  proc.readAsString();
  proc.close();
  const deadline = Date.now() + 20000;
  let raw = null;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("cancelado");
    raw = std.loadFile(exitPath);
    if (raw != null && String(raw).trim() !== "") break;
    raw = null;
    await sleep(80);
  }
  if (raw == null) throw new Error("tiempo agotado convirtiendo el ping");
  const code = Number.parseInt(String(raw).trim(), 10);
  if (code === 127) throw new Error("falta ffmpeg para generar el ping");
  if (code !== 0) {
    const err = String(std.loadFile(errPath) || "").trim().slice(0, 200);
    throw new Error("ffmpeg falló (código " + code + ")" + (err ? ": " + err : ""));
  }
  const [st] = os.stat(outPath);
  if (!st || st.size === 0) throw new Error("el ping generado está vacío");
}

export default {
  name: "ping",
  commands: ["ping", "speed"],
  category: "info",
  light: true,
  description: "Comprueba el tiempo de respuesta y estadísticas del bot",
  usage: "ping",
  cooldownMs: 2000,
  timeoutMs: 180000,
  async run({ m, argv, uptimeMs, memory, processStats, startedAt, queuedMs, config, signal }) {
    const mem = memory();
    const proc = processStats();
    const now = Date.now();
    const antreMs = Math.max(0, Math.round(queuedMs ?? 0));
    const prosesMs = Math.max(0, now - (startedAt ?? now));
    const uptimeText = runtime(uptimeMs() / 1e3);
    const rssText = proc.rssKb != null ? (proc.rssKb / 1024).toFixed(1) + " MB" : "-";
    const memText = (mem.memoryUsedSize / MB).toFixed(1) + " MB";
    const cpuText = proc.cpuMs != null ? (proc.cpuMs / 1e3).toFixed(1) + "s" : "-";
    const time = new Date(now).toISOString().slice(11, 19);
    const textBody = [
      "*" + config.bot.name + "*",
      "",
      "Cola         : " + antreMs + " ms",
      "Proceso local: " + prosesMs + " ms",
      "Tiempo activo: " + uptimeText,
      ...(proc.rssKb != null ? ["RAM (RSS)    : " + rssText] : []),
      "Memoria      : " + memText,
      "Objetos      : " + mem.objCount,
      ...(proc.cpuMs != null ? ["CPU          : " + cpuText] : []),
      "Motor        : MBJS (MochiBerry) + zapo"
    ].join("\n");

    if (String(argv[0] || "").toLowerCase() === "texto") {
      await m.reply(textBody);
      return;
    }

    const baseDir = config?.baseDir || ".";
    const dir = makeTempDir(baseDir);
    const ppmPath = dir + "/ping.ppm";
    ensureMediaDir(baseDir);
    const fileName = "ping-" + now.toString(36) + "-" + Math.floor(Math.random() * 1e6).toString(36) + ".jpg";
    const relPath = "media/" + fileName;
    const jpgPath = baseDir + "/" + relPath;
    try {
      const cv = drawPingCanvas({
        prosesMs, antreMs, uptime: uptimeText, rss: rssText,
        memory: memText, cpu: cpuText, objCount: mem.objCount, time
      });
      writePpm(ppmPath, cv);
      await convertToJpg(ppmPath, jpgPath, dir, signal);
      const card = {
        media: relPath,
        title: "Ping",
        footer: config.bot.name,
        body: [
          "*⌜ Pong ⌟*",
          "",
          "*Respuesta:* " + prosesMs + " ms",
          "*Cola:* " + antreMs + " ms",
          "*Uptime:* " + uptimeText,
          "*Memoria:* " + memText
        ].join("\n"),
        buttons: [
          { type: "quick_reply", display_text: "🤖 Ping", id: (config.prefix?.[0] || "#") + "ping" },
          { type: "quick_reply", display_text: "📋 Menú", id: (config.prefix?.[0] || "#") + "menu" },
          { type: "quick_reply", display_text: "👑 Dueño", id: (config.prefix?.[0] || "#") + "owner" }
        ]
      };
      await m.buttons(card);
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log("PING-CANVAS-ERROR:" + e.message);
      await m.reply(textBody);
    } finally {
      for (const p of [ppmPath, jpgPath, dir + "/ff.exit", dir + "/ff.err"]) os.remove(p);
      os.remove(dir);
    }
  }
};
