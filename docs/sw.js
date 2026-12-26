// Shows reminders. Nothing is cached, so the app is always the latest version.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data.json(); } catch { /* fall back to the default text */ }
  event.waitUntil(self.registration.showNotification(data.title || "Day by Day", { body: data.body || "Check your list for today.", icon: "icon-192.png", tag: "daybyday", renotify: true }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (open) return open.focus();
    return self.clients.openWindow("./");
  })());
});
