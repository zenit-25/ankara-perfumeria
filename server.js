// Supervisor del servidor de Ankara (lo arranca Voriam con "node server.js").
// Lanza backend/app.js y lo reinicia solo cuando se publica una versión nueva
// (el despliegue sube version.txt al final) o si se cae. Así no hace falta
// reiniciar a mano desde el panel de Voriam después de cada despliegue.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const APP = path.join(__dirname, 'backend', 'app.js');
const MARCA = path.join(
  __dirname,
  process.env.STATIC_DIR || 'dist/perfumeria-landing/browser',
  'version.txt',
);

let hijo = null;
let saliendo = false;
let reinicioPendiente = null;

function arrancar() {
  hijo = spawn(process.execPath, [APP], {
    stdio: 'inherit',
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
  });
  const este = hijo;
  este.on('exit', (code, signal) => {
    if (saliendo) return;
    if (hijo === este) {
      console.log(`[supervisor] la app terminó (${signal || code}); reiniciando en 2 s...`);
      setTimeout(arrancar, 2000);
    }
  });
}

function reiniciar(motivo) {
  clearTimeout(reinicioPendiente);
  // Espera un momento por si aún se están subiendo archivos.
  reinicioPendiente = setTimeout(() => {
    console.log(`[supervisor] ${motivo}: reiniciando la app...`);
    const viejo = hijo;
    hijo = null;
    if (viejo && viejo.exitCode === null) {
      viejo.once('exit', arrancar);
      viejo.kill('SIGTERM');
      setTimeout(() => viejo.exitCode === null && viejo.kill('SIGKILL'), 5000);
    } else {
      arrancar();
    }
  }, 3000);
}

let versionActual = leerVersion();
function leerVersion() {
  try {
    return fs.readFileSync(MARCA, 'utf8').trim();
  } catch {
    return '';
  }
}
fs.watchFile(MARCA, { interval: 2000 }, () => {
  const nueva = leerVersion();
  if (nueva && nueva !== versionActual) {
    versionActual = nueva;
    reiniciar(`nueva versión ${nueva.slice(0, 7)}`);
  }
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    saliendo = true;
    if (hijo && hijo.exitCode === null) {
      hijo.once('exit', () => process.exit(0));
      hijo.kill('SIGTERM');
      setTimeout(() => process.exit(0), 5000);
    } else process.exit(0);
  });
}

console.log('[supervisor] iniciando Ankara Perfumería');
arrancar();
