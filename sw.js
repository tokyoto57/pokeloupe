// PokéLoupe service worker
// - Fichiers de l'appli et historique : réseau d'abord (les mises à jour arrivent tout de suite), cache si hors ligne.
// - Images des cartes et module OCR : cache d'abord.
const VERSION = 'pokeloupe-v2.2.0';
const SHELL = ['./', './index.html', './style.css', './app.js', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png', './icons/favicon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(k => k !== VERSION && k !== 'pokeloupe-img' && k !== 'pokeloupe-lib' && k !== 'pokeloupe-hist').map(k => caches.delete(k))
  )).then(() => self.clients.claim()));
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
  if (url.hostname === 'assets.tcgdex.net') return e.respondWith(cacheFirst('pokeloupe-img', req));
  if (url.hostname === 'cdn.jsdelivr.net' || url.hostname.endsWith('projectnaptha.com')) return e.respondWith(cacheFirst('pokeloupe-lib', req));
  if (url.origin !== location.origin) return; // API TCGdex, Gemini, polices : direct
  if (url.pathname.includes('/history/')) return e.respondWith(networkFirst('pokeloupe-hist', req));
  e.respondWith(networkFirst(VERSION, req));
});
