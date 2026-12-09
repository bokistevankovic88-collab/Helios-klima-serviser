
const CACHE = "helios-pages-v12";

const ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./cloud.js",
  "./manifest.json",
  "./sw.js",
  "./IMG_8784.webp"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys =>
        Promise.all(
          keys
            .filter(key => key !== CACHE)
            .map(key => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

// PRIJEM PUSH OBAVEŠTENJA
self.addEventListener("push", event => {
  event.waitUntil((async () => {
    let data = {};

    try {
      data = event.data ? event.data.json() : {};
    } catch {
      data = {
        body: event.data ? event.data.text() : ""
      };
    }

    const title = data.title || "HELIOS — Novi servis";

    const options = {
      body: data.body || "Stigao je novi servis.",
      icon: "./IMG_8784.webp",
      badge: "./IMG_8784.webp",
      tag: "helios-novi-servis",
      renotify: true,
      data: {
        url: data.url || "./index.html"
      }
    };

    await self.registration.showNotification(title, options);
  })());
});

// KLIK NA OBAVEŠTENJE
self.addEventListener("notificationclick", event => {
  event.notification.close();

  const targetUrl = new URL(
    event.notification.data?.url || "./index.html",
    self.registration.scope
  ).href;

  event.waitUntil(
    self.clients.matchAll({
      type: "window",
      includeUncontrolled: true
    }).then(async clients => {
      for (const client of clients) {
        if ("focus" in client) {
          await client.navigate(targetUrl);
          return client.focus();
        }
      }

      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

// KEŠIRANJE STRANICA
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;

  event.respondWith(
    caches.match(event.request).then(cached =>
      cached ||
      fetch(event.request).then(response => {
        if (response.ok) {
          const copy = response.clone();

          caches.open(CACHE).then(cache =>
            cache.put(event.request, copy)
          );
        }

        return response;
      }).catch(() => cached)
    )
  );
});
