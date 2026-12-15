// Servidor de Ankara: sirve la web (build de Angular) y el panel privado con su API.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { rutas, HttpError } = require('./api');
const auth = require('./auth');
const { DB_FILE } = require('./db');

const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 3000);
const ROOT = path.resolve(__dirname, '..', process.env.STATIC_DIR || 'dist/perfumeria-landing/browser');
// El panel solo responde en estos dominios (con HTTPS), nunca en la dirección http:puerto.
// Ruta del panel privado. No aparece en la web pública, ni en robots.txt ni en el sitemap.
const PANEL = '/' + (process.env.PANEL_RUTA || 'nk-system2').replace(/^\/+|\/+$/g, '');
const API = PANEL + '/api';
// Rutas viejas del panel: se responden igual que una página que no existe.
const RUTAS_VIEJAS = ['/admin', '/api/admin'];
const HOSTS_ADMIN = (process.env.ADMIN_HOSTS || 'ankaraperfumes.shop,www.ankaraperfumes.shop,localhost,127.0.0.1')
  .split(',').map(h => h.trim().toLowerCase()).filter(Boolean);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.pdf': 'application/pdf',
};

// Dominio oficial. Los demás nombres que lleguen a este servidor se redirigen a él.
const DOMINIO = (process.env.DOMINIO || 'ankaraperfumes.shop').toLowerCase();
const HOSTS_PROPIOS = [DOMINIO, 'localhost', '127.0.0.1',
  ...(process.env.HOSTS_EXTRA || 'sftp-n1.voriamtechnologies.com').split(',').map(h => h.trim().toLowerCase()).filter(Boolean)];

function hostDe(req) {
  return String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
}
function ipDe(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
}
function esLocal(host) {
  return host === 'localhost' || host === '127.0.0.1';
}

function enviarJSON(res, status, datos) {
  const cuerpo = JSON.stringify(datos);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(cuerpo);
}

function leerCuerpo(req) {
  return new Promise((resolve, reject) => {
    let tam = 0;
    const partes = [];
    req.on('data', c => {
      tam += c.length;
      if (tam > 100 * 1024) {
        reject(new HttpError(413, 'Datos demasiado grandes.'));
        req.destroy();
      } else partes.push(c);
    });
    req.on('end', () => {
      if (!partes.length) return resolve({});
      try {
        const datos = JSON.parse(Buffer.concat(partes).toString('utf8'));
        resolve(datos && typeof datos === 'object' ? datos : {});
      } catch {
        reject(new HttpError(400, 'JSON no válido.'));
      }
    });
    req.on('error', reject);
  });
}

async function api(req, res, url) {
  const host = hostDe(req);
  if (!HOSTS_ADMIN.includes(host)) {
    return enviarJSON(res, 404, { error: 'No encontrado.' });
  }
  const segura = !esLocal(host);
  const subruta = url.pathname.slice(API.length) || '/';
  const ruta = rutas.find(r => r.metodo === req.method && r.patron.test(subruta));
  if (!ruta) return enviarJSON(res, 404, { error: 'No encontrado.' });

  // Protección CSRF: las peticiones que cambian algo deben venir del propio panel.
  if (req.method !== 'GET' && req.headers['x-ankara'] !== '1') {
    return enviarJSON(res, 403, { error: 'Petición no permitida.' });
  }
  if (!ruta.publica && !auth.sesionValida(req)) {
    return enviarJSON(res, 401, { error: 'Tu sesión terminó. Vuelve a entrar.' });
  }
  const body = req.method === 'GET' ? {} : await leerCuerpo(req);
  const params = subruta.match(ruta.patron).slice(1);
  const resultado = await ruta.handler({ req, res, url, body, params, ip: ipDe(req), segura });
  if (resultado !== undefined && !res.headersSent) enviarJSON(res, 200, resultado);
}

function enviarArchivo(res, file, extraHeaders = {}) {
  const ext = path.extname(file).toLowerCase();
  // Los archivos con hash de Angular se cachean; HTML y el panel no.
  const cache = ext === '.html' || file.includes(`${path.sep}${PANEL.slice(1)}${path.sep}`) ? 'no-cache' : 'public, max-age=604800';
  res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': cache, ...extraHeaders });
  fs.createReadStream(file).pipe(res);
}

const CABECERAS_ADMIN = {
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

function estatico(req, res, url) {
  let urlPath;
  try {
    urlPath = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400).end('Bad request');
    return;
  }
  // Las rutas viejas se tratan como cualquier página inexistente (sin pistas del panel).
  if (RUTAS_VIEJAS.some(p => urlPath === p || urlPath.startsWith(p + '/'))) {
    if (path.extname(urlPath)) {
      res.writeHead(404).end('Not found');
      return;
    }
    return enviarArchivo(res, path.join(ROOT, 'index.html'));
  }
  // "/nk-system2" → "/nk-system2/" para que el panel y sus notificaciones queden en la misma carpeta.
  if (urlPath === PANEL) {
    res.writeHead(301, { Location: PANEL + '/' + url.search, ...CABECERAS_ADMIN }).end();
    return;
  }
  const esAdmin = urlPath.startsWith(PANEL + '/');
  const extra = esAdmin ? CABECERAS_ADMIN : {};
  const file = path.join(ROOT, urlPath);
  if (!file.startsWith(ROOT)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.stat(file, (err, st) => {
    if (!err && st.isFile()) return enviarArchivo(res, file, extra);
    if (!err && st.isDirectory()) {
      const idx = path.join(file, 'index.html');
      if (fs.existsSync(idx)) return enviarArchivo(res, idx, extra);
    }
    if (path.extname(urlPath)) {
      res.writeHead(404).end('Not found');
      return;
    }
    // Rutas de la web pública → la SPA de Angular.
    enviarArchivo(res, path.join(ROOT, 'index.html'));
  });
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://x');
  } catch {
    res.writeHead(400).end('Bad request');
    return;
  }
  // Si otro dominio apunta a este servidor, se manda a la dirección oficial para que Google
  // no guarde la página con un nombre ajeno. (version.txt queda libre para el despliegue.)
  const host = hostDe(req);
  if (DOMINIO && host && !HOSTS_PROPIOS.includes(host) && url.pathname !== '/version.txt') {
    res.writeHead(301, { Location: `https://${DOMINIO}${url.pathname}${url.search}` }).end();
    return;
  }
  if (url.pathname === API || url.pathname.startsWith(API + '/')) {
    try {
      await api(req, res, url);
    } catch (e) {
      if (e instanceof HttpError) {
        if (!res.headersSent) enviarJSON(res, e.status, { error: e.message, ...e.extra });
      } else {
        console.error('Error en la API:', e);
        if (!res.headersSent) enviarJSON(res, 500, { error: 'Error interno. Intenta de nuevo.' });
      }
    }
    return;
  }
  estatico(req, res, url);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Ankara Perfumería sirviendo ${ROOT} en el puerto ${PORT}`);
  console.log(`Base de datos del panel: ${DB_FILE}`);
  const codigo = auth.codigoInicial();
  if (codigo) {
    console.log('==========================================================');
    console.log(`  PANEL SIN CONFIGURAR. Código para crear tu contraseña: ${codigo}`);
    console.log(`  Entra a https://ankaraperfumes.shop${PANEL}/ y escríbelo.`);
    console.log('==========================================================');
  }
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
