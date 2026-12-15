// Recibe las notificaciones del panel. Solo se registra desde el panel, después de
// entrar con la contraseña y tocar "Activar notificaciones en este celular".
self.addEventListener('push', event => {
  let datos = {};
  try {
    datos = event.data ? event.data.json() : {};
  } catch {
    datos = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(self.registration.showNotification(datos.title || 'Recordatorio', {
    body: datos.body || 'Tienes un aviso nuevo.',
    data: { url: datos.url || '/nk-system2/#avisos' },
    tag: 'recordatorio-' + Date.now(),
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/nk-system2/#avisos', self.location.origin).href;
  event.waitUntil((async () => {
    const ventanas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const v of ventanas) {
      if (v.url.includes('/nk-system2/')) {
        await v.focus();
        return v.navigate(url);
      }
    }
    return self.clients.openWindow(url);
  })());
});
