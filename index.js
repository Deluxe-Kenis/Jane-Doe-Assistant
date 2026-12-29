const { spawnSync, spawn } = require('child_process');
const { chmodSync, existsSync } = require('fs');
const path = require('path');

const dir = __dirname;
const bin = path.join(dir, 'takashi-bot');
const config = path.join(dir, 'takashi.json');

if (!existsSync(config)) {
  console.error('[Jane Doe] Falta takashi.json. Copia takashi.example.json a takashi.json y completa tus datos.');
  process.exit(1);
}
if (!existsSync(bin)) {
  console.error('[Jane Doe] No se encontró takashi-bot en la carpeta del proyecto.');
  process.exit(1);
}

try { chmodSync(bin, 0o755); } catch {}

if (process.platform !== 'linux' || process.arch !== 'x64') {
  console.error(`[Jane Doe] Este bot necesita Linux x86_64. Entorno actual: ${process.platform}/${process.arch}`);
  process.exit(1);
}

const child = spawn(bin, [], { cwd: dir, stdio: 'inherit', env: process.env });

child.on('error', (err) => {
  console.error('[Jane Doe] No se pudo iniciar takashi-bot:', err.message);
  console.error('Asegúrate de que el servidor sea Linux x86_64 y tenga libsodium, openssl, zlib y sqlite instalados.');
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`[Jane Doe] takashi-bot terminó por señal ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 0);
});
