// Base de datos del panel privado (SQLite integrado en Node 24, sin dependencias).
// El archivo vive en DATA_DIR (por defecto ./data), que el despliegue nunca toca.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'ankara.db');

const db = new DatabaseSync(DB_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS config (
    clave TEXT PRIMARY KEY,
    valor TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sesiones (
    token TEXT PRIMARY KEY,
    expira INTEGER NOT NULL
  );

  -- Todo lo que se gasta al preparar: esencias (g), alcohol, fijador, potenciador y frascos.
  CREATE TABLE IF NOT EXISTS insumos (
    id INTEGER PRIMARY KEY,
    tipo TEXT NOT NULL CHECK (tipo IN ('esencia','alcohol','fijador','potenciador','frasco')),
    nombre TEXT NOT NULL,
    codigo TEXT,
    unidad TEXT NOT NULL CHECK (unidad IN ('g','ml','und')),
    cantidad REAL NOT NULL DEFAULT 0,
    minimo REAL NOT NULL DEFAULT 0,
    tamano_ml INTEGER,
    activo INTEGER NOT NULL DEFAULT 1,
    creado TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_insumo_basico ON insumos(tipo)
    WHERE tipo IN ('alcohol','fijador','potenciador');
  CREATE UNIQUE INDEX IF NOT EXISTS ux_insumo_frasco ON insumos(tamano_ml) WHERE tipo = 'frasco';

  -- Cuánto lleva cada tamaño y su precio de venta.
  CREATE TABLE IF NOT EXISTS recetas (
    tamano_ml INTEGER PRIMARY KEY,
    esencia REAL NOT NULL DEFAULT 0,
    alcohol REAL NOT NULL DEFAULT 0,
    fijador REAL NOT NULL DEFAULT 0,
    potenciador REAL NOT NULL DEFAULT 0,
    precio REAL NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS ventas (
    id INTEGER PRIMARY KEY,
    fecha TEXT NOT NULL,
    esencia_id INTEGER NOT NULL REFERENCES insumos(id),
    tamano_ml INTEGER NOT NULL,
    precio REAL NOT NULL DEFAULT 0,
    cliente TEXT,
    nota TEXT,
    estado TEXT NOT NULL DEFAULT 'por_preparar'
      CHECK (estado IN ('por_preparar','preparada','entregada')),
    preparada_en TEXT,
    entregada_en TEXT,
    creado TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS ix_ventas_estado ON ventas(estado, fecha);

  -- Historial de cada cambio de inventario (preparaciones, compras, ajustes, deshacer).
  CREATE TABLE IF NOT EXISTS movimientos (
    id INTEGER PRIMARY KEY,
    fecha TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    insumo_id INTEGER NOT NULL REFERENCES insumos(id),
    delta REAL NOT NULL,
    motivo TEXT NOT NULL CHECK (motivo IN ('preparacion','deshacer','compra','ajuste')),
    venta_id INTEGER REFERENCES ventas(id),
    nota TEXT
  );
  CREATE INDEX IF NOT EXISTS ix_mov_venta ON movimientos(venta_id);
  CREATE INDEX IF NOT EXISTS ix_mov_insumo ON movimientos(insumo_id, fecha);

  -- Dinero que entra o sale fuera de las ventas y las compras de insumos:
  -- empaques (bolsas, tela, cinta, etiquetas, tinta…), envíos, ingresos anteriores, etc.
  CREATE TABLE IF NOT EXISTS caja (
    id INTEGER PRIMARY KEY,
    fecha TEXT NOT NULL,
    tipo TEXT NOT NULL CHECK (tipo IN ('gasto','ingreso')),
    categoria TEXT NOT NULL,
    descripcion TEXT,
    monto REAL NOT NULL CHECK (monto > 0),
    proveedor TEXT,
    creado TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS ix_caja_fecha ON caja(fecha);

  -- Empaque de cada loción (bolsa, cinta, hilo, logos, etiqueta, tarjeta, tinta…).
  -- Costo por loción = costo ÷ rinde. No se lleva en inventario, solo suma al costo.
  CREATE TABLE IF NOT EXISTS empaques (
    id INTEGER PRIMARY KEY,
    nombre TEXT NOT NULL,
    costo REAL NOT NULL DEFAULT 0,   -- lo que pagas (el metro, la hoja, el tubo…)
    rinde REAL NOT NULL DEFAULT 0,   -- para cuántas lociones alcanza eso
    tamanos TEXT NOT NULL DEFAULT '30,50,100',
    orden INTEGER NOT NULL DEFAULT 0
  );
`);

// Migraciones: columnas agregadas después (no borran datos existentes).
function agregarColumna(tabla, columna, definicion) {
  const existe = db.prepare(`PRAGMA table_info(${tabla})`).all().some(c => c.name === columna);
  if (!existe) db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${definicion}`);
}
// Costo promedio por unidad (g, ml o und) de lo que hay en inventario.
agregarColumna('insumos', 'costo_unitario', 'REAL NOT NULL DEFAULT 0');
// En compras: cuánto se pagó en total y a quién. En preparaciones: costo de lo gastado.
agregarColumna('movimientos', 'costo', 'REAL');
agregarColumna('movimientos', 'proveedor', 'TEXT');
// Costo de producción de la loción, guardado al prepararla.
agregarColumna('ventas', 'costo', 'REAL');
// Cuándo se recibió el pago (NULL = pendiente de pago). Al crear la columna, las ventas
// ya entregadas se dan por pagadas en su fecha de entrega.
if (!db.prepare('PRAGMA table_info(ventas)').all().some(c => c.name === 'pagada_en')) {
  db.exec('ALTER TABLE ventas ADD COLUMN pagada_en TEXT');
  db.exec(`UPDATE ventas SET pagada_en = COALESCE(entregada_en, preparada_en) WHERE estado = 'entregada'`);
}
// Merma por loción: alcohol para limpiar los implementos (ml) y % que se evapora o se pierde.
agregarColumna('recetas', 'merma_alcohol', 'REAL NOT NULL DEFAULT 0');
agregarColumna('recetas', 'merma_pct', 'REAL NOT NULL DEFAULT 0');
// Marca de la esencia (Lacoste, Dior…), para que nombres como "Y" o "L.12.12 Blanc" se entiendan.
agregarColumna('insumos', 'casa', 'TEXT');
// Para cuándo hay que entregar la loción (opcional).
agregarColumna('ventas', 'entrega', 'TEXT');
// Empaques que se pueden apagar (p. ej. bolsa de tela si se compran bolsas ya hechas).
agregarColumna('empaques', 'activo', 'INTEGER NOT NULL DEFAULT 1');
// Teléfono del cliente (opcional) para escribirle por WhatsApp desde el panel.
agregarColumna('ventas', 'telefono', 'TEXT');
// Recordatorios a clientes ya enviados (recarga o cobro), para no mostrarlos de nuevo.
db.exec(`CREATE TABLE IF NOT EXISTS recordatorios_cliente (
  clave TEXT PRIMARY KEY,
  fecha TEXT NOT NULL
)`);

// Datos iniciales (solo se crean si no existen).
const insertarBasico = db.prepare(
  `INSERT OR IGNORE INTO insumos (tipo, nombre, unidad, tamano_ml) VALUES (?, ?, ?, ?)`,
);
insertarBasico.run('alcohol', 'Alcohol', 'ml', null);
insertarBasico.run('fijador', 'Fijador', 'g', null);
insertarBasico.run('potenciador', 'Potenciador', 'g', null);
for (const ml of [30, 50, 100]) insertarBasico.run('frasco', `Frasco ${ml} ml`, 'und', ml);

const insertarReceta = db.prepare(`INSERT OR IGNORE INTO recetas (tamano_ml, precio) VALUES (?, ?)`);
insertarReceta.run(30, 30000);
insertarReceta.run(50, 45000);
insertarReceta.run(100, 75000);

// Fórmula de ANKARA (esencia, fijador y potenciador en g; alcohol en ml).
// Solo se aplica si las recetas nunca se llenaron, para no pisar lo que ya se guardó.
const recetasVacias = db.prepare(
  'SELECT COUNT(*) AS n FROM recetas WHERE esencia > 0 OR alcohol > 0 OR fijador > 0 OR potenciador > 0',
).get().n === 0;
if (recetasVacias) {
  const llenar = db.prepare('UPDATE recetas SET esencia = ?, fijador = ?, potenciador = ?, alcohol = ? WHERE tamano_ml = ?');
  llenar.run(18, 6, 0.15, 5, 30);
  llenar.run(30, 10, 0.25, 9, 50);
  llenar.run(60, 20, 0.5, 18, 100);
}

// Empaque inicial de ANKARA (solo si la lista nunca se creó). Lo que está en 0 falta por completar.
if (db.prepare('SELECT COUNT(*) AS n FROM empaques').get().n === 0) {
  const e = db.prepare('INSERT INTO empaques (nombre, costo, rinde, tamanos, orden) VALUES (?, ?, ?, ?, ?)');
  [
    ['Bolsa de tela (precio del metro)', 0, 20, '30,50,100'],
    ['Cinta de la bolsa (precio del metro)', 200, 2, '30,50,100'],
    ['Hilo (tubo)', 500, 0, '30,50,100'],
    ['Logo de la bolsa (hoja adhesiva)', 2000, 0, '30,50,100'],
    ['Logo frasco 30 ml (hoja adhesiva)', 2000, 45, '30'],
    ['Logo frasco 50 ml (hoja adhesiva)', 2000, 28, '50'],
    ['Logo frasco 100 ml (hoja adhesiva)', 2000, 24, '100'],
    ['Etiqueta del nombre (hoja adhesiva)', 2000, 30, '30,50,100'],
    ['Tarjeta (hoja de opalina)', 1000, 9, '30,50,100'],
    ['Tinta (costo aproximado por loción)', 0, 1, '30,50,100'],
  ].forEach((x, i) => e.run(...x, i));
}
// Opciones de bolsas y tarjetas compradas ya hechas (apagadas hasta que se usen).
for (const nombre of ['Bolsa ya hecha (precio por bolsa)', 'Tarjeta ya impresa (precio por tarjeta)']) {
  if (!db.prepare('SELECT 1 FROM empaques WHERE nombre = ?').get(nombre)) {
    db.prepare(`INSERT INTO empaques (nombre, costo, rinde, tamanos, orden, activo)
                VALUES (?, 0, 1, '30,50,100', (SELECT COALESCE(MAX(orden), 0) + 1 FROM empaques), 0)`).run(nombre);
  }
}

// Respaldo automático: una copia diaria en DATA_DIR/respaldos (se guardan las últimas 14).
const RESPALDOS = path.join(DATA_DIR, 'respaldos');
// Si la copia falla se avisa (lo conecta api.js con los recordatorios por WhatsApp).
let avisarFallo = null;
let falloPendiente = null;
function alFallarRespaldo(fn) {
  avisarFallo = fn;
  if (falloPendiente) fn(falloPendiente);
  falloPendiente = null;
}
function respaldoDiario() {
  try {
    fs.mkdirSync(RESPALDOS, { recursive: true });
    const dia = new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
    const destino = path.join(RESPALDOS, `ankara-${dia}.db`);
    if (!fs.existsSync(destino)) db.exec(`VACUUM INTO '${destino.replace(/'/g, "''")}'`);
    const viejos = fs.readdirSync(RESPALDOS).filter(f => /^ankara-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -14);
    for (const f of viejos) fs.rmSync(path.join(RESPALDOS, f), { force: true });
  } catch (e) {
    console.error('No se pudo hacer el respaldo diario:', e.message);
    if (avisarFallo) avisarFallo(e.message);
    else falloPendiente = e.message;
  }
}
respaldoDiario();
setInterval(respaldoDiario, 3600 * 1000).unref();

/** Ejecuta fn dentro de una transacción; si falla, no se guarda nada. */
function transaccion(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { db, transaccion, DB_FILE, DATA_DIR, alFallarRespaldo };
