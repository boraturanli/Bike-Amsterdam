// Keeps the whole app on the phone, so the map and routing work without a connection.
// Raise the number when you change the files.
const CACHE = "rustig-2", FILES = ["./", "app.css", "app.js", "map.js", "router.js", "vendor/maplibre-gl.js", "vendor/maplibre-gl.css", "data/base.json", "data/buildings.json", "data/graph.json", "data/search.json", "icon.png", "app.webmanifest"];
self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x)))).then(() => clients.claim())));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then(k => k.put(e.request, c)); } return r; })));
});
