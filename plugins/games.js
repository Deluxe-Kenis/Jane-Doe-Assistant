const GAME_TTL = 10 * 60 * 1000;
const guessGames = new Map();
const hangmanGames = new Map();
const triviaGames = new Map();
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function firstArg(ctx) {
  const a = String(ctx.args ?? (Array.isArray(ctx.argv) ? ctx.argv.join(" ") : "")).trim();
  return a;
}
function cleanGame(map, chat) {
  const g = map.get(chat);
  if (g && Date.now() - g.at > GAME_TTL) { map.delete(chat); return null; }
  return g || null;
}

const PPT = {
  piedra: { beats: "tijera", emoji: "🪨" }, papel: { beats: "piedra", emoji: "📄" }, tijera: { beats: "papel", emoji: "✂️" }
};
async function cmdPpt(ctx, input) {
  const m = ctx.m;
  let choice = input.toLowerCase().trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (choice === "rock") choice = "piedra";
  if (choice === "paper") choice = "papel";
  if (choice === "scissors") choice = "tijera";
  if (!PPT[choice]) return m.reply("Uso: #ppt piedra | papel | tijera\nEjemplo: #ppt piedra");
  const bot = pick(Object.keys(PPT));
  let result;
  if (bot === choice) result = "🤝 ¡Empate!";
  else if (PPT[choice].beats === bot) result = "🎉 ¡Ganaste!";
  else result = "😈 ¡Ganó el bot!";
  await m.reply("*🪨📄✂️ Piedra, Papel o Tijera*\n\n*Tú:* " + PPT[choice].emoji + " " + choice + "\n*Bot:* " + PPT[bot].emoji + " " + bot + "\n\n" + result);
}

const GUESS_HINTS = ["Es un número entre 1 y 100.", "Pista: piensa en algo pequeño.", "Pista: está más cerca de 50 si es alto."];
async function cmdAdivina(ctx, input) {
  const m = ctx.m;
  const chat = m.chat || "global";
  const raw = input.trim();
  if (!raw || raw.toLowerCase() === "nuevo" || raw.toLowerCase() === "reiniciar") {
    const target = 1 + Math.floor(Math.random() * 100);
    guessGames.set(chat, { target, tries: 0, at: Date.now(), hint: pick(GUESS_HINTS) });
    return m.reply("*🎯 Adivina el número*\n\nPensé un número del *1 al 100*.\nAdivínalo con: *#adivina <número>*\n\n" + pick(GUESS_HINTS) + "\n_Tienes 10 intentos._");
  }
  const game = cleanGame(guessGames, chat);
  if (!game) return m.reply("No hay una partida activa. Inicia una con *#adivina*.");
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1 || n > 100) return m.reply("Escribe un número válido del 1 al 100.");
  game.tries++;
  game.at = Date.now();
  if (n === game.target) {
    guessGames.delete(chat);
    return m.reply("🎉 *¡Correcto!* El número era *" + game.target + "*.\nLo lograste en *" + game.tries + "* intento(s).");
  }
  if (game.tries >= 10) {
    guessGames.delete(chat);
    return m.reply("😢 *¡Se acabaron los intentos!* El número era *" + game.target + "*.\nUsa *#adivina* para jugar otra vez.");
  }
  const hint = n < game.target ? "📈 Es *mayor* que " + n : "📉 Es *menor* que " + n;
  await m.reply(hint + "\nIntentos: *" + game.tries + "/10*");
}

const WORDS = [
  ["murcielago", "Animal que vuela de noche"], ["universidad", "Lugar donde estudias una carrera"],
  ["computadora", "Máquina para programar y navegar"], ["electricidad", "Energía que ilumina las casas"],
  ["bicicleta", "Vehículo de dos ruedas"], ["astronauta", "Viaja al espacio"], ["biblioteca", "Lugar lleno de libros"],
  ["chocolate", "Dulce hecho de cacao"], ["guitarra", "Instrumento de cuerdas"], ["mariposa", "Insecto de alas coloridas"],
  ["arcoiris", "Aparece después de la lluvia"], ["volcan", "Montaña que puede explotar"], ["planeta", "Gira alrededor del sol"],
  ["campeon", "Ganador de una competencia"], ["pelicula", "Historia filmada para el cine"], ["telefono", "Sirve para llamar y chatear"],
  ["ventana", "Sirve para mirar hacia afuera"], ["cocina", "Lugar donde se prepara la comida"], ["jardin", "Lugar con plantas y flores"],
  ["diamante", "Piedra preciosa muy dura"]
];
const HANG = ["🟢🟢🟢🟢🟢🟢", "🟡🟢🟢🟢🟢🟢", "🟡🟡🟢🟢🟢🟢", "🟠🟡🟡🟢🟢🟢", "🟠🟠🟡🟡🟢🟢", "🔴🟠🟠🟡🟡🟢", "💀🔴🔴🟠🟠🟡"];
function hangText(g) {
  return g.word.split("").map((ch) => g.guessed.includes(ch) ? ch.toUpperCase() : "＿").join(" ") +
    "\n\n" + HANG[Math.min(6, g.fails)] + "\nFallos: *" + g.fails + "/6*\nLetras usadas: " + (g.guessed.length ? g.guessed.join(", ") : "-");
}
async function cmdAhorcado(ctx, input) {
  const m = ctx.m;
  const chat = m.chat || "global";
  const raw = input.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const game = cleanGame(hangmanGames, chat);
  if (!raw || raw === "nuevo" || raw === "reiniciar" || !game) {
    const [word, hint] = pick(WORDS);
    const g = { word, guessWord: word, hint, guessed: [], fails: 0, at: Date.now() };
    hangmanGames.set(chat, g);
    return m.reply("*🎭 Ahorcado*\n\n" + "＿ ".repeat(word.length) + "\n\n💡 *Pista:* " + hint + "\n\nEscribe una letra con: *#ahorcado <letra>*\nTienes 6 fallos.");
  }
  if (/^[a-z]$/.test(raw)) {
    if (game.guessed.includes(raw)) return m.reply("Ya usaste la letra *" + raw.toUpperCase() + "*.\n\n" + hangText(game));
    game.guessed.push(raw);
    game.at = Date.now();
    if (!game.word.includes(raw)) game.fails++;
    if (game.fails >= 6) {
      hangmanGames.delete(chat);
      return m.reply("💀 *¡Ahorcado!* La palabra era *" + game.word.toUpperCase() + "*.\n\n" + HANG[6] + "\nUsa *#ahorcado* para jugar otra vez.");
    }
    if (game.word.split("").every((ch) => game.guessed.includes(ch))) {
      hangmanGames.delete(chat);
      return m.reply("🎉 *¡Ganaste!* Adivinaste *" + game.word.toUpperCase() + "*.\n\n" + hangText(game));
    }
    return m.reply("*🎭 Ahorcado*\n\n" + hangText(game));
  }
  if (raw === "pista") return m.reply("💡 *Pista:* " + game.hint);
  if (raw.length > 2) {
    if (raw === game.word) {
      hangmanGames.delete(chat);
      return m.reply("🎉 *¡Correcto!* La palabra era *" + game.word.toUpperCase() + "*.");
    }
    game.fails++;
    game.at = Date.now();
    if (game.fails >= 6) {
      hangmanGames.delete(chat);
      return m.reply("💀 *¡Ahorcado!* La palabra era *" + game.word.toUpperCase() + "*.");
    }
    return m.reply("❌ Esa no es la palabra.\n\n" + hangText(game));
  }
  return m.reply("Envía una letra: *#ahorcado <letra>*");
}

const TRIVIA = [
  { q: "¿Cuál es el planeta más grande del sistema solar?", o: ["Marte", "Júpiter", "Saturno", "Venus"], a: 1 },
  { q: "¿Cuántos corazones tiene un pulpo?", o: ["1", "2", "3", "4"], a: 2 },
  { q: "¿Cuál es el río más largo del mundo?", o: ["Nilo", "Amazonas", "Misisipi", "Danubio"], a: 1 },
  { q: "¿En qué año llegó el ser humano a la Luna?", o: ["1965", "1969", "1972", "1959"], a: 1 },
  { q: "¿Cuál es el elemento más abundante del universo?", o: ["Oxígeno", "Carbono", "Hidrógeno", "Helio"], a: 2 },
  { q: "¿Quién pintó la Mona Lisa?", o: ["Van Gogh", "Picasso", "Da Vinci", "Miguel Ángel"], a: 2 },
  { q: "¿Cuántos lados tiene un hexágono?", o: ["5", "6", "7", "8"], a: 1 },
  { q: "¿Cuál es la capital de Australia?", o: ["Sídney", "Melbourne", "Canberra", "Perth"], a: 2 },
  { q: "¿Qué gas respiran las plantas para hacer fotosíntesis?", o: ["Oxígeno", "Nitrógeno", "Dióxido de carbono", "Hidrógeno"], a: 2 },
  { q: "¿Cuántos minutos tiene un día?", o: ["1200", "1440", "1800", "2400"], a: 1 },
  { q: "¿Qué animal es el más rápido en tierra?", o: ["León", "Guepardo", "Caballo", "Tigre"], a: 1 },
  { q: "¿Cómo se llama el satélite natural de la Tierra?", o: ["Marte", "Fobos", "La Luna", "Titán"], a: 2 }
];
async function cmdTrivia(ctx, input) {
  const m = ctx.m;
  const chat = m.chat || "global";
  const raw = input.trim();
  const game = cleanGame(triviaGames, chat);
  if (!raw || raw.toLowerCase() === "nuevo" || !game) {
    const idx = Math.floor(Math.random() * TRIVIA.length);
    triviaGames.set(chat, { idx, at: Date.now() });
    const q = TRIVIA[idx];
    return m.reply("*🧠 Trivia*\n\n" + q.q + "\n\n" + q.o.map((o, i) => "  " + (i + 1) + ". " + o).join("\n") + "\n\nResponde con *#trivia <número>*");
  }
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1 || n > 4) return m.reply("Elige una opción del 1 al 4.");
  const q = TRIVIA[game.idx];
  triviaGames.delete(chat);
  if (n - 1 === q.a) return m.reply("✅ *¡Correcto!* La respuesta es *" + q.o[q.a] + "*.");
  await m.reply("❌ *Incorrecto.* La respuesta correcta era *" + q.o[q.a] + "*. ¡Suerte la próxima!");
}

const VERDADES = [
  "¿Cuál fue tu momento más vergonzoso?", "¿Cuál es tu mayor miedo?", "¿A quién del grupo le contarías un secreto?",
  "¿Qué es lo más raro que has buscado en internet?", "¿Cuál es tu crush imposible?", "¿Cuál fue la última mentira que dijiste?",
  "¿Qué canción escuchas a escondidas?", "¿Cuál es la peor excusa que has inventado?", "¿A quién del grupo le prestarías tu celular sin miedo?",
  "¿Cuál es tu comida más odiada?"
];
const RETOS = [
  "Escribe un piropo a la última persona que te escribió.", "Manda un sticker sin contexto.", "Escribe tu nombre al revés sin equivocarte.",
  "Cuenta un chiste sin reírte.", "Escribe una frase en otro idioma y que el grupo adivine qué dice.", "Escribe 3 emojis que te describan.",
  "Menciona a alguien del grupo y dile algo bonito.", "Escribe la canción que tienes en mente ahora mismo.", "Manda el último emoji que usaste.",
  "Escribe un mini poema de 2 líneas a alguien del grupo."
];
async function cmdVerdad(ctx) {
  await ctx.m.reply("*🫣 Verdad*\n\n" + pick(VERDADES));
}
async function cmdReto(ctx) {
  await ctx.m.reply("*🔥 Reto*\n\n" + pick(RETOS));
}
const BALL8 = [
  "Sí, definitivamente.", "Sin duda alguna.", "Mis fuentes dicen que sí.", "Puedes contar con ello.", "Muy probablemente.",
  "No cuentes con ello.", "Mi respuesta es no.", "Mis fuentes dicen que no.", "Las perspectivas no son buenas.", "Es posible, pero no seguro."
];
async function cmd8ball(ctx, input) {
  if (!input) return ctx.m.reply("Uso: #8ball <pregunta>\nEjemplo: #8ball ¿ganaré la partida?");
  await ctx.m.reply("*🎱 Bola mágica*\n\n_" + input + "_\n\n➡️ *" + pick(BALL8) + "*");
}
async function cmdShip(ctx, input) {
  const parts = input.split(/\s*(?:y|&|,|\+|\||-)\s*|\s+/i).map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return ctx.m.reply("Uso: #ship <nombre1> <nombre2>\nEjemplo: #ship Ana Carlos");
  const a = parts[0], b = parts.slice(1).join(" ");
  let h = 0;
  const s = (a + "+" + b).toLowerCase();
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const pct = h % 101;
  const barLen = Math.round(pct / 10);
  const bar = "💖".repeat(barLen) + "🤍".repeat(10 - barLen);
  const msg = pct >= 80 ? "¡Almas gemelas! 💞" : pct >= 60 ? "¡Muy buena química! 😍" : pct >= 40 ? "Puede funcionar 😊" : pct >= 20 ? "Amistad con posibilidades 🤔" : "Mejor como amigos 🙃";
  await ctx.m.reply("*💘 Ship*\n\n" + a + " + " + b + "\n" + bar + "\n*" + pct + "%*\n\n" + msg);
}
async function cmdSorteo(ctx, input) {
  const sep = input.includes("|") ? "|" : input.includes(",") ? "," : input.includes(";") ? ";" : "\n";
  const items = input.split(sep).map((s) => s.trim()).filter(Boolean);
  if (items.length < 2) return ctx.m.reply("Uso: #sorteo opción1, opción2, opción3\nEjemplo: #sorteo pizza, hamburguesa, sushi");
  await ctx.m.reply("*🎰 Sorteo*\n\nParticipantes: " + items.length + "\n\n🏆 Resultado: *" + pick(items) + "*");
}
export default {
  name: "games",
  commands: ["ppt", "adivina", "ahorcado", "trivia", "verdad", "reto", "8ball", "ship", "sorteo"],
  aliases: ["rps", "piedrapapel", "guess", "bola", "ruleta", "azar", "truth", "dare"],
  category: "fun",
  description: "Juegos y diversión: piedra/papel/tijera, adivina, ahorcado, trivia, verdad/reto, 8ball, ship y sorteo",
  usage: "ppt piedra|papel|tijera | adivina [número] | ahorcado [letra] | trivia [1-4] | verdad | reto | 8ball <pregunta> | ship <a> <b> | sorteo <a, b, c>",
  cooldownMs: 1200,
  timeoutMs: 30000,
  async run(ctx) {
    const cmd = String(ctx.m.command || "").toLowerCase();
    const input = firstArg(ctx);
    try {
      if (cmd === "ppt" || cmd === "rps" || cmd === "piedrapapel") return await cmdPpt(ctx, input);
      if (cmd === "adivina" || cmd === "guess") return await cmdAdivina(ctx, input);
      if (cmd === "ahorcado") return await cmdAhorcado(ctx, input);
      if (cmd === "trivia") return await cmdTrivia(ctx, input);
      if (cmd === "verdad" || cmd === "truth") return await cmdVerdad(ctx);
      if (cmd === "reto" || cmd === "dare") return await cmdReto(ctx);
      if (cmd === "8ball" || cmd === "bola") return await cmd8ball(ctx, input);
      if (cmd === "ship") return await cmdShip(ctx, input);
      if (cmd === "sorteo" || cmd === "ruleta" || cmd === "azar") return await cmdSorteo(ctx, input);
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      console.log("GAMES-ERROR:" + cmd + " " + e.message);
      await ctx.m.reply("⚠️ Error en el juego: " + e.message);
    }
  }
};
