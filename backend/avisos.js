// Recordatorios por WhatsApp con CallMeBot (https://www.callmebot.com).
// No revisa nada en segundo plano: los avisos salen cuando pasa algo (una venta, un
// intento fallido de contraseña, una copia que falla) o con una sola alarma programada
// para la próxima hora del aviso diario, que se vuelve a programar al sonar.
const { db } = require('./db');

const getConfig = db.prepare('SELECT valor FROM config WHERE clave = ?');
const setConfig = db.prepare(
  'INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor',
);
db.exec(`
  CREATE TABLE IF NOT EXISTS avisos_log (
    id INTEGER PRIMARY KEY,
    fecha TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    tipo TEXT NOT NULL,
    clave TEXT,
    texto TEXT NOT NULL,
    ok INTEGER NOT NULL DEFAULT 0,
    error TEXT
  );
  CREATE INDEX IF NOT EXISTS ix_avisos_tipo ON avisos_log(tipo, clave);
`);

// Tipos de aviso que se pueden prender o apagar en el panel.
const TIPOS = ['inventario', 'diario', 'seguridad', 'quietas', 'respaldo'];
const PREDETERMINADO = { activos: TIPOS, hora: 8, numeros: [] };

function leer() {
  try {
    return { ...PREDETERMINADO, ...JSON.parse(getConfig.get('avisos')?.valor || '{}') };
  } catch {
    return { ...PREDETERMINADO };
  }
}
function guardar(c) {
  setConfig.run('avisos', JSON.stringify(c));
}
const activo = tipo => {
  const c = leer();
  return c.numeros.some(n => n.telefono && n.apikey) && c.activos.includes(tipo);
};

/** Teléfono con indicativo (+57 si es un celular colombiano de 10 dígitos). */
function normalizarTelefono(t) {
  const d = String(t || '').replace(/[^\d]/g, '');
  if (!d) return '';
  if (d.length === 10 && d.startsWith('3')) return '+57' + d;
  return '+' + d;
}

const insLog = db.prepare('INSERT INTO avisos_log (tipo, clave, texto, ok, error) VALUES (?, ?, ?, ?, ?)');
const yaEnviado = db.prepare('SELECT 1 FROM avisos_log WHERE tipo = ? AND clave = ? AND ok = 1 LIMIT 1');

/** Envía el texto a todos los números configurados. Devuelve los errores (vacío = bien). */
async function enviar(tipo, texto, clave = null) {
  const { numeros } = leer();
  const destinos = numeros.filter(n => n.telefono && n.apikey);
  const errores = [];
  for (const n of destinos) {
    const url = 'https://api.callmebot.com/whatsapp.php?' + new URLSearchParams({
      phone: n.telefono, text: texto, apikey: n.apikey,
    });
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
      const cuerpo = (await r.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      // CallMeBot responde 200 aunque falle; el texto dice si se encoló el mensaje.
      if (!r.ok || /error|invalid|not allowed|apikey is/i.test(cuerpo) && !/queued|sent/i.test(cuerpo)) {
        errores.push(`${n.nombre || n.telefono}: ${cuerpo.slice(0, 160) || 'HTTP ' + r.status}`);
      }
    } catch (e) {
      errores.push(`${n.nombre || n.telefono}: ${e.name === 'TimeoutError' ? 'sin respuesta de CallMeBot' : e.message}`);
    }
    // CallMeBot pide no enviar mensajes seguidos muy rápido.
    if (destinos.length > 1) await new Promise(r => setTimeout(r, 3000));
  }
  if (!destinos.length) errores.push('No hay números configurados.');
  insLog.run(tipo, clave, texto, errores.length < destinos.length ? 1 : 0, errores.join(' | ') || null);
  if (errores.length) console.error('Aviso por WhatsApp con errores:', errores.join(' | '));
  return errores;
}

/** Envía solo si ese aviso (tipo + clave) no se ha enviado antes con éxito. */
async function enviarUnaVez(tipo, clave, texto) {
  if (!activo(tipo) || yaEnviado.get(tipo, clave)) return;
  await enviar(tipo, texto, clave);
}

// ---------- Seguridad ----------
const intentos = []; // tiempos de los intentos fallidos recientes
let ultimoAvisoSeguridad = 0;
function loginFallido(ip, bloqueado) {
  const ahora = Date.now();
  intentos.push(ahora);
  while (intentos.length && intentos[0] < ahora - 15 * 60 * 1000) intentos.shift();
  if (!activo('seguridad')) return;
  const n = intentos.length;
  if (bloqueado) {
    enviar('seguridad', `🔐 ANKARA: el panel se bloqueó 15 minutos por ${n} intentos fallidos de contraseña (IP ${ip}). Si no fuiste tú, cambia la contraseña.`);
    ultimoAvisoSeguridad = ahora;
  } else if (n === 3 && ahora - ultimoAvisoSeguridad > 15 * 60 * 1000) {
    enviar('seguridad', `🔐 ANKARA: 3 intentos fallidos de contraseña en el panel (IP ${ip}).`);
    ultimoAvisoSeguridad = ahora;
  }
}
function passwordCambiada() {
  if (activo('seguridad')) enviar('seguridad', '🔐 ANKARA: se cambió la contraseña del panel. Si no fuiste tú, avisa de inmediato.');
}

// ---------- Aviso diario programado ----------
let alarma = null;
let tareaDiaria = null; // la define api.js: arma y envía los avisos del día
const hoyCO = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);

/** Milisegundos hasta la próxima hora del aviso (hora de Colombia, UTC-5). */
function msHastaProxima(hora) {
  const ahora = new Date();
  const objetivo = new Date(ahora);
  objetivo.setUTCHours(hora + 5, 0, 0, 0);
  if (objetivo <= ahora) objetivo.setUTCDate(objetivo.getUTCDate() + 1);
  return objetivo - ahora;
}
function programar() {
  clearTimeout(alarma);
  const { hora } = leer();
  alarma = setTimeout(async () => {
    await correrDiario();
    programar();
  }, msHastaProxima(hora));
  alarma.unref?.();
}
async function correrDiario() {
  const dia = hoyCO();
  // Si el servidor se reinicia, no se repite el aviso de hoy.
  if (yaEnviado.get('dia', dia)) return;
  insLog.run('dia', dia, 'Revisión diaria', 1, null);
  try {
    await tareaDiaria?.(dia);
  } catch (e) {
    console.error('Error en los avisos del día:', e);
  }
}
function iniciar(tarea) {
  tareaDiaria = tarea;
  programar();
  // Si el servidor estuvo apagado a la hora del aviso, se envía al volver (hasta las 8 p. m.).
  const horaCO = new Date(Date.now() - 5 * 3600 * 1000).getUTCHours();
  if (horaCO >= leer().hora && horaCO < 20) setTimeout(correrDiario, 60 * 1000).unref?.();
}

const ultimos = db.prepare(`SELECT id, fecha, tipo, texto, ok, error FROM avisos_log WHERE tipo != 'dia' ORDER BY id DESC LIMIT 20`);

module.exports = {
  TIPOS, leer, guardar, activo, normalizarTelefono, enviar, enviarUnaVez,
  loginFallido, passwordCambiada, iniciar, programar, ultimos: () => ultimos.all(),
};
