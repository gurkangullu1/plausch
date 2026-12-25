// Nur für Benachrichtigungen. Der Push enthält bewusst weder Namen noch Text.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => e.waitUntil(
  self.registration.showNotification('Plausch', { body: 'Neue Nachricht', tag: 'plausch', renotify: true, icon: '/icon-512.png' })));
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((w) => (w[0] ? w[0].focus() : self.clients.openWindow('/'))));
});
