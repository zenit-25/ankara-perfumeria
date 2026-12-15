// Notificaciones push del navegador (Web Push), sin dependencias.
// - El contenido va cifrado de punta a punta (RFC 8291, aes128gcm): el servicio del
//   teléfono (Google, Apple, Mozilla) lo entrega sin poder leerlo.
// - Cada envío va firmado con la clave VAPID del servidor (RFC 8292): nadie más puede
//   enviar notificaciones a los celulares inscritos.
const crypto = require('node:crypto');

const b64u = buf => Buffer.from(buf).toString('base64url');
const desdeB64u = s => Buffer.from(String(s), 'base64url');
const hmac = (clave, datos) => crypto.createHmac('sha256', clave).update(datos).digest();

/** Crea un par de claves VAPID (P-256). Se guarda una sola vez en la base de datos. */
function crearClavesVapid() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  return {
    publica: b64u(Buffer.concat([Buffer.from([4]), desdeB64u(jwk.x), desdeB64u(jwk.y)])),
    privada: privateKey.export({ format: 'jwk' }),
  };
}

/** Cifra el mensaje para una suscripción (formato aes128gcm de RFC 8188/8291). */
function cifrar(texto, p256dh, auth) {
  const uaPublica = desdeB64u(p256dh);
  const secretoAuth = desdeB64u(auth);
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublica = ecdh.getPublicKey();
  const compartido = ecdh.computeSecret(uaPublica);
  const sal = crypto.randomBytes(16);

  const prkClave = hmac(secretoAuth, compartido);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublica, asPublica]);
  const ikm = hmac(prkClave, Buffer.concat([info, Buffer.from([1])]));
  const prk = hmac(sal, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);

  const cifrador = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const datos = Buffer.concat([Buffer.from(texto, 'utf8'), Buffer.from([2])]); // 2 = último registro
  const cifrado = Buffer.concat([cifrador.update(datos), cifrador.final(), cifrador.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([sal, rs, Buffer.from([asPublica.length]), asPublica, cifrado]);
}

/** Firma VAPID (JWT ES256) para el servicio de push de esa suscripción. */
function firmaVapid(endpoint, claves, contacto) {
  const aud = new URL(endpoint).origin;
  const cab = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const cuerpo = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contacto }));
  const clave = crypto.createPrivateKey({ key: claves.privada, format: 'jwk' });
  const firma = crypto.sign('sha256', Buffer.from(`${cab}.${cuerpo}`), { key: clave, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${cab}.${cuerpo}.${b64u(firma)}, k=${claves.publica}`;
}

/**
 * Envía una notificación. Devuelve { ok, status, vencida } — vencida = el celular ya no
 * acepta notificaciones (se desinstaló, se quitó el permiso…) y hay que borrarla.
 */
async function enviarPush(sub, mensaje, claves, contacto) {
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: firmaVapid(sub.endpoint, claves, contacto),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(3 * 24 * 3600), // si el celular está apagado, se guarda hasta 3 días
      Urgency: 'high',
    },
    body: cifrar(JSON.stringify(mensaje), sub.p256dh, sub.auth),
    signal: AbortSignal.timeout(15000),
  });
  return { ok: res.ok, status: res.status, vencida: res.status === 404 || res.status === 410 };
}

module.exports = { crearClavesVapid, enviarPush, cifrar };
