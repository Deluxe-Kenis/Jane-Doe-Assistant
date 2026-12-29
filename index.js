const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const dir = __dirname;
const bin = path.join(dir, 'takashi-bot');
const config = path.join(dir, 'takashi.json');
const pluginDir = path.join(dir, 'plugins');

// #update sale con std.exit(3) para pedirle al supervisor que relance el binario.
const RESTART_CODE = 3;
const MAX_CRASH_RETRIES = 3;
const PLUGIN_SCAN_MS = 3000;

if (!fs.existsSync(config)) {
  console.error('[Jane Doe] Falta takashi.json. Copia takashi.example.json a takashi.json y completa tus datos.');
  process.exit(1);
}
if (!fs.existsSync(bin)) {
  console.error('[Jane Doe] No se encontró takashi-bot en la carpeta del proyecto.');
  process.exit(1);
}

try { fs.chmodSync(bin, 0o755); } catch {}

if (process.platform !== 'linux' || process.arch !== 'x64') {
  console.error(`[Jane Doe] Este bot necesita Linux x86_64. Entorno actual: ${process.platform}/${process.arch}`);
  process.exit(1);
}

const env = { ...process.env, TAKASHI_BASE_DIR: dir };

let child = null;
let stopping = false;
let pluginRestartPending = false;
let crashRetries = 0;
let updateRestarts = 0;
let lastStart = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function start() {
  if (stopping) return;
  lastStart = Date.now();
  child = spawn(bin, [], { cwd: dir, stdio: 'inherit', env });

  child.on('error', (err) => {
    console.error('[Jane Doe] No se pudo iniciar takashi-bot:', err.message);
    console.error('Asegúrate de que el servidor sea Linux x86_64 y tenga openssl, zlib y sqlite instalados.');
    stopping = true;
    process.exit(1);
  });

  child.on('exit', (code, signal) => onExit(code, signal));
}

async function onExit(code, signal) {
  child = null;
  if (stopping) return;

  // Reinicio provocado por cambios en plugins/: no salir, solo relanzar.
  if (signal === 'SIGTERM' && pluginRestartPending) {
    pluginRestartPending = false;
    console.log('[Jane Doe] Plugins actualizados; relanzando takashi-bot…');
    await sleep(800);
    start();
    return;
  }

  if (signal) {
    console.error(`[Jane Doe] takashi-bot terminó por señal ${signal}`);
    process.exit(1);
  }
  if (code === 0) {
    console.log('[Jane Doe] takashi-bot terminó limpiamente.');
    process.exit(0);
  }

  if (code === RESTART_CODE) {
    updateRestarts++;
    const rapid = Date.now() - lastStart < 5000;
    const delay = rapid ? Math.min(30000, 2000 * updateRestarts) : 800;
    if (rapid) {
      console.warn(`[Jane Doe] Reinicios consecutivos (${updateRestarts}); esperando ${Math.round(delay / 1000)} s antes de relanzar.`);
    } else {
      console.log('[Jane Doe] Reinicio solicitado por #update; relanzando takashi-bot...');
    }
    await sleep(delay);
    start();
    return;
  }

  crashRetries++;
  if (crashRetries <= MAX_CRASH_RETRIES) {
    const delay = 2000 * crashRetries;
    console.error(`[Jane Doe] takashi-bot salió con código ${code}; reintentando (${crashRetries}/${MAX_CRASH_RETRIES}) en ${delay / 1000} s...`);
    await sleep(delay);
    start();
    return;
  }
  console.error(`[Jane Doe] takashi-bot falló repetidamente (código ${code}); deteniendo el supervisor.`);
  process.exit(code ?? 1);
}

function scanPluginMtimes() {
  let changed = false;
  const files = [];
  try {
    files = fs.readdirSync(pluginDir).filter((f) => f.endsWith('.js'));
  } catch {}
  for (const f of files) {
    try {
      const st = fs.statSync(path.join(pluginDir, f));
      const prev = pluginMtimes.get(f);
      const cur = st.mtimeMs;
      if (prev === undefined) {
        pluginMtimes.set(f, cur);
        changed = true; // archivo nuevo
      } else if (cur !== prev) {
        pluginMtimes.set(f, cur);
        changed = true;
      }
    } catch {}
  }
  for (const f of pluginMtimes.keys()) {
    if (!files.includes(f)) {
      pluginMtimes.delete(f);
      changed = true; // archivo eliminado
    }
  }
  return changed;
}

const pluginMtimes = new Map();

function startPluginWatcher() {
  // Primera pasada: solo establece la línea base, sin reiniciar.
  scanPluginMtimes();
  setInterval(() => {
    if (stopping) return;
    if (scanPluginMtimes()) {
      console.log('[Jane Doe] Cambio detectado en plugins/; relanzando takashi-bot…');
      pluginRestartPending = true;
      if (child && child.pid) {
        try { child.kill('SIGTERM'); } catch {}
      } else {
        start();
      }
    }
  }, PLUGIN_SCAN_MS).unref?.();
}

function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[Jane Doe] Recibido ${signal}; deteniendo takashi-bot...`);
  if (child && child.pid) {
    try { child.kill(signal); } catch {}
    const timer = setTimeout(() => process.exit(0), 5000);
    timer.unref?.();
  } else {
    process.exit(0);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGHUP', () => shutdown('SIGHUP'));

start();
startPluginWatcher();
