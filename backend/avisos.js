// Recordatorios del panel como notificaciones del navegador (Web Push).
// Solo los celulares que las activan desde el panel (con la contraseña) las reciben.
// No revisa nada en segundo plano: los avisos salen cuando pasa algo (una venta, un
// intento fallido de contraseña, una copia que falla) o con una sola alarma programada
// para la próxima hora del aviso diario, que se vuelve a programar al sonar.
const { db } = require('./db');
const { crearClavesVapid, enviarPush } = require('./webpush');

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
  -- Celulares que activaron las notificaciones.
  CREATE TABLE IF NOT EXISTS dispositivos (
    id INTEGER PRIMARY KEY,
    nombre TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    creado TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

// Claves VAPID del servidor (se crean una sola vez).
let claves = null;
try {
  claves = JSON.parse(getConfig.get('vapid')?.valor || 'null');
} catch {
  claves = null;
}
if (!claves) {
  claves = crearClavesVapid();
  setConfig.run('vapid', JSON.stringify(claves));
}
const CONTACTO = 'https://ankaraperfumes.shop';
const clavePublica = () => claves.publica;

// Tipos de aviso que se pueden prender o apagar en el panel.
const TIPOS = ['inventario', 'diario', 'seguridad', 'quietas', 'respaldo'];
const PREDETERMINADO = { activos: TIPOS, hora: 8, ocultar: true };
// A dónde lleva cada aviso al tocarlo.
const DESTINO = { inventario: '#inventario', diario: '#ventas', quietas: '#inventario', seguridad: '#avisos', respaldo: '#mas' };

function leer() {
  try {
    const c = JSON.parse(getConfig.get('avisos')?.valor || '{}');
    return { activos: c.activos || PREDETERMINADO.activos, hora: c.hora ?? 8, ocultar: c.ocultar ?? true };
  } catch {
    return { ...PREDETERMINADO };
  }
}
function guardar(c) {
  setConfig.run('avisos', JSON.stringify({ activos: c.activos, hora: c.hora, ocultar: !!c.ocultar }));
}

const qDisp = {
  todos: db.prepare('SELECT * FROM dispositivos ORDER BY id'),
  lista: db.prepare('SELECT id, nombre, creado FROM dispositivos ORDER BY id'),
  guardar: db.prepare(`INSERT INTO dispositivos (nombre, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET nombre = excluded.nombre, p256dh = excluded.p256dh, auth = excluded.auth`),
  borrar: db.prepare('DELETE FROM dispositivos WHERE id = ?'),
  borrarEndpoint: db.prepare('DELETE FROM dispositivos WHERE endpoint = ?'),
};
// Los celulares inscritos con la ruta vieja del panel (/admin) se quitan una sola vez:
// sus notificaciones abrirían una dirección que ya no existe.
if (getConfig.get('push_ruta')?.valor !== 'nk-system2') {
  db.exec('DELETE FROM dispositivos');
  setConfig.run('push_ruta', 'nk-system2');
}
const hayDispositivos = () => qDisp.todos.all().length > 0;
const activo = tipo => hayDispositivos() && leer().activos.includes(tipo);

/** Inscribe (o actualiza) un celular. Solo se llama desde el panel con sesión iniciada. */
function inscribir(nombre, sub) {
  const ok = sub && typeof sub.endpoint === 'string' && /^https:\/\//.test(sub.endpoint) && sub.endpoint.length < 1000
    && sub.keys && /^[A-Za-z0-9_-]{80,100}$/.test(sub.keys.p256dh || '') && /^[A-Za-z0-9_-]{16,30}$/.test(sub.keys.auth || '');
  if (!ok) return false;
  qDisp.guardar.run(nombre, sub.endpoint, sub.keys.p256dh, sub.keys.auth);
  return true;
}

const insLog = db.prepare('INSERT INTO avisos_log (tipo, clave, texto, ok, error) VALUES (?, ?, ?, ?, ?)');
const yaEnviado = db.prepare('SELECT 1 FROM avisos_log WHERE tipo = ? AND clave = ? AND ok = 1 LIMIT 1');

/** Envía la notificación a todos los celulares inscritos. Devuelve los errores (vacío = bien). */
async function enviar(tipo, texto, clave = null) {
  const { ocultar } = leer();
  // Título neutro siempre. Con "ocultar", el detalle solo se ve dentro del panel.
  const mensaje = ocultar
    ? { title: 'Recordatorio', body: 'Tienes un aviso nuevo.', url: '/nk-system2/#avisos' }
    : { title: 'Recordatorio', body: texto.slice(0, 400), url: '/nk-system2/' + (DESTINO[tipo] || '#avisos') };
  const destinos = qDisp.todos.all();
  const errores = [];
  let enviados = 0;
  for (const d of destinos) {
    try {
      const r = await enviarPush(d, mensaje, claves, CONTACTO);
      if (r.ok) enviados += 1;
      else if (r.vencida) {
        qDisp.borrar.run(d.id); // ese celular ya no acepta notificaciones
        errores.push(`${d.nombre}: ya no acepta notificaciones (se quitó)`);
      } else errores.push(`${d.nombre}: error ${r.status}`);
    } catch (e) {
      errores.push(`${d.nombre}: ${e.name === 'TimeoutError' ? 'sin respuesta' : e.message}`);
    }
  }
  if (!destinos.length) errores.push('No hay celulares con notificaciones activadas.');
  insLog.run(tipo, clave, texto, enviados > 0 ? 1 : 0, errores.join(' | ') || null);
  if (errores.length) console.error('Aviso con errores:', errores.join(' | '));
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
    enviar('seguridad', `🔐 El panel se bloqueó 15 minutos por ${n} intentos fallidos de contraseña (IP ${ip}). Si no fuiste tú, cambia la contraseña.`);
    ultimoAvisoSeguridad = ahora;
  } else if (n === 3 && ahora - ultimoAvisoSeguridad > 15 * 60 * 1000) {
    enviar('seguridad', `🔐 3 intentos fallidos de contraseña en el panel (IP ${ip}).`);
    ultimoAvisoSeguridad = ahora;
  }
}
function passwordCambiada() {
  if (activo('seguridad')) enviar('seguridad', '🔐 Se cambió la contraseña del panel. Si no fuiste tú, avisa de inmediato.');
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

const ultimos = db.prepare(`SELECT id, fecha, tipo, texto, ok, error FROM avisos_log WHERE tipo != 'dia' ORDER BY id DESC LIMIT 30`);

module.exports = {
  TIPOS, leer, guardar, activo, enviar, enviarUnaVez, loginFallido, passwordCambiada, iniciar, programar,
  ultimos: () => ultimos.all(), clavePublica, inscribir,
  dispositivos: () => qDisp.lista.all(),
  quitarDispositivo: id => qDisp.borrar.run(id).changes > 0,
  quitarEndpoint: endpoint => qDisp.borrarEndpoint.run(String(endpoint || '')),
};
