// PokéLoupe service worker
// - Fichiers de l'appli et historique : réseau d'abord (les mises à jour arrivent tout de suite), cache si hors ligne.
// - Images des cartes et module OCR : cache d'abord.
const VERSION = 'pokeloupe-v3.15.1';
const SHELL = ['./', './index.html', './style.css', './app.js', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png', './icons/favicon.png', './vision-worker.js', './data/dex.json'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(k => k !== VERSION && !['pokeloupe-img', 'pokeloupe-lib', 'pokeloupe-hist', 'pokeloupe-pack', 'pokeloupe-vision'].includes(k)).map(k => caches.delete(k))
  )).then(() => self.clients.claim()));
});

// Images externes : requête CORS quand le serveur l'accepte (réponse mise en cache), sinon chargement normal
const imgCache = (name, req) => caches.open(name).then(async c => {
  const hit = await c.match(req.url);
  if (hit) return hit;
  try {
    const res = await fetch(req.url, { mode: 'cors', credentials: 'omit' });
    if (res.ok) { c.put(req.url, res.clone()); return res; }
  } catch {}
  return fetch(req);
});
const cacheFirst = (name, req) => caches.open(name).then(async c => {
  const hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) c.put(req, res.clone());
  return res;
});
const networkFirst = (name, req) => caches.open(name).then(async c => {
  try {
    const res = await (req.mode === 'navigate' ? fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }) : fetch(req, { cache: 'no-cache' }));
    if (res.ok) c.put(req, res.clone());
    return res;
  } catch {
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') return (await c.match('./index.html')) || Response.error();
    return Response.error();
  }
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === 'assets.tcgdex.net') return e.respondWith(imgCache('pokeloupe-img', req));
  // Images TCGplayer (secours des cartes sans image dans la base) : pas d'en-têtes CORS, le cache du navigateur s'en charge
  if (url.hostname === 'tcgplayer-cdn.tcgplayer.com' || url.hostname === 'www.pokepedia.fr') return;
  if (url.hostname === 'cdn.jsdelivr.net' || url.hostname.endsWith('projectnaptha.com')) return e.respondWith(cacheFirst('pokeloupe-lib', req));
  if (url.origin !== location.origin) {
    // Images du pack graphique chargées depuis une adresse externe : gardées pour le hors ligne
    if (req.destination === 'image' && url.protocol === 'https:') return e.respondWith(imgCache('pokeloupe-pack', req));
    return; // API TCGdex, Gemini, polices : direct
  }
  // Réseaux et empreintes des cartes : gros fichiers, adresse différente à chaque version → cache d'abord, une seule version gardée
  if (/\/data\/vision\/.*\.(onnx|bin)$/.test(url.pathname)) return e.respondWith(caches.open('pokeloupe-vision').then(async c => {
    const hit = await c.match(req.url); if (hit) return hit;
    const res = await fetch(req.url); if (res.ok) { for (const k of await c.keys()) if (new URL(k.url).pathname === url.pathname) await c.delete(k); await c.put(req.url, res.clone()); } return res;
  }));
  if (url.pathname.includes('/history/')) return e.respondWith(networkFirst('pokeloupe-hist', req));
  e.respondWith(networkFirst(VERSION, req));
});
