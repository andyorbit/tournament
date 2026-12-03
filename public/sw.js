// Service worker: installability + update handling. Deliberately does NOT cache API responses,
// so standings and results are never shown stale. Static assets fall back to network.
const VERSION = 'v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
// Web Push (requires VAPID configuration; see README). Shows the notification and deep-links on click.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: 'Crucible', body: event.data && event.data.text() }; }
  event.waitUntil(self.registration.showNotification(data.title || 'Crucible', { body: data.body || '', icon: '/icons/icon-192.png', data: { url: data.url || '/notifications' } }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(self.clients.openWindow(url.href));
});
void VERSION;
