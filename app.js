/* PokéLoupe — classeur, prix et extensions Pokémon TCG.
   Données : API TCGdex (https://tcgdex.dev), prix Cardmarket (EUR) et TCGplayer (USD).
   Stockage : IndexedDB, sur l'appareil. Aucun compte, aucun serveur. */
(() => {
'use strict';

// ---------- Utilitaires ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
const eur = v => v == null ? '–' : v.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd = v => v == null ? '–' : v.toLocaleString('fr-FR', { style: 'currency', currency: 'USD' });
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const safeImg = u => typeof u === 'string' && u.startsWith('https://') ? u : '';
const pct = (a, b) => a != null && b ? (a - b) / b * 100 : null;
const chgHtml = p => p == null || !Number.isFinite(p) ? '' : `<span class="chg ${p >= 0 ? 'up' : 'down'}">${p >= 0 ? '▲' : '▼'} ${Math.abs(p).toFixed(1).replace('.', ',')} %</span>`;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => t.hidden = true, 2600); }

// ---------- Stockage (IndexedDB clé/valeur) ----------
const idb = (() => {
  let dbp;
  const open = () => dbp ||= new Promise((ok, ko) => {
    const r = indexedDB.open('pokeloupe', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
  });
  const tx = async (mode, fn) => { const db = await open(); return new Promise((ok, ko) => { const t = db.transaction('kv', mode); const req = fn(t.objectStore('kv')); t.oncomplete = () => ok(req?.result); t.onerror = () => ko(t.error); }); };
  return { get: k => tx('readonly', s => s.get(k)), set: (k, v) => tx('readwrite', s => s.put(v, k)), del: k => tx('readwrite', s => s.delete(k)), keys: () => tx('readonly', s => s.getAllKeys()) };
})();

// ---------- État ----------
const APP_VERSION = '3.1.0';
const S = { lang: 'fr', coll: {}, totals: [], lastRefresh: 0, sets: null, installEvt: null, gkey: '', gmodel: null };
const saveColl = () => idb.set('coll', S.coll);
const saveTotals = () => idb.set('totals', S.totals);

// ---------- API TCGdex avec cache ----------
const API = () => `https://api.tcgdex.net/v2/${S.lang}`;
const mem = new Map();
async function api(path, ttlH = 12, force = false) {
  const key = `c:${S.lang}:${path}`;
  if (!force && mem.has(key)) return mem.get(key);
  let cached = null;
  try { cached = await idb.get(key); } catch {}
  if (!force && cached && Date.now() - cached.t < ttlH * 36e5) { mem.set(key, cached.d); return cached.d; }
  try {
    const r = await fetch(API() + path);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    mem.set(key, d); idb.set(key, { t: Date.now(), d }).catch(() => {});
    return d;
  } catch (e) {
    if (cached) { mem.set(key, cached.d); return cached.d; }
    throw e;
  }
}
// Les extensions de Pokémon TCG Pocket (jeu mobile : A1, B2, P-A…) n'ont pas de cartes physiques : on les masque
const isPocket = id => /^(A|B)\d+[a-z]?$|^P-[A-Z]$/i.test(id);
const getSets = async () => S.sets ||= ((await api('/sets', 72)) || []).filter(s => !isPocket(s.id)).slice().reverse();
const getSet = id => api('/sets/' + encodeURIComponent(id), 48);
const getCard = (id, force) => api('/cards/' + encodeURIComponent(id), 12, force);
const imgOf = (c, q = 'low') => c?.image ? safeImg(c.image + '/' + q + '.webp') : '';

// ---------- Prix ----------
function variantsOf(card) {
  const v = card?.variants || {};
  const out = [];
  if (v.normal) out.push(['normal', 'Normale']);
  if (v.holo) out.push(['holo', 'Holo']);
  if (v.reverse) out.push(['reverse', 'Reverse']);
  if (v.firstEdition) out.push(['firstEdition', '1re édition']);
  return out.length ? out : [['normal', 'Normale']];
}
function priceOf(card, variant = 'normal') {
  const cm = card?.pricing?.cardmarket;
  const tp = card?.pricing?.tcgplayer;
  const sfx = variant === 'reverse' ? '-holo' : '';
  const pick = k => cm ? (num(cm[k + sfx]) ?? num(cm[k])) : null;
  const p = cm ? { trend: pick('trend'), avg: pick('avg'), low: pick('low'), avg1: pick('avg1'), avg7: pick('avg7'), avg30: pick('avg30'), updated: cm.updated } : {};
  const tk = { normal: ['normal', 'holofoil', 'unlimited'], holo: ['holofoil', 'normal'], reverse: ['reverseHolofoil', 'reverse-holofoil'], firstEdition: ['1stEditionHolofoil', '1stEditionNormal', '1stEdition'] }[variant] || ['normal'];
  const tv = tp && tk.map(k => tp[k]).find(Boolean);
  p.usd = num(tv?.marketPrice) ?? num(tv?.midPrice);
  // La « tendance » Cardmarket est parfois aberrante (ex. 0,02 € pour une carte vendue 0,55 €) : on privilégie les moyennes de ventes réelles
  p.value = p.avg7 ?? p.avg30 ?? p.avg1 ?? p.trend ?? p.avg ?? null;
  return p;
}

// ---------- Collection ----------
const ownedKey = (id, variant) => id + '|' + variant;
const ownedIds = () => { const m = new Map(); for (const e of Object.values(S.coll)) m.set(e.id, (m.get(e.id) || 0) + e.qty); return m; };
function collValue() { let v = 0, buy = 0, n = 0; for (const e of Object.values(S.coll)) { v += (e.value || 0) * e.qty; buy += (e.buy || 0) * e.qty; n += e.qty; } return { v, buy, n }; }
function pushHist(arr, val) {
  if (val == null) return arr;
  const d = today();
  if (arr.length && arr[arr.length - 1][0] === d) arr[arr.length - 1][1] = val; else arr.push([d, val]);
  return arr.slice(-400);
}
function upsert(card, variant, patch) {
  const k = ownedKey(card.id, variant);
  const p = priceOf(card, variant);
  const e = S.coll[k] || { key: k, id: card.id, variant, qty: 0, buy: null, added: Date.now(), hist: [] };
  Object.assign(e, { name: card.name, setId: card.set?.id, setName: card.set?.name, localId: card.localId, official: card.set?.cardCount?.official, image: card.image || '', rarity: card.rarity || '', value: p.value, upd: Date.now() }, patch);
  e.hist = pushHist(e.hist || [], p.value);
  if (e.qty <= 0) delete S.coll[k]; else S.coll[k] = e;
  saveColl(); recordTotal();
}
function recordTotal() { S.totals = pushHist(S.totals, Math.round(collValue().v * 100) / 100); saveTotals(); }

let refreshing = false;
async function refreshPrices(force = false, onProg) {
  if (refreshing || !navigator.onLine) return;
  const ids = [...new Set(Object.values(S.coll).map(e => e.id))];
  if (!ids.length) return;
  refreshing = true;
  let done = 0;
  const queue = ids.slice();
  const worker = async () => {
    while (queue.length) {
      const id = queue.shift();
      try {
        const card = await getCard(id, force);
        if (card) for (const e of Object.values(S.coll).filter(e => e.id === id)) {
          const p = priceOf(card, e.variant);
          e.value = p.value; e.upd = Date.now(); e.hist = pushHist(e.hist || [], p.value);
          e.rarity = card.rarity || e.rarity; e.image = card.image || e.image;
        }
      } catch {}
      onProg?.(++done, ids.length);
      await sleep(60);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  S.lastRefresh = Date.now(); idb.set('lastRefresh', S.lastRefresh);
  await saveColl(); recordTotal();
  refreshing = false;
}

// ---------- Graphique ----------
function lineChart(fig, series, { money = true } = {}) {
  const svg = fig.querySelector('svg');
  const draw = () => {
    const W = svg.clientWidth, H = svg.clientHeight;
    const pts = series.filter(p => p[1] != null);
    if (W < 10) return;
    if (pts.length < 2) { svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="currentColor" opacity=".6" font-size="14">Pas encore assez de points sur cette période</text>`; return; }
    // Relevés quotidiens placés à l'heure du robot (~6h20) ; le dernier point d'aujourd'hui = maintenant
    const td = today();
    const xs = pts.map((p, i) => p[0].length === 10 ? (i === pts.length - 1 && p[0] === td ? Date.now() : new Date(p[0] + 'T06:20:00').getTime()) : new Date(p[0]).getTime()), ys = pts.map(p => p[1]);
    const up = ys[ys.length - 1] >= ys[0], col = up ? '#1d9a55' : '#d62839';
    let x0 = Math.min(...xs), x1 = Math.max(...xs); if (x1 === x0) x1 = x0 + 864e5;
    let y0 = Math.min(...ys), y1 = Math.max(...ys); const pad = (y1 - y0) * .15 || y1 * .1 || 1; y0 = Math.max(0, y0 - pad); y1 += pad;
    const L = 54, R = 10, T = 10, B = 26;
    const X = t => L + (t - x0) / (x1 - x0) * (W - L - R), Y = v => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
    const d = pts.map((p, i) => (i ? 'L' : 'M') + X(xs[i]).toFixed(1) + ',' + Y(p[1]).toFixed(1)).join('');
    const area = d + `L${X(xs[xs.length - 1]).toFixed(1)},${H - B}L${X(xs[0]).toFixed(1)},${H - B}Z`;
    const fmt = v => money ? (v >= 100 ? Math.round(v) + ' €' : v.toFixed(2).replace('.', ',') + ' €') : String(v);
    const ticks = [y0, (y0 + y1) / 2, y1].map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="currentColor" opacity=".12"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="11" fill="currentColor" opacity=".65">${fmt(v)}</text>`).join('');
    const span = x1 - x0;
    const dl = t => span <= 3 * 864e5 ? new Date(t).toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : new Date(t).toLocaleDateString('fr-FR', span > 300 * 864e5 ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' });
    const nx = span <= 3 * 864e5 ? (W > 360 ? 2 : 1) : W > 520 ? 4 : W > 360 ? 2 : 0;
    let xl = '';
    for (let i = 0; i <= nx && nx; i++) { const t = x0 + span * i / nx; xl += `<text x="${X(t)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === nx ? 'end' : 'middle'}" font-size="11" fill="currentColor" opacity=".65">${dl(t)}</text>`; }
    const gid = 'g' + Math.random().toString(36).slice(2, 8);
    const last = pts[pts.length - 1];
    svg.innerHTML = `<defs><linearGradient id="${gid}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".28"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>${ticks}<path d="${area}" fill="url(#${gid})"/><path d="${d}" fill="none" stroke="${col}" stroke-width="2.5" stroke-linejoin="round"/>${pts.length < 16 ? pts.map((p, i) => `<circle cx="${X(xs[i])}" cy="${Y(p[1])}" r="3.5" fill="${col}"/>`).join('') : ''}<circle cx="${X(xs[xs.length - 1])}" cy="${Y(last[1])}" r="5" fill="${col}" stroke="#fff" stroke-width="2"/><text x="${Math.min(X(xs[xs.length - 1]), W - R)}" y="${Math.max(12, Y(last[1]) - 12)}" text-anchor="end" font-size="12" font-weight="700" fill="${col}" style="paint-order:stroke;stroke:var(--card);stroke-width:5px;stroke-linejoin:round">${up ? '▲' : '▼'} ${fmt(last[1])}</text>${xl}`;
  };
  fig._ro?.disconnect();
  fig._ro = new ResizeObserver(draw); fig._ro.observe(svg); draw();
}

// Regroupe des points [date, valeur] par jour, semaine (lundi) ou mois (moyenne)
function aggregate(pts, step) {
  if (step === 'J') return pts;
  const key = d => {
    if (step === 'M') return d.slice(0, 7) + '-15';
    const t = new Date(d + 'T12:00:00Z'); const wd = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - wd); return t.toISOString().slice(0, 10);
  };
  const m = new Map();
  for (const [d, v] of pts) { const k = key(d); const a = m.get(k) || [0, 0]; a[0] += v; a[1]++; m.set(k, a); }
  return [...m.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1).map(([k, [s, n]]) => [k, Math.round(s / n * 100) / 100]);
}

const RANGES = [['1J', 1], ['1S', 7], ['1M', 31], ['3M', 92], ['6M', 183], ['1A', 366], ['2A', 731], ['Tout', 5000]];
const RANGE_LBL = { '1J': '1 jour', '1S': '1 semaine', '1M': '1 mois', '3M': '3 mois', '6M': '6 mois', '1A': '1 an', '2A': '2 ans', 'Tout': 'Tout l\'historique' };
const STEPS = [['auto', 'Auto'], ['J', 'Jour'], ['S', 'Semaine'], ['M', 'Mois']];
// Graphique avec choix de période et de pas. loader(days) -> Promise<[[date, valeur], ...]>
function priceWidget(host, loader, { range = '3M', note = '' } = {}) {
  host.innerHTML = `
    <div class="seg seg-s" role="group" aria-label="Période">${RANGES.map(([k]) => `<button type="button" data-r="${k}" aria-pressed="${k === range}" title="${RANGE_LBL[k]}">${k}</button>`).join('')}</div>
    <div class="seg seg-s" role="group" aria-label="Pas" style="margin-top:6px">${STEPS.map(([k, l]) => `<button type="button" data-s="${k}" aria-pressed="${k === 'auto'}">${l}</button>`).join('')}</div>
    <div class="fig"><svg role="img" aria-label="Courbe de prix"></svg></div>
    <div class="stats"></div>
    <p class="small" style="margin:6px 0 0">${note}</p>`;
  let step = 'auto', token = 0;
  const fig = host.querySelector('.fig'), stats = host.querySelector('.stats');
  const draw = async () => {
    const my = ++token;
    const days = RANGES.find(r => r[0] === range)[1];
    stats.innerHTML = '<span class="small"><span class="spin"></span> Chargement de l\'historique…</span>';
    let pts = [];
    try { pts = await loader(days); } catch {}
    if (my !== token) return;
    const cut = daysAgo(days);
    pts = pts.filter(p => p[0] >= cut && p[1] != null);
    const st = step !== 'auto' ? step : days <= 92 ? 'J' : days <= 366 ? 'S' : 'M';
    const agg = aggregate(pts, st);
    lineChart(fig, agg);
    if (pts.length < 2 && days !== 1) { stats.innerHTML = ''; return; }
    const vals = pts.map(p => p[1]), hi = Math.max(...vals), lo = Math.min(...vals);
    if (pts.length < 2 && days === 1) { stats.innerHTML = '<span class="small">Il faut 2 relevés (hier et aujourd\'hui) pour la variation du jour.</span>'; return; }
    stats.innerHTML = `<span>Sur ${RANGE_LBL[range]} ${chgHtml(pct(pts[pts.length - 1][1], pts[0][1]))} <span class="small">(${eur(pts[0][1])} → ${eur(pts[pts.length - 1][1])})</span></span><span>Plus haut <b>${eur(hi)}</b></span><span>Plus bas <b>${eur(lo)}</b></span><span class="small">${pts.length} relevé${pts.length > 1 ? 's' : ''} · pas : ${({ J: 'jour', S: 'semaine', M: 'mois' })[st]}</span>`;
  };
  host.querySelectorAll('[data-r]').forEach(b => b.addEventListener('click', () => { range = b.dataset.r; host.querySelectorAll('[data-r]').forEach(x => x.setAttribute('aria-pressed', x === b)); draw(); }));
  host.querySelectorAll('[data-s]').forEach(b => b.addEventListener('click', () => { step = b.dataset.s; host.querySelectorAll('[data-s]').forEach(x => x.setAttribute('aria-pressed', x === b)); draw(); }));
  draw();
}

// ---------- Historique des prix (relevés quotidiens du robot, dans history/) ----------
const histFiles = new Map();
function monthsBack(days) {
  const out = []; const d = new Date(); d.setUTCDate(1);
  const n = Math.min(Math.ceil(days / 28) + 1, 60);
  for (let i = 0; i < n; i++) { out.push(d.toISOString().slice(0, 7)); d.setUTCMonth(d.getUTCMonth() - 1); }
  return out;
}
let histIndex = null;
const getHistIndex = () => histIndex ||= fetch('history/index.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).catch(() => null);
async function histMonth(setId, m) {
  const k = setId + '/' + m;
  if (!histFiles.has(k)) histFiles.set(k, fetch(`history/${encodeURIComponent(setId)}/${m}.json`).then(r => r.ok ? r.json() : null).catch(() => null));
  return histFiles.get(k);
}
const setIdOf = card => card.set?.id || card.id.slice(0, card.id.lastIndexOf('-'));
async function cardHistory(card, variant, days) {
  const setId = setIdOf(card);
  const idx = await getHistIndex();
  const pts = new Map();
  if (idx?.sets?.includes(setId)) {
    const months = monthsBack(days).filter(m => !idx.start || m >= idx.start.slice(0, 7));
    const files = await Promise.all(months.map(m => histMonth(setId, m)));
    const key = variant === 'reverse' ? 'r' : 'n';
    for (const f of files) {
      const c = f?.cards?.[card.id]; if (!c) continue;
      f.days.forEach((d, i) => { const v = c[key]?.[i] ?? (key === 'r' ? null : c.n?.[i]); if (v != null) pts.set(d, v); });
    }
  }
  // Ton suivi local (jours où l'appli a été ouverte)
  const e = S.coll[ownedKey(card.id, variant)];
  for (const [d, v] of e?.hist || []) if (v != null && !pts.has(d)) pts.set(d, v);
  // Repères Cardmarket si l'historique est encore court
  const p = priceOf(card, variant);
  if (pts.size < 5) for (const [d, v] of [[daysAgo(30), p.avg30], [daysAgo(7), p.avg7], [daysAgo(1), p.avg1]]) if (v != null && !pts.has(d)) pts.set(d, v);
  if (p.value != null) pts.set(today(), p.value);
  return [...pts.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1);
}

// ---------- IA de reconnaissance (Google Gemini, clé gratuite de l'utilisateur) ----------
const GBASE = 'https://generativelanguage.googleapis.com/v1beta';
function gErr(status, body) {
  const b = String(body || '');
  if (status === 400 && /API_KEY_INVALID|API key not valid/i.test(b)) return { code: 'badkey' };
  if (status === 401 || status === 403) return { code: 'badkey' };
  if (status === 429) return { code: 'quota' };
  return { code: 'http', status };
}
async function geminiModel(force = false) {
  if (S.gmodel && !force) return S.gmodel;
  const r = await fetch(`${GBASE}/models?pageSize=200&key=${encodeURIComponent(S.gkey)}`);
  if (!r.ok) throw gErr(r.status, await r.text().catch(() => ''));
  const { models = [] } = await r.json();
  const names = models.filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace(/^models\//, ''));
  const flash = names.filter(n => /flash/.test(n) && !/(image|tts|audio|live|embed|lite|robotics|computer|native)/.test(n));
  const ver = n => { const m = n.match(/gemini-(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; };
  const unstable = n => /preview|exp/.test(n) ? 1 : 0;
  flash.sort((a, b) => unstable(a) - unstable(b) || ver(b) - ver(a) || a.length - b.length);
  const pick = names.includes('gemini-flash-latest') ? 'gemini-flash-latest' : flash[0] || names.find(n => /flash/.test(n));
  if (!pick) throw { code: 'nomodel' };
  S.gmodel = pick; idb.set('gmodel', pick);
  return pick;
}
const blobB64 = b => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.readAsDataURL(b); });
function parseJson(t) {
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf('{'), z = t.lastIndexOf('}');
  if (a >= 0 && z > a) { try { return JSON.parse(t.slice(a, z + 1)); } catch {} }
  throw { code: 'json' };
}
async function gemini(prompt, blobs, retry = true) {
  if (!S.gkey) throw { code: 'nokey' };
  const model = await geminiModel();
  const parts = [{ text: prompt }];
  for (const b of blobs) parts.push({ inline_data: { mime_type: 'image/jpeg', data: await blobB64(b) } });
  let r;
  try {
    r = await fetch(`${GBASE}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(S.gkey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json', temperature: 0.1 } })
    });
  } catch { throw { code: 'net' }; }
  if ((r.status === 404 || r.status === 400) && retry) {
    const body = await r.text().catch(() => '');
    if (r.status === 404 || /model/i.test(body) && !/API key/i.test(body)) { S.gmodel = null; await geminiModel(true); return gemini(prompt, blobs, false); }
    throw gErr(r.status, body);
  }
  if (!r.ok) throw gErr(r.status, await r.text().catch(() => ''));
  const d = await r.json();
  const txt = (d.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  if (!txt) throw { code: 'empty' };
  return parseJson(txt);
}
const aiMsg = e => ({
  nokey: 'Ajoute ta clé Gemini gratuite dans Réglages pour la reconnaissance par image.',
  badkey: 'Clé Gemini refusée. Vérifie-la dans Réglages.',
  quota: 'Quota Gemini gratuit atteint pour le moment. Réessaie dans une minute.',
  net: 'Pas de connexion à l\'IA.',
  json: 'Réponse de l\'IA illisible, réessaie.',
  empty: 'L\'IA n\'a rien répondu (photo refusée ?). Réessaie avec une autre photo.',
  nomodel: 'Aucun modèle Gemini compatible sur ta clé.'
})[e?.code] || 'Erreur de l\'IA, réessaie.';

async function shrink(file, max, q = 0.9) {
  const u = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = u; });
    const r = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * r); c.height = Math.round(img.naturalHeight * r);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise(ok => c.toBlob(ok, 'image/jpeg', q));
  } finally { URL.revokeObjectURL(u); }
}

const ID_PROMPT = `Tu identifies une carte du JCC Pokémon (Pokémon TCG) sur une photo prise au téléphone.
Lis : le nom imprimé ; le numéro de collection en bas (ex. « 025/132 », ou formats spéciaux TG05/TG30, GG12/GG70, SV045/SV094, SWSH050) ; le code ou symbole d'extension imprimé à côté (ex. MEG, ME06, SVI, PAF) ; la langue ; la rareté ; si c'est une reverse (motif brillant sur toute la carte hors illustration).
Reconnais aussi l'illustration : si le numéro est caché ou illisible, déduis l'extension à partir de l'illustration et du nom si tu en es sûr.
Réponds UNIQUEMENT avec ce JSON :
{"is_card": true, "name": "nom imprimé", "name_fr": "nom français", "name_en": "nom anglais", "number": "025", "total": "132", "set_code": "code imprimé ou null", "set_name": "nom de l'extension ou null", "language": "fr|en|ja|de|es|it|...", "rarity": "...", "reverse": false, "confidence": 0.9}
Champ illisible = null. N'invente rien.`;

// ---------- Rendu de cartes ----------
function tileHtml(c, { owned = 0, miss = false } = {}) {
  const im = imgOf(c);
  return `<button class="tile${miss ? ' miss' : ''}" data-card="${esc(c.id)}"><div class="im">${im ? `<img loading="lazy" src="${esc(im)}" alt="">` : ''}</div>${owned ? `<span class="badge">×${owned}</span>` : ''}<span class="t">${esc(c.name)}</span><span class="n">${esc(c.localId ?? '')}</span></button>`;
}

// ---------- Vues ----------
const view = $('#view');
const routes = { scan: viewScan, classeur: viewColl, extensions: viewSets, reglages: viewSettings };
// Quelques vraies cartes de la dernière extension, pour l'ambiance
let featuredP = null;
function featured() {
  return featuredP ||= (async () => {
    const sets = await getSets();
    for (const s of sets.slice(0, 4)) {
      const d = await getSet(s.id).catch(() => null);
      const withImg = (d?.cards || []).filter(c => c.image);
      if (withImg.length >= 3) return withImg.slice(-3).map(c => imgOf(c, 'high')).filter(Boolean);
    }
    return [];
  })().catch(() => []);
}
const fanHtml = urls => urls.length ? `<div class="fan" aria-hidden="true">${urls.slice(0, 3).map(u => `<img src="${esc(u)}" alt="" decoding="async">`).join('')}</div>` : '';
function route() {
  const h = decodeURIComponent(location.hash.slice(1)) || 'classeur';
  const tab = h.startsWith('set-') ? 'extensions' : h;
  document.querySelectorAll('.tabs a').forEach(a => { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  window.scrollTo(0, 0);
  if (h.startsWith('set-')) return viewSet(h.slice(4));
  (routes[h] || viewColl)();
}

// --- Scanner / recherche ---
function viewScan() {
  $('#title').textContent = 'Scanner';
  view.innerHTML = `
  <label class="bigscan" id="drop">
    <input type="file" accept="image/*" capture="environment" id="shot" aria-label="Photographier une carte">
    <div id="shotPrev"><span id="scanFan"></span><span class="camball">${ic('camera')}</span><strong>Photographier une carte</strong><div class="muted">${S.gkey ? 'Reconnaissance par l\'image et le numéro' : 'Lecture du numéro (ajoute ta clé Gemini dans Réglages pour la reconnaissance par image)'}</div></div>
  </label>
  <div class="status" id="ocrSt" role="status"></div>
  <div class="panel" style="margin-top:12px">
    <form class="row" id="numForm">
      <input class="grow" type="text" id="numIn" placeholder="Numéro, ex. 025/132" autocomplete="off" aria-label="Numéro de la carte">
      <button class="main" type="submit">${ic('search')} Trouver</button>
    </form>
    <form class="row" id="nameForm" style="margin-top:10px">
      <input class="grow" type="search" id="nameIn" placeholder="Ou cherche par nom : Dracaufeu…" autocomplete="off" aria-label="Nom de la carte">
      <button type="submit">Chercher</button>
    </form>
  </div>
  <h2 id="resTitle" class="h" hidden>Résultats</h2>
  <div class="grid" id="res"></div>
  <h2 class="h">${ic('grade')} Pré-grading (IA)</h2>
  <div class="panel">
    <div class="pg">
      <label class="pgslot" id="pgF"><input type="file" accept="image/*" capture="environment" aria-label="Photo du recto"><span>Recto</span></label>
      <label class="pgslot" id="pgB"><input type="file" accept="image/*" capture="environment" aria-label="Photo du verso"><span>Verso</span></label>
    </div>
    <p class="small">Carte hors sleeve, à plat sur fond sombre, lumière douce sans reflet, téléphone bien parallèle.</p>
    <button class="main" id="pgGo" style="width:100%" disabled>Pré-grader</button>
    <div class="status" id="pgSt" role="status"></div>
  </div>`;
  featured().then(u => { const f = $('#scanFan'); if (f && u.length) f.outerHTML = fanHtml(u); });
  $('#shot').addEventListener('change', e => { const f = e.target.files[0]; if (f) scanFile(f); e.target.value = ''; });
  const drop = $('#drop');
  drop.addEventListener('dragover', e => e.preventDefault());
  drop.addEventListener('drop', e => { e.preventDefault(); const f = [...e.dataTransfer.files].find(f => f.type.startsWith('image/')); if (f) scanFile(f); });
  $('#numForm').addEventListener('submit', e => { e.preventDefault(); findByNumber($('#numIn').value); });
  $('#nameForm').addEventListener('submit', e => { e.preventDefault(); findByName($('#nameIn').value); });
  const pg = { F: null, B: null };
  for (const k of ['F', 'B']) {
    const slot = $('#pg' + k), inp = slot.querySelector('input');
    inp.addEventListener('change', () => {
      const f = inp.files[0]; if (!f) return; pg[k] = f;
      slot.querySelector('img')?.remove();
      const im = document.createElement('img'); im.src = URL.createObjectURL(f); im.alt = ''; slot.append(im); slot.classList.add('has');
      $('#pgGo').disabled = !(pg.F && pg.B);
    });
  }
  $('#pgGo').addEventListener('click', () => preGrade(pg.F, pg.B));
}
const ocrStatus = (t, err) => { const s = $('#ocrSt'); if (s) { s.innerHTML = t; s.className = 'status' + (err ? ' err' : ''); } };

let tessP = null, ocrWorker = null;
function loadTesseract() {
  return tessP ||= new Promise((ok, ko) => {
    if (window.Tesseract) return ok(window.Tesseract);
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
    s.onload = () => ok(window.Tesseract); s.onerror = () => { tessP = null; ko(new Error('ocr')); };
    document.head.append(s);
  });
}
async function ocrNumber(url) {
  const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
  const T = await loadTesseract();
  if (!ocrWorker) { ocrWorker = await T.createWorker('eng'); await ocrWorker.setParameters({ tessedit_char_whitelist: '0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZ', preserve_interword_spaces: '1' }); }
  const texts = [];
  for (const [top, h] of [[0.86, 0.14], [0.80, 0.20]]) {
    const c = document.createElement('canvas');
    const sw = img.naturalWidth, sh = img.naturalHeight * h, scale = Math.min(3, 2400 / sw);
    c.width = sw * scale; c.height = sh * scale;
    const g = c.getContext('2d'); g.filter = 'grayscale(1) contrast(1.8)';
    g.drawImage(img, 0, img.naturalHeight * top, sw, sh, 0, 0, c.width, c.height);
    const { data } = await ocrWorker.recognize(c);
    texts.push(data.text);
    if (/\d{1,3}\s*\/\s*\d{2,3}/.test(data.text)) break;
  }
  const m = texts.join(' ').match(/(\d{1,3})\s*\/\s*(\d{2,3})/);
  return m ? { number: m[1], total: m[2] } : null;
}

async function scanFile(file) {
  const url = URL.createObjectURL(file);
  $('#shotPrev').innerHTML = `<img src="${url}" alt="Carte photographiée">`;
  const res = $('#res'); $('#resTitle').hidden = true; res.innerHTML = '';
  try {
    if (S.gkey && navigator.onLine) {
      ocrStatus('<span class="spin"></span> Reconnaissance de la carte…');
      try {
        const ai = await gemini(ID_PROMPT, [await shrink(file, 1600, 0.9)]);
        if (ai && ai.is_card === false) { ocrStatus('Je ne vois pas de carte Pokémon sur la photo. Recadre et réessaie.', true); return; }
        const label = [ai.name, ai.number ? ai.number + (ai.total ? '/' + ai.total : '') : '', ai.set_name || ai.set_code].filter(Boolean).join(' · ');
        ocrStatus(`Reconnue : <b>${esc(label || '?')}</b>`);
        if (ai.number) $('#numIn').value = ai.number + (ai.total ? '/' + ai.total : '');
        const list = await matchCard(ai);
        return showMatches(list, ai);
      } catch (e) {
        if (e?.code === 'badkey' || e?.code === 'quota') ocrStatus(esc(aiMsg(e)) + ' Je passe à la lecture du numéro…', true);
        else ocrStatus('IA indisponible, je passe à la lecture du numéro…', true);
      }
    }
    ocrStatus((S.gkey ? '' : '') + '<span class="spin"></span> Lecture du numéro… (le 1er scan télécharge le module de lecture)');
    const r = await ocrNumber(url);
    if (!r) { ocrStatus('Numéro illisible. Tape-le à la main (ex. 025/132) ou cherche par nom.', true); $('#numIn').focus(); return; }
    const val = `${r.number.padStart(3, '0')}/${r.total}`;
    $('#numIn').value = val;
    ocrStatus(`Numéro lu : <b>${esc(val)}</b>. Vérifie-le puis choisis ta carte.`);
    findByNumber(val);
  } catch {
    ocrStatus('Lecture automatique impossible (connexion ?). Tape le numéro à la main.', true);
  } finally { setTimeout(() => URL.revokeObjectURL(url), 60000); }
}

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();
async function findCandidates(n, total) {
  const sets = await getSets();
  let cand = total ? sets.filter(s => s.cardCount?.official === total) : [];
  if (total && !cand.length) cand = sets.filter(s => s.cardCount?.total === total);
  const found = [];
  const details = await Promise.all(cand.slice(0, 12).map(s => getSet(s.id).catch(() => null)));
  for (const set of details) for (const c of set?.cards || []) if (/^\d+$/.test(c.localId) && parseInt(c.localId, 10) === n) found.push({ ...c, set: { id: set.id, name: set.name, cardCount: set.cardCount } });
  return found;
}
async function matchCard(ai) {
  const n = parseInt(String(ai.number || '').replace(/\D/g, ''), 10);
  const total = parseInt(String(ai.total || '').replace(/\D/g, ''), 10);
  const names = [...new Set([ai.name, ai.name_fr, ai.name_en].filter(Boolean))];
  const sets = await getSets();
  const setName = id => sets.find(s => s.id === id)?.name || '';
  let cands = [];
  if (Number.isFinite(n) && /^\d+$/.test(String(ai.number || '').trim())) cands = await findCandidates(n, Number.isFinite(total) ? total : null);
  // Par le nom si le numéro ne suffit pas (numéro spécial TG/GG, illisible, extension absente)
  if (cands.length !== 1 && names.length) {
    for (const nm of names) {
      const list = await api('/cards?name=' + encodeURIComponent(nm) + '&pagination:itemsPerPage=150', 24).catch(() => []) || [];
      for (const c of list) if (c.image) { const sid = c.id.slice(0, c.id.lastIndexOf('-')); cands.push({ ...c, set: { id: sid, name: setName(sid) } }); }
    }
  }
  const seen = new Set(); cands = cands.filter(c => !seen.has(c.id) && seen.add(c.id));
  const nn = names.map(norm), sn = norm(ai.set_name), sc = norm(ai.set_code), locRaw = norm(ai.number);
  const score = c => {
    let s = 0; const cn = norm(c.name);
    if (nn.some(a => a && a === cn)) s += 4; else if (nn.some(a => a && (cn.includes(a) || a.includes(cn)))) s += 2;
    if (locRaw && norm(c.localId) === locRaw) s += 3; else if (Number.isFinite(n) && parseInt(c.localId, 10) === n) s += 2;
    const csn = norm(c.set?.name);
    if (sn && csn && (csn === sn || csn.includes(sn) || sn.includes(csn))) s += 3;
    if (sc && norm(c.set?.id) === sc) s += 2;
    if (Number.isFinite(total) && c.set?.cardCount?.official === total) s += 1;
    return s;
  };
  return cands.map(c => ({ ...c, _s: score(c) })).sort((a, b) => b._s - a._s).slice(0, 60);
}
function showMatches(list, ai) {
  const res = $('#res'); $('#resTitle').hidden = false;
  if (!list.length) { $('#resTitle').textContent = 'Résultats'; res.innerHTML = '<p class="empty">Carte reconnue mais introuvable dans la base (extension très récente ?). Essaie la recherche par nom.</p>'; if (ai?.name) $('#nameIn').value = ai.name; return; }
  const own = ownedIds();
  const top = list[0], sure = top._s >= 7 && (list.length === 1 || list[1]._s < top._s);
  $('#resTitle').textContent = sure ? 'Ta carte' : list.length > 1 ? 'Choisis ta carte' : 'Ta carte';
  res.innerHTML = list.map(c => tileHtml(c, { owned: own.get(c.id) || 0 }).replace('<span class="n">', `<span class="n">${esc(c.set?.name || '')} · `)).join('');
  if (sure || list.length === 1) openCard(top.id);
}

async function findByNumber(raw) {
  const m = String(raw).match(/(\d{1,3})\s*\/?\s*(\d{2,3})?/);
  const res = $('#res'); $('#resTitle').hidden = false; $('#resTitle').textContent = 'Résultats';
  if (!m) { res.innerHTML = '<p class="empty">Format attendu : 025/132</p>'; return; }
  const n = parseInt(m[1], 10), total = m[2] ? parseInt(m[2], 10) : null;
  if (!total) { res.innerHTML = '<p class="empty">Ajoute le total après le « / » (ex. 025/132).</p>'; return; }
  res.innerHTML = '<p class="empty"><span class="spin"></span> Recherche dans les extensions…</p>';
  try {
    const found = await findCandidates(n, total);
    $('#resTitle').textContent = found.length ? `${found.length} carte${found.length > 1 ? 's' : ''} possible${found.length > 1 ? 's' : ''}` : 'Résultats';
    const own = ownedIds();
    res.innerHTML = found.length ? found.map(c => tileHtml(c, { owned: own.get(c.id) || 0 }).replace('<span class="n">', `<span class="n">${esc(c.set.name)} · `)).join('') : '<p class="empty">Aucune carte trouvée avec ce numéro. Vérifie le total après le « / » ou cherche par nom.</p>';
    if (found.length === 1) openCard(found[0].id);
  } catch { res.innerHTML = '<p class="empty">Impossible de joindre la base de cartes. Vérifie ta connexion.</p>'; }
}

// --- Pré-grading ---
const PG_PROMPT = `Tu es un gradeur expert de cartes Pokémon TCG (standards PSA, PCA, CGC). Image 1 = RECTO, image 2 = VERSO de la même carte, photos de téléphone.
1) Identifie la carte (nom, numéro, extension).
2) Évalue sévèrement : centrage (ratios gauche/droite et haut/bas, recto et verso), 4 coins, 4 bords, surface (rayures, griffes, plis, voile, défauts d'impression). Au moindre doute, baisse la note.
3) Liste chaque défaut visible. N'invente pas de défaut.
4) Note globale par demi-points et fourchette PSA probable. Dis si la gradation vaut le coup (frais ~20 à 30 € par carte).
5) Si la photo empêche d'évaluer (flou, reflet, sleeve, angle), dis-le.
Réponds UNIQUEMENT en JSON, en français :
{"card":{"name":"","number":"025","total":"132","set_name":""},"centering":{"front":"55/45 · 50/50","back":"60/40 · 52/48","score":9},"corners":{"score":9,"notes":""},"edges":{"score":9,"notes":""},"surface":{"score":8.5,"notes":""},"defects":[{"side":"recto|verso","where":"coin haut droit","what":"blanchiment léger"}],"grade":8.5,"psa_range":"8 à 9","worth_grading":"oui|non|à voir","why":"","photo_issues":[""]}`;
async function preGrade(fFile, bFile) {
  const st = $('#pgSt');
  if (!S.gkey) { st.className = 'status err'; st.innerHTML = 'Il faut ta clé Gemini gratuite : <a href="#reglages">Réglages</a>.'; return; }
  $('#pgGo').disabled = true; st.className = 'status'; st.innerHTML = '<span class="spin"></span> Analyse recto/verso… (10 à 40 s)';
  try {
    const d = await gemini(PG_PROMPT, [await shrink(fFile, 2000, 0.92), await shrink(bFile, 2000, 0.92)]);
    st.innerHTML = '';
    showGrade(d);
  } catch (e) { st.className = 'status err'; st.textContent = aiMsg(e); }
  finally { $('#pgGo').disabled = false; }
}
function showGrade(d) {
  const sh = $('#sheet'), body = $('#sheetBody');
  sh.hidden = false; document.body.style.overflow = 'hidden';
  const sc = v => { const n = Number(v); return Number.isFinite(n) ? String(Math.round(n * 2) / 2).replace('.', ',') : '–'; };
  const bar = (l, o) => { const v = Number(o?.score); const w = Number.isFinite(v) ? Math.max(0, Math.min(10, v)) * 10 : 0; return `<div class="gbar"><span>${l}</span><span class="bar"><i style="width:${w}%"></i></span><b>${sc(v)}</b></div>${o?.notes ? `<p class="small" style="margin:0 0 6px">${esc(o.notes)}</p>` : ''}`; };
  const c = d.card || {};
  const wg = String(d.worth_grading || '').toLowerCase();
  const defs = Array.isArray(d.defects) ? d.defects.filter(x => x && (x.what || x.where)) : [];
  const issues = Array.isArray(d.photo_issues) ? d.photo_issues.filter(Boolean) : [];
  body.innerHTML = `
    <h3 id="sheetTitle" style="font:800 22px Archivo;margin:0">${esc(c.name || 'Carte')}</h3>
    <div class="muted">${esc([c.number && c.total ? c.number + '/' + c.total : c.number, c.set_name].filter(Boolean).join(' · '))}</div>
    <div class="hero" style="margin:14px 0"><span class="small">Note estimée</span><span class="v">${sc(d.grade)}</span><span>${d.psa_range ? 'PSA probable : ' + esc(d.psa_range) : ''}</span></div>
    <div class="panel">
      ${bar('Centrage', d.centering)}
      <p class="small" style="margin:0 0 8px">Recto ${esc(d.centering?.front || '?')} · Verso ${esc(d.centering?.back || '?')} (PSA 10 ≈ 55/45 recto, 75/25 verso)</p>
      ${bar('Coins', d.corners)}${bar('Bords', d.edges)}${bar('Surface', d.surface)}
    </div>
    <h2>Défauts repérés</h2>
    ${defs.length ? `<ol style="margin:0;padding-left:1.3em">${defs.map(x => `<li><b>${esc(x.what || 'défaut')}</b> — ${esc(x.where || '')} ${x.side ? '(' + esc(x.side) + ')' : ''}</li>`).join('')}</ol>` : '<p class="small">Aucun défaut net sur les photos.</p>'}
    <div class="panel" style="margin-top:14px"><b class="chg ${wg.startsWith('oui') ? 'up' : wg.startsWith('non') ? 'down' : ''}">Gradation : ${esc(d.worth_grading || 'à voir')}</b><p style="margin:6px 0 0">${esc(d.why || '')}</p></div>
    ${issues.length ? `<p class="small" style="margin-top:12px"><b>Photos :</b> ${issues.map(esc).join(' · ')}</p>` : ''}
    <p class="small" style="margin-top:12px">Estimation sur photos : un écart d'un demi-point ou plus avec un vrai gradeur est normal, surtout pour la surface.</p>
    <button class="main" id="pgCard" style="width:100%;margin-top:6px">Voir la fiche et le prix de la carte</button>`;
  $('#pgCard').addEventListener('click', async ev => {
    ev.target.disabled = true; ev.target.innerHTML = '<span class="spin"></span> Recherche…';
    const list = await matchCard({ name: c.name, number: c.number, total: c.total, set_name: c.set_name }).catch(() => []);
    if (list.length) openCard(list[0].id); else { ev.target.textContent = 'Carte introuvable dans la base'; }
  });
}

async function findByName(q) {
  q = q.trim(); if (q.length < 2) return;
  const res = $('#res'); $('#resTitle').hidden = false; $('#resTitle').textContent = 'Résultats';
  res.innerHTML = '<p class="empty"><span class="spin"></span> Recherche…</p>';
  try {
    const list = await api('/cards?name=' + encodeURIComponent(q) + '&pagination:itemsPerPage=90', 24) || [];
    const own = ownedIds();
    const withImg = list.filter(c => c.image).reverse();
    res.innerHTML = withImg.length ? withImg.map(c => tileHtml(c, { owned: own.get(c.id) || 0 }).replace('<span class="n">', `<span class="n">${esc(c.id.split('-').slice(0, -1).join('-'))} · `)).join('') : '<p class="empty">Rien trouvé. Essaie l\'orthographe exacte (ex. « Pikachu », « Méga-Rayquaza »).</p>';
  } catch { res.innerHTML = '<p class="empty">Impossible de joindre la base de cartes.</p>'; }
}

// --- Fiche carte ---
let chartRange = '3M';
async function openCard(id) {
  const sh = $('#sheet'), body = $('#sheetBody');
  sh.hidden = false; document.body.style.overflow = 'hidden';
  body.innerHTML = '<p class="empty"><span class="spin"></span> Chargement…</p>';
  let card;
  try { card = await getCard(id); } catch {}
  if (!card) { body.innerHTML = '<p class="empty">Carte introuvable ou hors ligne.</p>'; return; }
  const vars = variantsOf(card);
  const ownedVar = vars.find(([v]) => S.coll[ownedKey(card.id, v)]);
  let variant = ownedVar ? ownedVar[0] : vars[0][0];

  const render = () => {
    const p = priceOf(card, variant);
    const e = S.coll[ownedKey(card.id, variant)];
    const qty = e?.qty || 0;
    const big = imgOf(card, 'high');
    const off = card.set?.cardCount?.official;
    const q = [card.name, card.localId && off ? `${card.localId}/${off}` : card.localId].filter(Boolean).join(' ');
    body.innerHTML = `
      <div class="cardhead">
        ${big ? `<div class="cardimg${variant === 'reverse' || variant === 'holo' ? ' foil' : ''}"><img src="${esc(big)}" alt="${esc(card.name)}"></div>` : '<div></div>'}
        <div>
          <h3 id="sheetTitle">${esc(card.name)}</h3>
          <div class="muted">${esc(card.set?.name || '')} · ${esc(card.localId)}${off ? '/' + off : ''}</div>
          <div class="small" style="margin-top:4px">${card.rarity ? `<span class="rar">${ic('star')} ${esc(card.rarity)}</span>` : ''}${card.illustrator ? ' ill. ' + esc(card.illustrator) : ''}</div>
          ${vars.length > 1 ? `<label class="small" style="display:block;margin-top:10px">Version<select id="var">${vars.map(([v, l]) => `<option value="${v}"${v === variant ? ' selected' : ''}>${l}${S.coll[ownedKey(card.id, v)] ? ' ✓' : ''}</option>`).join('')}</select></label>` : ''}
          <div class="hero" style="margin-top:10px"><span class="small">Prix du marché (moyenne des ventes Cardmarket sur 7 j)</span><span class="v">${eur(p.value)}</span>${chgHtml(pct(p.avg1 ?? p.trend, p.avg30))}<span class="small">sur 30 jours</span><span id="dayChg" class="small"></span></div>
        </div>
      </div>
      <div class="prices">
        <div><span>Plus bas</span><b>${eur(p.low)}</b></div>
        <div><span>Tendance</span><b>${eur(p.trend)}</b></div>
        <div><span>Moy. 1 j</span><b>${eur(p.avg1)}</b></div>
        <div><span>Moy. 7 j</span><b>${eur(p.avg7)}</b></div>
        <div><span>Moy. 30 j</span><b>${eur(p.avg30)}</b></div>
        <div><span>TCGplayer</span><b>${usd(p.usd)}</b></div>
      </div>
      ${p.value == null ? '<p class="small">Pas encore de prix pour cette carte (sortie récente ou pas listée).</p>' : ''}
      <h2 class="h">${ic('chart')} Évolution du prix</h2>
      <div id="cchart"></div>
      <h2 class="h">${ic('binder')} Dans mon classeur</h2>
      <div class="panel">
        <div class="row">
          <div class="qty"><button id="qm" aria-label="Retirer un exemplaire">−</button><output id="qv">${qty}</output><button id="qp" aria-label="Ajouter un exemplaire">+</button></div>
          <label class="grow small">Prix d'achat unitaire (€)<input type="number" id="buy" inputmode="decimal" min="0" step="0.01" value="${e?.buy ?? ''}" ${qty ? '' : 'disabled'}></label>
        </div>
        ${qty && e?.buy ? `<p style="margin:10px 0 0">Plus-value : ${(() => { const g = ((p.value || 0) - e.buy) * qty; return `<b class="chg ${g >= 0 ? 'up' : 'down'}">${g >= 0 ? '+' : ''}${eur(g)}</b>`; })()}</p>` : ''}
        ${!qty ? `<button class="main big" id="add" style="width:100%;margin-top:10px">${ic('plus')} Ajouter au classeur</button>` : ''}
      </div>
      <div class="links">
        <a class="btn" href="https://www.cardmarket.com/fr/Pokemon/Products/Search?searchString=${encodeURIComponent(card.name)}" target="_blank" rel="noopener">Cardmarket ↗</a>
        <a class="btn" href="https://www.ebay.fr/sch/i.html?LH_Sold=1&LH_Complete=1&_nkw=${encodeURIComponent(q)}" target="_blank" rel="noopener">eBay vendues ↗</a>
        <a class="btn" href="https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(q)}" target="_blank" rel="noopener">Historique ancien (PriceCharting) ↗</a>
        ${card.set?.id ? `<a class="btn" href="#set-${encodeURIComponent(card.set.id)}" id="toSet">Voir l'extension</a>` : ''}
      </div>`;
    priceWidget($('#cchart'), days => cardHistory(card, variant, days), { range: chartRange, note: `Prix moyen des ventes Cardmarket du jour, relevé chaque jour par le robot PokéLoupe. Dernière mise à jour Cardmarket : ${p.updated ? esc(new Date(p.updated).toLocaleDateString('fr-FR')) : 'inconnue'}.` });
    $('#cchart').addEventListener('click', ev => { const b = ev.target.closest('[data-r]'); if (b) chartRange = b.dataset.r; });
    cardHistory(card, variant, 3).then(h => {
      const el = $('#dayChg'); if (!el || h.length < 2) return;
      const [a, b] = h.slice(-2);
      if (b[0] === today() && a[0] === daysAgo(1)) el.innerHTML = `Aujourd'hui : ${chgHtml(pct(b[1], a[1]))} (hier ${eur(a[1])})`;
    }).catch(() => {});
    $('#var')?.addEventListener('change', ev => { variant = ev.target.value; render(); });
    const setQty = q => { upsert(card, variant, { qty: Math.max(0, q) }); render(); refreshCurrent(); };
    $('#qm').addEventListener('click', () => setQty(qty - 1));
    $('#qp').addEventListener('click', () => { setQty(qty + 1); if (!qty) toast('Ajoutée au classeur'); });
    $('#add')?.addEventListener('click', () => { setQty(1); toast('Ajoutée au classeur'); });
    $('#buy').addEventListener('change', ev => { const b = num(String(ev.target.value).replace(',', '.')); upsert(card, variant, { buy: b }); render(); refreshCurrent(); });
    $('#toSet')?.addEventListener('click', closeSheet);
  };
  render();
}
function closeSheet() { $('#sheet').hidden = true; document.body.style.overflow = ''; }
$('#sheetClose').addEventListener('click', closeSheet);
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });
document.addEventListener('click', e => { const t = e.target.closest('[data-card]'); if (t) { e.preventDefault(); openCard(t.dataset.card); } });
// Rafraîchit la vue derrière la fiche (classeur / extension) sans perdre le scroll
function refreshCurrent() { const y = scrollY; const h = location.hash.slice(1) || 'classeur'; if (h === 'classeur' || h.startsWith('set-')) { route(); scrollTo(0, y); } }

// --- Classeur ---
// --- Icônes (SVG maison) ---
const ICONS = {
  scan: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10"/>',
  binder: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM9 4v16M12 9h4M12 13h4"/>',
  grid: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  cards: '<path d="M8 3h10a2 2 0 0 1 2 2v12M6 7h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z"/>',
  layers: '<path d="M12 3 3 8l9 5 9-5zM3 13l9 5 9-5"/>',
  coins: '<path d="M9 8c3.3 0 6-1.1 6-2.5S12.3 3 9 3 3 4.1 3 5.5 5.7 8 9 8zM3 5.5v5C3 11.9 5.7 13 9 13s6-1.1 6-2.5v-5M9 18c-3.3 0-6-1.1-6-2.5v-5M15 12.5c3.3 0 6 1.1 6 2.5s-2.7 2.5-6 2.5-6-1.1-6-2.5M9 15v3.5c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5V15"/>',
  up: '<path d="M4 17l6-6 4 4 6-7M14 8h6v6"/>',
  down: '<path d="M4 7l6 6 4-4 6 7M14 16h6v-6"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"/>',
  search: '<path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
  chart: '<path d="M4 20V4M4 20h16M8 16l3-4 3 2 5-7"/>',
  key: '<path d="M14 10a4 4 0 1 0-3.5 4L8 16.5V19h2.5v-2H12l2-2.3A4 4 0 0 0 14 10zM15.5 8.5h.01"/>',
  robot: '<path d="M12 4v3M6 8h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM9 13h.01M15 13h.01M9 16h6"/>',
  save: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  phone: '<path d="M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  flame: '<path d="M12 21c-4 0-7-2.8-7-6.6 0-3.1 2.2-5 3.6-7 .3 1.7 1.2 2.9 2.4 3.4C11 7.4 12.4 5 15 3c-.3 2.9 1 4.6 2.3 6.3C18.4 10.8 19 12.4 19 14.4 19 18.2 16 21 12 21z"/>',
  clock: '<path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2"/>',
  grade: '<path d="M9 12l2 2 4-4M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/>'
};
const ic = (n, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n] || ''}</svg>`;
const hueFor = p => Math.round(Math.max(0, Math.min(100, p)) * 1.2); // 0 % rouge → 100 % vert
function ring(p, size = 92) {
  const r = 38, c = 2 * Math.PI * r, h = hueFor(p);
  return `<svg class="ring" viewBox="0 0 92 92" width="${size}" height="${size}" aria-hidden="true"><circle cx="46" cy="46" r="${r}" fill="none" stroke="var(--line)" stroke-width="9"/><circle cx="46" cy="46" r="${r}" fill="none" stroke="hsl(${h} 72% 46%)" stroke-width="9" stroke-linecap="round" stroke-dasharray="${(c * p / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 46 46)"/><text x="46" y="52" text-anchor="middle" font-size="19" font-weight="800" fill="currentColor">${Math.round(p)}%</text></svg>`;
}
const VAR_LBL = { holo: 'Holo', reverse: 'Reverse', firstEdition: '1re éd.' };
const trendOf = e => { const h = e.hist || []; const old = h.find(x => x[0] >= daysAgo(30) && x[0] < today()); return old && e.value ? pct(e.value, old[1]) : null; };

// --- Classeur ---
let collSort = 'value', collQ = '', collMode = 'grid';
function viewColl() {
  $('#title').textContent = 'Mon classeur';
  const { v, buy, n } = collValue();
  const entries = Object.values(S.coll);
  const ref7 = [...S.totals].reverse().find(t => t[0] <= daysAgo(7));
  const p7 = ref7 ? pct(v, ref7[1]) : null;
  const gain = buy ? v - buy : null;
  const topImgs = entries.filter(e => e.image).sort((a, b) => (b.value || 0) - (a.value || 0)).slice(0, 3).reverse().map(e => safeImg(e.image + '/high.webp')).filter(Boolean);
  view.innerHTML = `
    <section class="holo-hero${topImgs.length >= 2 ? ' has-fan' : ''}">${fanHtml(topImgs)}
      <div class="hh-top"><span class="hh-lbl">${ic('coins')} Valeur du classeur</span>${p7 != null ? `<span class="pill ${p7 >= 0 ? 'up' : 'down'}">${ic(p7 >= 0 ? 'up' : 'down')} ${Math.abs(p7).toFixed(1).replace('.', ',')} % sur 7 j</span>` : ''}</div>
      <div class="hh-val">${eur(v)}</div>
      <div class="chips">
        <span class="chip">${ic('cards')} <b>${n}</b> carte${n > 1 ? 's' : ''}</span>
        <span class="chip">${ic('layers')} <b>${entries.length}</b> différente${entries.length > 1 ? 's' : ''}</span>
        ${gain != null ? `<span class="chip ${gain >= 0 ? 'up' : 'down'}">${ic(gain >= 0 ? 'up' : 'down')} ${gain >= 0 ? '+' : ''}${eur(gain)}</span>` : ''}
      </div>
    </section>
    <section class="panel" style="margin-top:14px">
      <h2 class="h">${ic('chart')} Évolution de la valeur</h2>
      <div id="tchart"></div>
      <p class="small" style="margin:4px 0 0">${S.lastRefresh ? 'Prix mis à jour le ' + new Date(S.lastRefresh).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Prix pas encore mis à jour.'}</p>
    </section>
    ${entries.length ? `
    <h2 class="h">${ic('binder')} Mes cartes</h2>
    <div class="toolbar">
      <label class="search grow">${ic('search')}<input type="search" id="cq" placeholder="Nom, extension…" value="${esc(collQ)}" aria-label="Filtrer le classeur"></label>
      <select id="cs" aria-label="Trier">
        <option value="value">Plus chères</option><option value="recent">Ajout récent</option><option value="name">Nom</option><option value="set">Extension</option><option value="gain">Plus forte hausse</option><option value="loss">Plus forte baisse</option>
      </select>
      <div class="seg mini" role="group" aria-label="Affichage">
        <button type="button" data-m="grid" aria-pressed="${collMode === 'grid'}" aria-label="Classeur (images)">${ic('grid')}</button><button type="button" data-m="list" aria-pressed="${collMode === 'list'}" aria-label="Liste">${ic('list')}</button>
      </div>
    </div>
    <div id="clist" style="margin-top:12px"></div>` : `
    <div class="empty-hero">
      <div class="stack"><span></span><span></span><span></span></div>
      <h2>Ton classeur est vide</h2>
      <p class="muted">Scanne tes cartes : elles s'affichent ici avec leur vraie image, leur prix et leur évolution.</p>
      <a class="btn main big" href="#scan">${ic('camera')} Scanner ma première carte</a>
    </div>`}`;
  priceWidget($('#tchart'), async () => S.totals, { range: '1M', note: 'Valeur totale, enregistrée chaque jour où tu ouvres l\'appli.' });
  if (!entries.length) { featured().then(u => { const st = view.querySelector('.stack'); if (st && u.length) st.outerHTML = `<div class="fan-empty">${fanHtml(u)}</div>`; }); return; }
  $('#cs').value = collSort;
  const draw = () => {
    const q = norm(collQ);
    const rows = entries.filter(e => !q || norm(e.name + ' ' + e.setName + ' ' + e.localId).includes(q));
    const cmp = { value: (a, b) => (b.value || 0) * b.qty - (a.value || 0) * a.qty, recent: (a, b) => b.added - a.added, name: (a, b) => a.name.localeCompare(b.name, 'fr'), set: (a, b) => (a.setName || '').localeCompare(b.setName || '', 'fr') || parseInt(a.localId) - parseInt(b.localId), gain: (a, b) => (trendOf(b) ?? -1e9) - (trendOf(a) ?? -1e9), loss: (a, b) => (trendOf(a) ?? 1e9) - (trendOf(b) ?? 1e9) }[collSort];
    rows.sort(cmp);
    const box = $('#clist');
    box.className = collMode === 'grid' ? 'binder' : 'list';
    box.innerHTML = rows.map(e => {
      const t = trendOf(e);
      const im = e.image ? safeImg(e.image + (collMode === 'grid' ? '/high.webp' : '/low.webp')) : '';
      const foil = e.variant === 'reverse' || e.variant === 'holo' ? ' foil' : '';
      const price = `<span class="price ${t == null ? '' : t >= 0 ? 'up' : 'down'}">${t != null ? (t >= 0 ? '▲' : '▼') + ' ' : ''}${eur(e.value)}</span>`;
      if (collMode === 'grid') return `<button class="pocket${foil}" data-card="${esc(e.id)}"><span class="pimg">${im ? `<img loading="lazy" src="${esc(im)}" alt="${esc(e.name)}">` : ''}${e.qty > 1 ? `<span class="badge">×${e.qty}</span>` : ''}${VAR_LBL[e.variant] ? `<span class="vtag">${VAR_LBL[e.variant]}</span>` : ''}</span><span class="pname">${esc(e.name)}</span>${price}</button>`;
      return `<button class="item" data-card="${esc(e.id)}">${im ? `<img loading="lazy" src="${esc(im)}" alt="">` : '<span class="ph"></span>'}<span><span class="nm" style="display:block">${esc(e.name)}${e.qty > 1 ? ' ×' + e.qty : ''}</span><span class="sb" style="display:block">${esc(e.setName || '')} · ${esc(e.localId || '')}${e.official ? '/' + e.official : ''}${VAR_LBL[e.variant] ? ' · ' + VAR_LBL[e.variant] : ''}</span></span><span class="pr">${price}<small>${t != null ? chgHtml(t) + ' 30 j' : ''}</small></span></button>`;
    }).join('') || '<p class="empty">Aucune carte ne correspond.</p>';
  };
  $('#cq').addEventListener('input', ev => { collQ = ev.target.value; draw(); });
  $('#cs').addEventListener('change', ev => { collSort = ev.target.value; draw(); });
  view.querySelectorAll('[data-m]').forEach(b => b.addEventListener('click', () => { collMode = b.dataset.m; idb.set('collMode', collMode); view.querySelectorAll('[data-m]').forEach(x => x.setAttribute('aria-pressed', x === b)); draw(); }));
  draw();
}

// --- Extensions ---
let setQ = '';
async function viewSets() {
  $('#title').textContent = 'Extensions';
  view.innerHTML = `<label class="search">${ic('search')}<input type="search" id="sq" placeholder="Règne Delta, 30ᵉ Anniversaire, 151…" value="${esc(setQ)}" aria-label="Chercher une extension"></label><div id="slist" class="list" style="margin-top:12px"><p class="empty"><span class="spin"></span> Chargement des extensions…</p></div>`;
  let sets;
  try { sets = await getSets(); } catch { $('#slist').innerHTML = '<p class="empty">Impossible de charger les extensions (connexion ?).</p>'; return; }
  const perSet = new Map(), seen = new Set();
  for (const e of Object.values(S.coll)) { if (seen.has(e.id) || !e.setId) continue; seen.add(e.id); perSet.set(e.setId, (perSet.get(e.setId) || 0) + 1); }
  const row = s => {
    const have = perSet.get(s.id) || 0, off = s.cardCount?.official || s.cardCount?.total || 0;
    const p = off ? Math.min(100, have / off * 100) : 0, h = hueFor(p);
    const lg = s.logo ? safeImg(s.logo + '.webp') : '';
    return `<a class="set${p >= 100 ? ' done' : ''}" href="#set-${encodeURIComponent(s.id)}"><span class="lgbox">${lg ? `<img class="lg" loading="lazy" src="${esc(lg)}" alt="">` : `<span class="lgph">${esc(s.id.toUpperCase())}</span>`}</span><span><span class="nm">${esc(s.name)}${p >= 100 ? ' ' + ic('star', 'gold') : ''}</span><span class="small" style="display:block">${have}/${off} cartes${have && p < 100 ? ` · il en manque <b>${Math.max(0, off - have)}</b>` : ''}</span><span class="bar"><i style="width:${p}%;background:hsl(${h} 72% 46%)"></i></span></span>${have ? `<span class="pct" style="color:hsl(${h} 72% 40%)">${Math.floor(p)}%</span>` : ''}</a>`;
  };
  const draw = () => {
    const q = norm(setQ);
    const list = sets.filter(s => !q || norm(s.name + ' ' + s.id).includes(q));
    const mine = list.filter(s => perSet.get(s.id));
    $('#slist').innerHTML = (mine.length && !q ? `<h2 class="h" style="margin-top:0">${ic('star')} Mes extensions</h2>${mine.map(row).join('')}<h2 class="h">${ic('layers')} Toutes les extensions</h2>` : '') + (list.map(row).join('') || '<p class="empty">Aucune extension trouvée.</p>');
  };
  $('#sq').addEventListener('input', ev => { setQ = ev.target.value; draw(); });
  draw();
}

let setFilter = 'all';
async function viewSet(id) {
  $('#title').textContent = 'Extension';
  view.innerHTML = '<p class="empty"><span class="spin"></span> Chargement…</p>';
  let set;
  try { set = await getSet(id); } catch {}
  if (!set) { view.innerHTML = `<p class="empty">Extension introuvable ou hors ligne.</p><a class="btn" href="#extensions">${ic('back')} Retour</a>`; return; }
  $('#title').textContent = set.name;
  const own = ownedIds();
  const cards = set.cards || [];
  const off = set.cardCount?.official || cards.length;
  const isMain = c => { const n = parseInt(c.localId, 10); return Number.isFinite(n) && n <= off && /^\d+$/.test(c.localId); };
  const main = cards.filter(isMain), extra = cards.filter(c => !isMain(c));
  const haveMain = main.filter(c => own.has(c.id)).length, haveAll = cards.filter(c => own.has(c.id)).length;
  const value = Object.values(S.coll).filter(e => e.setId === set.id).reduce((a, e) => a + (e.value || 0) * e.qty, 0);
  const p = off ? haveMain / off * 100 : 0;
  const lg = set.logo ? safeImg(set.logo + '.webp') : '';
  view.innerHTML = `
    <a href="#extensions" class="backlink">${ic('back')} Toutes les extensions</a>
    <section class="set-hero">
      ${lg ? `<img class="set-logo" src="${esc(lg)}" alt="${esc(set.name)}">` : ''}
      <div class="sh-row">
        ${ring(p)}
        <div>
          <div class="sh-count"><b>${haveMain}</b>/${off}</div>
          <div>Il te manque <b>${Math.max(0, off - haveMain)}</b> carte${off - haveMain > 1 ? 's' : ''}</div>
          ${extra.length ? `<div class="small">Secrètes et spéciales : ${haveAll - haveMain}/${extra.length}</div>` : ''}
          <div class="small">${esc(set.serie?.name || '')}${set.releaseDate ? ' · sortie le ' + esc(new Date(set.releaseDate).toLocaleDateString('fr-FR')) : ''}</div>
        </div>
      </div>
      <div class="chips" style="margin-top:12px"><span class="chip">${ic('coins')} Tes cartes : <b>${eur(value)}</b></span></div>
    </section>
    <div class="seg" role="group" aria-label="Filtre" style="margin-top:14px">
      <button data-f="all" aria-pressed="${setFilter === 'all'}">Toutes <span class="cnt">${cards.length}</span></button><button data-f="miss" aria-pressed="${setFilter === 'miss'}">Manquantes <span class="cnt">${cards.length - haveAll}</span></button><button data-f="own" aria-pressed="${setFilter === 'own'}">Possédées <span class="cnt">${haveAll}</span></button>
    </div>
    <div class="grid" id="sgrid" style="margin-top:12px"></div>
    ${!cards.length ? '<p class="empty">La liste des cartes de cette extension n\'est pas encore disponible dans la base TCGdex.</p>' : ''}`;
  const draw = () => {
    const list = cards.filter(c => setFilter === 'all' || (setFilter === 'own') === own.has(c.id));
    $('#sgrid').innerHTML = list.map(c => tileHtml(c, { owned: own.get(c.id) || 0, miss: setFilter === 'all' && !own.has(c.id) })).join('') || '<p class="empty">Rien ici.</p>';
  };
  view.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => { setFilter = b.dataset.f; view.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-pressed', x === b)); draw(); }));
  draw();
}

// --- Réglages ---
function viewSettings() {
  $('#title').textContent = 'Réglages';
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  view.innerHTML = `
    <h2 class="h" style="margin-top:0">${ic('phone')} Installer l'appli</h2>
    <div class="panel">
      ${standalone ? '<p style="margin:0">✓ PokéLoupe est installée.</p>' : `
      ${S.installEvt ? '<button class="main" id="inst" style="width:100%">Installer PokéLoupe</button>' : ''}
      <p class="small" style="margin:${S.installEvt ? '10px' : '0'} 0 0"><b>iPhone</b> : dans Safari, bouton Partager → « Sur l'écran d'accueil ».<br><b>Android</b> : menu ⋮ de Chrome → « Installer l'application ».<br><b>PC</b> : icône d'installation dans la barre d'adresse de Chrome ou Edge.</p>`}
    </div>
    <h2 class="h">${ic('spark')} Reconnaissance par image (IA)</h2>
    <div class="panel">
      <p class="small" style="margin-top:0">Colle ta clé Google Gemini gratuite pour reconnaître les cartes en photo (image + numéro) et faire le pré-grading. <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Créer ma clé gratuite ↗</a></p>
      <form class="row" id="gform">
        <input class="grow" type="password" id="gkey" placeholder="Clé API Gemini (AIza…)" autocomplete="off" value="${esc(S.gkey)}" aria-label="Clé API Gemini">
        <button class="main" type="submit">Enregistrer</button>
      </form>
      <p class="small" id="gst" style="margin:8px 0 0">${S.gkey ? 'Clé enregistrée' + (S.gmodel ? ' · modèle ' + esc(S.gmodel) : '') + '.' : 'Aucune clé : le scan lit seulement le numéro.'}</p>
      <p class="small" style="margin:6px 0 0">La clé reste sur cet appareil. Avec l'offre gratuite, Google peut utiliser les photos envoyées pour améliorer ses modèles : n'envoie que des photos de cartes.</p>
    </div>
    <h2 class="h">${ic('coins')} Prix</h2>
    <div class="panel">
      <button id="refresh" style="width:100%">Mettre à jour tous les prix maintenant</button>
      <p class="small" id="refSt" style="margin:8px 0 0">Les prix se mettent à jour tout seuls une fois par jour à l'ouverture. Cardmarket publie ses moyennes une fois par jour.</p>
      <label class="small" style="display:block;margin-top:10px">Langue des cartes
        <select id="lang"><option value="fr">Français</option><option value="en">Anglais</option></select></label>
    </div>
    <h2 class="h">${ic('save')} Sauvegarde et synchro</h2>
    <div class="panel">
      <p class="small" style="margin-top:0">Ton classeur est enregistré sur cet appareil. Pour l'avoir sur le PC et le téléphone, exporte ici puis importe le fichier sur l'autre appareil.</p>
      <div class="row"><button id="exp" class="grow">Exporter (.json)</button><label class="btn grow" style="position:relative">Importer<input type="file" id="imp" accept="application/json,.json" style="position:absolute;inset:0;opacity:0"></label></div>
      <button id="clr" style="width:100%;margin-top:10px">Vider le cache des cartes</button>
    </div>
    <h2 class="h">${ic('robot')} Robot des prix</h2>
    <div class="panel"><p class="small" style="margin:0" id="robot">…</p></div>
    <p class="small" style="margin-top:16px">Version ${APP_VERSION}. Données cartes et prix : TCGdex (Cardmarket, TCGplayer). Appli non officielle, sans lien avec The Pokémon Company ni Cardmarket.</p>`;
  $('#lang').value = S.lang;
  $('#gform').addEventListener('submit', async ev => {
    ev.preventDefault();
    const k = $('#gkey').value.trim();
    S.gkey = k; S.gmodel = null; await idb.set('gkey', k); await idb.del('gmodel');
    if (!k) { $('#gst').textContent = 'Clé supprimée.'; return; }
    $('#gst').innerHTML = '<span class="spin"></span> Vérification de la clé…';
    try { const m = await geminiModel(true); $('#gst').textContent = `Clé valide ✓ · modèle ${m}`; }
    catch (e) { $('#gst').textContent = aiMsg(e); }
  });
  $('#lang').addEventListener('change', async e => { S.lang = e.target.value; S.sets = null; mem.clear(); await idb.set('lang', S.lang); toast(S.lang === 'fr' ? 'Cartes en français' : 'Cartes en anglais'); });
  $('#inst')?.addEventListener('click', async () => { S.installEvt.prompt(); await S.installEvt.userChoice; S.installEvt = null; viewSettings(); });
  $('#refresh').addEventListener('click', async ev => {
    if (!Object.keys(S.coll).length) { toast('Classeur vide'); return; }
    ev.target.disabled = true;
    await refreshPrices(true, (d, t) => { $('#refSt').textContent = `Mise à jour… ${d}/${t}`; });
    $('#refSt').textContent = 'Prix à jour ✓'; ev.target.disabled = false;
  });
  $('#exp').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ app: 'pokeloupe', v: 1, date: new Date().toISOString(), coll: S.coll, totals: S.totals }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `pokeloupe-${today()}.json`; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
  $('#imp').addEventListener('change', async ev => {
    const f = ev.target.files[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (d.app !== 'pokeloupe' || typeof d.coll !== 'object') throw 0;
      // Fusion : on garde la plus grande quantité et l'historique le plus long
      for (const [k, e] of Object.entries(d.coll)) {
        if (!e || typeof e.id !== 'string' || !Number.isFinite(e.qty)) continue;
        const cur = S.coll[k];
        S.coll[k] = !cur ? e : { ...cur, qty: Math.max(cur.qty, e.qty), buy: cur.buy ?? e.buy, hist: (cur.hist?.length || 0) >= (e.hist?.length || 0) ? cur.hist : e.hist };
      }
      if (Array.isArray(d.totals) && d.totals.length > S.totals.length) S.totals = d.totals;
      await saveColl(); await saveTotals();
      toast('Classeur importé ✓');
    } catch { toast('Fichier invalide'); }
    ev.target.value = '';
  });
  getHistIndex().then(ix => { const el = $('#robot'); if (!el) return; el.textContent = ix ? `Relevé quotidien actif depuis le ${new Date(ix.start).toLocaleDateString('fr-FR')} · dernier relevé le ${new Date(ix.updated).toLocaleDateString('fr-FR')} · ${ix.sets?.length || 0} extensions suivies.` : 'Le robot n\'a pas encore fait de relevé (il tourne une fois par jour une fois l\'appli en ligne sur GitHub).'; });
  $('#clr').addEventListener('click', async () => {
    const keys = await idb.keys();
    await Promise.all(keys.filter(k => String(k).startsWith('c:')).map(k => idb.del(k)));
    mem.clear(); S.sets = null; toast('Cache vidé');
  });
}

// ---------- Démarrage ----------
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installEvt = e; });
const netUpd = () => { $('#net').hidden = navigator.onLine; };
addEventListener('online', netUpd); addEventListener('offline', netUpd);
addEventListener('hashchange', route);

(async () => {
  try {
    S.coll = (await idb.get('coll')) || {};
    S.totals = (await idb.get('totals')) || [];
    S.lastRefresh = (await idb.get('lastRefresh')) || 0;
    S.lang = (await idb.get('lang')) || 'fr';
    S.gkey = (await idb.get('gkey')) || '';
    S.gmodel = (await idb.get('gmodel')) || null;
    collMode = (await idb.get('collMode')) || 'grid';
  } catch { toast('Stockage indisponible : le classeur ne sera pas enregistré'); }
  netUpd(); route();
  if (Date.now() - S.lastRefresh > 20 * 36e5 && Object.keys(S.coll).length) {
    await refreshPrices(false);
    if ((location.hash.slice(1) || 'classeur') === 'classeur') route();
  }
})();

// Mises à jour automatiques : la nouvelle version s'installe toute seule, l'appli se recharge
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const hadCtrl = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then(reg => {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    setInterval(() => reg.update().catch(() => {}), 30 * 60e3);
  }).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadCtrl || reloaded) return;
    reloaded = true;
    if ($('#sheet').hidden) location.reload(); else toast('Nouvelle version installée : elle s\'appliquera à la prochaine ouverture');
  });
}
})();
