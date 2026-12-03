// API del panel privado: ventas, checklist de preparación, inventario y recetas.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { db, transaccion } = require('./db');
const auth = require('./auth');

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
    `INSERT INTO insumos (tipo, nombre, codigo, unidad, cantidad, minimo) VALUES ('esencia', ?, ?, 'g', ?, ?)`,
  ),
  sumar: db.prepare('UPDATE insumos SET cantidad = cantidad + ? WHERE id = ?'),
  movimiento: db.prepare(
    'INSERT INTO movimientos (insumo_id, delta, motivo, venta_id, nota) VALUES (?, ?, ?, ?, ?)',
  ),
  recetas: db.prepare('SELECT * FROM recetas ORDER BY tamano_ml'),
  receta: db.prepare('SELECT * FROM recetas WHERE tamano_ml = ?'),
  ventas: db.prepare(
    `SELECT v.*, i.nombre AS esencia, i.codigo AS codigo
     FROM ventas v JOIN insumos i ON i.id = v.esencia_id
     WHERE (:estado IS NULL OR v.estado = :estado)
     ORDER BY v.fecha DESC, v.id DESC LIMIT :limite`,
  ),
  venta: db.prepare(
    `SELECT v.*, i.nombre AS esencia, i.codigo AS codigo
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
function obtenerVenta(id) {
  const v = q.venta.get(Number(id));
  if (!v) throw new HttpError(404, 'Venta no encontrada.');
  return v;
}

/** Lo que gasta preparar una venta según la receta de su tamaño. */
function checklist(venta) {
  const receta = q.receta.get(venta.tamano_ml);
  const items = [];
  const agregar = (insumo, necesita, etiqueta) => {
    if (!insumo) return;
    items.push({
      insumo_id: insumo.id,
      tipo: insumo.tipo,
      nombre: etiqueta || insumo.nombre,
      unidad: insumo.unidad,
      necesita,
      disponible: insumo.cantidad,
      alcanza: insumo.cantidad >= necesita,
    });
  };
  const esencia = q.insumo.get(venta.esencia_id);
  agregar(esencia, receta.esencia, `Esencia ${esencia.codigo ? esencia.codigo + ' · ' : ''}${esencia.nombre}`);
  for (const tipo of TIPOS_BASICOS) agregar(q.basico.get(tipo), receta[tipo]);
  agregar(q.frasco.get(venta.tamano_ml), 1);
  const recetaIncompleta = !receta.esencia || !receta.alcohol;
  return { items, recetaIncompleta, faltan: items.filter(i => i.necesita > 0 && !i.alcanza) };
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
  return Number(q.nuevaEsencia.run(nombre, codigo, 0, 0).lastInsertRowid);
}

function resumenVentas() {
  const conteo = { por_preparar: 0, preparada: 0, entregada: 0 };
  for (const r of q.conteo.all()) conteo[r.estado] = r.n;
  return conteo;
}

// ---------- Rutas ----------
const rutas = [];
const ruta = (metodo, patron, handler, { publica = false } = {}) =>
  rutas.push({ metodo, patron: new RegExp(`^${patron}$`), handler, publica });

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
      `INSERT INTO ventas (fecha, esencia_id, tamano_ml, precio, cliente, nota) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(fecha(body.fecha), esenciaId, t, precio,
      texto(body.cliente, 'cliente', { max: 120 }), texto(body.nota, 'nota', { max: 500 })).lastInsertRowid);
  });
  return { venta: obtenerVenta(id) };
});

ruta('GET', '/ventas/(\\d+)', ({ params }) => {
  const venta = obtenerVenta(params[0]);
  return { venta, checklist: checklist(venta) };
});

ruta('PATCH', '/ventas/(\\d+)', ({ params, body }) => {
  const venta = obtenerVenta(params[0]);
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
      `UPDATE ventas SET fecha = :fecha, precio = :precio, cliente = :cliente, nota = :nota,
       esencia_id = :esencia_id, tamano_ml = :tamano_ml WHERE id = :id`,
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
      q.movimiento.run(item.insumo_id, -item.necesita, 'preparacion', venta.id, null);
    }
    db.prepare(`UPDATE ventas SET estado = 'preparada', preparada_en = ? WHERE id = ?`).run(ahora(), venta.id);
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
      q.movimiento.run(insumo_id, -neto, 'deshacer', venta.id, null);
    }
    db.prepare(
      `UPDATE ventas SET estado = 'por_preparar', preparada_en = NULL, entregada_en = NULL WHERE id = ?`,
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
  const id = transaccion(() => {
    const existente = (codigo && q.esenciaPorCodigo.get(codigo)) || q.esenciaPorNombre.get(nombre);
    if (existente && existente.activo) throw new HttpError(409, `Ya existe la esencia ${existente.nombre}.`);
    let nuevoId;
    if (existente) {
      db.prepare('UPDATE insumos SET activo = 1, minimo = ? WHERE id = ?').run(minimo, existente.id);
      nuevoId = existente.id;
    } else {
      nuevoId = Number(q.nuevaEsencia.run(nombre, codigo, 0, minimo).lastInsertRowid);
    }
    if (cantidad > 0) {
      q.sumar.run(cantidad, nuevoId);
      q.movimiento.run(nuevoId, cantidad, 'compra', null, 'Cantidad inicial');
    }
    return nuevoId;
  });
  return { insumo: obtenerInsumo(id) };
});

ruta('PATCH', '/insumos/(\\d+)', ({ params, body }) => {
  const i = obtenerInsumo(params[0]);
  const nombre = i.tipo === 'esencia' && body.nombre !== undefined ? texto(body.nombre, 'nombre', { requerido: true, max: 120 }) : i.nombre;
  const codigo = i.tipo === 'esencia' && body.codigo !== undefined ? texto(body.codigo, 'código', { max: 20 }) : i.codigo;
  const minimo = body.minimo !== undefined ? numero(body.minimo || 0, 'mínimo', { min: 0 }) : i.minimo;
  let unidad = i.unidad;
  if (body.unidad !== undefined && TIPOS_BASICOS.includes(i.tipo)) {
    if (!['g', 'ml'].includes(body.unidad)) throw new HttpError(400, 'Unidad no válida.');
    unidad = body.unidad;
  }
  db.prepare('UPDATE insumos SET nombre = ?, codigo = ?, minimo = ?, unidad = ? WHERE id = ?')
    .run(nombre, codigo, minimo, unidad, i.id);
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
  let delta;
  let motivo;
  if (body.tipo === 'compra') {
    delta = numero(body.cantidad, 'cantidad', { min: 0.001 });
    motivo = 'compra';
  } else if (body.tipo === 'corregir') {
    const real = numero(body.cantidad, 'cantidad', { min: 0 });
    delta = Math.round((real - i.cantidad) * 1000) / 1000;
    motivo = 'ajuste';
    if (delta === 0) return { insumo: i };
  } else {
    throw new HttpError(400, 'Tipo de movimiento no válido.');
  }
  transaccion(() => {
    q.sumar.run(delta, i.id);
    q.movimiento.run(i.id, delta, motivo, null, nota);
  });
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
      `UPDATE recetas SET esencia = ?, alcohol = ?, fijador = ?, potenciador = ?, precio = ? WHERE tamano_ml = ?`,
    );
    for (const r of body.recetas) {
      const t = tamano(r.tamano_ml);
      const val = c => numero(r[c] === '' || r[c] === undefined ? 0 : r[c], c, { min: 0, max: 100000 });
      upd.run(val('esencia'), val('alcohol'), val('fijador'), val('potenciador'),
        numero(r.precio === '' || r.precio === undefined ? 0 : r.precio, 'precio', { min: 0 }), t);
    }
  });
  return { recetas: q.recetas.all() };
});

// Copia de seguridad: descarga la base de datos completa.
ruta('GET', '/respaldo', ({ res }) => {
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

module.exports = { rutas, HttpError };
