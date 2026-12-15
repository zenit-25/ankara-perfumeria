// API del panel privado: ventas, checklist de preparación, inventario y recetas.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { db, transaccion } = require('./db');
const auth = require('./auth');
const avisos = require('./avisos');

class HttpError extends Error {
  constructor(status, mensaje, extra) {
    super(mensaje);
    this.status = status;
    this.extra = extra;
  }
}

const TAMANOS = [30, 50, 100];
const TIPOS_BASICOS = ['alcohol', 'fijador', 'potenciador'];

// ---------- Validación ----------
function numero(v, campo, { min = -Infinity, max = 1e9 } = {}) {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) {
    throw new HttpError(400, `Valor no válido en "${campo}".`);
  }
  return Math.round(n * 1000) / 1000;
}
function texto(v, campo, { max = 200, requerido = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (requerido) throw new HttpError(400, `Falta "${campo}".`);
    return null;
  }
  if (typeof v !== 'string') throw new HttpError(400, `Valor no válido en "${campo}".`);
  const t = v.trim();
  if (requerido && !t) throw new HttpError(400, `Falta "${campo}".`);
  if (t.length > max) throw new HttpError(400, `"${campo}" es demasiado largo.`);
  return t || null;
}
function fecha(v) {
  if (v === undefined || v === null || v === '') return hoy();
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    throw new HttpError(400, 'Fecha no válida.');
  }
  return v;
}
function fechaOpcional(v) {
  if (v === undefined || v === null || v === '') return null;
  return fecha(v);
}
/** Teléfono para WhatsApp: solo dígitos, con 57 si es un celular colombiano de 10 dígitos. */
function telefono(v) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  let t = String(v).replace(/[^\d]/g, '');
  if (t.length === 10 && t.startsWith('3')) t = '57' + t;
  if (t.length < 8 || t.length > 15) throw new HttpError(400, 'Teléfono no válido. Escríbelo con 10 dígitos, ej. 3001234567.');
  return t;
}

function tamano(v) {
  const n = Number(v);
  if (!TAMANOS.includes(n)) throw new HttpError(400, 'Tamaño no válido (30, 50 o 100 ml).');
  return n;
}
function hoy() {
  // Fecha local de Colombia (UTC-5) para que las ventas de la noche no salten de día.
  return new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
}
const ahora = () => new Date().toISOString();

// ---------- Marca de cada esencia (desde el catálogo de la web) ----------
let catalogo = [];
for (const p of [
  path.resolve(__dirname, '..', process.env.STATIC_DIR || 'dist/perfumeria-landing/browser', 'admin', 'catalogo.json'),
  path.resolve(__dirname, '..', 'public', 'nk-system2', 'catalogo.json'),
]) {
  try { catalogo = JSON.parse(fs.readFileSync(p, 'utf8')); break; } catch { /* siguiente */ }
}
function casaDe(codigo, nombre) {
  const norm = t => String(t || '').trim().toLowerCase();
  // Primero código y nombre juntos; si no, solo el nombre (un código mal puesto no da otra marca).
  const c = (codigo && catalogo.find(x => norm(x.codigo) === norm(codigo) && norm(x.nombre) === norm(nombre)))
    || catalogo.find(x => norm(x.nombre) === norm(nombre))
    || (!nombre && codigo && catalogo.find(x => norm(x.codigo) === norm(codigo)));
  return c ? c.casa || null : null;
}
// Completa la marca de las esencias que aún no la tienen.
{
  const poner = db.prepare('UPDATE insumos SET casa = ? WHERE id = ?');
  for (const e of db.prepare(`SELECT id, codigo, nombre FROM insumos WHERE tipo = 'esencia' AND casa IS NULL`).all()) {
    const casa = casaDe(e.codigo, e.nombre);
    if (casa) poner.run(casa, e.id);
  }
}

// ---------- Consultas ----------
const q = {
  insumos: db.prepare(
    `SELECT * FROM insumos WHERE activo = 1
     ORDER BY CASE tipo WHEN 'alcohol' THEN 1 WHEN 'fijador' THEN 2 WHEN 'potenciador' THEN 3
                        WHEN 'frasco' THEN 4 ELSE 5 END, tamano_ml, nombre COLLATE NOCASE`,
  ),
  insumo: db.prepare('SELECT * FROM insumos WHERE id = ?'),
  basico: db.prepare('SELECT * FROM insumos WHERE tipo = ?'),
  frasco: db.prepare(`SELECT * FROM insumos WHERE tipo = 'frasco' AND tamano_ml = ?`),
  esenciaPorCodigo: db.prepare(
    `SELECT * FROM insumos WHERE tipo = 'esencia' AND codigo = ? COLLATE NOCASE ORDER BY activo DESC LIMIT 1`,
  ),
  esenciaPorNombre: db.prepare(
    `SELECT * FROM insumos WHERE tipo = 'esencia' AND nombre = ? COLLATE NOCASE ORDER BY activo DESC LIMIT 1`,
  ),
  nuevaEsencia: db.prepare(
    `INSERT INTO insumos (tipo, nombre, codigo, unidad, cantidad, minimo, casa) VALUES ('esencia', ?, ?, 'g', ?, ?, ?)`,
  ),
  sumar: db.prepare('UPDATE insumos SET cantidad = cantidad + ? WHERE id = ?'),
  movimiento: db.prepare(
    `INSERT INTO movimientos (insumo_id, delta, motivo, venta_id, nota, costo, proveedor)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ),
  ponerCosto: db.prepare('UPDATE insumos SET costo_unitario = ? WHERE id = ?'),
  recetas: db.prepare('SELECT * FROM recetas ORDER BY tamano_ml'),
  receta: db.prepare('SELECT * FROM recetas WHERE tamano_ml = ?'),
  // Por preparar: primero las que tienen fecha de entrega (la más próxima arriba).
  ventas: db.prepare(
    `SELECT v.*, i.nombre AS esencia, i.codigo AS codigo, i.casa AS casa
     FROM ventas v JOIN insumos i ON i.id = v.esencia_id
     WHERE (:estado IS NULL OR v.estado = :estado)
     ORDER BY CASE WHEN v.estado = 'por_preparar' THEN 0 ELSE 1 END,
              CASE WHEN v.estado = 'por_preparar' AND v.entrega IS NOT NULL THEN v.entrega END IS NULL,
              CASE WHEN v.estado = 'por_preparar' THEN v.entrega END,
              v.fecha DESC, v.id DESC LIMIT :limite`,
  ),
  venta: db.prepare(
    `SELECT v.*, i.nombre AS esencia, i.codigo AS codigo, i.casa AS casa
     FROM ventas v JOIN insumos i ON i.id = v.esencia_id WHERE v.id = ?`,
  ),
  conteo: db.prepare('SELECT estado, COUNT(*) AS n FROM ventas GROUP BY estado'),
  netoVenta: db.prepare(
    `SELECT insumo_id, SUM(delta) AS neto FROM movimientos
     WHERE venta_id = ? AND motivo IN ('preparacion','deshacer') GROUP BY insumo_id`,
  ),
  historial: db.prepare(
    `SELECT m.*, v.tamano_ml FROM movimientos m LEFT JOIN ventas v ON v.id = m.venta_id
     WHERE m.insumo_id = ? ORDER BY m.id DESC LIMIT 30`,
  ),
};

function obtenerInsumo(id) {
  const i = q.insumo.get(Number(id));
  if (!i) throw new HttpError(404, 'Insumo no encontrado.');
  return i;
}
/**
 * Suma una compra al inventario. Si se indica lo que se pagó, actualiza el costo
 * promedio: (lo que había × su costo + lo pagado) ÷ cantidad total.
 */
function registrarCompra(insumo, cantidad, costoTotal, proveedor, nota) {
  if (costoTotal !== null) {
    const previo = Math.max(insumo.cantidad, 0);
    const unitario = (previo * insumo.costo_unitario + costoTotal) / (previo + cantidad);
    q.ponerCosto.run(Math.round(unitario * 10000) / 10000, insumo.id);
  }
  q.sumar.run(cantidad, insumo.id);
  q.movimiento.run(insumo.id, cantidad, 'compra', null, nota, costoTotal, proveedor);
}
function costoOpcional(v) {
  return v === undefined || v === null || v === '' ? null : numero(v, 'costo', { min: 0 });
}

function obtenerVenta(id) {
  const v = q.venta.get(Number(id));
  if (!v) throw new HttpError(404, 'Venta no encontrada.');
  return v;
}

const qEmpaques = db.prepare('SELECT * FROM empaques ORDER BY orden, id');
/** Costo de empaque de una loción de cierto tamaño (bolsa, logos, tarjeta…). */
function costoEmpaque(ml) {
  const items = qEmpaques.all()
    .filter(e => e.activo)
    .filter(e => e.tamanos.split(',').map(Number).includes(ml))
    .map(e => ({ nombre: e.nombre, costo: e.costo > 0 && e.rinde > 0 ? Math.round((e.costo / e.rinde) * 100) / 100 : 0 }));
  return {
    items,
    total: Math.round(items.reduce((s, i) => s + i.costo, 0)),
    faltan: items.filter(i => !i.costo).map(i => i.nombre),
  };
}

/** Lo que gasta preparar una venta según la receta de su tamaño. */
function checklist(venta) {
  const receta = q.receta.get(venta.tamano_ml);
  const items = [];
  // pone = lo que va en el frasco; merma = lo que se evapora o se usa para limpiar.
  // Se descuenta del inventario la suma de las dos.
  const pct = (receta.merma_pct || 0) / 100;
  const redondear = n => Math.round(n * 1000) / 1000;
  const agregar = (insumo, pone, etiqueta, { conMerma = true, extra = 0 } = {}) => {
    if (!insumo) return;
    const merma = pone > 0 ? redondear((conMerma ? pone * pct : 0) + extra) : 0;
    const necesita = redondear(pone + merma);
    items.push({
      insumo_id: insumo.id,
      tipo: insumo.tipo,
      nombre: etiqueta || insumo.nombre,
      unidad: insumo.unidad,
      pone,
      merma,
      necesita,
      disponible: insumo.cantidad,
      alcanza: insumo.cantidad >= necesita,
      costo: Math.round(necesita * insumo.costo_unitario * 100) / 100,
    });
  };
  const esencia = q.insumo.get(venta.esencia_id);
  agregar(esencia, receta.esencia, `Esencia ${esencia.codigo ? esencia.codigo + ' · ' : ''}${esencia.nombre}`);
  for (const tipo of TIPOS_BASICOS) {
    agregar(q.basico.get(tipo), receta[tipo], null, { extra: tipo === 'alcohol' ? receta.merma_alcohol || 0 : 0 });
  }
  agregar(q.frasco.get(venta.tamano_ml), 1, null, { conMerma: false });
  const recetaIncompleta = !receta.esencia || !receta.alcohol;
  const usados = items.filter(i => i.necesita > 0);
  const empaque = costoEmpaque(venta.tamano_ml);
  return {
    items,
    recetaIncompleta,
    faltan: usados.filter(i => !i.alcanza),
    empaque,
    costo: Math.round(usados.reduce((s, i) => s + i.costo, 0) + empaque.total),
    // Insumos que se gastan pero no tienen costo registrado (el costo quedaría incompleto).
    sinCosto: usados.filter(i => !i.costo).map(i => i.nombre),
  };
}

/** Resuelve la esencia de una venta: existente por id, o la crea desde el catálogo. */
function resolverEsencia(body) {
  if (body.esencia_id) {
    const e = obtenerInsumo(body.esencia_id);
    if (e.tipo !== 'esencia') throw new HttpError(400, 'Eso no es una esencia.');
    if (!e.activo) db.prepare('UPDATE insumos SET activo = 1 WHERE id = ?').run(e.id);
    return e.id;
  }
  const nombre = texto(body.esencia_nombre, 'esencia', { requerido: true, max: 120 });
  const codigo = texto(body.esencia_codigo, 'código', { max: 20 });
  const existente = (codigo && q.esenciaPorCodigo.get(codigo)) || q.esenciaPorNombre.get(nombre);
  if (existente) {
    if (!existente.activo) db.prepare('UPDATE insumos SET activo = 1 WHERE id = ?').run(existente.id);
    return existente.id;
  }
  return Number(q.nuevaEsencia.run(nombre, codigo, 0, 0, texto(body.esencia_casa, 'marca', { max: 80 }) || casaDe(codigo, nombre)).lastInsertRowid);
}

function resumenVentas() {
  const conteo = { por_preparar: 0, preparada: 0, entregada: 0 };
  for (const r of q.conteo.all()) conteo[r.estado] = r.n;
  return conteo;
}

// ---------- Copia semanal ----------
// Se anota cuándo cambió algo en el panel y cuándo se descargó la última copia.
const leerConfig = clave => db.prepare('SELECT valor FROM config WHERE clave = ?').get(clave)?.valor || null;
const ponerConfig = (clave, valor) => db.prepare(
  'INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor',
).run(clave, valor);
const marcarCambio = () => ponerConfig('ultimo_cambio', new Date().toISOString());
function estadoCopia() {
  const cambio = leerConfig('ultimo_cambio');
  const descarga = leerConfig('ultima_descarga');
  const pendiente = !!cambio && (!descarga || cambio > descarga);
  const dias = descarga ? Math.floor((Date.now() - Date.parse(descarga)) / 86400000) : null;
  return { ultima_descarga: descarga, dias, pendiente, recordar: pendiente && (dias === null || dias >= 7) };
}

// ---------- Rutas ----------
const rutas = [];
const ruta = (metodo, patron, handler, { publica = false } = {}) =>
  rutas.push({
    metodo, patron: new RegExp(`^${patron}$`), publica,
    handler: metodo === 'GET' || publica ? handler : async ctx => {
      const r = await handler(ctx);
      setImmediate(revisarInventario);
      // Para el recordatorio semanal de la copia: se anota que hubo un cambio real en los datos.
      if (!/^\/(avisos|logout|cambiar-password|clientes\/recordado)/.test(patron)) marcarCambio();
      return r;
    },
  });

// Acceso
ruta('GET', '/estado', ({ req }) => ({
  configurado: auth.configurado(),
  autenticado: auth.sesionValida(req),
}), { publica: true });

ruta('POST', '/configurar', ({ body, ip, res, segura }) => {
  if (auth.configurado()) throw new HttpError(409, 'El panel ya tiene contraseña.');
  const espera = auth.intentoPermitido(ip);
  if (espera) throw new HttpError(429, 'Demasiados intentos. Espera unos minutos.');
  if (String(body.codigo || '').trim() !== auth.codigoInicial()) {
    auth.fallo(ip);
    throw new HttpError(401, 'Código incorrecto. Míralo en la consola del servidor en Voriam.');
  }
  const error = auth.validarNueva(body.password);
  if (error) throw new HttpError(400, error);
  auth.guardarPassword(body.password);
  auth.exito(ip);
  res.setHeader('Set-Cookie', auth.cookieSesion(auth.crearSesion(), segura));
  return { ok: true };
}, { publica: true });

ruta('POST', '/login', ({ body, ip, res, segura }) => {
  const espera = auth.intentoPermitido(ip);
  if (espera) {
    const min = Math.ceil((espera - Date.now()) / 60000);
    throw new HttpError(429, `Demasiados intentos. Intenta de nuevo en ${min} min.`);
  }
  if (typeof body.password !== 'string' || !auth.verificarPassword(body.password)) {
    auth.fallo(ip);
    avisos.loginFallido(ip, !!auth.intentoPermitido(ip));
    throw new HttpError(401, 'Contraseña incorrecta.');
  }
  auth.exito(ip);
  res.setHeader('Set-Cookie', auth.cookieSesion(auth.crearSesion(), segura));
  return { ok: true };
}, { publica: true });

ruta('POST', '/logout', ({ req, res, segura }) => {
  auth.cerrarSesion(req);
  res.setHeader('Set-Cookie', auth.cookieSesion(null, segura));
  return { ok: true };
}, { publica: true });

ruta('POST', '/cambiar-password', ({ body, res, segura }) => {
  if (!auth.verificarPassword(String(body.actual || ''))) {
    throw new HttpError(401, 'La contraseña actual no es correcta.');
  }
  const error = auth.validarNueva(body.nueva);
  if (error) throw new HttpError(400, error);
  auth.guardarPassword(body.nueva);
  avisos.passwordCambiada();
  res.setHeader('Set-Cookie', auth.cookieSesion(auth.crearSesion(), segura));
  return { ok: true };
});

// Ventas
ruta('GET', '/ventas', ({ url }) => {
  const estado = url.searchParams.get('estado');
  if (estado && !['por_preparar', 'preparada', 'entregada'].includes(estado)) {
    throw new HttpError(400, 'Estado no válido.');
  }
  const limite = Math.min(Number(url.searchParams.get('limite')) || 100, 500);
  return { ventas: q.ventas.all({ estado: estado || null, limite }), conteo: resumenVentas() };
});

ruta('POST', '/ventas', ({ body }) => {
  const t = tamano(body.tamano_ml);
  const id = transaccion(() => {
    const esenciaId = resolverEsencia(body);
    const precio = body.precio === undefined || body.precio === ''
      ? q.receta.get(t).precio
      : numero(body.precio, 'precio', { min: 0 });
    return Number(db.prepare(
      `INSERT INTO ventas (fecha, esencia_id, tamano_ml, precio, cliente, nota, entrega, telefono) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(fecha(body.fecha), esenciaId, t, precio,
      texto(body.cliente, 'cliente', { max: 120 }), texto(body.nota, 'nota', { max: 500 }),
      fechaOpcional(body.entrega), telefono(body.telefono)).lastInsertRowid);
  });
  return { venta: obtenerVenta(id) };
});

ruta('GET', '/ventas/(\\d+)', ({ params }) => {
  const venta = obtenerVenta(params[0]);
  return { venta, checklist: checklist(venta) };
});

ruta('PATCH', '/ventas/(\\d+)', ({ params, body }) => {
  const venta = obtenerVenta(params[0]);
  if (body.pagada !== undefined) {
    // Marcar como pagada (con la fecha de hoy) o volver a pendiente de pago.
    db.prepare('UPDATE ventas SET pagada_en = ? WHERE id = ?').run(body.pagada ? ahora() : null, venta.id);
    return { venta: obtenerVenta(venta.id) };
  }
  if (body.estado !== undefined) {
    // Solo se cambia entre preparada <-> entregada; preparar/deshacer tienen su propia ruta.
    if (body.estado === 'entregada' && venta.estado === 'preparada') {
      db.prepare(`UPDATE ventas SET estado = 'entregada', entregada_en = ? WHERE id = ?`).run(ahora(), venta.id);
    } else if (body.estado === 'preparada' && venta.estado === 'entregada') {
      db.prepare(`UPDATE ventas SET estado = 'preparada', entregada_en = NULL WHERE id = ?`).run(venta.id);
    } else {
      throw new HttpError(409, 'Ese cambio de estado no es posible.');
    }
    return { venta: obtenerVenta(venta.id) };
  }
  // Editar datos: el precio, cliente, nota y fecha siempre; esencia y tamaño solo si no se ha preparado.
  transaccion(() => {
    const cambios = {
      fecha: body.fecha !== undefined ? fecha(body.fecha) : venta.fecha,
      precio: body.precio !== undefined ? numero(body.precio, 'precio', { min: 0 }) : venta.precio,
      cliente: body.cliente !== undefined ? texto(body.cliente, 'cliente', { max: 120 }) : venta.cliente,
      nota: body.nota !== undefined ? texto(body.nota, 'nota', { max: 500 }) : venta.nota,
      entrega: body.entrega !== undefined ? fechaOpcional(body.entrega) : venta.entrega,
      telefono: body.telefono !== undefined ? telefono(body.telefono) : venta.telefono,
      esencia_id: venta.esencia_id,
      tamano_ml: venta.tamano_ml,
    };
    const cambiaReceta = body.tamano_ml !== undefined || body.esencia_id !== undefined || body.esencia_nombre !== undefined;
    if (cambiaReceta) {
      if (venta.estado !== 'por_preparar') {
        throw new HttpError(409, 'Para cambiar esencia o tamaño, primero deshaz la preparación.');
      }
      if (body.tamano_ml !== undefined) cambios.tamano_ml = tamano(body.tamano_ml);
      if (body.esencia_id !== undefined || body.esencia_nombre !== undefined) cambios.esencia_id = resolverEsencia(body);
    }
    db.prepare(
      `UPDATE ventas SET fecha = :fecha, precio = :precio, cliente = :cliente, nota = :nota, entrega = :entrega,
       telefono = :telefono, esencia_id = :esencia_id, tamano_ml = :tamano_ml WHERE id = :id`,
    ).run({ ...cambios, id: venta.id });
  });
  return { venta: obtenerVenta(venta.id) };
});

ruta('DELETE', '/ventas/(\\d+)', ({ params }) => {
  const venta = obtenerVenta(params[0]);
  if (venta.estado !== 'por_preparar') {
    throw new HttpError(409, 'Solo se pueden borrar ventas sin preparar. Deshaz la preparación primero.');
  }
  transaccion(() => {
    db.prepare('DELETE FROM movimientos WHERE venta_id = ?').run(venta.id);
    db.prepare('DELETE FROM ventas WHERE id = ?').run(venta.id);
  });
  return { ok: true };
});

// Checklist: preparar descuenta todo del inventario; deshacer lo devuelve.
ruta('POST', '/ventas/(\\d+)/preparar', ({ params, body }) => {
  const venta = obtenerVenta(params[0]);
  if (venta.estado !== 'por_preparar') throw new HttpError(409, 'Esta venta ya fue preparada.');
  const lista = checklist(venta);
  if (lista.faltan.length && !body.forzar) {
    throw new HttpError(409, 'No alcanza el inventario.', { faltan: lista.faltan });
  }
  transaccion(() => {
    for (const item of lista.items) {
      if (!(item.necesita > 0)) continue;
      q.sumar.run(-item.necesita, item.insumo_id);
      q.movimiento.run(item.insumo_id, -item.necesita, 'preparacion', venta.id, null, item.costo, null);
    }
    // Se guarda el costo de producción del momento (aunque luego cambien los precios).
    db.prepare(`UPDATE ventas SET estado = 'preparada', preparada_en = ?, costo = ? WHERE id = ?`)
      .run(ahora(), lista.costo, venta.id);
  });
  return { venta: obtenerVenta(venta.id) };
});

ruta('POST', '/ventas/(\\d+)/deshacer', ({ params }) => {
  const venta = obtenerVenta(params[0]);
  if (venta.estado === 'por_preparar') throw new HttpError(409, 'Esta venta no está preparada.');
  transaccion(() => {
    for (const { insumo_id, neto } of q.netoVenta.all(venta.id)) {
      if (!neto) continue;
      q.sumar.run(-neto, insumo_id);
      q.movimiento.run(insumo_id, -neto, 'deshacer', venta.id, null, null, null);
    }
    db.prepare(
      `UPDATE ventas SET estado = 'por_preparar', preparada_en = NULL, entregada_en = NULL, costo = NULL WHERE id = ?`,
    ).run(venta.id);
  });
  return { venta: obtenerVenta(venta.id) };
});

// Inventario
function conCapacidad(insumos) {
  // Para alcohol, fijador, potenciador y frascos: cuántas lociones alcanzan por tamaño.
  const recetas = q.recetas.all();
  const veces = (cantidad, porLocion) => (porLocion > 0 ? Math.max(0, Math.floor(cantidad / porLocion)) : null);
  return insumos.map(i => {
    let alcanza = null;
    if (TIPOS_BASICOS.includes(i.tipo)) {
      alcanza = Object.fromEntries(recetas.map(r => [r.tamano_ml, veces(i.cantidad, r[i.tipo])]));
    } else if (i.tipo === 'esencia') {
      alcanza = Object.fromEntries(recetas.map(r => [r.tamano_ml, veces(i.cantidad, r.esencia)]));
    }
    return { ...i, alcanza, por_reponer: i.minimo > 0 && i.cantidad <= i.minimo };
  });
}

ruta('GET', '/insumos', () => ({ insumos: conCapacidad(q.insumos.all()) }));

ruta('POST', '/insumos', ({ body }) => {
  // Solo se crean esencias; lo demás ya existe.
  const nombre = texto(body.nombre, 'nombre', { requerido: true, max: 120 });
  const codigo = texto(body.codigo, 'código', { max: 20 });
  const cantidad = body.cantidad ? numero(body.cantidad, 'cantidad', { min: 0 }) : 0;
  const minimo = body.minimo ? numero(body.minimo, 'mínimo', { min: 0 }) : 0;
  const costo = costoOpcional(body.costo);
  const proveedor = texto(body.proveedor, 'proveedor', { max: 120 });
  const id = transaccion(() => {
    const existente = (codigo && q.esenciaPorCodigo.get(codigo)) || q.esenciaPorNombre.get(nombre);
    if (existente && existente.activo) throw new HttpError(409, `Ya existe la esencia ${existente.nombre}.`);
    let nuevoId;
    if (existente) {
      db.prepare('UPDATE insumos SET activo = 1, minimo = ? WHERE id = ?').run(minimo, existente.id);
      nuevoId = existente.id;
    } else {
      nuevoId = Number(q.nuevaEsencia.run(nombre, codigo, 0, minimo, texto(body.casa, 'marca', { max: 80 }) || casaDe(codigo, nombre)).lastInsertRowid);
    }
    if (cantidad > 0) registrarCompra(q.insumo.get(nuevoId), cantidad, costo, proveedor, 'Cantidad inicial');
    return nuevoId;
  });
  return { insumo: obtenerInsumo(id) };
});

ruta('PATCH', '/insumos/(\\d+)', ({ params, body }) => {
  const i = obtenerInsumo(params[0]);
  const nombre = i.tipo === 'esencia' && body.nombre !== undefined ? texto(body.nombre, 'nombre', { requerido: true, max: 120 }) : i.nombre;
  const codigo = i.tipo === 'esencia' && body.codigo !== undefined ? texto(body.codigo, 'código', { max: 20 }) : i.codigo;
  const casa = i.tipo === 'esencia' && body.casa !== undefined ? texto(body.casa, 'marca', { max: 80 }) : i.casa;
  const minimo = body.minimo !== undefined ? numero(body.minimo || 0, 'mínimo', { min: 0 }) : i.minimo;
  let unidad = i.unidad;
  if (body.unidad !== undefined && TIPOS_BASICOS.includes(i.tipo)) {
    if (!['g', 'ml'].includes(body.unidad)) throw new HttpError(400, 'Unidad no válida.');
    unidad = body.unidad;
  }
  // Costo por unidad puesto a mano (para lo que ya se tenía sin registrar lo que costó).
  const costoUnitario = body.costo_unitario !== undefined && body.costo_unitario !== ''
    ? numero(body.costo_unitario, 'costo por unidad', { min: 0 })
    : i.costo_unitario;
  db.prepare('UPDATE insumos SET nombre = ?, codigo = ?, casa = ?, minimo = ?, unidad = ?, costo_unitario = ? WHERE id = ?')
    .run(nombre, codigo, casa, minimo, unidad, costoUnitario, i.id);
  return { insumo: obtenerInsumo(i.id) };
});

ruta('DELETE', '/insumos/(\\d+)', ({ params }) => {
  const i = obtenerInsumo(params[0]);
  if (i.tipo !== 'esencia') throw new HttpError(409, 'Solo se pueden quitar esencias.');
  db.prepare('UPDATE insumos SET activo = 0 WHERE id = ?').run(i.id); // se conserva el historial
  return { ok: true };
});

// Sumar una compra o corregir el conteo real.
ruta('POST', '/insumos/(\\d+)/movimiento', ({ params, body }) => {
  const i = obtenerInsumo(params[0]);
  const nota = texto(body.nota, 'nota', { max: 200 });
  if (body.tipo === 'compra') {
    const cantidad = numero(body.cantidad, 'cantidad', { min: 0.001 });
    const costo = costoOpcional(body.costo);
    const proveedor = texto(body.proveedor, 'proveedor', { max: 120 });
    transaccion(() => {
      if (!i.activo) db.prepare('UPDATE insumos SET activo = 1 WHERE id = ?').run(i.id);
      registrarCompra(i, cantidad, costo, proveedor, nota);
    });
  } else if (body.tipo === 'corregir') {
    const real = numero(body.cantidad, 'cantidad', { min: 0 });
    const delta = Math.round((real - i.cantidad) * 1000) / 1000;
    if (delta === 0) return { insumo: i };
    transaccion(() => {
      q.sumar.run(delta, i.id);
      q.movimiento.run(i.id, delta, 'ajuste', null, nota, null, null);
    });
  } else {
    throw new HttpError(400, 'Tipo de movimiento no válido.');
  }
  return { insumo: obtenerInsumo(i.id) };
});

ruta('GET', '/insumos/(\\d+)/historial', ({ params }) => {
  const i = obtenerInsumo(params[0]);
  return { insumo: i, movimientos: q.historial.all(i.id) };
});

// Recetas
ruta('GET', '/recetas', () => ({
  recetas: q.recetas.all(),
  unidades: Object.fromEntries(TIPOS_BASICOS.map(t => [t, q.basico.get(t).unidad])),
}));

ruta('PUT', '/recetas', ({ body }) => {
  if (!Array.isArray(body.recetas)) throw new HttpError(400, 'Faltan las recetas.');
  transaccion(() => {
    const upd = db.prepare(
      `UPDATE recetas SET esencia = ?, alcohol = ?, fijador = ?, potenciador = ?, precio = ?,
         merma_alcohol = ?, merma_pct = ? WHERE tamano_ml = ?`,
    );
    for (const r of body.recetas) {
      const t = tamano(r.tamano_ml);
      const val = (c, max = 100000) => numero(r[c] === '' || r[c] === undefined ? 0 : r[c], c, { min: 0, max });
      upd.run(val('esencia'), val('alcohol'), val('fijador'), val('potenciador'),
        numero(r.precio === '' || r.precio === undefined ? 0 : r.precio, 'precio', { min: 0 }),
        val('merma_alcohol'), val('merma_pct', 50), t);
    }
  });
  return { recetas: q.recetas.all() };
});

// ---------- Clientes ----------
// Agrupa las ventas por cliente (por el nombre, sin importar mayúsculas ni tildes) y calcula
// cada cuánto pide cada perfume, para recordarle la recarga, y lo que debe.
const claveCliente = n => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const qVentasClientes = db.prepare(
  `SELECT v.id, v.fecha, v.cliente, v.telefono, v.tamano_ml, v.precio, v.estado, v.pagada_en, v.entregada_en,
          v.esencia_id, i.nombre AS esencia, i.codigo, i.casa
   FROM ventas v JOIN insumos i ON i.id = v.esencia_id
   WHERE v.cliente IS NOT NULL AND trim(v.cliente) != '' ORDER BY v.fecha, v.id`,
);
const qRecordado = db.prepare('SELECT fecha FROM recordatorios_cliente WHERE clave = ?');
const qMarcarRecordado = db.prepare(
  'INSERT INTO recordatorios_cliente (clave, fecha) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET fecha = excluded.fecha',
);
const sumarDias = (f, n) => new Date(Date.parse(f) + n * 86400000).toISOString().slice(0, 10);
const AVISAR_ANTES = 5; // días antes de la fecha estimada de recarga
const COBRO_CADA = 3; // no volver a sugerir el cobro antes de estos días

function clientes() {
  const dia = hoy();
  const porCliente = new Map();
  for (const v of qVentasClientes.all()) {
    const k = claveCliente(v.cliente);
    if (!porCliente.has(k)) porCliente.set(k, { clave: k, ventas: [] });
    porCliente.get(k).ventas.push(v);
  }
  const lista = [];
  const recargas = [];
  const deben = [];
  for (const c of porCliente.values()) {
    const ultimaV = c.ventas[c.ventas.length - 1];
    const telefonoC = [...c.ventas].reverse().find(v => v.telefono)?.telefono || null;
    const info = {
      clave: c.clave, nombre: ultimaV.cliente.trim(), telefono: telefonoC,
      pedidos: c.ventas.length, total: c.ventas.reduce((s, v) => s + v.precio, 0), ultima: ultimaV.fecha,
    };
    // Recarga: perfumes que ha pedido 2 veces o más, en fechas distintas.
    const porEsencia = new Map();
    for (const v of c.ventas) {
      if (!porEsencia.has(v.esencia_id)) porEsencia.set(v.esencia_id, []);
      porEsencia.get(v.esencia_id).push(v);
    }
    info.frecuentes = [];
    for (const vs of porEsencia.values()) {
      const fechas = [...new Set(vs.map(v => v.fecha))].sort();
      if (fechas.length < 2) continue;
      const intervalos = fechas.slice(1).map((f, i) => (Date.parse(f) - Date.parse(fechas[i])) / 86400000);
      const cada = Math.max(1, Math.round(intervalos.reduce((a, b) => a + b, 0) / intervalos.length));
      const ult = vs[vs.length - 1];
      const proxima = sumarDias(fechas[fechas.length - 1], cada);
      const faltan = Math.round((Date.parse(proxima) - Date.parse(dia)) / 86400000);
      const r = {
        cliente: info.nombre, clave_cliente: c.clave, telefono: telefonoC,
        esencia_id: ult.esencia_id, esencia: ult.esencia, codigo: ult.codigo, casa: ult.casa, tamano_ml: ult.tamano_ml,
        veces: fechas.length, cada, ultima: fechas[fechas.length - 1], proxima, faltan,
        pendiente: vs.some(v => v.estado === 'por_preparar'),
        clave: `recarga|${c.clave}|${ult.esencia_id}|${fechas[fechas.length - 1]}`,
      };
      info.frecuentes.push(r);
      if (faltan <= AVISAR_ANTES && !r.pendiente && !qRecordado.get(r.clave)) recargas.push(r);
    }
    // Deben: lociones entregadas y sin pagar.
    const sinPagar = c.ventas.filter(v => v.estado === 'entregada' && !v.pagada_en);
    if (sinPagar.length) {
      const claveCobro = `cobro|${c.clave}`;
      const ultimoCobro = qRecordado.get(claveCobro)?.fecha || null;
      const desde = sinPagar.map(v => (v.entregada_en ? new Date(Date.parse(v.entregada_en) - 5 * 3600e3).toISOString().slice(0, 10) : v.fecha)).sort()[0];
      deben.push({
        cliente: info.nombre, clave_cliente: c.clave, telefono: telefonoC, clave: claveCobro,
        total: sinPagar.reduce((s, v) => s + v.precio, 0),
        dias: Math.round((Date.parse(dia) - Date.parse(desde)) / 86400000),
        items: sinPagar.map(v => ({ id: v.id, esencia: v.esencia, codigo: v.codigo, tamano_ml: v.tamano_ml, precio: v.precio, fecha: v.fecha })),
        recordado: ultimoCobro,
        mostrar: !ultimoCobro || Math.round((Date.parse(dia) - Date.parse(ultimoCobro)) / 86400000) >= COBRO_CADA,
      });
    }
    lista.push(info);
  }
  recargas.sort((a, b) => a.faltan - b.faltan);
  deben.sort((a, b) => b.dias - a.dias);
  lista.sort((a, b) => b.pedidos - a.pedidos || b.ultima.localeCompare(a.ultima));
  const paraEscribir = recargas.length + deben.filter(x => x.mostrar).length;
  return { recargas, deben, clientes: lista, paraEscribir, avisarAntes: AVISAR_ANTES };
}

ruta('GET', '/clientes', clientes);

// Se marca al tocar el botón de WhatsApp, para que ese recordatorio no vuelva a salir.
ruta('POST', '/clientes/recordado', ({ body }) => {
  const clave = texto(body.clave, 'clave', { max: 300, requerido: true });
  if (!/^(recarga|cobro)\|/.test(clave)) throw new HttpError(400, 'Recordatorio no válido.');
  qMarcarRecordado.run(clave, hoy());
  return { ok: true };
});

// ---------- Ganancia por tamaño ----------
// Estimada: con la receta, el costo promedio de las esencias y el empaque.
// Real: promedio de las ventas ya preparadas (su costo quedó guardado al prepararlas).
ruta('GET', '/ganancias', () => {
  const prom = db.prepare(`SELECT SUM(costo_unitario * cantidad) / NULLIF(SUM(cantidad), 0) AS ponderado, AVG(costo_unitario) AS simple
    FROM insumos WHERE tipo = 'esencia' AND activo = 1 AND costo_unitario > 0`).get();
  const costoEsencia = prom.ponderado > 0 ? prom.ponderado : prom.simple || 0;
  const reales = db.prepare(`SELECT tamano_ml, COUNT(*) AS n, AVG(precio) AS precio, AVG(costo) AS costo
    FROM ventas WHERE estado != 'por_preparar' AND costo > 0 GROUP BY tamano_ml`).all();
  return {
    costoEsencia: Math.round(costoEsencia * 100) / 100,
    tamanos: q.recetas.all().map(rc => {
      const pct = (rc.merma_pct || 0) / 100;
      const partes = [];
      const sumar = (nombre, cantidadUsada, costoUnit) => partes.push({ nombre, costo: Math.round(cantidadUsada * (costoUnit || 0)) });
      sumar('Esencia', rc.esencia * (1 + pct), costoEsencia);
      for (const tipo of TIPOS_BASICOS) {
        const b = q.basico.get(tipo);
        if (b && rc[tipo] > 0) sumar(b.nombre, rc[tipo] * (1 + pct) + (tipo === 'alcohol' ? rc.merma_alcohol || 0 : 0), b.costo_unitario);
      }
      const fr = q.frasco.get(rc.tamano_ml);
      if (fr) sumar(fr.nombre, 1, fr.costo_unitario);
      const emp = costoEmpaque(rc.tamano_ml);
      partes.push({ nombre: 'Empaque', costo: emp.total });
      const costo = partes.reduce((a, p) => a + p.costo, 0);
      const real = reales.find(x => x.tamano_ml === rc.tamano_ml);
      return {
        tamano_ml: rc.tamano_ml, precio: rc.precio, costo, ganancia: rc.precio - costo,
        margen: rc.precio > 0 ? Math.round(((rc.precio - costo) / rc.precio) * 100) : 0,
        partes, incompleto: partes.some(p => !p.costo),
        real: real ? { n: real.n, precio: Math.round(real.precio), costo: Math.round(real.costo), ganancia: Math.round(real.precio - real.costo) } : null,
      };
    }),
  };
});

// Empaque por loción
const conPorLocion = () => ({
  empaques: qEmpaques.all().map(e => ({
    ...e,
    tamanos: e.tamanos.split(',').map(Number),
    por_locion: e.costo > 0 && e.rinde > 0 ? Math.round((e.costo / e.rinde) * 100) / 100 : 0,
  })),
  total: Object.fromEntries(TAMANOS.map(t => [t, costoEmpaque(t).total])),
});
ruta('GET', '/empaques', conPorLocion);

ruta('PUT', '/empaques', ({ body }) => {
  if (!Array.isArray(body.empaques) || body.empaques.length > 50) throw new HttpError(400, 'Lista de empaques no válida.');
  const limpios = body.empaques.map((e, i) => {
    const tam = (Array.isArray(e.tamanos) ? e.tamanos : []).map(Number).filter(t => TAMANOS.includes(t));
    if (!tam.length) throw new HttpError(400, `Elige al menos un tamaño para "${e.nombre || 'empaque'}".`);
    const vacio = v => (v === '' || v === undefined || v === null ? 0 : v);
    return {
      nombre: texto(e.nombre, 'nombre', { requerido: true, max: 80 }),
      costo: numero(String(vacio(e.costo)).replace(/[^\d]/g, '') || 0, 'precio', { min: 0 }),
      rinde: numero(vacio(e.rinde), 'rinde', { min: 0, max: 100000 }),
      tamanos: [...new Set(tam)].sort((a, b) => a - b).join(','),
      orden: i,
      activo: e.activo === false || e.activo === 0 ? 0 : 1,
    };
  });
  transaccion(() => {
    db.exec('DELETE FROM empaques');
    const ins = db.prepare('INSERT INTO empaques (nombre, costo, rinde, tamanos, orden, activo) VALUES (?, ?, ?, ?, ?, ?)');
    for (const e of limpios) ins.run(e.nombre, e.costo, e.rinde, e.tamanos, e.orden, e.activo);
  });
  return conPorLocion();
});

// Gastos de empaque (tela, cinta, hilo, papel, tinta): ya van dentro del costo de cada loción,
// así que la ganancia no los vuelve a restar. En Finanzas sí cuentan como dinero que salió.
const CATEGORIAS_EMPAQUE = ['Bolsas / tela', 'Cinta', 'Hilo', 'Papel y etiquetas', 'Tinta', 'Bolsas ya hechas', 'Tarjetas impresas'];
const CATS_EMPAQUE = CATEGORIAS_EMPAQUE.map(c => `'${c}'`).join(',');

// Resumen general (sin ?mes) o de un mes (?mes=2026-12).
// Cuentan como vendidas las lociones preparadas o entregadas (ya gastaron insumos).
const rq = {
  ventas: db.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(precio), 0) AS total, COALESCE(SUM(costo), 0) AS costo,
            COALESCE(SUM(CASE WHEN COALESCE(costo, 0) = 0 THEN 1 ELSE 0 END), 0) AS sin_costo
     FROM ventas WHERE estado IN ('preparada','entregada') AND (:mes IS NULL OR substr(fecha, 1, 7) = :mes)`,
  ),
  pendientes: db.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(precio), 0) AS total FROM ventas
     WHERE estado = 'por_preparar' AND (:mes IS NULL OR substr(fecha, 1, 7) = :mes)`,
  ),
  compras: db.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(costo), 0) AS total FROM movimientos
     WHERE motivo = 'compra' AND costo IS NOT NULL
       AND (:mes IS NULL OR substr(date(fecha, '-5 hours'), 1, 7) = :mes)`,
  ),
  // Ventas, costo y ganancia de cada perfume en el período.
  porPerfume: db.prepare(
    `SELECT i.id, i.nombre, i.codigo, i.casa, COUNT(*) AS n, SUM(v.precio) AS total,
            COALESCE(SUM(v.costo), 0) AS costo,
            SUM(CASE WHEN COALESCE(v.costo, 0) = 0 THEN 1 ELSE 0 END) AS sin_costo,
            SUM(v.tamano_ml = 30) AS n30, SUM(v.tamano_ml = 50) AS n50, SUM(v.tamano_ml = 100) AS n100
     FROM ventas v JOIN insumos i ON i.id = v.esencia_id
     WHERE v.estado IN ('preparada','entregada') AND (:mes IS NULL OR substr(v.fecha, 1, 7) = :mes)
     GROUP BY i.id ORDER BY n DESC, total DESC LIMIT 60`,
  ),
  // Para decidir qué comprar: lo que se gastó de cada esencia en los últimos 60 días,
  // lo que necesitan las lociones por preparar y lo que queda.
  prioridad: db.prepare(
    `WITH cons AS (
       SELECT insumo_id, -SUM(delta) AS g FROM movimientos
       WHERE motivo IN ('preparacion','deshacer') AND fecha >= datetime('now', '-60 days')
       GROUP BY insumo_id),
     pend AS (
       SELECT v.esencia_id, SUM(r.esencia * (1 + r.merma_pct / 100.0)) AS g, COUNT(*) AS n
       FROM ventas v JOIN recetas r ON r.tamano_ml = v.tamano_ml
       WHERE v.estado = 'por_preparar' GROUP BY v.esencia_id),
     vend AS (
       SELECT esencia_id, COUNT(*) AS n FROM ventas
       WHERE fecha >= date('now', '-5 hours', '-60 days') GROUP BY esencia_id)
     SELECT i.id, i.nombre, i.codigo, i.casa, i.cantidad, i.costo_unitario,
            COALESCE(c.g, 0) AS consumo, COALESCE(p.g, 0) AS pendiente_g,
            COALESCE(p.n, 0) AS pendientes, COALESCE(vd.n, 0) AS vendidas
     FROM insumos i
     LEFT JOIN cons c ON c.insumo_id = i.id
     LEFT JOIN pend p ON p.esencia_id = i.id
     LEFT JOIN vend vd ON vd.esencia_id = i.id
     WHERE i.tipo = 'esencia' AND (vd.n > 0 OR p.n > 0)`,
  ),
  porTamano: db.prepare(
    `SELECT tamano_ml, COUNT(*) AS n, SUM(precio) AS total FROM ventas
     WHERE estado IN ('preparada','entregada') AND (:mes IS NULL OR substr(fecha, 1, 7) = :mes)
     GROUP BY tamano_ml ORDER BY tamano_ml`,
  ),
  valorInventario: db.prepare(
    'SELECT COALESCE(SUM(MAX(cantidad, 0) * costo_unitario), 0) AS valor FROM insumos WHERE activo = 1',
  ),
  reponer: db.prepare(
    `SELECT nombre, codigo, cantidad, minimo, unidad FROM insumos
     WHERE activo = 1 AND ((minimo > 0 AND cantidad <= minimo) OR cantidad < 0) ORDER BY nombre`,
  ),
  ventasPorMes: db.prepare(
    `SELECT substr(fecha, 1, 7) AS mes, COUNT(*) AS n, SUM(precio) AS total, COALESCE(SUM(costo), 0) AS costo
     FROM ventas WHERE estado IN ('preparada','entregada') GROUP BY mes`,
  ),
  comprasPorMes: db.prepare(
    `SELECT substr(date(fecha, '-5 hours'), 1, 7) AS mes, SUM(costo) AS total
     FROM movimientos WHERE motivo = 'compra' AND costo IS NOT NULL GROUP BY mes`,
  ),
  caja: db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN tipo = 'gasto' THEN monto END), 0) AS gastos,
            COALESCE(SUM(CASE WHEN tipo = 'gasto' AND categoria IN (${CATS_EMPAQUE}) THEN monto END), 0) AS gastos_empaque,
            COALESCE(SUM(CASE WHEN tipo = 'ingreso' THEN monto END), 0) AS ingresos
     FROM caja WHERE (:mes IS NULL OR substr(fecha, 1, 7) = :mes)`,
  ),
  cajaPorCategoria: db.prepare(
    `SELECT tipo, categoria, COUNT(*) AS n, SUM(monto) AS total FROM caja
     WHERE (:mes IS NULL OR substr(fecha, 1, 7) = :mes)
     GROUP BY tipo, categoria ORDER BY tipo, total DESC`,
  ),
  comprasPorTipo: db.prepare(
    `SELECT i.tipo, COUNT(*) AS n, SUM(m.costo) AS total
     FROM movimientos m JOIN insumos i ON i.id = m.insumo_id
     WHERE m.motivo = 'compra' AND m.costo IS NOT NULL
       AND (:mes IS NULL OR substr(date(m.fecha, '-5 hours'), 1, 7) = :mes)
     GROUP BY i.tipo ORDER BY total DESC`,
  ),
  cajaPorMes: db.prepare(
    `SELECT substr(fecha, 1, 7) AS mes,
            COALESCE(SUM(CASE WHEN tipo = 'gasto' THEN monto END), 0) AS gastos,
            COALESCE(SUM(CASE WHEN tipo = 'gasto' AND categoria IN (${CATS_EMPAQUE}) THEN monto END), 0) AS gastos_empaque,
            COALESCE(SUM(CASE WHEN tipo = 'ingreso' THEN monto END), 0) AS ingresos
     FROM caja GROUP BY mes`,
  ),
};

/** Lo que gasta una loción de cierto tamaño de un insumo de la receta, merma incluida. */
function gastoPorLocion(tipo, ml) {
  const r = q.receta.get(ml);
  if (!r) return 0;
  const pct = 1 + (r.merma_pct || 0) / 100;
  if (tipo === 'esencia') return (r.esencia || 0) * pct;
  if (tipo === 'alcohol') return (r.alcohol || 0) * pct + (r.merma_alcohol || 0);
  return (r[tipo] || 0) * pct;
}
/** Esencia que gasta una loción de 50 ml (o 30 ml si no hay receta de 50), merma incluida. */
function esenciaPorLocion() {
  return gastoPorLocion('esencia', 50) || gastoPorLocion('esencia', 30);
}
/** Esencia de la loción más pequeña (30 ml): si no alcanza ni para esa, hay que comprar. */
function esenciaMinima() {
  return gastoPorLocion('esencia', 30) || esenciaPorLocion();
}
const r10 = n => Math.round(n * 10) / 10;

/**
 * Qué esencias comprar. Solo pide comprar lo que de verdad falta:
 *  - "ya" (Comprar ya): no alcanza para los pedidos por preparar, o (sin pedidos)
 *    no queda ni para una loción de 30 ml.
 *  - "casi" (Casi agotado): cubre los pedidos pero queda para menos de 3 lociones de 50 ml.
 *  - "bien": hay suficiente.
 * Sugerido (solo en "ya"): lo que falta para los pedidos + una loción de 50 ml, redondeado a 10 g.
 */
function prioridadCompra() {
  const porLocion = esenciaPorLocion();
  const minima = esenciaMinima();
  const orden = { ya: 0, casi: 1, bien: 2 };
  return rq.prioridad.all().map(e => {
    const disponible = e.cantidad - e.pendiente_g;
    let nivel = 'bien';
    if (disponible < 0 || (!e.pendientes && minima > 0 && disponible < minima)) nivel = 'ya';
    else if (porLocion > 0 && disponible < porLocion * 3) nivel = 'casi';
    const sugerido = nivel === 'ya' ? Math.max(10, Math.ceil((porLocion - disponible) / 10) * 10) : 0;
    const diario = e.consumo / 60;
    return {
      id: e.id, nombre: e.nombre, codigo: e.codigo, casa: e.casa, cantidad: r10(e.cantidad),
      vendidas: e.vendidas, pendientes: e.pendientes, pendiente_g: r10(e.pendiente_g),
      falta: r10(Math.max(0, e.pendiente_g - e.cantidad)),
      disponible: r10(disponible), nivel,
      dias: diario > 0 ? Math.max(0, Math.floor(Math.max(disponible, 0) / diario)) : null,
      alcanza: porLocion > 0 ? Math.max(0, Math.floor(disponible / porLocion)) : null,
      sugerido,
      costo_estimado: sugerido > 0 && e.costo_unitario > 0 ? Math.round(sugerido * e.costo_unitario) : null,
    };
  }).sort((a, b) => orden[a.nivel] - orden[b.nivel] || b.falta - a.falta || b.vendidas - a.vendidas || a.disponible - b.disponible);
}

const consumoBasicos = db.prepare(
  `SELECT i.id, i.nombre, i.codigo, i.tipo, i.unidad, i.cantidad, i.minimo, i.costo_unitario, i.tamano_ml,
          COALESCE((SELECT -SUM(m.delta) FROM movimientos m WHERE m.insumo_id = i.id
                    AND m.motivo IN ('preparacion','deshacer') AND m.fecha >= datetime('now', '-60 days')), 0) AS consumo
   FROM insumos i WHERE i.activo = 1 AND i.tipo != 'esencia'`,
);
const pendientesPorTamano = db.prepare(
  `SELECT tamano_ml, COUNT(*) AS n FROM ventas WHERE estado = 'por_preparar' GROUP BY tamano_ml`,
);

/**
 * Lo que hay que comprar: esencias y demás insumos (alcohol, fijador, potenciador, frascos)
 * con la misma regla: "ya" si no alcanza para los pedidos o para una loción más;
 * "casi" si queda para pocas (o está en su mínimo).
 */
function proximoCompra() {
  const esencias = prioridadCompra()
    .filter(e => e.nivel !== 'bien')
    .map(e => ({ ...e, unidad: 'g', tipo: 'esencia' }));
  const pend = Object.fromEntries(pendientesPorTamano.all().map(r => [r.tamano_ml, r.n]));
  const basicos = consumoBasicos.all().map(b => {
    const esFrasco = b.tipo === 'frasco';
    // Lo que piden los pedidos por preparar y lo que gasta una loción.
    const pendiente = esFrasco
      ? pend[b.tamano_ml] || 0
      : TAMANOS.reduce((s, t) => s + (pend[t] || 0) * gastoPorLocion(b.tipo, t), 0);
    const porLocion = esFrasco ? 1 : gastoPorLocion(b.tipo, 50) || gastoPorLocion(b.tipo, 30);
    const disponible = b.cantidad - pendiente;
    // Frascos o insumos que nunca se usan no se piden si no hay pedidos que los necesiten.
    const seUsa = b.consumo > 0 || pendiente > 0 || b.minimo > 0;
    let nivel = 'bien';
    if (seUsa && porLocion > 0) {
      if (disponible < 0 || (pendiente === 0 && disponible < porLocion)) nivel = 'ya';
      else if (disponible < porLocion * 3 || (b.minimo > 0 && b.cantidad <= b.minimo)) nivel = 'casi';
    }
    const paso = b.unidad === 'und' ? 1 : b.unidad === 'ml' ? 50 : 10;
    const objetivo = Math.max((b.consumo / 60) * 30, porLocion * 3, b.minimo * 2);
    const sugerido = nivel === 'ya' ? Math.max(paso, Math.ceil((objetivo - disponible) / paso) * paso) : 0;
    return {
      id: b.id, nombre: b.nombre, codigo: b.codigo, tipo: b.tipo, unidad: b.unidad, cantidad: r10(b.cantidad),
      pendiente_g: r10(pendiente), falta: r10(Math.max(0, pendiente - b.cantidad)),
      disponible: r10(disponible), nivel, sugerido,
      alcanza: porLocion > 0 ? Math.max(0, Math.floor(disponible / porLocion)) : null,
      costo_estimado: sugerido > 0 && b.costo_unitario > 0 ? Math.round(sugerido * b.costo_unitario) : null,
    };
  }).filter(b => b.nivel !== 'bien');
  const orden = { ya: 0, casi: 1 };
  const items = [...esencias, ...basicos].sort((a, b) => orden[a.nivel] - orden[b.nivel] || b.falta - a.falta);
  const ya = items.filter(i => i.nivel === 'ya');
  return {
    items,
    total_estimado: ya.reduce((s, i) => s + (i.costo_estimado || 0), 0),
    sin_precio: ya.filter(i => !i.costo_estimado).length,
  };
}

ruta('GET', '/proximo-compra', () => proximoCompra());

ruta('GET', '/resumen', ({ url }) => {
  const mes = url.searchParams.get('mes') || null;
  if (mes && !/^\d{4}-\d{2}$/.test(mes)) throw new HttpError(400, 'Mes no válido.');
  const p = { mes };
  const ventas = rq.ventas.get(p);
  // Meses con movimiento, para el selector, y la tabla mes a mes.
  const meses = new Map();
  const fila = m => meses.get(m)
    || meses.set(m, { mes: m, n: 0, total: 0, costo: 0, compras: 0, gastos: 0, ingresos: 0 }).get(m);
  for (const r of rq.ventasPorMes.all()) Object.assign(fila(r.mes), { n: r.n, total: r.total, costo: r.costo });
  for (const r of rq.comprasPorMes.all()) fila(r.mes).compras = r.total;
  for (const r of rq.cajaPorMes.all()) Object.assign(fila(r.mes), { gastos: r.gastos - r.gastos_empaque, ingresos: r.ingresos });
  fila(hoy().slice(0, 7));
  // Ganancia: ventas − costo de lo vendido − otros gastos (empaques, envíos…).
  // Balance: todo el dinero que entró − todo el que salió.
  const porMes = [...meses.values()].sort((a, b) => b.mes.localeCompare(a.mes))
    .map(m => ({
      ...m,
      ganancia: m.total - m.costo - m.gastos,
      balance: m.total + m.ingresos - m.compras - m.gastos,
    }));

  const compras = rq.compras.get(p);
  const caja = rq.caja.get(p);
  const porCategoria = rq.cajaPorCategoria.all(p);

  // En qué se gastó y de dónde entró el dinero, por categoría.
  const NOMBRES_TIPO = { esencia: 'Esencias', frasco: 'Frascos', alcohol: 'Alcohol', fijador: 'Fijador', potenciador: 'Potenciador' };
  const ordenar = l => l.sort((a, b) => b.total - a.total);
  const salidas = ordenar([
    ...rq.comprasPorTipo.all(p).map(c => ({ categoria: NOMBRES_TIPO[c.tipo] || c.tipo, n: c.n, total: c.total, insumo: true })),
    ...porCategoria.filter(c => c.tipo === 'gasto').map(c => ({ categoria: c.categoria, n: c.n, total: c.total })),
  ]);
  const entradas = ordenar([
    ...(ventas.total > 0 ? [{ categoria: 'Ventas de lociones', n: ventas.n, total: ventas.total }] : []),
    ...porCategoria.filter(c => c.tipo === 'ingreso').map(c => ({ categoria: c.categoria, n: c.n, total: c.total })),
  ]);

  return {
    salidas,
    entradas,
    mes,
    ventas: { ...ventas, ganancia: ventas.total - ventas.costo - (caja.gastos - caja.gastos_empaque) },
    otros: { ...caja, gastos: caja.gastos - caja.gastos_empaque, porCategoria },
    dinero: {
      entro: ventas.total + caja.ingresos,
      salio: compras.total + caja.gastos,
      balance: ventas.total + caja.ingresos - compras.total - caja.gastos,
    },
    pendientes: rq.pendientes.get(p),
    compras,
    porPerfume: rq.porPerfume.all(p).map(e => ({
      ...e,
      ganancia: e.total - e.costo,
      margen: e.total > 0 && !e.sin_costo ? Math.round(((e.total - e.costo) / e.total) * 100) : null,
    })),
    comprar: proximoCompra(),
    porTamano: rq.porTamano.all(p),
    inventario: {
      valor: Math.round(rq.valorInventario.get().valor),
      reponer: rq.reponer.all(),
    },
    porMes,
  };
});

// ---------- Otros gastos e ingresos ----------
const cq = {
  lista: db.prepare(
    `SELECT * FROM caja WHERE (:mes IS NULL OR substr(fecha, 1, 7) = :mes)
     AND (:tipo IS NULL OR tipo = :tipo) ORDER BY fecha DESC, id DESC LIMIT 300`,
  ),
  categorias: db.prepare(
    `SELECT tipo, categoria, COUNT(*) AS n FROM caja GROUP BY tipo, categoria ORDER BY n DESC`,
  ),
  insertar: db.prepare(
    `INSERT INTO caja (fecha, tipo, categoria, descripcion, monto, proveedor) VALUES (?, ?, ?, ?, ?, ?)`,
  ),
  compras: db.prepare(
    `SELECT m.id, date(m.fecha, '-5 hours') AS fecha, m.delta AS cantidad, m.costo AS monto, m.proveedor,
            i.nombre, i.codigo, i.casa, i.unidad, i.tipo AS tipo_insumo, m.insumo_id
     FROM movimientos m JOIN insumos i ON i.id = m.insumo_id
     WHERE m.motivo = 'compra' AND m.costo IS NOT NULL
       AND (:mes IS NULL OR substr(date(m.fecha, '-5 hours'), 1, 7) = :mes)
     ORDER BY m.id DESC LIMIT 300`,
  ),
  uno: db.prepare('SELECT * FROM caja WHERE id = ?'),
  borrar: db.prepare('DELETE FROM caja WHERE id = ?'),
};

ruta('GET', '/caja', ({ url }) => {
  const mes = url.searchParams.get('mes') || null;
  if (mes && !/^\d{4}-\d{2}$/.test(mes)) throw new HttpError(400, 'Mes no válido.');
  const tipo = url.searchParams.get('tipo') || null;
  if (tipo && !['gasto', 'ingreso'].includes(tipo)) throw new HttpError(400, 'Tipo no válido.');
  return {
    registros: cq.lista.all({ mes, tipo }),
    compras: tipo === 'ingreso' ? [] : cq.compras.all({ mes }),
    categorias: cq.categorias.all(),
  };
});

ruta('POST', '/caja', ({ body }) => {
  const tipo = body.tipo;
  if (!['gasto', 'ingreso'].includes(tipo)) throw new HttpError(400, 'Tipo no válido.');
  const categoria = texto(body.categoria, 'categoría', { requerido: true, max: 60 });
  const descripcion = texto(body.descripcion, 'descripción', { max: 200 });
  const monto = numero(String(body.monto ?? '').replace(/[^\d]/g, '') || 0, 'monto', { min: 1 });
  const proveedor = texto(body.proveedor, 'proveedor', { max: 120 });
  const r = cq.insertar.run(fecha(body.fecha), tipo, categoria, descripcion, monto, proveedor);
  return { registro: cq.uno.get(r.lastInsertRowid) };
});

ruta('DELETE', '/caja/(\\d+)', ({ params }) => {
  const r = cq.uno.get(Number(params[0]));
  if (!r) throw new HttpError(404, 'Registro no encontrado.');
  cq.borrar.run(r.id);
  return { ok: true };
});

// ---------- Finanzas: todo el dinero que entra y sale ----------
// Entradas: ventas marcadas como pagadas (en la fecha del pago) y otros ingresos.
// Lo que falta por cobrar y los pedidos por preparar se muestran aparte.
// Salidas: compras de insumos con valor y otros gastos.
const fq = {
  ventas: db.prepare(
    `SELECT v.id, date(v.pagada_en, '-5 hours') AS fecha, v.precio AS monto, v.tamano_ml, v.estado, v.cliente, i.nombre, i.codigo, i.casa
     FROM ventas v JOIN insumos i ON i.id = v.esencia_id
     WHERE v.pagada_en IS NOT NULL AND (:mes IS NULL OR substr(date(v.pagada_en, '-5 hours'), 1, 7) = :mes)
     ORDER BY 2 DESC, v.id DESC`,
  ),
  pedidos: db.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(precio), 0) AS total FROM ventas
     WHERE estado = 'por_preparar' AND pagada_en IS NULL`,
  ),
  // Lociones ya preparadas o entregadas que no se han pagado (de cualquier fecha).
  porCobrar: db.prepare(
    `SELECT v.id, v.fecha, v.precio, v.tamano_ml, v.estado, v.cliente, i.nombre, i.codigo, i.casa
     FROM ventas v JOIN insumos i ON i.id = v.esencia_id
     WHERE v.estado IN ('preparada','entregada') AND v.pagada_en IS NULL ORDER BY v.fecha, v.id`,
  ),
  comprasSinCosto: db.prepare(
    `SELECT m.id, date(m.fecha, '-5 hours') AS fecha, m.delta AS cantidad, m.proveedor,
            i.nombre, i.codigo, i.unidad
     FROM movimientos m JOIN insumos i ON i.id = m.insumo_id
     WHERE m.motivo = 'compra' AND m.costo IS NULL
       AND (:mes IS NULL OR substr(date(m.fecha, '-5 hours'), 1, 7) = :mes)
     ORDER BY m.id DESC`,
  ),
  ventasMes: db.prepare(
    `SELECT substr(date(v.pagada_en, '-5 hours'), 1, 7) AS mes, SUM(v.precio) AS total FROM ventas v
     WHERE v.pagada_en IS NOT NULL GROUP BY mes`,
  ),
  movimiento: db.prepare(`SELECT * FROM movimientos WHERE id = ? AND motivo = 'compra'`),
  ponerCostoMov: db.prepare('UPDATE movimientos SET costo = ? WHERE id = ?'),
};
const NOMBRE_TIPO = { esencia: 'Esencias', frasco: 'Frascos', alcohol: 'Alcohol', fijador: 'Fijador', potenciador: 'Potenciador' };

ruta('GET', '/finanzas', ({ url }) => {
  const mes = url.searchParams.get('mes') || null;
  if (mes && !/^\d{4}-\d{2}$/.test(mes)) throw new HttpError(400, 'Mes no válido.');
  const p = { mes };
  const ventas = fq.ventas.all(p);
  const compras = cq.compras.all(p);
  const caja = cq.lista.all({ mes, tipo: null });

  const nombre = x => (x.codigo ? x.codigo + ' · ' : '') + x.nombre + (x.casa ? ` (${x.casa})` : '');
  const seccionCompra = t => (t === 'esencia' ? 'esencias' : t === 'frasco' ? 'frascos' : 'insumos');
  const seccionGasto = c => (CATEGORIAS_EMPAQUE.includes(c) ? 'empaque' : c === 'Publicidad' ? 'publicidad' : 'otros');
  const movimientos = [
    ...ventas.map(v => ({
      clase: 'venta', seccion: 'ventas', id: v.id, fecha: v.fecha, monto: v.monto, entra: true, categoria: 'Ventas de lociones',
      titulo: `Venta: ${nombre(v)} ${v.tamano_ml} ml`,
      detalle: [v.cliente, { por_preparar: 'pagada por adelantado', preparada: 'preparada', entregada: 'entregada' }[v.estado]].filter(Boolean).join(' · '),
    })),
    ...compras.map(c => ({
      clase: 'compra', seccion: seccionCompra(c.tipo_insumo), id: c.id, fecha: c.fecha, monto: c.monto, entra: false,
      categoria: NOMBRE_TIPO[c.tipo_insumo] || 'Insumos',
      cantidad: c.cantidad, unidad: c.unidad, proveedor: c.proveedor, insumo_id: c.insumo_id,
      titulo: `Compra: ${nombre(c)}`,
      detalle: [`${Math.round(c.cantidad * 1000) / 1000} ${c.unidad}`, c.proveedor].filter(Boolean).join(' · '),
    })),
    ...caja.map(r => ({
      clase: r.tipo, seccion: r.tipo === 'ingreso' ? 'ingresos' : seccionGasto(r.categoria),
      id: r.id, fecha: r.fecha, monto: r.monto, entra: r.tipo === 'ingreso', categoria: r.categoria,
      descripcion: r.descripcion, proveedor: r.proveedor,
      titulo: r.categoria, detalle: [r.descripcion, r.proveedor].filter(Boolean).join(' · '),
    })),
  ].sort((a, b) => b.fecha.localeCompare(a.fecha) || (b.entra - a.entra) || b.id - a.id);

  // Totales por categoría.
  const agrupar = lista => {
    const m = new Map();
    for (const x of lista) {
      const g = m.get(x.categoria) || m.set(x.categoria, { categoria: x.categoria, n: 0, total: 0 }).get(x.categoria);
      g.n += 1;
      g.total += x.monto;
    }
    return [...m.values()].sort((a, b) => b.total - a.total);
  };
  const porSeccion = {};
  for (const x of movimientos) porSeccion[x.seccion] = (porSeccion[x.seccion] || 0) + x.monto;
  const entradas = agrupar(movimientos.filter(x => x.entra));
  const salidas = agrupar(movimientos.filter(x => !x.entra));
  const suma = l => l.reduce((s, x) => s + x.total, 0);
  const entro = suma(entradas);
  const salio = suma(salidas);

  // Mes a mes y saldo acumulado.
  const meses = new Map();
  const fila = m => meses.get(m) || meses.set(m, { mes: m, entro: 0, salio: 0 }).get(m);
  for (const r of fq.ventasMes.all()) fila(r.mes).entro += r.total;
  for (const r of rq.cajaPorMes.all()) {
    fila(r.mes).entro += r.ingresos;
    fila(r.mes).salio += r.gastos;
  }
  for (const r of rq.comprasPorMes.all()) fila(r.mes).salio += r.total;
  fila(hoy().slice(0, 7));
  let acumulado = 0;
  const porMes = [...meses.values()].sort((a, b) => a.mes.localeCompare(b.mes)).map(m => {
    acumulado += m.entro - m.salio;
    return { ...m, saldo: m.entro - m.salio, acumulado };
  }).reverse();

  return {
    mes,
    entro, salio, saldo: entro - salio,
    // Lo que hay en caja al final del período (todo lo anterior incluido).
    acumulado: mes ? (porMes.find(m => m.mes === mes)?.acumulado ?? 0) : entro - salio,
    entradas, salidas, movimientos, porSeccion,
    pedidos: fq.pedidos.get(),
    porCobrar: fq.porCobrar.all(),
    sinCosto: fq.comprasSinCosto.all(p),
    porMes,
  };
});

// Corregir o borrar una compra de insumo mal registrada.
// Deshacer una compra: se resta lo que sumó y se saca su valor del costo promedio.
function quitarCompra(m) {
  const i = q.insumo.get(m.insumo_id);
  const antes = Math.max(i.cantidad, 0);
  const despues = i.cantidad - m.delta;
  if (m.costo && despues > 0) {
    const unitario = (antes * i.costo_unitario - m.costo) / despues;
    if (unitario >= 0) q.ponerCosto.run(Math.round(unitario * 10000) / 10000, i.id);
  }
  q.sumar.run(-m.delta, i.id);
}

// Cambiar cantidad, valor o proveedor (o solo ponerle valor a una que quedó sin costo).
ruta('PATCH', '/movimientos/(\\d+)', ({ params, body }) => {
  const m = fq.movimiento.get(Number(params[0]));
  if (!m) throw new HttpError(404, 'Compra no encontrada.');
  const cantidad = body.cantidad !== undefined ? numero(body.cantidad, 'cantidad', { min: 0.001 }) : m.delta;
  const costo = body.costo !== undefined
    ? (String(body.costo).replace(/[^\d]/g, '') ? numero(String(body.costo).replace(/[^\d]/g, ''), 'costo', { min: 0 }) : null)
    : m.costo;
  const proveedor = body.proveedor !== undefined ? texto(body.proveedor, 'proveedor', { max: 120 }) : m.proveedor;
  transaccion(() => {
    quitarCompra(m);
    const i = q.insumo.get(m.insumo_id);
    if (costo) {
      const previo = Math.max(i.cantidad, 0);
      const unitario = (previo * i.costo_unitario + costo) / (previo + cantidad);
      q.ponerCosto.run(Math.round(unitario * 10000) / 10000, i.id);
    }
    q.sumar.run(cantidad, i.id);
    db.prepare('UPDATE movimientos SET delta = ?, costo = ?, proveedor = ? WHERE id = ?')
      .run(cantidad, costo || null, proveedor, m.id);
  });
  return { ok: true };
});

ruta('DELETE', '/movimientos/(\\d+)', ({ params }) => {
  const m = fq.movimiento.get(Number(params[0]));
  if (!m) throw new HttpError(404, 'Compra no encontrada.');
  transaccion(() => {
    quitarCompra(m);
    db.prepare('DELETE FROM movimientos WHERE id = ?').run(m.id);
  });
  return { ok: true };
});

// Corregir un gasto o ingreso.
ruta('PATCH', '/caja/(\\d+)', ({ params, body }) => {
  const r = cq.uno.get(Number(params[0]));
  if (!r) throw new HttpError(404, 'Registro no encontrado.');
  const v = {
    fecha: body.fecha !== undefined ? fecha(body.fecha) : r.fecha,
    categoria: body.categoria !== undefined ? texto(body.categoria, 'categoría', { requerido: true, max: 60 }) : r.categoria,
    descripcion: body.descripcion !== undefined ? texto(body.descripcion, 'descripción', { max: 200 }) : r.descripcion,
    monto: body.monto !== undefined ? numero(String(body.monto).replace(/[^\d]/g, '') || 0, 'monto', { min: 1 }) : r.monto,
    proveedor: body.proveedor !== undefined ? texto(body.proveedor, 'proveedor', { max: 120 }) : r.proveedor,
  };
  db.prepare('UPDATE caja SET fecha = ?, categoria = ?, descripcion = ?, monto = ?, proveedor = ? WHERE id = ?')
    .run(v.fecha, v.categoria, v.descripcion, v.monto, v.proveedor, r.id);
  return { registro: cq.uno.get(r.id) };
});

// ---------- Recordatorios por WhatsApp ----------
const nombreVenta = v => `${v.codigo ? v.codigo + ' ' : ''}${v.nombre} ${v.tamano_ml} ml${v.cliente ? ` (${v.cliente})` : ''}`;
const lista = (titulo, filas) => (filas.length ? `${titulo}\n${filas.map(f => '• ' + f).join('\n')}` : '');

/** Avisa una sola vez cuando algo pasa a "Comprar ya"; si se repone, puede volver a avisar. */
function revisarInventario() {
  try {
    if (!avisos.activo('inventario')) return;
    const ya = proximoCompra().items.filter(i => i.nivel === 'ya');
    const getAnt = db.prepare(`SELECT valor FROM config WHERE clave = 'avisos_ya'`).get();
    const antes = new Set(JSON.parse(getAnt?.valor || '[]'));
    const nuevos = ya.filter(i => !antes.has(i.id));
    db.prepare(`INSERT INTO config (clave, valor) VALUES ('avisos_ya', ?)
                ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor`).run(JSON.stringify(ya.map(i => i.id)));
    if (!nuevos.length) return;
    const fila = i => `${i.codigo ? i.codigo + ' · ' : ''}${i.nombre}: ${i.falta > 0 && i.pendiente_g > 0
      ? `faltan ${(Math.round(i.falta * 10) / 10).toLocaleString('es-CO')} ${i.unidad} para los pedidos`
      : 'agotado'}${i.sugerido ? ` (comprar unos ${i.sugerido} ${i.unidad})` : ''}`;
    avisos.enviar('inventario', lista('🛒 Comprar ya:', nuevos.map(fila)));
  } catch (e) {
    console.error('Error revisando el inventario para avisos:', e);
  }
}

const aq = {
  manana: db.prepare(`SELECT v.*, i.nombre, i.codigo FROM ventas v JOIN insumos i ON i.id = v.esencia_id
    WHERE v.estado IN ('por_preparar','preparada') AND v.entrega = date(:dia, '+1 day') ORDER BY v.id`),
  atrasadas: db.prepare(`SELECT v.*, i.nombre, i.codigo FROM ventas v JOIN insumos i ON i.id = v.esencia_id
    WHERE v.estado IN ('por_preparar','preparada') AND v.entrega <= :dia ORDER BY v.entrega, v.id`),
  sinFecha: db.prepare(`SELECT v.*, i.nombre, i.codigo FROM ventas v JOIN insumos i ON i.id = v.esencia_id
    WHERE v.estado = 'por_preparar' AND v.entrega IS NULL AND v.fecha <= date(:dia, '-3 days') ORDER BY v.fecha, v.id`),
  porCobrar: db.prepare(`SELECT v.*, i.nombre, i.codigo FROM ventas v JOIN insumos i ON i.id = v.esencia_id
    WHERE v.estado IN ('preparada','entregada') AND v.pagada_en IS NULL
      AND date(COALESCE(v.entregada_en, v.preparada_en), '-5 hours') <= date(:dia, '-2 days') ORDER BY v.fecha, v.id`),
  quietas: db.prepare(`SELECT i.nombre, i.codigo, i.cantidad, i.costo_unitario FROM insumos i
    WHERE i.tipo = 'esencia' AND i.activo = 1 AND i.cantidad > 0 AND i.creado <= datetime('now', '-60 days')
      AND NOT EXISTS (SELECT 1 FROM ventas v WHERE v.esencia_id = i.id AND v.fecha >= date(:dia, '-60 days'))
    ORDER BY i.cantidad * i.costo_unitario DESC, i.cantidad DESC`),
};
const diasDesde = (f, dia) => Math.round((Date.parse(dia) - Date.parse(String(f).slice(0, 10))) / 86400000);
const fmtPesos = n => '$' + Math.round(n).toLocaleString('es-CO');

/** Lo que se envía a la hora del aviso diario: solo si hay algo pendiente. */
async function avisosDelDia(dia) {
  if (avisos.activo('diario')) {
    const partes = [
      lista('📅 Para entregar mañana:', aq.manana.all({ dia }).map(nombreVenta)),
      lista('⏰ Para hoy o atrasadas:', aq.atrasadas.all({ dia }).map(v => `${nombreVenta(v)}${v.entrega < dia ? ` · atrasada ${diasDesde(v.entrega, dia)} d` : ' · hoy'}`)),
      lista('📋 Por preparar sin fecha:', aq.sinFecha.all({ dia }).map(v => `${nombreVenta(v)} · hace ${diasDesde(v.fecha, dia)} días`)),
      lista('💳 Por cobrar:', aq.porCobrar.all({ dia }).map(v => `${nombreVenta(v)} · ${fmtPesos(v.precio)} · hace ${diasDesde(new Date(Date.parse(v.entregada_en || v.preparada_en) - 5 * 3600e3).toISOString(), dia)} días`)),
      lista('🔁 Recordar recarga:', clientes().recargas.map(x => `${x.cliente} · ${x.codigo ? x.codigo + ' ' : ''}${x.esencia}${x.faltan < 0 ? ` · hace ${-x.faltan} d` : x.faltan === 0 ? ' · hoy' : ` · en ${x.faltan} d`}`)),
    ].filter(Boolean);
    if (partes.length) await avisos.enviar('diario', `📋 Pendientes\n\n${partes.join('\n\n')}`, dia);
  }
  // Copia semanal: solo si hubo cambios desde la última descarga, y como máximo una vez por semana.
  const copia = estadoCopia();
  const ultimoAviso = leerConfig('aviso_copia');
  if (copia.recordar && avisos.activo('respaldo') && (!ultimoAviso || diasDesde(ultimoAviso, dia) >= 7)) {
    const errores = await avisos.enviar('respaldo', copia.dias === null
      ? '💾 Descarga la copia de seguridad del panel (Más → Descargar copia) y guárdala fuera del servidor.'
      : `💾 Hace ${copia.dias} días que no descargas la copia y hubo cambios. Descárgala en Más → Descargar copia.`, `copia-${dia}`);
    if (!errores.length) ponerConfig('aviso_copia', dia);
  }
  if (dia.endsWith('-01') && avisos.activo('quietas')) {
    const q2 = aq.quietas.all({ dia });
    if (q2.length) {
      await avisos.enviar('quietas', lista('🧴 Esencias sin ventas en 60 días:',
        q2.slice(0, 15).map(e => `${e.codigo ? e.codigo + ' · ' : ''}${e.nombre}: ${Math.round(e.cantidad)} g${e.costo_unitario > 0 ? ` (~${fmtPesos(e.cantidad * e.costo_unitario)})` : ''}`)), dia);
    }
  }
}
avisos.iniciar(avisosDelDia);
// La copia diaria avisa solo si falla.
require('./db').alFallarRespaldo(msg => {
  // Se reintenta cada hora; el aviso sale una sola vez por día.
  avisos.enviarUnaVez('respaldo', hoy(), `💾 No se pudo hacer la copia de seguridad de hoy (${msg}). Descarga una copia desde el panel.`);
});

const estadoAvisos = () => ({
  config: avisos.leer(), tipos: avisos.TIPOS, ultimos: avisos.ultimos(),
  dispositivos: avisos.dispositivos(), clavePublica: avisos.clavePublica(),
});
ruta('GET', '/avisos', estadoAvisos);

ruta('PUT', '/avisos', ({ body }) => {
  const activos = (Array.isArray(body.activos) ? body.activos : []).filter(t => avisos.TIPOS.includes(t));
  const hora = Number(body.hora);
  if (!Number.isInteger(hora) || hora < 5 || hora > 20) throw new HttpError(400, 'Hora no válida.');
  avisos.guardar({ activos, hora, ocultar: body.ocultar !== false });
  avisos.programar();
  return estadoAvisos();
});

// Inscribir este celular (solo con sesión iniciada en el panel).
ruta('POST', '/avisos/dispositivos', ({ body }) => {
  const nombre = texto(body.nombre, 'nombre', { max: 40 }) || 'Celular';
  if (avisos.dispositivos().length >= 5) throw new HttpError(409, 'Ya hay 5 celulares. Quita uno primero.');
  if (!avisos.inscribir(nombre, body.suscripcion)) throw new HttpError(400, 'No se pudo activar en este celular.');
  return estadoAvisos();
});

ruta('DELETE', '/avisos/dispositivos/(\\d+)', ({ params }) => {
  if (!avisos.quitarDispositivo(Number(params[0]))) throw new HttpError(404, 'Ese celular ya no está.');
  return estadoAvisos();
});

// Al cerrar sesión, el celular deja de recibir avisos.
ruta('POST', '/avisos/salir', ({ body }) => {
  avisos.quitarEndpoint(body.endpoint);
  return { ok: true };
});

ruta('POST', '/avisos/prueba', async () => {
  const errores = await avisos.enviar('prueba', '✅ Las notificaciones funcionan en este celular.');
  return { ok: !errores.length, errores, ...estadoAvisos() };
});

// Copia de seguridad: descarga la base de datos completa.
ruta('GET', '/respaldo/estado', estadoCopia);
ruta('GET', '/respaldo', ({ res }) => {
  ponerConfig('ultima_descarga', new Date().toISOString());
  const tmp = path.join(os.tmpdir(), `ankara-respaldo-${Date.now()}.db`);
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  const nombre = `ankara-respaldo-${hoy()}.db`;
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${nombre}"`,
    'Cache-Control': 'no-store',
  });
  const stream = fs.createReadStream(tmp);
  stream.pipe(res);
  stream.on('close', () => fs.rm(tmp, { force: true }, () => {}));
  return undefined; // respuesta ya enviada
});

module.exports = { rutas, HttpError, avisosDelDia };
