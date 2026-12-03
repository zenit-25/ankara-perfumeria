// Acceso al panel: una sola contraseña (un solo usuario), sesiones con cookie
// HttpOnly y bloqueo temporal tras varios intentos fallidos.
const crypto = require('node:crypto');
const { db } = require('./db');

const COOKIE = 'ankara_sesion';
const DURACION_SESION_MS = 30 * 24 * 60 * 60 * 1000; // 30 días
const MAX_FALLOS = 5;
const BLOQUEO_MS = 15 * 60 * 1000;

const getConfig = db.prepare('SELECT valor FROM config WHERE clave = ?');
const setConfig = db.prepare(
  'INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor',
);

function configurado() {
  return !!getConfig.get('password_hash');
}

// Mientras no haya contraseña, se pide un código que solo aparece en la consola
// del servidor (panel de Voriam), para que nadie más pueda configurarla primero.
let codigoConfiguracion = null;
function codigoInicial() {
  if (configurado()) return null;
  if (!codigoConfiguracion) {
    codigoConfiguracion = crypto.randomInt(100000, 999999).toString();
  }
  return codigoConfiguracion;
}

function hashPassword(password) {
  const sal = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, sal, 64);
  return `scrypt:${sal.toString('hex')}:${hash.toString('hex')}`;
}

function verificarPassword(password) {
  const guardado = getConfig.get('password_hash')?.valor;
  if (!guardado) return false;
  const [, salHex, hashHex] = guardado.split(':');
  const esperado = Buffer.from(hashHex, 'hex');
  const calculado = crypto.scryptSync(password, Buffer.from(salHex, 'hex'), esperado.length);
  return crypto.timingSafeEqual(esperado, calculado);
}

function validarNueva(password) {
  if (typeof password !== 'string' || password.length < 8) {
    return 'La contraseña debe tener al menos 8 caracteres.';
  }
  if (password.length > 200) return 'La contraseña es demasiado larga.';
  return null;
}

// --- Intentos fallidos (por IP y en total) ---
const fallos = new Map(); // clave -> { n, hasta }
function bloqueado(clave) {
  const f = fallos.get(clave);
  return f && f.hasta && f.hasta > Date.now() ? f.hasta : 0;
}
function registrarFallo(clave, max) {
  const f = fallos.get(clave) || { n: 0, hasta: 0 };
  if (f.hasta && f.hasta <= Date.now()) {
    f.n = 0;
    f.hasta = 0;
  }
  f.n += 1;
  if (f.n >= max) f.hasta = Date.now() + BLOQUEO_MS;
  fallos.set(clave, f);
}
function intentoPermitido(ip) {
  return Math.max(bloqueado(`ip:${ip}`), bloqueado('global'));
}
function fallo(ip) {
  registrarFallo(`ip:${ip}`, MAX_FALLOS);
  registrarFallo('global', MAX_FALLOS * 4);
}
function exito(ip) {
  fallos.delete(`ip:${ip}`);
}

// --- Sesiones ---
const insSesion = db.prepare('INSERT INTO sesiones (token, expira) VALUES (?, ?)');
const getSesion = db.prepare('SELECT expira FROM sesiones WHERE token = ?');
const delSesion = db.prepare('DELETE FROM sesiones WHERE token = ?');
const delVencidas = db.prepare('DELETE FROM sesiones WHERE expira < ?');
const delTodas = db.prepare('DELETE FROM sesiones');

function crearSesion() {
  delVencidas.run(Date.now());
  const token = crypto.randomBytes(32).toString('hex');
  insSesion.run(token, Date.now() + DURACION_SESION_MS);
  return token;
}

function leerCookie(req) {
  const header = req.headers.cookie || '';
  for (const parte of header.split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return null;
}

function sesionValida(req) {
  const token = leerCookie(req);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return false;
  const s = getSesion.get(token);
  return !!s && s.expira > Date.now();
}

function cookieSesion(token, segura) {
  const max = token ? Math.floor(DURACION_SESION_MS / 1000) : 0;
  return `${COOKIE}=${token || ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${max}${segura ? '; Secure' : ''}`;
}

function cerrarSesion(req) {
  const token = leerCookie(req);
  if (token) delSesion.run(token);
}

function guardarPassword(password) {
  setConfig.run('password_hash', hashPassword(password));
  delTodas.run(); // cambiar la contraseña cierra todas las sesiones abiertas
  codigoConfiguracion = null;
}

module.exports = {
  configurado,
  codigoInicial,
  verificarPassword,
  validarNueva,
  guardarPassword,
  intentoPermitido,
  fallo,
  exito,
  crearSesion,
  sesionValida,
  cookieSesion,
  cerrarSesion,
};
