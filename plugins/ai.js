import * as std from "mbjs:std";

function pickMime(bytes) {
  if (!bytes || bytes.length < 4) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49) return "image/webp";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  return "image/jpeg";
}
async function fetchImageBytes(fetch, signal, url, opts = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        signal,
        maxBytes: opts.maxBytes || 12 * 1024 * 1024,
        timeoutMs: opts.timeoutMs || 90000,
        headers: { accept: "image/*,*/*;q=0.8", "user-agent": "Mozilla/5.0" }
      });
      if (!res.ok) throw new Error("el generador devolvió HTTP " + res.status);
      if (res.bytes?.length) return res.bytes;
      if (res.path) {
        const file = std.open(res.path, "rb");
        if (!file) throw new Error("no se pudo leer la imagen");
        try {
          const chunks = [];
          let total = 0;
          while (total < 12 * 1024 * 1024) {
            const buf = new Uint8Array(file.readAsArrayBuffer(256 * 1024));
            if (!buf.length) break;
            chunks.push(buf);
            total += buf.length;
          }
          const out = new Uint8Array(total);
          let off = 0;
          for (const c of chunks) { out.set(c, off); off += c.length; }
          return out;
        } finally { file.close(); res.release?.(); }
      }
      throw new Error("la respuesta no contenía una imagen");
    } catch (e) {
      lastErr = e;
      if (signal?.aborted) throw e;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
    }
  }
  throw lastErr;
}

const TEXT_CMDS = {
  ai: { usage: "Uso: #ai <pregunta>", p: (x) => x },
  code: { usage: "Uso: #code <qué programa necesitas>", p: (x) => "Actúa como un programador experto. Responde en español con código limpio y una explicación breve. Pedido: " + x },
  resumir: { usage: "Uso: #resumir <texto largo>", p: (x) => "Resume el siguiente texto en español, claro y breve:\n\n" + x },
  explica: { usage: "Uso: #explica <tema>", p: (x) => "Explica en español de forma sencilla y con un ejemplo: " + x },
  corregir: { usage: "Uso: #corregir <texto>", p: (x) => "Corrige la ortografía y gramática del siguiente texto en español. Devuelve solo el texto corregido y luego una breve lista de cambios:\n\n" + x },
  redactar: { usage: "Uso: #redactar <tema o instrucción>", p: (x) => "Redacta en español un texto claro y bien escrito sobre: " + x },
  email: { usage: "Uso: #email <tema o instrucción>", p: (x) => "Escribe un correo electrónico profesional en español sobre: " + x + ". Incluye asunto y firma genérica." },
  poema: { usage: "Uso: #poema <tema>", p: (x) => "Escribe un poema corto y bonito en español sobre: " + x },
  cuento: { usage: "Uso: #cuento <tema>", p: (x) => "Escribe un cuento corto en español (máximo 250 palabras) sobre: " + x },
  chiste: { usage: "Uso: #chiste [tema]", p: (x) => "Cuenta un chiste original y limpio en español" + (x ? " sobre " + x : "") + "." },
  ideas: { usage: "Uso: #ideas <tema>", p: (x) => "Dame 8 ideas creativas y originales en español sobre: " + x + ". Preséntalas en lista." },
  consejo: { usage: "Uso: #consejo <tema>", p: (x) => "Dame consejos prácticos y útiles en español sobre: " + x },
  debate: { usage: "Uso: #debate <tema>", p: (x) => "Analiza en español el tema \"" + x + "\" con ventajas, desventajas y una conclusión breve." },
  receta: { usage: "Uso: #receta <ingredientes o platillo>", p: (x) => "Dame una receta sencilla en español con pasos claros para: " + x },
  rutina: { usage: "Uso: #rutina <objetivo>", p: (x) => "Crea una rutina semanal sencilla en español para: " + x + ". Incluye días y consejos básicos." },
  viaje: { usage: "Uso: #viaje <destino>", p: (x) => "Hazme un itinerario breve de viaje en español para: " + x + ". Incluye lugares, comida y consejos." },
  examen: { usage: "Uso: #examen <tema>", p: (x) => "Crea 5 preguntas de examen con respuestas en español sobre: " + x },
  resolver: { usage: "Uso: #resolver <problema>", p: (x) => "Resuelve paso a paso en español el siguiente problema, explicando cada paso: " + x },
  negocio: { usage: "Uso: #negocio <idea o sector>", p: (x) => "Dame ideas de negocio realistas en español para: " + x + ". Incluye fortalezas y primeros pasos." },
  historia: { usage: "Uso: #historia <tema>", p: (x) => "Cuenta en español la historia o contexto de: " + x + " en un resumen claro y breve." },
  resena: { usage: "Uso: #resena <producto/película/libro>", p: (x) => "Escribe una reseña breve y equilibrada en español sobre: " + x },
  guion: { usage: "Uso: #guion <tema>", p: (x) => "Escribe un guion corto en español (escena con diálogos) sobre: " + x },
  titulos: { usage: "Uso: #titulos <tema>", p: (x) => "Propón 10 títulos creativos en español para: " + x },
  prompt: { usage: "Uso: #prompt <idea>", p: (x) => "Convierte la siguiente idea en un prompt detallado en inglés para un generador de imágenes: " + x },
  traducir: { usage: "Uso: #traducir <texto>", p: (x) => "Traduce el siguiente texto al inglés, manteniendo el sentido y un tono natural:\n\n" + x }
};
const TEXT_ALIASES = {
  ia: "ai", ask: "ai", preguntar: "ai", chat: "ai",
  programar: "code", codigo: "code",
  resumen: "resumir", explicar: "explica", explicacion: "explica",
  corregir: "corregir", ortografia: "corregir", redactar: "redactar", escribir: "redactar",
  correo: "email", poesia: "poema", historia: "historia", cuento: "cuento", relato: "cuento",
  joke: "chiste", idea: "ideas", brainstorm: "ideas", consejos: "consejo", ventajas: "debate",
  cocina: "receta", ejercicio: "rutina", itinerario: "viaje", quiz: "examen", prueba: "examen",
  math: "resolver", matematicas: "resolver", negocio: "negocio", emprender: "negocio",
  resena: "resena", guion: "guion", titulo: "titulos", promptimg: "prompt", translate: "traducir"
};

const IMG_CMDS = {
  img: { usage: "Uso: #img <descripción>", style: "", size: [1024, 1024], label: "🎨 Imagen" },
  realista: { usage: "Uso: #realista <descripción>", style: "fotografía hiperrealista, iluminación cinematográfica, cámara profesional, 8k, " , size: [1024, 1024], label: "📷 Fotorrealista" },
  animepic: { usage: "Uso: #animepic <descripción>", style: "estilo anime japonés, cel shading, colores vibrantes, arte digital de alta calidad, ", size: [1024, 1024], label: "🌸 Anime" },
  arte: { usage: "Uso: #arte <descripción>", style: "pintura digital artística, pinceladas suaves, iluminación mágica, obra de arte, ", size: [1024, 1024], label: "🖼️ Arte digital" },
  logo: { usage: "Uso: #logo <descripción>", style: "diseño de logotipo profesional, minimalista, vectorial, fondo limpio, alta calidad, ", size: [1024, 1024], label: "🔷 Logo" },
  avatar: { usage: "Uso: #avatar <descripción>", style: "retrato de avatar de perfil, primer plano, fondo suave, iluminación agradable, ", size: [1024, 1024], label: "👤 Avatar" },
  pixelart: { usage: "Uso: #pixelart <descripción>", style: "pixel art retro 16 bits, colores vivos, sombras pixeladas, ", size: [1024, 1024], label: "🕹️ Pixel art" },
  wallai: { usage: "Uso: #wallai <descripción>", style: "fondo de pantalla panorámico, composición cinematográfica, ultra detallado, ", size: [1280, 720], label: "🏞️ Fondo IA" },
  stickerai: { usage: "Uso: #stickerai <descripción>", style: "sticker kawaii, contorno grueso, fondo blanco liso, colores brillantes, ", size: [1024, 1024], label: "🧸 Sticker IA" }
};
const IMG_ALIASES = {
  imagen: "img", image: "img", dibujar: "img", foto: "realista", fotorealista: "realista",
  animeimg: "animepic", animeart: "animepic", arte: "arte", pintura: "arte",
  logotipo: "logo", avatar: "avatar", pixelart: "pixelart", pixel: "pixelart",
  wallai: "wallai", wallpaperai: "wallai", fondoia: "wallai", stickerai: "stickerai", sticker: "stickerai"
};
const ALL_TEXT = Object.keys(TEXT_CMDS).concat(Object.keys(TEXT_ALIASES));
const ALL_IMG = Object.keys(IMG_CMDS).concat(Object.keys(IMG_ALIASES));

function resolveCmd(cmd) {
  if (TEXT_CMDS[cmd]) return { kind: "text", key: cmd };
  if (TEXT_ALIASES[cmd]) return { kind: "text", key: TEXT_ALIASES[cmd] };
  if (IMG_CMDS[cmd]) return { kind: "image", key: cmd };
  if (IMG_ALIASES[cmd]) return { kind: "image", key: IMG_ALIASES[cmd] };
  return null;
}

export default {
  name: "ai",
  commands: Object.keys(TEXT_CMDS).concat(Object.keys(IMG_CMDS)),
  aliases: Object.keys(TEXT_ALIASES).concat(Object.keys(IMG_ALIASES)),
  category: "ai",
  description: "Inteligencia artificial: chat, código, textos, ideas, recetas, viajes e imágenes con estilos",
  usage: "ai <pregunta> | code <pedido> | resumir <texto> | explica <tema> | img <descripción> | logo <texto> | ...",
  cooldownMs: 4000,
  timeoutMs: 150000,
  async run(ctx) {
    const { m, fetch, signal } = ctx;
    const cmd = String(m.command || "").toLowerCase();
    const input = String(ctx.args ?? (Array.isArray(ctx.argv) ? ctx.argv.join(" ") : "")).trim();
    const info = resolveCmd(cmd);
    if (!info) return;
    try {
      if (info.kind === "image") {
        const spec = IMG_CMDS[info.key];
        if (!input) return m.reply(spec.usage + "\nEjemplo: " + spec.usage.replace("<descripción>", "un gato astronauta"));
        const prompt = (spec.style + input).slice(0, 900);
        const [w, h] = spec.size;
        const seed = Math.floor(Math.random() * 1e6);
        const url = "https://image.pollinations.ai/prompt/" + encodeURIComponent(prompt) + "?width=" + w + "&height=" + h + "&model=sana&nologo=true&seed=" + seed;
        await m.reply("🎨 Generando " + spec.label.toLowerCase() + "…");
        const bytes = await fetchImageBytes(fetch, signal, url, { timeoutMs: 110000 });
        if (!bytes?.length) throw new Error("la imagen llegó vacía");
        await m.reply({ type: "image", media: bytes, mimetype: pickMime(bytes), caption: spec.label + "\n*" + input.slice(0, 200) + "*" });
        return;
      }
      const spec = TEXT_CMDS[info.key];
      if (!input) return m.reply(spec.usage + "\nEjemplo: " + spec.usage.replace(/<[^>]+>/, "hola mundo"));
      const prompt = spec.p(input).slice(0, 1400);
      const url = "https://text.pollinations.ai/" + encodeURIComponent(prompt) + "?model=openai";
      const headers = { accept: "text/plain", "user-agent": "Mozilla/5.0" };
      const apiKey = ctx.config?.ai?.apiKey || ctx.config?.ai?.key;
      if (apiKey) headers.authorization = "Bearer " + apiKey;
      let text = "", lastErr;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch(url, { signal, maxBytes: 256 * 1024, timeoutMs: 65000, headers });
          const raw = String(await res.text()).trim();
          if (!res.ok) {
            if (res.status === 402 || res.status === 429 || /free limit reached|rate limit/i.test(raw)) {
              const wm = raw.match(/wait\s+(\d+)\s+seconds/i);
              throw new Error("la IA gratuita alcanzó su límite temporal" + (wm ? "; intenta de nuevo en ~" + wm[1] + " s" : "; espera un momento") + ". También puedes añadir tu API key de Pollinations en takashi.json → ai.apiKey");
            }
            if (res.status >= 500) throw new Error("la IA devolvió HTTP " + res.status);
            throw new Error("la IA devolvió HTTP " + res.status + (raw ? ": " + raw.slice(0, 120) : ""));
          }
          if (/^\{"status":\d+,"success":false/i.test(raw)) throw new Error("la IA devolvió un error: " + raw.slice(0, 120));
          text = raw;
          break;
        } catch (e) {
          lastErr = e;
          if (signal?.aborted) throw e;
          if (/límite temporal/.test(e.message)) throw e;
          if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
        }
      }
      if (!text) throw lastErr || new Error("sin respuesta de la IA");
      if (text.length > 3900) text = text.slice(0, 3900).trimEnd() + "…";
      await m.reply(text);
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log("AI-ERROR:" + cmd + " " + e.message);
      await m.reply("⚠️ Error con la IA: " + e.message);
    }
  }
};
