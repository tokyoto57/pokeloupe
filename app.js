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
const usd = v => v == null ? '–' : v.toLocaleString('fr-FR', { style: 'currency', currency: 'USD', minimumFractionDigits: v >= 100 ? 0 : 2, maximumFractionDigits: v >= 100 ? 0 : 2 });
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
const APP_VERSION = '3.15.0';
const S = { lang: 'fr', coll: {}, collVer: 0, totals: [], lastRefresh: 0, sets: null, installEvt: null, gkey: '', gmodel: null };
const saveColl = () => { S.collVer = (S.collVer || 0) + 1; return idb.set('coll', S.coll); };
const saveTotals = () => idb.set('totals', S.totals);

// ---------- API TCGdex avec cache ----------
const API = () => `https://api.tcgdex.net/v2/${S.lang}`;
const mem = new Map();
async function api(path, ttlH = 12, force = false, lang = S.lang) {
  const key = `c:${lang}:${path}`;
  if (!force && mem.has(key)) return mem.get(key);
  let cached = null;
  try { cached = await idb.get(key); } catch {}
  if (!force && cached && Date.now() - cached.t < ttlH * 36e5) { mem.set(key, cached.d); return cached.d; }
  try {
    const r = await fetch(`https://api.tcgdex.net/v2/${lang}${path}`);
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
const getSets = async () => S.sets ||= ((await api('/sets', 12)) || []).filter(s => !isPocket(s.id)).slice().reverse();
// Trous de la base de cartes, comblés dans cet ordre (history/fallback.json, préparé chaque jour par le robot) :
// image : scan français (Poképédia), sinon image anglaise de la même carte, sinon TCGplayer ;
// prix : Cardmarket (guide des prix publié par Cardmarket), sinon TCGplayer en dernier recours
let fbP = null;
// FB_EXP : extension Cardmarket de chaque extension (pour ouvrir Cardmarket directement sur la bonne carte)
let FB_EXP = {};
const getFallback = () => fbP ||= fetch('history/fallback.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).then(d => { FB_EXP = d?.exp || {}; return d?.cards || {}; }).catch(() => ({}));
// Lien Cardmarket d'une carte : recherche limitée à son extension Cardmarket, pour tomber sur la carte et pas sur tout le Pokémon
const cmLink = card => {
  const ex = FB_EXP[card?.set?.id]?.[0];
  return `https://www.cardmarket.com/fr/Pokemon/Products/Search?searchString=${encodeURIComponent(card?.name || '')}${ex ? `&idExpansion=${encodeURIComponent(ex)}` : ''}`;
};
const tpFromFb = t => Object.fromEntries(Object.entries(t || {}).map(([k, v]) => [{ n: 'normal', h: 'holofoil', r: 'reverse-holofoil' }[k] || k, { marketPrice: v[0] || null, midPrice: v[1] || null, lowPrice: v[2] || null }]));
const hasPrice = c => !!(c?.pricing?.cardmarket || c?.pricing?.tcgplayer);
const cmFromFb = (v, id) => ({ avg: v[0] || null, low: v[1] || null, trend: v[2] || null, avg1: v[3] || null, avg7: v[4] || null, avg30: v[5] || null, idProduct: id || null });
async function completeCard(c) {
  if (!c || c._done) return c;
  c._done = 1;
  const fbAll = await getFallback(); // charge aussi les extensions Cardmarket (lien direct)
  const f = (!c.image || !c.pricing?.cardmarket) ? fbAll[c.id] : null;
  const db = c._db || S.lang;
  // Scan français de Poképédia : pas pour une carte affichée en anglais
  if (!c.image && f?.f && db !== 'en') { c.image = 'ppd:' + f.f; c._img = 'ppd'; }
  if (!c.pricing?.cardmarket && f?.c) { c.pricing = { ...(c.pricing || {}), cardmarket: cmFromFb(f.c, f.m) }; c._price = 'cm'; }
  if (db !== 'en' && (!c.image || !hasPrice(c))) {
    const en = await api('/cards/' + encodeURIComponent(c.id), 72, false, 'en').catch(() => null);
    if (!c.image && en?.image) { c.image = en.image; c._img = 'en'; }
    if (!hasPrice(c) && hasPrice(en)) c.pricing = en.pricing;
  }
  // Pas d'image du tout mais produit TCGplayer connu : son image (version anglaise)
  const pid = Object.values(c.pricing?.tcgplayer || {}).find(v => v?.productId)?.productId || f?.p;
  if (!c.image && pid) { c.image = 'tcgp:' + pid; c._img = 'tcgp'; }
  if (f?.t && !hasPrice(c)) { c.pricing = { ...(c.pricing || {}), tcgplayer: tpFromFb(f.t) }; c._price = 'tcgp'; }
  return c;
}
async function getSet(id) {
  const d = await api('/sets/' + encodeURIComponent(id), 12);
  if (!d || d._done || !(d.cards || []).some(c => !c.image)) return d;
  d._done = 1;
  const fb = await getFallback();
  for (const c of d.cards) if (!c.image && fb[c.id]?.f) c.image = 'ppd:' + fb[c.id].f;
  if (S.lang !== 'en' && d.cards.some(c => !c.image)) {
    const en = await api('/sets/' + encodeURIComponent(id), 72, false, 'en').catch(() => null);
    const by = new Map((en?.cards || []).map(c => [String(c.localId), c.image]));
    for (const c of d.cards) if (!c.image && by.get(String(c.localId))) c.image = by.get(String(c.localId));
  }
  for (const c of d.cards) if (!c.image && fb[c.id]?.p) c.image = 'tcgp:' + fb[c.id].p;
  return d;
}
const getCard = async (id, force) => completeCard(await api('/cards/' + encodeURIComponent(id), 12, force));
const imgOf = (c, q = 'low') => {
  const u = c?.image; if (!u) return '';
  if (u.startsWith('data:image/')) return u; // photo d'une carte ajoutée à la main
  if (u.startsWith('tcgp:')) return `https://tcgplayer-cdn.tcgplayer.com/product/${encodeURIComponent(u.slice(5))}_${q === 'high' ? 'in_1000x1000' : '200w'}.jpg`;
  // Scan Poképédia : miniature pour les grilles, original pour la fiche et le zoom
  if (u.startsWith('ppd:')) { const path = u.slice(4).replace(/[^\w%./'()~-]/g, encodeURIComponent), file = path.split('/').pop(); return q === 'high' ? `https://www.pokepedia.fr/images/${path}` : `https://www.pokepedia.fr/images/thumb/${path}/300px-${file}`; }
  return safeImg(u + '/' + q + '.webp');
};

// ---------- Langues ----------
// Les cartes françaises, anglaises, allemandes… sont les mêmes cartes (mêmes extensions, mêmes numéros) : seule la langue
// de l'exemplaire change. Les cartes japonaises, coréennes, chinoises… ont leurs propres extensions : base japonaise de TCGdex,
// complétée chaque semaine par le robot avec TCGplayer Japon (history/asia/). Les coréennes, chinoises… reprennent
// les extensions et les numéros japonais : sans données propres, on montre la version japonaise.
const LANGS = [['fr', 'Français', 'FR'], ['en', 'Anglais', 'EN'], ['de', 'Allemand', 'DE'], ['it', 'Italien', 'IT'], ['es', 'Espagnol', 'ES'], ['pt', 'Portugais', 'PT'],
  ['ja', 'Japonais', 'JP'], ['ko', 'Coréen', 'KR'], ['zh-tw', 'Chinois traditionnel', 'TW'], ['zh-cn', 'Chinois simplifié', 'CN'], ['th', 'Thaï', 'TH'], ['id', 'Indonésien', 'ID']];
const INTL = ['fr', 'en', 'de', 'it', 'es', 'pt'], ASIA = ['ja', 'ko', 'zh-tw', 'zh-cn', 'th', 'id'];
const BROWSE = ['fr', 'en', 'ja', 'ko', 'zh-tw', 'zh-cn', 'th', 'id'];
const isAsia = l => ASIA.includes(l);
const langLbl = l => (LANGS.find(x => x[0] === l) || [, l || ''])[1];
const langTag = l => (LANGS.find(x => x[0] === l) || [, , String(l || '').toUpperCase()])[2];
const baseLang = () => S.lang || 'fr';
const langOf = e => e?.lang || baseLang();
const isBase = e => !e.lang || e.lang === baseLang();
// Langue lue sur la photo par l'IA (« ja », « Japanese », « 日本語 »…) → code de l'appli
function normLang(v) {
  const s = String(v || '').toLowerCase().trim();
  if (!s) return null;
  if (/^(ja|jp|jpn|japan|japanese|japonais|日本)/.test(s)) return 'ja';
  if (/^(ko|kr|kor|korean|coreen|coréen|한국)/.test(s)) return 'ko';
  if (/(zh-?cn|zh-?hans|simpl|chs|简)/.test(s)) return 'zh-cn';
  if (/^(zh|cn|chinese|chinois|中文|繁)/.test(s)) return 'zh-tw';
  if (/^(th|thai|tha)/.test(s)) return 'th';
  if (/^(id|indo)/.test(s)) return 'id';
  if (/^(en|eng|english|anglais)/.test(s)) return 'en';
  if (/^(de|ger|deu|german|allemand)/.test(s)) return 'de';
  if (/^(it|ita|italian|italien)/.test(s)) return 'it';
  if (/^(es|spa|spanish|espagnol)/.test(s)) return 'es';
  if (/^(pt|por|portug)/.test(s)) return 'pt';
  if (/^(fr|fra|fre|french|fran)/.test(s)) return 'fr';
  return null;
}
// Références de cartes dans les listes (fiche, glisser d'une carte à l'autre) : « id », ou « id␁base␁langue » pour une carte étrangère
const refOf = (id, db, lang) => db || lang ? [id, db || '', lang || ''].join('\u0001') : id;
const parseRef = r => { const [id, db = '', lang = ''] = String(r).split('\u0001'); return { id, db, lang }; };
const refOfEl = el => refOf(el.dataset.card, el.dataset.db || '', el.dataset.lang || '');

// Noms des Pokémon en japonais, coréen, chinois et anglais (PokéAPI) : nom français des cartes étrangères
let DN = null, dnP = null;
const dnIdx = {};
const getDexNames = () => dnP ||= fetch('data/dex-names.json').then(r => r.ok ? r.json() : null).then(d => (DN = d)).catch(() => { dnP = null; return null; });
const DNKEY = { ja: 'ja', ko: 'ko', 'zh-tw': 'tw', 'zh-cn': 'cn', id: 'en', en: 'en' };
function dnIndex(key) {
  if (dnIdx[key]) return dnIdx[key];
  const arr = DN?.[key]; if (!arr) return [];
  return dnIdx[key] = arr.map((s, n) => s && { n, k: key === 'en' ? normName(s) : String(s).normalize('NFKC') }).filter(x => x && x.k.length >= 2).sort((a, b) => b.k.length - a.k.length);
}
// Numéros de Pokédex contenus dans un nom de carte (« リザードンex » → 6, « 피카츄&제크로무GX » → 25, 644)
function matchDexL(name, lang) {
  const key = DNKEY[lang]; if (!key || !name) return [];
  const idx = dnIndex(key); if (!idx.length) return [];
  const lat = key === 'en';
  let s = lat ? ' ' + normName(name) + ' ' : String(name).normalize('NFKC');
  const found = [];
  for (const { n, k } of idx) {
    const i = lat ? s.indexOf(' ' + k + ' ') : s.indexOf(k);
    if (i < 0) continue;
    const at = lat ? i + 1 : i;
    found.push([at, n]); s = s.slice(0, at) + '\u0000'.repeat(k.length) + s.slice(at + k.length);
    if (found.length >= 3) break;
  }
  return found.sort((a, b) => a[0] - b[0]).map(x => x[1]);
}
// Nom français d'une carte étrangère : son Pokémon + son suffixe (ex, V, VMAX…), sinon son nom d'origine (ou anglais)
function frNameOf(c, lang) {
  const raw = String(c?.name || '').normalize('NFKC').trim(), en = String(c?._en || '').trim();
  let dex = Array.isArray(c?.dexId) && c.dexId.length ? c.dexId : Array.isArray(c?._dex) && c._dex.length ? c._dex : null;
  if (!dex?.length) dex = matchDexL(raw, lang);
  if (!dex?.length && en) dex = matchDexL(en, 'en');
  const names = DEX?.species ? (dex || []).map(n => DEX.species[n]?.[0]).filter(Boolean) : [];
  if (!names.length) return en || raw;
  const t = en || raw;
  const mega = /^(メガ|메가|超級|超级|Mega\s|M\s?(?=[A-Z\u3040-\u30ff]))/.test(t) || /^(メガ|메가|超級|超级)/.test(raw);
  let xy = '', sfx = '';
  const mx = mega && (t.match(/(?:^|[^A-Za-z])([XYZ])\s*(ex|EX)?\s*$/) || raw.match(/(?:^|[^A-Za-z])([XYZ])\s*(ex|EX)?\s*$/));
  if (mx) { xy = mx[1]; sfx = mx[2] || ''; }
  else sfx = ((t.match(/(?:^|[^A-Za-z])(VMAX|VSTAR|V-UNION|BREAK|GX|EX|ex|V)\s*$/) || raw.match(/(?:^|[^A-Za-z])(VMAX|VSTAR|V-UNION|BREAK|GX|EX|ex|V)\s*$/) || [])[1]) || '';
  const SFX = { ex: '-ex', EX: '-EX', GX: '-GX', V: ' V', VMAX: ' VMAX', VSTAR: ' VSTAR', 'V-UNION': ' V-UNION', BREAK: ' TURBO' };
  const both = raw + ' ' + en;
  const reg = /ヒスイ|히스이|洗翠|Hisuian/.test(both) ? ' de Hisui' : /アローラ|알로라|阿羅拉|阿罗拉|Alolan/.test(both) ? " d'Alola" : /ガラル|가라르|伽勒爾|伽勒尔|Galarian/.test(both) ? ' de Galar' : /パルデア|팔데아|帕底亞|帕底亚|Paldean/.test(both) ? ' de Paldea' : '';
  const rocket = /ロケット団|로켓단|火箭隊|火箭队|Team Rocket/.test(both) ? ' de la Team Rocket' : '';
  const radiant = /かがやく|빛나는|光輝|光辉|Radiant/.test(both) ? ' radieux' : '';
  return (mega ? 'Méga-' : '') + names.join(' & ') + (xy ? ' ' + xy : '') + (SFX[sfx] || '') + reg + rocket + radiant;
}
// Raretés des cartes japonaises (TCGdex et TCGplayer les donnent en anglais)
const RAR_JA = { common: 'Commune', uncommon: 'Peu commune', rare: 'Rare', 'double rare': 'Double rare', 'art rare': 'Illustration rare (AR)', 'illustration rare': 'Illustration rare', 'special art rare': 'Illustration spéciale (SAR)', 'special illustration rare': 'Illustration spéciale', 'super rare': 'Super rare (SR)', 'ultra rare': 'Ultra rare (UR)', 'hyper rare': 'Hyper rare', 'shiny rare': 'Chromatique (S)', 'shiny super rare': 'Chromatique super rare (SSR)', 'shiny ultra rare': 'Chromatique ultra rare', 'character rare': 'Personnage rare (CHR)', 'character super rare': 'Personnage super rare (CSR)', promo: 'Promo', 'mega attack rare': 'Méga attaque rare', 'mega ultra rare': 'Méga ultra rare (MUR)', 'ace spec rare': 'ACE SPEC', 'black white rare': 'Rare Noir Blanc', 'holo rare': 'Rare holo', 'rare holo': 'Rare holo', 'prism rare': 'Rare prisme', 'radiant rare': 'Radieuse', 'amazing rare': 'Rare magnifique', 'classic collection': 'Collection Classique', none: '' };
const rarJa = r => { const k = String(r || '').toLowerCase().trim(); return k in RAR_JA ? RAR_JA[k] : String(r || ''); };

// Données japonaises complétées par le robot (history/asia/)
let asiaIdxP = null;
const getAsiaIdx = () => asiaIdxP ||= fetch('history/asia/index.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).catch(() => null).then(d => d || { names: {}, files: [], virtual: [], empty: [], vdex: {}, jd: {} });
const ciFind = (list, id) => list.find(x => x === id) || list.find(x => String(x).toLowerCase() === String(id).toLowerCase());
const asiaFiles = new Map();
async function asiaFile(setId) {
  const idx = await getAsiaIdx();
  const f = ciFind(idx.files || [], setId); if (!f) return null;
  if (!asiaFiles.has(f)) asiaFiles.set(f, fetch(`history/asia/${encodeURIComponent(f)}.json`).then(r => r.ok ? r.json() : null).catch(() => null));
  return asiaFiles.get(f);
}
const lid3 = l => /^\d+$/.test(String(l)) ? String(parseInt(l, 10)).padStart(3, '0') : String(l ?? '');
const asiaEnName = (idx, id) => idx?.names?.[id] ?? idx?.names?.[Object.keys(idx?.names || {}).find(k => k.toLowerCase() === String(id).toLowerCase())] ?? '';
// Carte connue seulement de TCGplayer Japon : [produit, prix $, nom anglais, rareté, Pokédex]
function virtualCard(setId, lid, t, setName) {
  const dex = Array.isArray(t[4]) ? t[4] : [];
  return { id: `${setId}-${lid}`, localId: lid, name: t[2] || lid, _en: t[2] || '', _dex: dex, dexId: dex.length ? dex : undefined, category: dex.length ? 'Pokemon' : '', rarity: rarJa(t[3]), image: 'tcgp:' + t[0], pricing: t[1] != null ? { tcgplayer: { normal: { marketPrice: t[1], productId: t[0] } } } : {}, variants: { normal: true }, set: { id: setId, name: setName || setId }, _virtual: 1 };
}

// Extensions d'une autre langue que celle de l'appli
const setsIn = {};
async function getSetsIn(lang) {
  if (lang === baseLang()) return getSets();
  return setsIn[lang] ||= (async () => {
    let l = ((await api('/sets', 24, false, lang)) || []).filter(s => !isPocket(s.id)).map(s => ({ ...s }));
    if (!isAsia(lang)) return l.reverse();
    const idx = await getAsiaIdx(), jd = idx.jd || {};
    const ids = new Set(l.map(s => s.id.toLowerCase()));
    if (lang === 'ja') {
      for (const v of idx.virtual || []) if (!ids.has(v.id.toLowerCase())) l.push({ id: v.id, name: v.en, cardCount: { total: v.n, official: v.o || v.n }, _virtual: 1, _d: v.d });
      const empty = new Set(idx.empty || []);
      l = l.filter(s => !empty.has(s.id));
    }
    const vd = new Map((idx.virtual || []).map(v => [v.id.toLowerCase(), v]));
    l.forEach((s, i) => {
      s._en = asiaEnName(idx, s.id); s._i = i;
      s._d = s._d || jd[s.id] || jd[Object.keys(jd).find(k => k.toLowerCase() === s.id.toLowerCase())] || '';
      const v = vd.get(s.id.toLowerCase()); if (v && !s.cardCount?.total) s.cardCount = { total: v.n, official: v.o || v.n };
    });
    return l.sort((a, b) => (b._d || '').localeCompare(a._d || '') || b._i - a._i);
  })().catch(e => { delete setsIn[lang]; throw e; });
}
// Une extension dans une autre langue, avec ses cartes. Coréen, chinois… sans cartes dans la base : version japonaise
async function getSetIn(id, lang) {
  if (lang === baseLang()) return getSet(id);
  if (!isAsia(lang)) {
    const d = await api('/sets/' + encodeURIComponent(id), 12, false, lang);
    if (!d) return d;
    const fb = await getFallback();
    for (const c of d.cards || []) if (!c.image && fb[c.id]?.p) c.image = 'tcgp:' + fb[c.id].p;
    return { ...d, _db: lang, _src: lang };
  }
  const idx = await getAsiaIdx();
  let d = await api('/sets/' + encodeURIComponent(id), 24, false, lang).catch(() => null), src = lang;
  let ja = null;
  const jaList = lang === 'ja' ? null : await getSetsIn('ja').catch(() => []);
  const jaId = lang === 'ja' ? id : (jaList.find(s => s.id === id) || jaList.find(s => s.id.toLowerCase() === id.toLowerCase()))?.id;
  if (lang !== 'ja' && jaId && (!d?.cards?.length || d.cards.some(c => !c.image))) ja = await api('/sets/' + encodeURIComponent(jaId), 24, false, 'ja').catch(() => null);
  let cards = (d?.cards || []).map(c => ({ ...c }));
  if (!cards.length && ja?.cards?.length) { cards = ja.cards.map(c => ({ ...c })); src = 'ja'; }
  else if (ja?.cards?.length) { const by = new Map(ja.cards.map(c => [lid3(c.localId), c])); for (const c of cards) { const j = by.get(lid3(c.localId)); if (!c.image && j?.image) { c.image = j.image; c._img = 'ja'; } if (!c._jaName && j) c._jaName = j.name; } }
  const fx = await asiaFile(jaId || id), ax = fx?.cards || null;
  const setName = d?.name || ja?.name || asiaEnName(idx, id) || id;
  if (ax) {
    for (const c of cards) { const t = ax[lid3(c.localId)]; if (!t) continue; if (!c.image) { c.image = 'tcgp:' + t[0]; c._img = 'tcgp'; } c._en ||= t[2]; if (Array.isArray(t[4])) c._dex ||= t[4]; }
    const have = new Set(cards.map(c => lid3(c.localId)));
    const sid = cards[0]?.id ? setOfId(cards[0].id) : (jaId || id);
    for (const [lid, t] of Object.entries(ax)) if (!have.has(lid)) cards.push({ ...virtualCard(sid, lid, t, setName), _added: 1 });
  }
  cards.sort((a, b) => String(a.localId).localeCompare(String(b.localId), 'en', { numeric: true }));
  if (!d && !ja && !cards.length) return null;
  const base = d || ja || {};
  const off = base.cardCount?.official || fx?.o || cards.length;
  return { ...base, id, name: setName, cards, cardCount: { total: Math.max(base.cardCount?.total || 0, cards.length), official: off }, _db: lang, _src: src, _en: asiaEnName(idx, id) || fx?.en || '', _added: cards.some(c => c._added), _virtual: !d?.cards?.length && !ja?.cards?.length };
}
// Carte absente de toutes les bases (chinois simplifié, produits rares…), ajoutée à la main : e.perso =
// { name, lang, code, num, off, dex, photo, ref: { id, db } }. ref = la même illustration dans une version connue : image et prix repère
let manPxP = null;
const manPx = () => manPxP ||= fetch('data/manual-prices.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).then(d => d?.cards || {}).catch(() => { manPxP = null; return {}; });
// Le prix de l'illustration choisie ne vaut que si elle est dans la même langue (cartes européennes : Cardmarket, toutes langues)
const persoSame = p => { const r = p.ref && (p.ref.db || baseLang()); return !!r && (r === p.lang || (INTL.includes(r) && INTL.includes(p.lang))); };
async function persoCard(p, id, force) {
  const px = (await manPx())[id.replace(/^perso-/, '')] || null;
  let r = null;
  if (p.ref) r = await (p.ref.db ? getCardIn(p.ref.id, p.ref.db, force) : getCard(p.ref.id, force)).catch(() => null);
  if (p.ref && !r) throw new Error('ref');
  return { id, localId: p.num || '', name: p.name, dexId: p.dex ? [p.dex] : r?.dexId, category: p.dex || r ? 'Pokémon' : 'x', rarity: r?.rarity || '', illustrator: r?.illustrator || '', image: r?.image || p.photo || '',
    pricing: persoSame(p) && r?.pricing || {}, _px: px, variants: r?.variants || { normal: true }, set: { id: '', name: p.code || 'Ajoutée à la main', cardCount: { official: p.off || null } }, _db: 'perso', _perso: p, _ref: r, _done: 1 };
}
async function getPerso(id, force) {
  const e = Object.values(S.coll).find(x => x.id === id && x.perso);
  return e ? persoCard(e.perso, id, force) : null;
}
// Une carte d'une autre base que celle de l'appli (anglaise, japonaise, coréenne…), complétée comme les françaises
async function getCardIn(id, db, force) {
  if (db === 'perso') return getPerso(id, force);
  if (!db || db === baseLang()) return getCard(id, force);
  if (!isAsia(db)) {
    const c = await api('/cards/' + encodeURIComponent(id), 12, force, db);
    if (c) c._db = db;
    return completeCard(c);
  }
  const sid = setOfId(id), lid = id.slice(id.lastIndexOf('-') + 1);
  const idx = await getAsiaIdx();
  // Extension sans cartes chez TCGdex (ajoutée par le robot) : inutile d'interroger la base
  const noBase = (idx.virtual || []).some(v => v.id.toLowerCase() === sid.toLowerCase());
  let c = noBase ? null : await api('/cards/' + encodeURIComponent(id), 24, force, db).catch(() => null);
  if (c) c = { ...c };
  if (!noBase && db !== 'ja' && (!c || !c.image || !hasPrice(c) || !c.dexId)) {
    const j = await api('/cards/' + encodeURIComponent(id), 24, force, 'ja').catch(() => null);
    if (!c && j) c = { ...j, _img: j.image ? 'ja' : '', _jaData: 1 };
    else if (c && j) { if (!c.image && j.image) { c.image = j.image; c._img = 'ja'; } if (!hasPrice(c) && hasPrice(j)) c.pricing = j.pricing; if (!c.dexId && j.dexId) c.dexId = j.dexId; c._jaName = j.name; }
  }
  const fx = await asiaFile(sid), t = fx?.cards?.[lid3(lid)];
  if (!c && t) c = virtualCard(sid, lid3(lid), t, asiaEnName(idx, sid) || sid);
  if (!c) return null;
  if (t) {
    if (!c.image) { c.image = 'tcgp:' + t[0]; c._img = 'tcgp'; }
    if (t[1] != null && !c.pricing?.tcgplayer) c.pricing = { ...(c.pricing || {}), tcgplayer: { normal: { marketPrice: t[1], productId: t[0] } } };
    c._en ||= t[2]; if (!c.dexId && Array.isArray(t[4])) c.dexId = t[4];
  }
  c._db = db; c._asia = 1; c._done = 1;
  c.rarity = rarJa(c.rarity);
  const en = asiaEnName(idx, c.set?.id || sid);
  c.set = { ...(c.set || { id: sid }), _native: c.set?.name || '', name: en || c.set?.name || sid };
  return c;
}

// ---------- Prix ----------
// Versions d'une carte. La base de cartes oublie souvent la reverse des extensions récentes :
// on complète avec les prix connus (TCGplayer « reverse-holofoil », Cardmarket « -holo »),
// et les 3 versions principales restent toujours sélectionnables. [clé, libellé, répertoriée ?]
function variantsOf(card) {
  const v = card?.variants || {}, tp = card?.pricing?.tcgplayer || {}, cm = card?.pricing?.cardmarket || {};
  const has = new Set();
  if (v.normal) has.add('normal'); if (v.holo) has.add('holo'); if (v.reverse) has.add('reverse'); if (v.firstEdition) has.add('firstEdition');
  if (tp.normal) has.add('normal'); if (tp.holofoil) has.add('holo'); if (tp['reverse-holofoil'] || tp.reverseHolofoil) has.add('reverse');
  if (['avg-holo', 'avg1-holo', 'avg7-holo', 'avg30-holo', 'low-holo'].some(k => num(cm[k]))) has.add('reverse');
  const out = [['normal', 'Normale'], ['reverse', 'Reverse'], ['holo', 'Holo']];
  if (has.has('firstEdition')) out.push(['firstEdition', '1re édition']);
  return out.map(([k, l]) => [k, l, has.has(k)]);
}
// Extensions où chaque carte n'existe qu'en une version (déjà brillante) : pas de choix normale / reverse / holo
const SINGLE_FINISH = /^30th/i;
function cardVars(card) {
  if (SINGLE_FINISH.test(card?.set?.id || card?.id || '')) return [['normal', 'Unique (brillante)', true]];
  return variantsOf(card);
}
const FINISH_HELP = 'Normale : aucune brillance · Reverse : cadre et fond brillants, illustration mate · Holo : illustration brillante';
function finishOf(ai) {
  const f = String(ai?.finish || '').toLowerCase();
  if (/reverse/.test(f) || ai?.reverse === true) return 'reverse';
  if (/holo/.test(f)) return 'holo';
  if (/normal/.test(f)) return 'normal';
  return null;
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
  p.tpEur = p.usd != null ? Math.round(p.usd * fxUsdEur() * 100) / 100 : null;
  // La « tendance » Cardmarket est parfois aberrante (ex. 0,02 € pour une carte vendue 0,55 €) : on privilégie les moyennes de ventes réelles
  let cmVal = p.avg7 ?? p.avg30 ?? p.avg1 ?? p.trend ?? p.avg ?? null;
  // Reverse sans prix Cardmarket propre (fréquent sur les extensions récentes) : le prix affiché serait celui de la normale
  if (variant === 'reverse' && cm && !['avg7', 'avg30', 'avg1', 'avg', 'trend'].some(k => num(cm[k + '-holo']))) cmVal = p.tpEur != null ? null : cmVal;
  // Dans la base de cartes, les versions spéciales (illustration rare, illustration spéciale…) de certaines extensions récentes
  // sont reliées au produit Cardmarket de la carte normale : on reconnaît le cas quand TCGplayer est 5 fois plus cher (et > 2 €)
  // … et l'inverse : une carte commune reliée à une version promo ou tamponnée bien plus chère (Cardmarket 5 fois plus cher, et > 2 €)
  if (p.tpEur != null && (cmVal == null || (p.tpEur >= 2 && p.tpEur > cmVal * 5) || (cmVal >= 2 && cmVal > p.tpEur * 5))) { p.value = p.tpEur; p.source = cmVal == null ? 'tp' : 'tp-fix'; }
  else { p.value = cmVal; p.source = cmVal == null ? null : 'cm'; }
  return p;
}
// Taux de change USD → EUR (BCE, mis à jour une fois par jour ; 0,92 par défaut)
const fxUsdEur = () => S.fx?.rate || 0.92;
async function loadFx() {
  try { S.fx = await idb.get('fx'); } catch {}
  if (S.fx?.day === today() || !navigator.onLine) return;
  try {
    const ctl = new AbortController(); setTimeout(() => ctl.abort(), 8000);
    const d = await (await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR', { signal: ctl.signal })).json();
    const rate = Number(d?.rates?.EUR);
    if (rate > 0.5 && rate < 1.5) { S.fx = { rate, day: today() }; idb.set('fx', S.fx); }
  } catch {}
}

// ---------- Collection ----------
// Clé d'un exemplaire : « id|version », plus « |langue » quand il n'est pas dans la langue de l'appli (cartes déjà enregistrées inchangées)
const ownedKey = (id, variant, lang) => id + '|' + variant + (lang && lang !== baseLang() ? '|' + lang : '');
// Calculs sur le classeur, refaits seulement quand il change
let memoV = -1, memo = {};
const collMemo = (k, fn) => { if (memoV !== S.collVer) { memo = {}; memoV = S.collVer; } return k in memo ? memo[k] : (memo[k] = fn()); };
// Vues dans la langue de l'appli : seules les cartes dans cette langue comptent (une carte anglaise ne complète pas l'extension française)
const ownedVars = () => collMemo('vars', () => { const m = new Map(); for (const e of Object.values(S.coll)) { if (!isBase(e)) continue; if (!m.has(e.id)) m.set(e.id, new Set()); m.get(e.id).add(e.variant); } return m; });
const VAR_SHORT = { reverse: 'R', holo: 'H', firstEdition: '1re' };
const ownedIds = () => collMemo('ids', () => { const m = new Map(); for (const e of Object.values(S.coll)) if (isBase(e)) m.set(e.id, (m.get(e.id) || 0) + e.qty); return m; });
// Exemplaires dans une langue donnée
const ownedIdsL = lang => lang === baseLang() ? ownedIds() : collMemo('ids:' + lang, () => { const m = new Map(); for (const e of Object.values(S.coll)) if (e.lang === lang) m.set(e.id, (m.get(e.id) || 0) + e.qty); return m; });
const ownedVarsL = lang => lang === baseLang() ? ownedVars() : collMemo('vars:' + lang, () => { const m = new Map(); for (const e of Object.values(S.coll)) { if (e.lang !== lang) continue; if (!m.has(e.id)) m.set(e.id, new Set()); m.get(e.id).add(e.variant); } return m; });
// Cartes que tu as seulement dans une autre langue (petite étiquette « EN »… sur les vignettes)
const altLangs = () => collMemo('alt', () => { const m = new Map(); for (const e of Object.values(S.coll)) { if (isBase(e) || e.db && isAsia(e.db)) continue; if (!m.has(e.id)) m.set(e.id, new Set()); m.get(e.id).add(langTag(e.lang)); } return m; });
// État des cartes (échelle Cardmarket). Cardmarket ne publie pas de prix par état : valeur d'une carte du classeur
// = prix Cardmarket × pourcentage de son état (estimations réglables dans Réglages)
const CONDS = [['MT', 'Mint'], ['NM', 'Near Mint'], ['EX', 'Excellent'], ['GD', 'Good'], ['LP', 'Light Played'], ['PL', 'Played'], ['PO', 'Poor']];
const COND_PCT = { MT: 100, NM: 100, EX: 85, GD: 65, LP: 50, PL: 35, PO: 20 };
const condOf = e => e?.cond || S.cond?.def || 'MT';
const condPct = c => { const v = Number(S.cond?.pct?.[c]); return v > 0 && v <= 100 ? v : COND_PCT[c] ?? 100; };
const condVal = (mkt, c) => mkt == null ? null : Math.round(mkt * condPct(c)) / 100;
const condLbl = c => (CONDS.find(x => x[0] === c) || [, c])[1];
// Valeur d'un exemplaire : ta valeur perso si tu en as mis une, sinon prix du marché × état
const setVal = e => { e.value = e.man != null ? e.man : condVal(e.mkt, condOf(e)); };
function applyCond() {
  for (const e of Object.values(S.coll)) { if (e.mkt === undefined) e.mkt = e.value ?? null; setVal(e); }
  saveColl(); recordTotal();
}
function collValue() { let v = 0, buy = 0, n = 0; for (const e of Object.values(S.coll)) { v += (e.value || 0) * e.qty; buy += (e.buy || 0) * e.qty; n += e.qty; } return { v, buy, n }; }
// Plus-value : seulement sur les cartes dont tu as noté le prix d'achat (une carte ajoutée sans prix d'achat ne compte pas)
function collGain() { let v = 0, buy = 0, k = 0; for (const e of Object.values(S.coll)) if (e.buy) { v += (e.value || 0) * e.qty; buy += e.buy * e.qty; k++; } return k ? { gain: v - buy, n: k } : null; }
function pushHist(arr, val) {
  if (val == null) return arr;
  const d = today();
  if (arr.length && arr[arr.length - 1][0] === d) arr[arr.length - 1][1] = val; else arr.push([d, val]);
  return arr.slice(-400);
}
// Prix d'un exemplaire selon sa langue. Cardmarket ne publie qu'un prix toutes langues confondues pour les cartes françaises,
// anglaises, allemandes… ; pour une carte anglaise, le prix TCGplayer (marché américain, cartes anglaises) est plus juste.
// Cartes japonaises : produit japonais de Cardmarket, sinon TCGplayer Japon (repère pour les coréennes, chinoises…)
function priceFor(card, variant, lang) {
  const p = priceOf(card, variant);
  if (card?._perso && p.value == null && card._px) { p.value = Math.round(card._px.usd * fxUsdEur() * 100) / 100; p.source = 'rel'; }
  if (card?._asia || card?._perso) return p;
  if (lang === 'en' && p.source === 'cm' && p.tpEur != null) { p.cmValue = p.value; p.value = p.tpEur; p.source = 'tp-en'; }
  return p;
}
function upsert(card, variant, patch, lang) {
  lang = lang && lang !== baseLang() ? lang : '';
  const k = ownedKey(card.id, variant, lang);
  const p = priceFor(card, variant, lang || baseLang());
  const e = S.coll[k] || { key: k, id: card.id, variant, qty: 0, buy: null, added: Date.now(), hist: [] };
  if (lang) e.lang = lang;
  if (card._db && card._db !== baseLang()) e.db = card._db;
  const asia = !!card._asia;
  Object.assign(e, { name: asia ? frNameOf(card, card._db) : card.name, setId: card.set?.id, setName: card.set?.name, localId: card.localId, official: card.set?.cardCount?.official, image: card.image || '', rarity: card.rarity || '', value: p.value, upd: Date.now(), dex: dexOf(card), cat: card.category || '' }, patch);
  if (card._perso) e.perso = card._perso;
  if (asia) { e.orig = card.name || ''; if (card._en) e.en = card._en; }
  e.hist = pushHist(e.hist || [], p.value);
  e.mkt = p.value; setVal(e);
  if (e.qty <= 0) delete S.coll[k]; else S.coll[k] = e;
  saveColl(); recordTotal();
}
function recordTotal() { S.totals = pushHist(S.totals, Math.round(collValue().v * 100) / 100); saveTotals(); }

// Valeur du classeur jour après jour « à cartes constantes » : tes cartes d'aujourd'hui, au prix de chaque jour.
// Ajouter ou retirer une carte ne fait pas bouger la courbe : seules les variations de prix la font bouger.
// Avant le premier prix connu d'une carte, on garde ce premier prix.
function priceCurve() {
  return collMemo('curve:' + today() + ':' + (S.lastRefresh || 0), () => {
    const t0 = today();
    const series = Object.values(S.coll).filter(e => e.qty > 0).map(e => {
      const h = (e.hist || []).filter(x => x && x[1] != null && x[1] > 0 && x[0] < t0);
      // Un saut de plus de ×4 d'un jour à l'autre est une correction de prix (version de carte mal reliée…), pas le marché :
      // les jours d'avant reprennent le prix corrigé
      let start = 0;
      const now = e.mkt ?? e.value;
      for (let i = h.length - 1; i >= 0; i--) { const a = h[i][1], b = i + 1 < h.length ? h[i + 1][1] : now; if (b > 0 && (a > b * 4 || b > a * 4)) { start = i + 1; break; } }
      return { e, h: h.slice(start), now };
    });
    const days = new Set([t0]);
    for (const s of series) for (const [d] of s.h) days.add(d);
    const sorted = [...days].sort(), pos = series.map(() => 0), out = [];
    for (const d of sorted) {
      let tot = 0;
      series.forEach((s, k) => {
        const { e, h } = s;
        let mkt = s.now;
        if (d < t0 && h.length) { while (pos[k] + 1 < h.length && h[pos[k] + 1][0] <= d) pos[k]++; mkt = h[pos[k]][1]; }
        const v = e.man != null ? e.man : condVal(mkt, condOf(e));
        tot += (v || 0) * e.qty;
      });
      out.push([d, Math.round(tot * 100) / 100]);
    }
    return out;
  });
}
// Variation des prix de tes cartes sur n jours (sans l'effet des ajouts)
function curveChange(n) {
  const c = priceCurve(); if (c.length < 2) return null;
  const ref = [...c].reverse().find(t => t[0] <= daysAgo(n));
  return ref ? pct(c[c.length - 1][1], ref[1]) : null;
}

let refreshing = false;
async function refreshPrices(force = false, onProg) {
  if (refreshing || !navigator.onLine) return;
  // Une carte par base de cartes (française, anglaise, japonaise…), pour tous ses exemplaires
  const groups = new Map();
  for (const e of Object.values(S.coll)) { const k = (e.db || '') + '\u0001' + e.id; if (!groups.has(k)) groups.set(k, { id: e.id, db: e.db || '' }); }
  const ids = [...groups.values()];
  if (!ids.length) return;
  refreshing = true;
  let done = 0;
  const queue = ids.slice();
  const worker = async () => {
    while (queue.length) {
      const { id, db } = queue.shift();
      try {
        const card = db ? await getCardIn(id, db, force) : await getCard(id, force);
        if (card) for (const e of Object.values(S.coll).filter(e => e.id === id && (e.db || '') === db)) {
          const p = priceFor(card, e.variant, langOf(e));
          e.mkt = p.value; setVal(e); e.upd = Date.now(); e.hist = pushHist(e.hist || [], p.value);
          e.rarity = card.rarity || e.rarity; e.image = card.image || e.image;
          if (Array.isArray(card.dexId) || !Array.isArray(e.dex)) e.dex = dexOf(card); e.cat = card.category || e.cat;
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
async function cardHistory(card, variant, days, lang) {
  const setId = setIdOf(card);
  const idx = await getHistIndex();
  const pts = new Map();
  // Relevés du robot : cartes françaises (et mêmes cartes dans les autres langues européennes, hors prix anglais TCGplayer)
  if (!card._asia && idx?.sets?.includes(setId)) {
    const months = monthsBack(days).filter(m => !idx.start || m >= idx.start.slice(0, 7));
    const files = await Promise.all(months.map(m => histMonth(setId, m)));
    const useTp = priceFor(card, variant, lang || baseLang()).source?.startsWith('tp');
    const key = variant === 'reverse' ? 'r' : 'n', fx = fxUsdEur();
    for (const f of files) {
      const c = f?.cards?.[card.id]; if (!c) continue;
      f.days.forEach((d, i) => {
        const v = useTp ? (c.u?.[i] != null ? Math.round(c.u[i] * fx * 100) / 100 : null) : (c[key]?.[i] ?? (key === 'r' ? null : c.n?.[i]));
        if (v != null) pts.set(d, v);
      });
    }
  }
  // Ton suivi local (jours où l'appli a été ouverte)
  const e = S.coll[ownedKey(card.id, variant, lang)];
  for (const [d, v] of e?.hist || []) if (v != null && !pts.has(d)) pts.set(d, v);
  // Repères Cardmarket si l'historique est encore court
  const p = priceFor(card, variant, lang || baseLang());
  if (pts.size < 5 && p.source === 'cm') for (const [d, v] of [[daysAgo(30), p.avg30], [daysAgo(7), p.avg7], [daysAgo(1), p.avg1]]) if (v != null && !pts.has(d)) pts.set(d, v);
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
const blobB64 = b => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.readAsDataURL(b); });
function parseJson(t) {
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf('{'), z = t.lastIndexOf('}');
  if (a >= 0 && z > a) { try { return JSON.parse(t.slice(a, z + 1)); } catch {} }
  throw { code: 'json' };
}
// Modèles testés : les « lite » répondent en 1 à 3 s et lisent bien le numéro imprimé ;
// certains modèles « flash » réfléchissent très longtemps (plus de 40 s), d'autres ne sont plus ouverts aux nouveaux comptes.
const AI_PREFS = {
  id: ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-flash-latest'],
  grade: ['gemini-3.5-flash', 'gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-latest']
};
const AI_TIMEOUT = { id: 25000, grade: 70000, probe: 12000 };
let aiNames = null, aiNamesKey = '';
async function aiModels(force = false) {
  if (aiNames && aiNamesKey === S.gkey && !force) return aiNames;
  let r;
  try { r = await fetch(`${GBASE}/models?pageSize=1000&key=${encodeURIComponent(S.gkey)}`); } catch { throw { code: 'net' }; }
  if (!r.ok) throw gErr(r.status, await r.text().catch(() => ''));
  const { models = [] } = await r.json();
  aiNames = models.filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace(/^models\//, ''));
  aiNamesKey = S.gkey;
  return aiNames;
}
async function aiOrder(task) {
  const names = await aiModels();
  const extra = names.filter(n => /flash-lite/.test(n) && !/(image|tts|audio|live|embed|preview)/.test(n));
  const remembered = (S.gmodels || {})[task];
  const order = [...new Set([remembered, ...AI_PREFS[task], ...extra])].filter(n => n && names.includes(n));
  if (!order.length) throw { code: 'nomodel' };
  return order;
}
async function callModel(model, parts, timeout) {
  const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), timeout);
  let r;
  try {
    r = await fetch(`${GBASE}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(S.gkey)}`, {
      method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json', temperature: 0.1 } })
    });
  } catch (e) { clearTimeout(to); throw { code: ctl.signal.aborted ? 'timeout' : 'net', model }; }
  if (!r.ok) { clearTimeout(to); const e = gErr(r.status, await r.text().catch(() => '')); e.model = model; throw e; }
  const d = await r.json().catch(() => null);
  clearTimeout(to);
  const txt = (d?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  if (!txt) throw { code: 'empty', model };
  return parseJson(txt);
}
async function gemini(prompt, blobs, task = 'id') {
  if (!S.gkey) throw { code: 'nokey' };
  const parts = [{ text: prompt }];
  for (const b of blobs) parts.push({ inline_data: { mime_type: 'image/jpeg', data: await blobB64(b) } });
  let last = null;
  for (const m of (await aiOrder(task)).slice(0, 4)) {
    try {
      const out = await callModel(m, parts, AI_TIMEOUT[task]);
      if ((S.gmodels || {})[task] !== m) { S.gmodels = { ...(S.gmodels || {}), [task]: m }; idb.set('gmodels', S.gmodels); }
      S.gmodel = (S.gmodels.id || m); 
      return out;
    } catch (e) {
      last = e;
      if (e.code === 'badkey' || e.code === 'quota') throw e;
      // modèle lent, indisponible ou réponse vide : on passe au suivant
    }
  }
  throw last || { code: 'http' };
}
// Vérifie la clé et trouve un modèle qui répond vite (appelé à l'enregistrement de la clé)
async function geminiModel() {
  await aiModels(true);
  let last = null;
  for (const m of (await aiOrder('id')).slice(0, 4)) {
    try { await callModel(m, [{ text: 'Réponds uniquement {"ok":true}' }], AI_TIMEOUT.probe); S.gmodels = { ...(S.gmodels || {}), id: m }; S.gmodel = m; idb.set('gmodels', S.gmodels); idb.set('gmodel', m); return m; }
    catch (e) { last = e; if (e.code === 'badkey' || e.code === 'quota') throw e; }
  }
  throw last || { code: 'nomodel' };
}
const aiMsg = e => ({
  nokey: 'Ajoute ta clé Gemini gratuite dans Réglages pour le pré-grading.',
  badkey: 'Clé Gemini refusée. Vérifie-la dans Réglages.',
  quota: 'Quota Gemini gratuit atteint pour le moment. Réessaie dans une minute.',
  net: 'Pas de connexion à l\'IA.',
  json: 'Réponse de l\'IA illisible, réessaie.',
  empty: 'L\'IA n\'a rien répondu (photo refusée ?). Réessaie avec une autre photo.',
  nomodel: 'Aucun modèle Gemini compatible sur ta clé.',
  timeout: 'L\'IA a mis trop de temps à répondre. Réessaie (réseau lent ?).'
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


// ---------- Données Pokédex (PokéAPI, voir data/LICENSE-pokeapi.txt) ----------
let dexP = null, dexIdx = null;
const getDex = () => dexP ||= fetch('data/dex.json').then(r => r.ok ? r.json() : null).then(d => {
  if (d?.species) dexIdx = d.species.map((s, n) => s && { n, k: normName(s[0]) }).filter(x => x && x.k.length >= 2).sort((a, b) => b.k.length - a.k.length);
  return d;
}).catch(() => { dexP = null; return null; });
const normName = s => String(s || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[‐-―−-]/g, ' ').replace(/[^a-z0-9♀♂]+/g, ' ').trim();
let DEX = null; // données chargées (synchrone une fois prêtes)
function dexInfo(n) {
  const s = DEX?.species?.[n]; if (!s) return null;
  return { n, fr: s[0], en: s[1], genus: s[2], gen: s[3], types: s[4].map(i => ({ k: DEX.types[i], fr: DEX.typesFr[i] })), h: s[5] / 10, w: s[6] / 10, flag: s[7] };
}
// Numéros de Pokédex d'une carte : champ dexId de la base de cartes, sinon reconnaissance par le nom
function dexOf(card) {
  if (Array.isArray(card?.dexId) && card.dexId.length) return card.dexId.filter(n => Number.isInteger(n));
  if (card?.category && !/^pok[eé]mon$/i.test(card.category)) return [];
  // Carte étrangère : nom japonais, coréen… ou anglais
  if (card?._asia) { const d = matchDexL(card.name, card._db); return d.length ? d : matchDexL(card._en, 'en'); }
  if (card?._db === 'en') return matchDexL(card.name, 'en');
  return matchDex(card?.name);
}
function matchDex(name) {
  if (!dexIdx || !name) return [];
  const s = ' ' + normName(name) + ' ';
  for (const { n, k } of dexIdx) if (s.includes(' ' + k + ' ')) return [n];
  return [];
}
const entryDex = e => (Array.isArray(e.dex) ? e.dex : (e.cat && e.cat !== 'Pokémon') ? [] : matchDex(e.name));
const TYPE_COLORS = { normal: '#a8a77a', fire: '#ee8130', water: '#6390f0', grass: '#7ac74c', electric: '#f7d02c', ice: '#96d9d6', fighting: '#c22e28', poison: '#a33ea1', ground: '#e2bf65', flying: '#a98ff3', psychic: '#f95587', bug: '#a6b91a', rock: '#b6a136', ghost: '#735797', dragon: '#6f35fc', dark: '#705746', steel: '#b7b7ce', fairy: '#d685ad' };
const TYPES_FR = [['normal', 'Normal'], ['fire', 'Feu'], ['water', 'Eau'], ['grass', 'Plante'], ['electric', 'Électrik'], ['ice', 'Glace'], ['fighting', 'Combat'], ['poison', 'Poison'], ['ground', 'Sol'], ['flying', 'Vol'], ['psychic', 'Psy'], ['bug', 'Insecte'], ['rock', 'Roche'], ['ghost', 'Spectre'], ['dragon', 'Dragon'], ['dark', 'Ténèbres'], ['steel', 'Acier'], ['fairy', 'Fée']];

// ---------- Pack graphique ----------
// Les images du pack sont fournies par l'utilisateur (fichiers sur l'appareil ou adresses de son choix).
// Rien n'est stocké dans le dépôt. Chaque emplacement vide affiche le design de base.
const PACK_SLOTS = [
  { k: 'ui.logo', g: 'Interface', l: 'Logo du bandeau', h: 'Carré ou horizontal, fond transparent conseillé' },
  { k: 'ui.loader', g: 'Interface', l: 'Icône de chargement', h: 'Tourne pendant les chargements' },
  { k: 'ui.bg', g: 'Interface', l: 'Fond d\'écran', h: 'Affiché en léger filigrane derrière l\'appli' },
  { k: 'ui.owned', g: 'Interface', l: 'Badge « carte possédée »', h: 'Petit, à côté du nombre d\'exemplaires' },
  { k: 'ui.setdone', g: 'Interface', l: 'Badge « set complété »' },
  { k: 'ui.empty', g: 'Interface', l: 'Image du classeur vide' },
  { k: 'tab.scan', g: 'Onglets', l: 'Scanner' }, { k: 'tab.classeur', g: 'Onglets', l: 'Classeur' },
  { k: 'tab.extensions', g: 'Onglets', l: 'Extensions' }, { k: 'tab.reglages', g: 'Onglets', l: 'Réglages' },
  { k: 'deco.scan', g: 'Décor des sections', l: 'Bouton photo du Scanner' },
  { k: 'deco.classeur', g: 'Décor des sections', l: 'Titre « Mes cartes »' },
  { k: 'deco.pokemon', g: 'Décor des sections', l: 'Titres « Pokédex » et « Par Pokémon »' },
  { k: 'deco.sets', g: 'Décor des sections', l: 'Titres des extensions' },
  { k: 'deco.grade', g: 'Décor des sections', l: 'Titre « Pré-grading »' },
  { k: 'pkm.sprite', g: 'Pokémon', l: 'Sprite', t: 1, h: 'Modèle d\'adresse avec {dex}, ou fichiers numérotés (25.png…)' },
  { k: 'pkm.shiny', g: 'Pokémon', l: 'Sprite chromatique', t: 1, h: 'Modèle avec {dex}, ou fichiers dans un dossier « shiny »' },
  { k: 'pkm.art', g: 'Pokémon', l: 'Illustration grand format', t: 1, h: 'Modèle avec {dex}, ou fichiers dans un dossier « art »' },
  ...TYPES_FR.map(([k, fr]) => ({ k: 'type.' + k, g: 'Types', l: fr }))
];
const SLOT = Object.fromEntries(PACK_SLOTS.map(s => [s.k, s]));
const SPRITE_VARIANTS = { 'pkm.sprite': 'sprite', 'pkm.shiny': 'shiny', 'pkm.art': 'art' };
const P = { conf: { name: '', pixel: false, slots: {} }, urls: {}, local: { sprite: [], shiny: [], art: [] }, spr: new Map() };
const okUrl = u => typeof u === 'string' && (/^https:\/\/[^\s"'<>]+$/i.test(u) || /^blob:/.test(u) || /^data:image\/(png|jpe?g|gif|webp|svg\+xml|avif);/i.test(u)) ? u : '';
const cssUrl = u => `url("${String(u).replace(/["\\\n\r]/g, c => '\\' + c.charCodeAt(0).toString(16) + ' ')}")`;

async function loadPack() {
  for (const u of Object.values(P.urls)) if (u.startsWith('blob:')) URL.revokeObjectURL(u);
  for (const u of P.spr.values()) if (u.startsWith('blob:')) URL.revokeObjectURL(u);
  P.urls = {}; P.spr = new Map();
  try {
    P.conf = (await idb.get('pack')) || { name: '', pixel: false, slots: {} };
    P.local = (await idb.get('packsprites')) || { sprite: [], shiny: [], art: [] };
    for (const [k, s] of Object.entries(P.conf.slots || {})) {
      if (!SLOT[k]) continue;
      if (s.kind === 'url' && okUrl(s.v)) P.urls[k] = s.v;
      if (s.kind === 'file') { const b = await idb.get('packfile:' + k); if (b instanceof Blob) P.urls[k] = URL.createObjectURL(b); }
    }
  } catch {}
}
const savePackConf = () => idb.set('pack', P.conf);
const packUrl = k => P.urls[k] && !SLOT[k]?.t ? P.urls[k] : '';
// Image d'un emplacement, avec repli sur le design de base si l'image ne charge pas
function slotHtml(k, fallback = '', cls = '') {
  const u = packUrl(k);
  return u ? `<img class="pk ${cls}" src="${esc(u)}" alt="" decoding="async"><span class="pkfb" hidden>${fallback}</span>` : fallback;
}
const hic = (k, icon) => slotHtml(k, ic(icon), 'hpk');
function fillTemplate(t, n) {
  const d = dexInfo(n);
  return t.replace(/\{dex\}/g, n).replace(/\{dex3\}/g, String(n).padStart(3, '0')).replace(/\{dex4\}/g, String(n).padStart(4, '0'))
    .replace(/\{name\}/g, d?.en || '').replace(/\{name_fr\}/g, d ? normName(d.fr).replace(/ /g, '-') : '');
}
const hasSprites = v => (P.local[SPRITE_VARIANTS[v]] || []).length > 0 || !!P.conf.slots?.[v]?.v;
// Prépare les adresses des sprites (fichiers locaux chargés depuis l'appareil, ou modèle d'adresse)
async function ensureSprites(v, nums) {
  const kind = SPRITE_VARIANTS[v], local = new Set(P.local[kind] || []);
  await Promise.all(nums.map(async n => {
    const key = kind + ':' + n;
    if (P.spr.has(key)) return;
    if (local.has(n)) { const b = await idb.get('packsprite:' + key).catch(() => null); if (b instanceof Blob) { P.spr.set(key, URL.createObjectURL(b)); return; } }
    const t = P.conf.slots?.[v]?.kind === 'url' ? P.conf.slots[v].v : '';
    const u = t ? okUrl(fillTemplate(t, n)) : '';
    P.spr.set(key, u);
  }));
}
const spriteSrc = (v, n) => P.spr.get(SPRITE_VARIANTS[v] + ':' + n) || '';
// Disque coloré (design de base) quand aucun sprite n'est fourni
function dexDisc(d, size = 64) {
  const c1 = TYPE_COLORS[d?.types?.[0]?.k] || '#8a8fb0', c2 = TYPE_COLORS[d?.types?.[1]?.k] || c1;
  return `<span class="disc" style="--s:${size}px;background:linear-gradient(135deg,${c1},${c2})">#${String(d?.n ?? '?').padStart(3, '0')}</span>`;
}
function spriteHtml(v, d, size = 64) {
  const u = d && spriteSrc(v, d.n);
  return u ? `<img class="pk sprite" src="${esc(u)}" alt="${esc(d.fr)}" style="--s:${size}px" decoding="async"><span class="pkfb" hidden>${dexDisc(d, size)}</span>` : dexDisc(d, size);
}
function typeChips(d) {
  return (d?.types || []).map(t => { const u = packUrl('type.' + t.k); return `<span class="tchip" style="--tc:${TYPE_COLORS[t.k] || '#888'}">${u ? `<img class="pk" src="${esc(u)}" alt="">` : ''}${esc(t.fr)}</span>`; }).join('');
}

// Applique les éléments globaux (logo, onglets, fond, chargement, pixel art)
const TAB_DEFAULT = new Map();
function applyPackGlobals() {
  const logo = $('#brandLogo');
  if (logo) logo.src = packUrl('ui.logo') || 'icons/icon-192.png';
  document.querySelectorAll('.tabs a').forEach(a => {
    if (!TAB_DEFAULT.has(a)) TAB_DEFAULT.set(a, a.querySelector('svg')?.outerHTML || '');
    const u = packUrl('tab.' + a.dataset.tab);
    const holder = a.querySelector('svg, .tabimg');
    if (holder) holder.outerHTML = u ? `<img class="pk tabimg" src="${esc(u)}" alt="">` : TAB_DEFAULT.get(a);
  });
  const root = document.documentElement;
  const bg = packUrl('ui.bg'), ld = packUrl('ui.loader');
  root.classList.toggle('has-bg', !!bg); root.style.setProperty('--pack-bg', bg ? cssUrl(bg) : 'none');
  root.classList.toggle('has-loader', !!ld); root.style.setProperty('--pack-loader', ld ? cssUrl(ld) : 'none');
  root.classList.toggle('pixel', !!P.conf.pixel);
}
// Une image du pack qui ne charge pas : on affiche le repli prévu
document.addEventListener('error', ev => {
  const t = ev.target;
  if (!(t instanceof HTMLImageElement)) return;
  if (t.id === 'brandLogo' && !t.src.endsWith('icons/icon-192.png')) { t.src = 'icons/icon-192.png'; return; }
  if (t.classList.contains('tabimg')) { const a = t.closest('a'); if (a && TAB_DEFAULT.get(a)) t.outerHTML = TAB_DEFAULT.get(a); return; }
  if (t.classList.contains('pk')) { t.hidden = true; const fb = t.nextElementSibling; if (fb?.classList.contains('pkfb')) fb.hidden = false; }
}, true);

// --- Import / export du pack ---
let jszipP = null;
const loadJSZip = () => jszipP ||= new Promise((ok, ko) => {
  if (window.JSZip) return ok(window.JSZip);
  const s = document.createElement('script');
  s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
  s.onload = () => ok(window.JSZip); s.onerror = () => { jszipP = null; ko(new Error('jszip')); };
  document.head.append(s);
});
const IMG_EXT = /\.(png|jpe?g|gif|webp|svg|avif)$/i;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif' };
const ALIASES = { logo: 'ui.logo', loader: 'ui.loader', chargement: 'ui.loader', loading: 'ui.loader', fond: 'ui.bg', background: 'ui.bg', bg: 'ui.bg', wallpaper: 'ui.bg', owned: 'ui.owned', possede: 'ui.owned', possedee: 'ui.owned', setdone: 'ui.setdone', complet: 'ui.setdone', complete: 'ui.setdone', empty: 'ui.empty', vide: 'ui.empty' };
const TYPE_ALIAS = Object.fromEntries(TYPES_FR.flatMap(([k, fr]) => [[k, 'type.' + k], [normName(fr).replace(/ /g, ''), 'type.' + k]]));
function classify(path) {
  const parts = path.toLowerCase().split('/').filter(Boolean);
  const file = parts.pop() || '', base = file.replace(IMG_EXT, '');
  const dirs = parts.join('/');
  const variant = /shiny|chroma/.test(dirs + ' ' + base) ? 'shiny' : /\bart|artwork|official|illustration/.test(dirs) ? 'art' : 'sprite';
  const m = base.match(/^(\d{1,4})(?:[^0-9].*)?$/);
  if (m && +m[1] >= 1 && +m[1] <= 2000) return { sprite: variant, n: +m[1] };
  const key = base.replace(/[\s_-]+/g, '.');
  const k2 = (dirs.includes('tab') ? 'tab.' : dirs.includes('type') ? 'type.' : dirs.includes('deco') ? 'deco.' : '') + key;
  for (const c of [key, k2, 'tab.' + key.replace(/^tab\.?/, ''), 'deco.' + key.replace(/^deco\.?/, '')]) if (SLOT[c] && !SLOT[c].t) return { slot: c };
  if (ALIASES[key.replace(/\./g, '')]) return { slot: ALIASES[key.replace(/\./g, '')] };
  const tk = TYPE_ALIAS[normName(base.replace(/^type[\s._-]*/, '')).replace(/ /g, '')];
  if (tk) return { slot: tk };
  return null;
}
async function dataUrlToBlob(u) { return (await fetch(u)).blob(); }
async function setSlotFile(k, blob) {
  await idb.set('packfile:' + k, blob);
  P.conf.slots[k] = { kind: 'file' };
}
async function addLocalSprite(kind, n, blob) {
  await idb.set('packsprite:' + kind + ':' + n, blob);
  const arr = new Set(P.local[kind] || []); arr.add(n); P.local[kind] = [...arr].sort((a, b) => a - b);
}
async function importPackFiles(files, onProg) {
  const items = []; let manifest = null;
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      const JSZip = await loadJSZip();
      const zip = await JSZip.loadAsync(f);
      for (const [path, entry] of Object.entries(zip.files)) {
        if (entry.dir || /(^|\/)(__MACOSX|\.)/.test(path)) continue;
        if (/(^|\/)pack\.json$/i.test(path)) { try { manifest = { data: JSON.parse(await entry.async('string')), zip }; } catch {} continue; }
        if (IMG_EXT.test(path)) items.push({ path, get: async () => new Blob([await entry.async('arraybuffer')], { type: MIME[path.split('.').pop().toLowerCase()] || 'image/png' }) });
      }
    } else if (/\.json$/i.test(f.name)) {
      try { manifest = { data: JSON.parse(await f.text()) }; } catch { throw new Error('json'); }
    } else if (f.type.startsWith('image/') || IMG_EXT.test(f.name)) {
      items.push({ path: f.webkitRelativePath || f.name, get: async () => f });
    }
  }
  let slots = 0, sprites = 0; const ignored = [];
  if (manifest) {
    const m = manifest.data || {};
    if (m.format && m.format !== 'pokeloupe-pack') throw new Error('format');
    if (typeof m.name === 'string') P.conf.name = m.name.slice(0, 60);
    if (typeof m.pixelArt === 'boolean') P.conf.pixel = m.pixelArt;
    for (const [k, v] of Object.entries(m.slots || {})) {
      if (v === '' || v == null) continue;
      if (!SLOT[k]) { ignored.push(k); continue; }
      if (typeof v === 'string' && okUrl(v.replace(/\{(dex|dex3|dex4|name|name_fr)\}/g, '1'))) { P.conf.slots[k] = { kind: 'url', v }; await idb.del('packfile:' + k); slots++; }
      else if (v && typeof v.data === 'string' && okUrl(v.data) && !SLOT[k].t) { await setSlotFile(k, await dataUrlToBlob(v.data)); slots++; }
      else if (v && typeof v.file === 'string' && manifest.zip?.file(v.file) && !SLOT[k].t) { const e = manifest.zip.file(v.file); await setSlotFile(k, new Blob([await e.async('arraybuffer')], { type: MIME[v.file.split('.').pop().toLowerCase()] || 'image/png' })); slots++; }
      else ignored.push(k);
    }
    for (const [kind, map] of Object.entries(m.localSprites || {})) {
      if (!['sprite', 'shiny', 'art'].includes(kind)) continue;
      for (const [n, u] of Object.entries(map || {})) if (/^\d+$/.test(n) && okUrl(u) && u.startsWith('data:')) { await addLocalSprite(kind, +n, await dataUrlToBlob(u)); sprites++; }
    }
  }
  let i = 0;
  for (const it of items) {
    onProg?.(++i, items.length);
    const c = classify(it.path);
    if (!c) { ignored.push(it.path.split('/').pop()); continue; }
    const blob = await it.get();
    if (blob.size > 8e6) { ignored.push(it.path.split('/').pop() + ' (trop lourde)'); continue; }
    if (c.slot) { await setSlotFile(c.slot, blob); slots++; }
    else { await addLocalSprite(c.sprite, c.n, blob); sprites++; }
  }
  await savePackConf(); await idb.set('packsprites', P.local);
  return { slots, sprites, ignored };
}
const blobToDataUrl = b => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(b); });
async function exportPack() {
  const out = { format: 'pokeloupe-pack', version: 1, name: P.conf.name || 'Mon pack', pixelArt: !!P.conf.pixel, slots: {}, localSprites: {} };
  for (const [k, s] of Object.entries(P.conf.slots || {})) {
    if (s.kind === 'url') out.slots[k] = s.v;
    if (s.kind === 'file') { const b = await idb.get('packfile:' + k); if (b) out.slots[k] = { data: await blobToDataUrl(b) }; }
  }
  for (const kind of ['sprite', 'shiny', 'art']) for (const n of P.local[kind] || []) {
    const b = await idb.get('packsprite:' + kind + ':' + n); if (!b) continue;
    (out.localSprites[kind] ||= {})[n] = await blobToDataUrl(b);
  }
  return new Blob([JSON.stringify(out)], { type: 'application/json' });
}
async function resetPack(keys) {
  const all = keys || Object.keys(P.conf.slots || {});
  for (const k of all) { delete P.conf.slots[k]; await idb.del('packfile:' + k); }
  if (!keys) {
    for (const kind of ['sprite', 'shiny', 'art']) for (const n of P.local[kind] || []) await idb.del('packsprite:' + kind + ':' + n);
    P.local = { sprite: [], shiny: [], art: [] }; P.conf = { name: '', pixel: false, slots: {} };
    await idb.set('packsprites', P.local);
  }
  await savePackConf();
}
async function refreshPack() { await loadPack(); applyPackGlobals(); }

// ---------- Rendu de cartes ----------
function tileHtml(c, { owned = 0, miss = false, variant = '', db = '', lang = '', vars = null } = {}) {
  const im = imgOf(c);
  const vs = owned ? [...(vars || (lang ? ownedVarsL(lang) : ownedVars()).get(c.id) || [])].map(v => VAR_SHORT[v]).filter(Boolean).join('+') : '';
  // Dans les vues de la langue de l'appli : étiquette des langues dans lesquelles tu as la carte, si tu ne l'as pas dans celle-ci
  const alt = !owned && !lang ? [...(altLangs().get(c.id) || [])].join(' ') : '';
  const attrs = (variant ? ` data-variant="${esc(variant)}"` : '') + (db ? ` data-db="${esc(db)}"` : '') + (lang ? ` data-lang="${esc(lang)}"` : '');
  return `<button class="tile${miss ? ' miss' : ''}" data-card="${esc(c.id)}"${attrs}><div class="im">${im ? `<img loading="lazy" src="${esc(im)}" alt="">` : ''}</div>${owned ? `<span class="badge">${ownedBadgeImg()}×${owned}${vs ? ' ' + vs : ''}</span>` : alt ? `<span class="badge altl" title="Tu l'as dans une autre langue">${esc(alt)}</span>` : ''}<span class="t">${esc(c._title || c.name)}</span><span class="n">${esc(c.localId ?? '')}</span></button>`;
}

// ---------- Vues ----------
const view = $('#view');
const routes = { scan: viewScan, classeur: viewColl, extensions: viewSets, actu: (...a) => viewNews(...a), reglages: viewSettings, designs: (...a) => viewDesigns(...a), pokemon: (...a) => viewPokemon(...a) };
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
  const tab = h.startsWith('set-') || h === 'designs' || h === 'pokemon' ? 'extensions' : h;
  document.querySelectorAll('.tabs a').forEach(a => { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  window.scrollTo(0, 0);
  if (h.startsWith('set-')) { const m = h.slice(4).match(/^(.*)@([a-z-]+)$/); return m && m[2] !== baseLang() ? viewSetIn(m[1], m[2]) : viewSet(m ? m[1] : h.slice(4)); }
  (routes[h] || viewColl)();
}

// --- Scanner / recherche ---
function viewScan() {
  $('#title').textContent = 'Scanner';
  view.innerHTML = `
  <button type="button" class="bigscan" id="liveGo" style="width:100%"><span id="scanFan"></span><span class="camball">${slotHtml('deco.scan', ic('camera'), 'campk')}</span><strong>Scan en direct</strong><span class="muted">Passe tes cartes devant la caméra, une par une : nom, extension et prix s'affichent</span></button>
  <p class="small" style="margin:12px 2px 6px">Langue de tes cartes</p>
  ${scanLangHtml()}
  <label class="btn phbtn" id="drop"><input type="file" accept="image/*" id="shot" aria-label="Choisir ou prendre une photo de carte">${ic('camera')} Depuis une photo</label>
  <div id="shotPrev" hidden></div>
  <div class="status warn" id="aiSt" role="status" hidden></div>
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
  <button type="button" class="sm" data-manual style="width:100%;margin-top:10px">${ic('plus')} Carte introuvable ? Ajoute-la à la main</button>
  <h2 id="resTitle" class="h" hidden>Résultats</h2>
  <div class="grid" id="res"></div>
  <h2 class="h">${hic('deco.grade', 'grade')} Pré-grading (IA)</h2>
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
  $('#liveGo').addEventListener('click', openLive);
  bindScanLangs(view);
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
async function ocrNumber(url, onStep) {
  const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
  const T = await loadTesseract();
  if (!ocrWorker) {
    ocrWorker = await T.createWorker('eng');
    // Texte épars (le numéro est isolé), chiffres et « / » seulement
    await ocrWorker.setParameters({ tessedit_char_whitelist: '0123456789/', tessedit_pageseg_mode: '11', preserve_interword_spaces: '1' });
  }
  const W = img.naturalWidth, H = img.naturalHeight;
  // La carte n'occupe pas toujours toute la photo (classeur, table…) : on balaie des bandes du bas vers le milieu,
  // en entier puis par moitiés (texte plus grand pour l'OCR)
  const passes = [];
  for (const top of [0.82, 0.70, 0.58, 0.46, 0.34]) passes.push([0, 1, top, 0.2]);
  for (const top of [0.80, 0.66, 0.52]) { passes.push([0, 0.55, top, 0.18]); passes.push([0.45, 1, top, 0.18]); }
  const rx = /(\d{1,3})\s*\/\s*(\d{2,3})/;
  for (let i = 0; i < passes.length; i++) {
    const [x0, x1, top, h] = passes[i];
    onStep?.(i + 1, passes.length);
    const sx = W * x0, sw = W * (x1 - x0), sy = H * top, sh = Math.min(H - sy, H * h);
    const scale = Math.max(1, Math.min(3, 2600 / sw));
    const c = document.createElement('canvas');
    c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
    const g = c.getContext('2d'); g.filter = 'grayscale(1) contrast(1.9)';
    g.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
    const { data } = await ocrWorker.recognize(c);
    const m = String(data.text).match(rx);
    if (m && +m[2] >= 10) return { number: m[1], total: m[2] };
  }
  return null;
}

async function scanFile(file) {
  const url = URL.createObjectURL(file), L = scanLang || baseLang();
  $('#shotPrev').hidden = false; $('#shotPrev').innerHTML = `<img src="${url}" alt="Carte photographiée">`;
  const res = $('#res'); $('#resTitle').hidden = true; res.innerHTML = '';
  try {
    ocrStatus('<span class="spin"></span> Reconnaissance de la carte…');
    const l = await visPhoto(file, p => ocrStatus(`<span class="spin"></span> Première fois : je charge les cartes connues… ${Math.round(p * 100)} %`)).catch(() => null);
    if (l?.length && l[0][1] >= VT.ok) {
      const top = l.filter(x => x[1] > l[0][1] - .12), name = i => { const [k, n] = visMeta.cards[i]; return k[0] === 'j' ? frNameOf({ name: n }, 'ja') : n; };
      ocrStatus(`Reconnue : <b>${esc(name(l[0][0]))}</b> (${langLbl(L).toLowerCase()})`);
      lastScan = { ai: { name: name(l[0][0]), name_fr: name(l[0][0]) }, lang: L, file, ref: { id: visMeta.cards[l[0][0]][0].slice(2), db: visMeta.cards[l[0][0]][0][0] === 'j' ? 'ja' : '' } };
      const asia = isAsia(L), cn = L === 'zh-cn', lg = L === baseLang() ? '' : L;
      const cards = (await Promise.all(top.map(async ([i, s]) => { const [k] = visMeta.cards[i], id = k.slice(2), j = k[0] === 'j'; const c = await (j ? getCardIn(id, asia && !cn ? L : 'ja') : getCard(id)).catch(() => null); return c && { ...c, _title: name(i), _s: s, _j: j, set: c.set }; }))).filter(Boolean);
      if (cards.length) {
        const own = lg ? ownedIdsL(lg) : ownedIds();
        $('#resTitle').hidden = false; $('#resTitle').textContent = cards.length > 1 ? 'Ta carte (ou une autre édition)' : 'Ta carte';
        res.innerHTML = cards.map(c => tileHtml(c, lg ? { owned: own.get(c.id) || 0, db: c._j ? (cn ? 'ja' : L) : '', lang: cn ? '' : lg, vars: ownedVarsL(lg).get(c.id) } : { owned: own.get(c.id) || 0 }).replace('<span class="n">', `<span class="n">${esc(c.set?.name || '')} · `)).join('') + manualBtn(cn ? "L'ajouter en chinois simplifié" : "Ce n'est pas la bonne : l'ajouter à la main");
        if (!cn && (cards.length === 1 || cards[0]._s - cards[1]._s > VT.amb)) openCard(cards[0]._j ? refOf(cards[0].id, L, L) : cards[0].id, lg ? { lang: L } : {});
        return;
      }
    }
    lastScan = { ai: { name: '' }, lang: L, file };
    ocrStatus('<span class="spin"></span> Pas reconnue à l\'image, je lis son numéro…');
    const r = await ocrNumber(url, (i, n) => ocrStatus(`<span class="spin"></span> Lecture du numéro… ${i}/${n}`));
    if (!r) { ocrStatus('Carte non reconnue. Cadre-la seule, bien à plat et sans reflet, vérifie la langue choisie, ou cherche-la par nom.', true); return; }
    const val = `${r.number.padStart(3, '0')}/${r.total}`;
    $('#numIn').value = val;
    ocrStatus(`Numéro lu : <b>${esc(val)}</b>. Vérifie-le puis choisis ta carte.`);
    findByNumber(val);
  } catch {
    ocrStatus('Lecture impossible (connexion ?). Tape le numéro ou le nom.', true);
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
  // Cartes promo (étoile noire « PROMO », numéro sans total comme « MEP 101 ») : elles sont rangées dans l'extension des promos
  const promoCode = String(ai.set_code || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (Number.isFinite(n) && (/^(MEP|SVP|SWSHP|SMP)$/.test(promoCode) || /promo/i.test(ai.rarity || '') || !Number.isFinite(total))) {
    const promoSets = /^(SVP)$/.test(promoCode) ? ['svp'] : /^(SWSHP)$/.test(promoCode) ? ['swshp'] : /^(SMP)$/.test(promoCode) ? ['smp'] : ['mep', 'svp'];
    for (const sid of promoSets) {
      const set = await getSet(sid).catch(() => null);
      for (const c of set?.cards || []) if (parseInt(String(c.localId).replace(/\D/g, ''), 10) === n) cands.push({ ...c, set: { id: set.id, name: set.name, cardCount: set.cardCount } });
    }
  }
  // Par le nom si le numéro ne suffit pas (numéro spécial TG/GG, illisible, extension absente)
  if (cands.length !== 1 && names.length) {
    for (const nm of names) {
      const list = await api('/cards?name=' + encodeURIComponent(nm) + '&pagination:itemsPerPage=150', 24).catch(() => []) || [];
      for (const c of list) { const sid = c.id.slice(0, c.id.lastIndexOf('-')); if (!isPocket(sid)) cands.push({ ...c, set: { id: sid, name: setName(sid) } }); }
    }
  }
  const seen = new Set(); cands = cands.filter(c => !seen.has(c.id) && seen.add(c.id));
  // Cartes sans image dans la base (promos récentes…) : scan Poképédia ou image TCGplayer
  const fb = await getFallback();
  cands = cands.map(c => c.image ? c : { ...c, image: fb[c.id]?.f ? 'ppd:' + fb[c.id].f : fb[c.id]?.p ? 'tcgp:' + fb[c.id].p : '' });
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
    const d = await gemini(PG_PROMPT, [await shrink(fFile, 2000, 0.92), await shrink(bFile, 2000, 0.92)], 'grade');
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
    const qq = parsePkQuery(q), name = qq.name || q;
    let list = await api('/cards?name=' + encodeURIComponent(name) + '&pagination:itemsPerPage=90', 24) || [];
    let note = '';
    // Rien sous ce nom : faute de frappe ou nom anglais (« Reptincelle », « Charmeleon ») → le Pokémon le plus proche
    if (!list.filter(c => !isPocket(setOfId(c.id))).length) {
      DEX ||= await getDex(); await getDexNames();
      const r = resolveDex(name);
      if (r && normName(r.name) !== normName(name)) { list = await api('/cards?name=' + encodeURIComponent(r.name) + '&pagination:itemsPerPage=90', 24) || []; if (list.length) note = `Aucune carte « ${esc(name)} » : voici celles de <b>${esc(r.name)}</b>.`; }
    }
    // Cartes sans image dans la base (promos récentes…) : scan Poképédia ou image TCGplayer
    const fb = await getFallback();
    let cards = list.filter(c => !isPocket(setOfId(c.id))).map(c => ({ ...c, image: c.image || (fb[c.id]?.f ? 'ppd:' + fb[c.id].f : fb[c.id]?.p ? 'tcgp:' + fb[c.id].p : '') })).reverse();
    if (qq.num != null && cards.length) {
      const f = cards.filter(c => parseInt(String(c.localId).replace(/\D/g, ''), 10) === qq.num && (!qq.code || setOfId(c.id).toLowerCase() === qq.code));
      if (f.length) cards = f; else note += `${note ? ' ' : ''}Aucune carte n° ${qq.num} : voici toutes ses cartes.`;
    }
    const own = ownedIds();
    res.innerHTML = (note ? `<p class="small pknote" style="grid-column:1/-1">${note}</p>` : '') + (cards.length ? cards.map(c => tileHtml(c, { owned: own.get(c.id) || 0 }).replace('<span class="n">', `<span class="n">${esc(setOfId(c.id))} · `)).join('') : '<p class="empty">Rien trouvé. Essaie l\'orthographe exacte (ex. « Pikachu », « Méga-Rayquaza »).</p>');
    if (cards.length === 1 && qq.num != null) openCard(cards[0].id);
  } catch { res.innerHTML = '<p class="empty">Impossible de joindre la base de cartes.</p>'; }
}

// --- Carte introuvable : ajout à la main ---
let lastScan = null;
const manualBtn = (label = "Ajouter la carte à la main", name = '', lang = '', code = '') => `<button type="button" class="sm" data-manual data-mn="${esc(name)}" data-ml="${esc(lang)}" data-mc="${esc(code)}" style="width:100%;margin-top:12px;grid-column:1/-1">${ic('plus')} ${esc(label)}</button>`;
document.addEventListener('click', e => {
  const b = e.target.closest('[data-manual]'); if (!b) return;
  if (b.closest('#res') && lastScan) return manualFromScan();
  openManual({ name: b.dataset.mn, lang: b.dataset.ml, code: b.dataset.mc });
});
const toDataUrl = b => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = ko; r.readAsDataURL(b); });
async function manualFromScan() {
  const { ai, lang, file } = lastScan;
  await getDexNames();
  const r = resolveDex(ai.name_fr || '') || resolveDex(ai.name_en || ''), n = r?.n || matchDexL(ai.name, lang)[0];
  const photo = await shrink(file, 700, 0.8).then(toDataUrl).catch(() => '');
  openManual({ name: DEX?.species?.[n]?.[0] || ai.name_fr || ai.name || '', lang, code: ai.set_code || '', num: ai.number || '', off: ai.total || '', ill: ai.illustrator || '', photo, ref: lastScan.ref });
}
async function openManual(o = {}) {
  DEX ||= await getDex(); await getDexNames();
  const sh = $('#sheet'), body = $('#sheetBody');
  sh.hidden = false; document.body.style.overflow = 'hidden'; setSheetNav(null, '');
  let photo = o.photo || '', ref = null, run = 0;
  body.innerHTML = `
    <h3 id="sheetTitle" style="font:800 22px Archivo;margin:0">Ajouter une carte à la main</h3>
    <p class="small">Pour les cartes qui ne sont dans aucune base.</p>
    <form id="mForm" class="panel" autocomplete="off">
      <label class="small" style="display:block">Pokémon ou nom de la carte<input type="text" id="mName" value="${esc(o.name || '')}" placeholder="Écrapince" required></label>
      <label class="small" style="display:block;margin-top:10px">Langue<select id="mLang">${LANGS.map(([k, l]) => `<option value="${k}"${k === (o.lang || baseLang()) ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <div class="row" style="margin-top:10px"><label class="grow small">Code d'extension<input type="text" id="mCode" value="${esc(o.code || '')}" placeholder="CSV4C"></label><label class="grow small">Numéro<input type="text" id="mNum" value="${esc([o.num, o.off].filter(Boolean).join('/'))}" placeholder="136/129"></label></div>
      <p class="small" style="margin:12px 0 0">Touche la <b>même illustration</b> : elle sert seulement d'image. Si elle n'y est pas, ta photo suffit.</p>
      <div id="mRefs"></div>
      <label class="small" style="display:block;margin-top:12px">Ta photo (facultatif)<input type="file" accept="image/*" id="mPhoto"></label>
      <img id="mPrev" alt="Ta photo" src="${esc(photo)}" style="max-width:120px;border-radius:8px;margin-top:8px"${photo ? '' : ' hidden'}>
      <label class="small" style="display:block;margin-top:10px">Ma valeur (€, sinon la carte compte 0 € si son prix n'est pas connu)<input type="text" inputmode="decimal" id="mVal"></label>
      <button type="submit" class="main big" style="width:100%;margin-top:12px">${ic('plus')} Ajouter au classeur</button>
    </form>`;
  const numOf = () => { const m = $('#mNum').value.trim().match(/^([^/]*)(?:\/(\d+))?/); return { num: (m?.[1] || '').trim(), off: m?.[2] ? +m[2] : null }; };
  const mark = () => body.querySelectorAll('[data-mref]').forEach(b => { const on = b.dataset.mref === ref; b.setAttribute('aria-pressed', on); b.classList.toggle('msel', on); });
  const refs = async () => {
    const my = ++run, box = $('#mRefs'), r = resolveDex($('#mName').value);
    ref = null;
    if (!r) { box.innerHTML = ''; return; }
    box.innerHTML = '<p class="small"><span class="spin"></span> Recherche des versions connues…</p>';
    const [a, b, sets, jsets] = await Promise.all([baseCards(r.name).catch(() => null), foreignCards(r.n, 'ja').catch(() => null), getSets().catch(() => []), getSetsIn('ja').catch(() => [])]);
    const off = new Map([...sets.map(s => [s.id, s.cardCount?.official]), ...jsets.map(s => ['ja' + s.id, s.cardCount?.official])]);
    const { num, off: tot } = numOf(), secret = tot && parseInt(num, 10) > tot;
    let l = [...(a?.cards || []).map(c => ({ c, db: '' })), ...(b?.cards || []).map(c => ({ c, db: 'ja' }))].filter(x => x.c.image)
      .map((x, i) => { const o2 = off.get(x.db + x.c.set); return { ...x, i, s: (o2 && parseInt(x.c.localId, 10) > o2) === !!secret ? 1 : 0 }; });
    // Illustrateur lu sur la carte : les cartes du même illustrateur passent devant
    const ill = normName(o.ill);
    if (ill && normName(o.name) === normName($('#mName').value)) await runPool(l.filter(x => x.s).slice(0, 60), 6, async x => { const d = await (x.db ? getCardIn(x.c.id, x.db) : getCard(x.c.id)).catch(() => null); if (d?.illustrator && normName(d.illustrator) === ill) x.s = 3; });
    if (my !== run || !$('#mRefs')) return;
    l.sort((x, y) => y.s - x.s || x.i - y.i);
    if (l[0]?.s === 3) ref = refOf(l[0].c.id, l[0].db, '');
    // Illustration reconnue au scan : déjà choisie, en tête de liste
    const rk = o.ref && l.findIndex(x => x.c.id === o.ref.id && x.db === o.ref.db); if (rk >= 0 && o.ref) { l.unshift(...l.splice(rk, 1)); ref = refOf(o.ref.id, o.ref.db, ''); }
    const draw = max => {
      box.innerHTML = l.length ? `<div class="grid" style="margin-top:10px">${l.slice(0, max).map(({ c, db }) => `<button type="button" class="tile" data-mref="${esc(refOf(c.id, db, ''))}"><div class="im"><img loading="lazy" src="${esc(imgOf(c))}" alt=""></div><span class="t">${esc(c._title || c.name)}</span><span class="n">${esc((db ? 'JP · ' : '') + setCode(c.set).toUpperCase() + ' ' + c.localId)}</span></button>`).join('')}</div>${l.length > max ? '<button type="button" class="sm" id="mMore" style="width:100%;margin-top:8px">Voir les autres versions</button>' : ''}` : '<p class="small">Aucune version connue : ta photo servira d\'image.</p>';
      box.querySelectorAll('[data-mref]').forEach(b => b.addEventListener('click', () => { ref = ref === b.dataset.mref ? null : b.dataset.mref; mark(); }));
      $('#mMore')?.addEventListener('click', () => draw(999)); mark();
    };
    draw(12);
  };
  $('#mName').addEventListener('change', refs);
  $('#mPhoto').addEventListener('change', async e => { const f = e.target.files[0]; if (!f) return; try { photo = await toDataUrl(await shrink(f, 700, 0.8)); $('#mPrev').src = photo; $('#mPrev').hidden = false; } catch { toast('Photo illisible'); } });
  $('#mForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.target.querySelector('[type=submit]'); btn.disabled = true;
    const { num, off } = numOf(), code = $('#mCode').value.trim(), lang = $('#mLang').value, r = resolveDex($('#mName').value);
    const pr = ref ? parseRef(ref) : null;
    const slug = v => String(v).toLowerCase().replace(/[^a-z0-9.]+/g, '');
    const id = 'perso-' + (code && num ? slug(code) + '-' + slug(num) : 'x' + Date.now().toString(36) + '-1');
    const p = { name: $('#mName').value.trim(), lang, code: code.toUpperCase(), num, off, dex: r?.n || null, photo: pr ? '' : photo, ref: pr ? { id: pr.id, db: pr.db } : null };
    const man = num1($('#mVal').value);
    try {
      const card = await persoCard(p, id), vs = cardVars(card), v = (vars => (vars.find(([, , k]) => k) || vars[0])[0])(vs), k = ownedKey(id, v, lang);
      upsert(card, v, { qty: (S.coll[k]?.qty || 0) + 1, ...(man != null ? { man } : {}) }, lang);
      toast('Ajoutée au classeur'); refreshCurrent();
      openCard(refOf(id, 'perso', lang));
    } catch { btn.disabled = false; toast('Impossible de charger la version choisie (connexion ?)'); }
  });
  if (o.name) refs();
}
const num1 = v => num(String(v || '').trim().replace(',', '.'));

// ---------- Scan en direct ----------
// Scan en direct, à la chaîne. Tout se passe sur l'appareil (vision-worker.js) ; les prix viennent de la base
// quotidienne de toutes les cartes (branche « prix », gardée hors ligne), puis sont affinés avec la fiche de la carte.
const VT = { ok: .62, amb: .035 }; // score minimal, écart sous lequel deux cartes sont « à départager »
let visP = null, visMeta = null, visW = null, visN = 0;
const visWait = new Map();
function vision(onLoad) {
  if (onLoad) vision.cb = onLoad;
  return visP ||= (async () => {
    const m = visMeta = await (await fetch('data/vision/cards.json', { cache: 'no-cache' })).json();
    visW = new Worker('vision-worker.js?v=' + m.v);
    await new Promise((ok, ko) => {
      visW.onmessage = ({ data: d }) => {
        if (d.t === 'load') return vision.cb?.(d.p);
        if (d.t === 'ready') return ok();
        const w = visWait.get(d.n); visWait.delete(d.n);
        if (d.t === 'err') { const e = new Error(d.m); w ? w[1](e) : ko(e); } else w?.[0](d);
      };
      visW.onerror = e => { ko(new Error(e.message || 'vision')); for (const w of visWait.values()) w[1](e); visWait.clear(); };
      visW.postMessage({ t: 'init', v: m.v, size: m.size, scale: m.scale, base: m.cards.map(c => c[0][0] === 'j' ? 2 : 1) });
    });
  })().catch(e => { visP = null; visW?.terminate(); throw e; });
}
const visLook = (img, want) => new Promise((ok, ko) => { const n = ++visN; visWait.set(n, [ok, ko]); visW.postMessage({ t: 'look', n, px: img.data, W: img.width, H: img.height, want }, [img.data.buffer]); });
// Langue des cartes scannées : la même illustration existe en français et en japonais, seul le texte change
const SCAN_LANGS = ['fr', 'en', 'de', 'it', 'es', 'pt', 'ja', 'ko', 'zh-tw', 'zh-cn'];
let scanLang = null;
const wantOf = l => l === 'zh-cn' ? 0 : isAsia(l) ? 2 : 1;
const scanLangHtml = () => `<div class="seg seg-s langseg lvlangs" role="group" aria-label="Langue des cartes à scanner">${SCAN_LANGS.map(l => `<button type="button" data-sl="${l}" aria-pressed="${l === (scanLang || baseLang())}" title="${esc(langLbl(l))}">${langTag(l)}</button>`).join('')}</div>`;
function bindScanLangs(root, fn) { root.querySelectorAll('[data-sl]').forEach(b => b.addEventListener('click', () => { scanLang = b.dataset.sl; idb.set('scanLang', scanLang).catch(() => {}); document.querySelectorAll('[data-sl]').forEach(x => x.setAttribute('aria-pressed', x.dataset.sl === scanLang)); fn?.(); })); }

// Base de prix du jour
let pxDb = null, pxP = null;
const priceDb = () => pxP ||= (async () => {
  try { pxDb = await idb.get('pxdb'); } catch {}
  if (pxDb?.got !== today() || pxDb?.d !== today()) try {
    const r = await fetch('https://raw.githubusercontent.com/tokyoto57/pokeloupe/prix/prices.json'); if (!r.ok) throw 0;
    pxDb = { ...await r.json(), got: today() }; idb.set('pxdb', pxDb).catch(() => {});
  } catch { pxP = null; }
  return pxDb;
})();

// --- Carte reconnue ---
const itemKey = it => it.k + '|' + it.lang;
function makeItem(i, lang, alts) {
  const [k, name] = visMeta.cards[i], id = k.slice(2), db = k[0] === 'j' ? 'ja' : '', cn = lang === 'zh-cn';
  const it = { k, id, db, lang, name: db ? frNameOf({ name }, 'ja') : name, set: setOfId(id), num: id.slice(id.lastIndexOf('-') + 1), qty: 1, variant: 'normal', alts: alts || [], at: Date.now() };
  it.v = cn ? null : pxDb?.p?.[k]?.[0] ?? null;
  return it;
}
// Fiche complète en arrière-plan : versions, image, prix exact dans la langue
async function fillItem(it) {
  let card;
  if (it.lang === 'zh-cn') {
    const mp = await manPx(), hit = Object.entries(mp).find(([, x]) => x.r === it.id && !it.db), r = hit ? hit[0].split('-') : null;
    it.pid = hit ? 'perso-' + hit[0] : `perso-cn.${(it.db || 'f') + it.id.replace(/[^\w.]/g, '')}-1`;
    it.p = { name: it.name.replace(/-ex$/i, '-ex'), lang: it.lang, code: r ? r[0].toUpperCase() : '', num: r?.[1] || '', off: null, dex: resolveDex(it.name)?.n || null, photo: '', ref: { id: it.id, db: it.db } };
    card = await persoCard(it.p, it.pid);
  } else card = await (it.db ? getCardIn(it.id, isAsia(it.lang) ? it.lang : 'ja') : getCard(it.id));
  if (!card) return null;
  const vs = cardVars(card), known = vs.filter(x => x[2]);
  if (!it.vars) it.variant = (known[0] || vs[0])[0];
  it.vars = known.map(x => [x[0], x[1]]); it.card = card;
  it.img = imgOf(card); it.setName = card.set?.name || it.set; it.off = card.set?.cardCount?.official || null; it.rar = card.rarity || ''; if (!it.db && it.lang !== 'zh-cn') it.name = card.name;
  it.v = priceFor(card, it.variant, it.lang).value ?? (it.lang === 'zh-cn' ? null : it.v);
  return it;
}

// --- Session ---
let sess = [];
const saveSess = () => idb.set('scanSess', sess.map(({ card, ...x }) => x)).catch(() => {});
const sessTot = () => ({ n: sess.reduce((a, x) => a + x.qty, 0), v: sess.reduce((a, x) => a + (x.v || 0) * x.qty, 0) });
async function addSession(btn) {
  if (!sess.length) return;
  btn.disabled = true; let ok = 0; const ko = [];
  for (const it of sess) {
    btn.innerHTML = `<span class="spin"></span> ${ok + ko.length + 1}/${sess.length}`;
    try {
      if (!it.card && !await fillItem(it)) throw 0;
      const id = it.card.id, lg = it.lang === baseLang() ? '' : it.lang;
      upsert(it.card, it.variant, { qty: (S.coll[ownedKey(id, it.variant, lg)]?.qty || 0) + it.qty }, lg); ok += it.qty;
    } catch { ko.push(it); }
  }
  sess = ko; saveSess(); refreshCurrent();
  toast(ko.length ? `${ok} ajoutée${ok > 1 ? 's' : ''}, ${ko.length} en attente (connexion ?)` : `${ok} carte${ok > 1 ? 's' : ''} dans ton classeur`);
  return ko.length;
}

// --- Écran de scan ---
async function openLive() {
  const el = document.createElement('div'); el.className = 'live'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Scan en direct');
  el.innerHTML = `<video playsinline muted autoplay></video><canvas class="lvq"></canvas><div class="lvframe" aria-hidden="true"></div>
    <div class="lvtop"><button type="button" class="lvbox" id="lvOpen"><span>Total du scan</span><b id="lvTot">0,00 €</b><small id="lvN">0 carte</small></button><button type="button" class="lvx" id="lvClose" aria-label="Fermer">✕</button></div>
    <div class="lvst" id="lvSt" role="status">Démarrage…</div>
    <div class="lvcard" id="lvCard" hidden></div>
    <div class="lvbot">${scanLangHtml()}<div class="lvbtns"><button type="button" id="lvPause">Pause</button><button type="button" id="lvTorch" hidden>Lampe</button><button type="button" class="main" id="lvList">Voir et ajouter</button></div></div>
    <div class="lvlist" id="lvSheet" hidden></div>`;
  document.body.append(el); document.body.style.overflow = 'hidden';
  const q$ = s => el.querySelector(s), vid = q$('video'), st = t => { q$('#lvSt').innerHTML = t; }, cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
  let stream = null, dead = false, paused = false, cur = null, wake = null;
  const close = () => { dead = true; stream?.getTracks().forEach(t => t.stop()); wake?.release?.().catch(() => {}); removeEventListener('hashchange', close); el.remove(); document.body.style.overflow = ''; if (location.hash.slice(1) === 'scan') viewScan(); };
  addEventListener('hashchange', close);
  const head = () => { const t = sessTot(); q$('#lvTot').textContent = eur(t.v); q$('#lvN').textContent = `${t.n} carte${t.n > 1 ? 's' : ''}`; q$('#lvList').textContent = t.n ? `Voir et ajouter (${t.n})` : 'Voir et ajouter'; q$('#lvList').disabled = !t.n; };
  const showCur = () => {
    const it = cur, b = q$('#lvCard'); if (!it) { b.hidden = true; return; }
    b.hidden = false;
    const vs = (it.vars || []).length > 1 ? `<div class="lvv">${it.vars.map(([v, l]) => `<button type="button" data-lv="${v}" aria-pressed="${v === it.variant}">${esc(l)}</button>`).join('')}</div>` : '';
    b.innerHTML = `<div class="lvp${it.v == null ? ' no' : ''}">${it.v == null ? 'Pas de prix' : eur(it.v)}</div><div class="lvi">${it.img ? `<img src="${esc(it.img)}" alt="">` : '<span class="lvph"></span>'}<div><b>${esc(it.name)}</b><span>${esc(it.setName || it.set)} · ${esc(it.num)}${it.off ? '/' + it.off : ''}</span><span>${[it.rar, langLbl(it.lang)].filter(Boolean).map(esc).join(' · ')}</span></div><em>×${it.qty}</em></div>${vs}
      <div class="lvv">${it.alts.length ? '<button type="button" data-la="alt">Autre édition ?</button>' : ''}<button type="button" data-la="undo">Annuler</button><button type="button" data-la="more">Fiche</button></div>`;
  };
  const list = () => {
    const b = q$('#lvSheet'); if (!sess.length) { b.hidden = true; return; }
    const t = sessTot(); b.hidden = false;
    b.innerHTML = `<div class="lvlh"><b>${t.n} carte${t.n > 1 ? 's' : ''} · ${eur(t.v)}</b><button type="button" data-la="back">Continuer à scanner</button></div><div class="lvrows">${sess.map((it, i) => `<div class="lvrow">${it.img ? `<img src="${esc(it.img)}" alt="">` : '<span class="lvph"></span>'}<div><b>${esc(it.name)}</b><span>${esc(it.setName || it.set)} · ${esc(it.num)} · ${langTag(it.lang)}</span>${(it.vars || []).length > 1 ? `<select data-rv="${i}" aria-label="Version">${it.vars.map(([v, l]) => `<option value="${v}"${v === it.variant ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>` : ''}</div><div class="lvq2"><b>${eur(it.v)}</b><span><button type="button" data-rm="${i}" aria-label="Un de moins">−</button>${it.qty}<button type="button" data-rp="${i}" aria-label="Un de plus">+</button></span></div></div>`).join('')}</div><button type="button" class="main big" data-la="add">Tout ajouter au classeur</button><button type="button" class="sm" data-la="clear">Vider la liste sans ajouter</button>`;
  };
  const setVar = (it, v) => { it.variant = v; if (it.card) it.v = priceFor(it.card, v, it.lang).value ?? it.v; else it.v = pxDb?.p?.[it.k]?.[v === 'reverse' ? 1 : 0] ?? it.v; saveSess(); head(); };
  const push = (i, alts) => {
    const it = makeItem(i, scanLang || baseLang(), alts), old = sess.find(x => itemKey(x) === itemKey(it));
    if (old) { old.qty++; old.alts = it.alts; sess = [old, ...sess.filter(x => x !== old)]; cur = old; } else { sess.unshift(it); cur = it; }
    const c = cur; showCur(); head(); saveSess(); navigator.vibrate?.(35); el.classList.add('hit'); setTimeout(() => el.classList.remove('hit'), 260);
    if (!c.card) getSets().then(l => { if (!c.setName) { c.setName = l.find(s => s.id === c.set)?.name; if (cur === c) showCur(); } }).catch(() => {});
    if (!c.card) fillItem(c).then(r => { if (r) { saveSess(); head(); if (cur === c) showCur(); if (!q$('#lvSheet').hidden) list(); } }).catch(() => {});
  };
  const take = it => { it.qty--; if (it.qty <= 0) sess = sess.filter(x => x !== it); saveSess(); head(); };
  el.addEventListener('click', async e => {
    const t = e.target.closest('button'); if (!t) return; const d = t.dataset;
    if (d.lv && cur) { setVar(cur, d.lv); showCur(); }
    else if (d.la === 'undo' && cur) { take(cur); cur = null; showCur(); }
    else if (d.la === 'more' && cur) { const it = cur; if (it.lang === 'zh-cn' && !Object.values(S.coll).some(x => x.id === it.pid)) return toast('Ajoute-la d\'abord au classeur pour voir sa fiche'); close(); openCard(refOf(it.pid || it.id, it.pid ? 'perso' : it.db ? it.lang : '', it.lang), { lang: it.lang }); }
    else if (d.la === 'alt' && cur) {
      const b = q$('#lvCard'), it = cur;
      b.innerHTML = `<div class="lvv">Touche la bonne édition :</div><div class="lvalts">${it.alts.map(([i]) => { const [k, nm] = visMeta.cards[i], id = k.slice(2); return `<button type="button" data-pick="${i}"><b>${esc(id)}</b><span>${esc(k[0] === 'j' ? frNameOf({ name: nm }, 'ja') : nm)}</span><span>${eur(pxDb?.p?.[k]?.[0] ?? null)}</span></button>`; }).join('')}</div>`;
      it.alts.forEach(([i]) => { const [k] = visMeta.cards[i], id = k.slice(2); (k[0] === 'j' ? getCardIn(id, 'ja') : getCard(id)).then(c => { const x = b.querySelector(`[data-pick="${i}"]`); if (x && c) x.innerHTML = `<img src="${esc(imgOf(c))}" alt=""><b>${esc(c.set?.name || id)}</b><span>${esc(c.localId)}${c.set?.cardCount?.official ? '/' + c.set.cardCount.official : ''}</span><span>${eur(pxDb?.p?.[k]?.[0] ?? null)}</span>`; }).catch(() => {}); });
    }
    else if (d.pick) { const o = cur, all = o.alts; take(o); push(+d.pick, all); }
    else if (d.la === 'back') q$('#lvSheet').hidden = true;
    else if (d.la === 'clear') { sess = []; cur = null; saveSess(); head(); showCur(); list(); }
    else if (d.la === 'add') { const left = await addSession(t); cur = null; showCur(); head(); if (left) list(); else q$('#lvSheet').hidden = true; }
    else if (d.rm != null) { const it = sess[+d.rm]; take(it); if (cur === it && !it.qty) { cur = null; showCur(); } list(); }
    else if (d.rp != null) { sess[+d.rp].qty++; saveSess(); head(); list(); }
    else if (t.id === 'lvClose') close();
    else if (t.id === 'lvList' || t.id === 'lvOpen') list();
    else if (t.id === 'lvPause') { paused = !paused; t.textContent = paused ? 'Reprendre' : 'Pause'; if (paused) { vid.pause(); st('En pause'); } else vid.play().catch(() => {}); }
    else if (t.id === 'lvTorch') { const on = t.getAttribute('aria-pressed') !== 'true'; stream?.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] }).then(() => t.setAttribute('aria-pressed', on)).catch(() => {}); }
  });
  el.addEventListener('change', e => { const i = e.target.dataset?.rv; if (i != null) { setVar(sess[+i], e.target.value); list(); } });
  let votes = [], locked = null, gone = 0;
  bindScanLangs(el, () => { votes = []; locked = null; });
  head();
  priceDb().then(() => { for (const x of sess) x.v ??= x.lang === 'zh-cn' ? null : pxDb?.p?.[x.k]?.[0] ?? null; if (!dead) head(); });
  DEX ||= await getDex().catch(() => null); getDexNames();
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('nocam');
    const cam = navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    cam.catch(() => {});
    const load = vision(p => { if (!dead) st(`<span class="spin"></span> Première fois : je charge les cartes connues… ${Math.round(p * 100)} %`); });
    load.catch(() => {});
    stream = await cam; if (dead) return stream.getTracks().forEach(t => t.stop());
    vid.srcObject = stream; await vid.play().catch(() => {});
    if (stream.getVideoTracks()[0].getCapabilities?.().torch) q$('#lvTorch').hidden = false;
    navigator.wakeLock?.request('screen').then(w => { wake = w; }).catch(() => {});
    await load;
  } catch (e) {
    if (dead) return;
    st(/NotAllowed|Permission/.test(e.name + e.message) ? 'Caméra refusée. Autorise-la pour ce site dans Réglages iPhone → Safari → Appareil photo, puis rouvre le scan.' : e.message === 'nocam' || /NotFound/.test(e.name) ? 'Pas de caméra utilisable ici.' : 'Chargement impossible (connexion ?). Ferme et réessaie.'); return;
  }
  const quadCv = q$('.lvq'), qx = quadCv.getContext('2d');
  while (!dead) {
    if (paused || !vid.videoWidth || document.hidden || !q$('#lvSheet').hidden) { await sleep(150); continue; }
    // Zone analysée : un peu plus large que le cadre affiché, au format 5:7
    const f = q$('.lvframe').getBoundingClientRect(), vw = vid.videoWidth, vh = vid.videoHeight, bw = el.clientWidth, bh = el.clientHeight, sc = Math.max(bw / vw, bh / vh);
    const w = f.width / .8, h = w * 1.4, x = f.left + f.width / 2 - w / 2, y = f.top + f.height / 2 - h / 2;
    cv.width = 480; cv.height = 672; cx.fillStyle = '#777'; cx.fillRect(0, 0, 480, 672);
    const ox = (bw - vw * sc) / 2, oy = (bh - vh * sc) / 2;
    cx.setTransform(480 / w, 0, 0, 672 / h, 0, 0); cx.drawImage(vid, ox - x, oy - y, vw * sc, vh * sc); cx.setTransform(1, 0, 0, 1, 0, 0);
    let r; try { r = await visLook(cx.getImageData(0, 0, 480, 672), wantOf(scanLang || baseLang())); } catch { st('Erreur de lecture'); await sleep(500); continue; }
    if (dead) break; if (paused) continue;
    el.dataset.dbg = JSON.stringify([r.p.toFixed(2), r.ms | 0, ...r.top.slice(0, 3).map(([i, s]) => visMeta.cards[i][0] + ' ' + s.toFixed(2))]);
    quadCv.width = bw; quadCv.height = bh;
    const good = r.top.length && r.top[0][1] >= VT.ok;
    if (r.p >= .5) { qx.strokeStyle = good ? '#35d07f' : 'rgba(255,255,255,.75)'; qx.lineWidth = 3; qx.lineJoin = 'round'; qx.beginPath(); for (let k = 0; k < 4; k++) qx.lineTo(x + r.q[k * 2] * w / 480, y + r.q[k * 2 + 1] * h / 672); qx.closePath(); qx.stroke(); }
    if (r.p < .5) { if (++gone >= 4) { locked = null; votes = []; } st('Passe une carte dans le cadre'); await sleep(30); continue; }
    if (!good) { st('Carte vue, je cherche… approche-la ou évite le reflet'); votes.push(null); if (votes.length > 6) votes.shift(); if (votes.filter(v => v).length === 0 && votes.length >= 6) locked = null; await sleep(10); continue; }
    gone = 0; votes.push(new Map(r.top)); if (votes.length > 6) votes.shift();
    // Vote sur les dernières images : la carte qui cumule le meilleur score, vue en tête au moins 3 fois
    const sum = new Map(); for (const v of votes) if (v) for (const [i, s] of v) sum.set(i, (sum.get(i) || 0) + s);
    const rk = [...sum].sort((a, b) => b[1] - a[1]), n = votes.filter(v => v).length, best = rk[0][0], lead = votes.filter(v => v && Math.max(...v.values()) - (v.get(best) ?? 0) < VT.amb).length;
    if (locked != null && (best === locked || (votes[votes.length - 1].get(locked) ?? 0) > r.top[0][1] - VT.amb)) { st('Carte suivante ?'); await sleep(40); continue; }
    if (lead >= 3) {
      const close2 = rk.slice(0, 6).filter(([, s]) => rk[0][1] / n - s / n < VT.amb * 2);
      locked = best; votes = []; push(best, close2.length > 1 ? close2.map(([i]) => [i]) : rk.slice(0, 4).map(([i]) => [i])); st('Reconnue');
    } else st('Je lis la carte…');
    await sleep(10);
  }
}

// --- Une seule photo (galerie ou appareil) : même reconnaissance, sur plusieurs recadrages ---
async function visPhoto(file, onLoad) {
  await vision(onLoad); DEX ||= await getDex().catch(() => null); await getDexNames(); await priceDb();
  const u = URL.createObjectURL(file);
  try {
    const im = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = u; });
    const W = im.naturalWidth, H = im.naturalHeight, c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true }); c.width = 480; c.height = 672;
    const fit = Math.max(W, H / 1.4), best = new Map(); let hit = null;
    const at = async (cx0, cy0, w) => { const h = w * 1.4; g.fillStyle = '#777'; g.fillRect(0, 0, 480, 672); g.drawImage(im, (w / 2 - cx0) * 480 / w, (h / 2 - cy0) * 672 / h, W * 480 / w, H * 672 / h); const r = await visLook(g.getImageData(0, 0, 480, 672), wantOf(scanLang || baseLang())); for (const [i, s] of r.top) if (s > (best.get(i) ?? 0)) best.set(i, s); if (r.top[0]?.[1] > (hit?.s ?? 0)) hit = { s: r.top[0][1], q: r.q, cx0, cy0, w }; };
    for (const k of [1, .75, 1.2, .55]) { await at(W / 2, H / 2, Math.min(fit, W * 1.25) * k); if (hit?.s > .8) break; }
    // Recentrage sur la carte trouvée
    if (hit) { const { q, cx0, cy0, w } = hit, px = [0, 2, 4, 6].reduce((a, k) => a + q[k], 0) / 4, py = [1, 3, 5, 7].reduce((a, k) => a + q[k], 0) / 4; await at(cx0 + (px / 480 - .5) * w, cy0 + (py / 672 - .5) * w * 1.4, Math.max(60, Math.hypot(q[2] - q[0], q[3] - q[1]) / 480 * w / .75)); }
    return [...best].sort((a, b) => b[1] - a[1]).slice(0, 8);
  } finally { URL.revokeObjectURL(u); }
}
idb.get('scanLang').then(l => { if (SCAN_LANGS.includes(l)) scanLang = l; }).catch(() => {});
idb.get('scanSess').then(l => { if (Array.isArray(l) && !sess.length) sess = l; }).catch(() => {});

// --- Fiche carte ---
let chartRange = '3M';
// ---------- Carte en grand, avec ses reflets (toucher l'image dans la fiche) ----------
// Effet selon la rareté et la version : illustration brillante (holo), cadre brillant (reverse), toute la carte (full art,
// illustrations, ex…), dorée (gold), pailletée (chromatiques), simple reflet (normale)
function fxOf(card, variant) {
  const t = tierOf(card?.rarity || ''), r = normName(card?.rarity || ''), n = String(card?.name || '').trim();
  if (t === 'HR' || /\bgold\b|\bdoree?s?\b/.test(r)) return 'gold';
  if (t === 'SR' || t === 'SUR' || /shiny|chromatique|radiant|radieu/.test(r)) return 'shiny';
  if (['SIR', 'IR', 'UR', 'MAR', 'BWR', 'FUR', 'RGB', 'PIKA', 'DR'].includes(t) || /secret|ultra|full art|illustration|magnifique|arc en ciel|rainbow/.test(r)) return 'full';
  if (SINGLE_FINISH.test(card?.set?.id || '')) return 'full';
  if (variant === 'reverse') return 'reverse';
  if (/(^|[\s-])(EX|GX|V|VMAX|VSTAR|V-UNION|ex)$/.test(n)) return 'full';
  if (variant === 'holo' || t === 'ACE' || /holo/.test(r)) return 'holo';
  return 'plain';
}
let zoomEl = null;
function closeZoom() { if (zoomEl && !zoomEl.hidden) { zoomEl._intro = false; zoomEl.hidden = true; } }
function openZoom(card, variant) {
  const src = imgOf(card, 'high'); if (!src) return;
  if (!zoomEl) {
    zoomEl = document.createElement('div');
    zoomEl.className = 'zoom'; zoomEl.hidden = true;
    zoomEl.setAttribute('role', 'dialog'); zoomEl.setAttribute('aria-modal', 'true'); zoomEl.setAttribute('aria-label', 'Carte en grand');
    zoomEl.innerHTML = `<button type="button" class="close zclose" aria-label="Fermer">×</button><div class="zstage"><div class="zcard"><img alt="" draggable="false"><i class="zshine"></i><i class="zspark"></i><i class="zglare"></i></div></div><p class="zhint">Glisse le doigt sur la carte pour voir ses reflets</p>`;
    document.body.appendChild(zoomEl);
    const st = zoomEl.querySelector('.zstage'), zc = zoomEl.querySelector('.zcard');
    // x, y : position du doigt sur la carte (0 à 1) ; o : intensité des reflets
    zoomEl._set = (x, y, o) => {
      const sp = zc.style;
      sp.setProperty('--mx', (x * 100).toFixed(1) + '%'); sp.setProperty('--my', (y * 100).toFixed(1) + '%');
      sp.setProperty('--rx', ((x - .5) * 14).toFixed(2) + 'deg'); sp.setProperty('--ry', ((.5 - y) * 14).toFixed(2) + 'deg');
      sp.setProperty('--px', (x * 100).toFixed(1) + '%'); sp.setProperty('--py', (y * 100).toFixed(1) + '%');
      sp.setProperty('--o', o.toFixed(3));
    };
    const at = e => { const r = st.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]; };
    let drag = false;
    const go = e => { zoomEl._intro = false; zc.classList.add('live'); const [x, y] = at(e); zoomEl._set(x, y, 1); };
    const end = () => { drag = false; zc.classList.remove('live'); zoomEl._set(.5, .5, 0); };
    zc.addEventListener('pointerdown', e => { drag = true; try { zc.setPointerCapture(e.pointerId); } catch {} go(e); e.preventDefault(); });
    zc.addEventListener('pointermove', e => { if (drag || e.pointerType === 'mouse') go(e); });
    zc.addEventListener('pointerup', end); zc.addEventListener('pointercancel', end);
    zc.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && !drag) end(); });
    zoomEl.addEventListener('click', e => { if (!e.target.closest('.zcard')) closeZoom(); });
    // Échap ferme d'abord le zoom, pas la fiche
    window.addEventListener('keydown', e => { if (e.key === 'Escape' && !zoomEl.hidden) { e.stopImmediatePropagation(); closeZoom(); } }, true);
  }
  const zc = zoomEl.querySelector('.zcard'), img = zc.querySelector('img');
  zc.dataset.fx = fxOf(card, variant);
  img.src = src; img.alt = card.name || '';
  zoomEl.hidden = false;
  zoomEl.querySelector('.zclose').focus({ preventScroll: true });
  // Un passage de lumière à l'ouverture, pour montrer les reflets de la carte
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  zoomEl._intro = true; zc.classList.add('live');
  const t0 = performance.now();
  const step = now => {
    if (!zoomEl._intro || zoomEl.hidden) return;
    const k = Math.min(1, (now - t0) / 1500), b = Math.sin(k * Math.PI);
    zoomEl._set(.2 + .6 * k, .35 + .25 * b, b * .7);
    if (k < 1) requestAnimationFrame(step); else { zoomEl._intro = false; zc.classList.remove('live'); zoomEl._set(.5, .5, 0); }
  };
  requestAnimationFrame(step);
}
// Libellé du prix affiché selon la carte et la langue de l'exemplaire
function priceLabel(card, p, lang) {
  if (card?._perso) return p.value == null ? 'Pas de prix connu dans cette langue : mets le tien dans « Ma valeur perso »' : p.source === 'rel' ? `Prix en ${langLbl(lang).toLowerCase()} (ventes relevées en ${card._px.d}, converti en €)` : 'Prix du marché (même carte, même langue)';
  if (card?._asia) {
    const tp = p.source?.startsWith('tp');
    if (lang === 'ja' || !lang) return tp ? 'Prix du marché (TCGplayer Japon, converti en €)' : 'Prix du marché (Cardmarket, carte japonaise, moyenne 7 j)';
    return `Repère : prix de la carte japonaise (${tp ? 'TCGplayer Japon' : 'Cardmarket'}) · aucune cote fiable pour le ${langLbl(lang).toLowerCase()}`;
  }
  if (p.source === 'tp-en') return "Prix d'une carte anglaise (TCGplayer, États-Unis, converti en €)";
  if (p.source?.startsWith('tp')) return 'Prix du marché (TCGplayer, États-Unis, converti en €)';
  if (lang && lang !== baseLang()) return 'Prix du marché (Cardmarket, toutes langues confondues, moyenne 7 j)';
  return 'Prix du marché (moyenne des ventes Cardmarket sur 7 j)';
}
function langHelp(card, lang) {
  if (card?._perso) return "Carte ajoutée à la main : elle n'existe dans aucune base. Regarde « eBay vendues » pour le prix de ta version.";
  if (card?._asia) return lang === 'ja' ? 'Prix : produit japonais sur Cardmarket (vendu surtout en japonais), sinon TCGplayer Japon.'
    : `Les cartes en ${langLbl(lang).toLowerCase()} reprennent les extensions et les numéros japonais. Aucun site ne publie de cote ${lang === 'ko' ? 'coréenne' : 'pour cette langue'} : le prix est celui de la carte japonaise, à prendre comme repère (souvent moins cher). Les ventes eBay ci-dessous donnent une idée plus juste.`;
  if (lang === 'en') return 'Carte anglaise : prix TCGplayer (marché américain des cartes anglaises). Prix Cardmarket toutes langues dans le tableau.';
  if (lang && lang !== baseLang()) return 'Cardmarket ne publie pas de prix par langue : prix toutes langues confondues.';
  return '';
}
async function openCard(id, opts = {}) {
  const sh = $('#sheet'), body = $('#sheetBody');
  sh.hidden = false; document.body.style.overflow = 'hidden';
  body.innerHTML = '<p class="empty"><span class="spin"></span> Chargement…</p>';
  // Référence d'une carte étrangère : « id␁base␁langue »
  const ref = id, rf = parseRef(id);
  id = rf.id;
  const db = opts.db || rf.db || '';
  let card;
  try { card = db ? await getCardIn(id, db) : await getCard(id); } catch {}
  if (!card) { body.innerHTML = '<p class="empty">Carte introuvable ou hors ligne.</p>'; return; }
  const asia = !!card._asia;
  if (asia || card._perso || db === 'en') await getDexNames();
  const dexNums = await prepareDexFor(card).catch(() => []);
  let shiny = false;
  const vars = cardVars(card);
  // Langue de l'exemplaire : celle demandée (vue, photo), sinon celle d'un exemplaire possédé, sinon la langue de la base
  const langs = card._perso ? [card._perso.lang] : asia ? ASIA : INTL;
  const ownLangs = langs.filter(l => vars.some(([v]) => S.coll[ownedKey(card.id, v, l)]));
  const want = opts.lang || rf.lang;
  let lang = langs.includes(want) ? want : ownLangs[0] || (card._perso ? langs[0] : '') || (asia ? (langs.includes(db) ? db : 'ja') : db === 'en' ? 'en' : baseLang());
  const detLang = !!opts.detLang && lang === opts.lang;
  const key = v => ownedKey(card.id, v, lang);
  setSheetNav(opts.list, ref);
  // Une seule version connue (et aucune autre possédée) : pas de sélecteur
  const knownVars = vars.filter(([, , k]) => k);
  const singleVar = () => knownVars.length === 1 && !vars.some(([v, , k]) => !k && S.coll[key(v)]);
  const ownedVar = vars.find(([v]) => S.coll[key(v)]);
  const detected = vars.find(([v]) => v === opts.variant);
  // Ouverte depuis le classeur : sur la version touchée
  const picked = vars.find(([v]) => v === opts.pick && S.coll[key(v)]);
  let variant = detected ? detected[0] : picked ? picked[0] : ownedVar ? ownedVar[0] : (vars.find(([, , k]) => k) || vars[0])[0];
  const title = asia ? frNameOf(card, db) : card.name;

  const render = () => {
    const p = priceFor(card, variant, lang);
    const e = S.coll[key(variant)];
    const qty = e?.qty || 0;
    const big = imgOf(card, 'high');
    const off = card.set?.cardCount?.official;
    const sv = singleVar();
    const enName = asia ? (card._en || title) : card.name;
    const q = asia ? [enName, card.set?.id, card.localId, lang === 'ko' ? 'korean' : lang === 'ja' ? 'japanese' : 'chinese'].filter(Boolean).join(' ') : [card.name, card.localId && off ? `${card.localId}/${off}` : card.localId].filter(Boolean).join(' ');
    const enP = card._perso ? DN?.en?.[card._perso.dex] || card.name : '';
    const eq = card._perso ? [enP, card._perso.code, card._perso.num, isAsia(lang) ? (lang === 'ko' ? 'korean' : lang === 'ja' ? 'japanese' : 'chinese') : ''].filter(Boolean).join(' ') : q;
    const lq = l => vars.reduce((a, [v]) => a + (S.coll[ownedKey(card.id, v, l)]?.qty || 0), 0);
    const help = langHelp(card, lang);
    const vlbl = (vars.find(([v]) => v === variant) || [, 'Normale'])[1];
    const notBase = lang !== baseLang();
    body.innerHTML = `
      <div class="cardhead">
        ${big ? `<div class="cardimg${variant === 'reverse' || variant === 'holo' ? ' foil' : ''}" id="zoomBtn" role="button" tabindex="0" aria-label="Voir la carte en grand, avec ses reflets"><img src="${esc(big)}" alt="${esc(title)}"><span class="zbadge" aria-hidden="true">${ic('search')}</span></div>` : '<div></div>'}
        <div>
          <h3 id="sheetTitle">${dexNums[0] && spriteSrc('pkm.sprite', dexNums[0]) ? `<img class="pk tsprite" src="${esc(spriteSrc('pkm.sprite', dexNums[0]))}" alt=""><span class="pkfb" hidden></span>` : ''}${esc(title)}</h3>
          ${asia && card.name && card.name !== title ? `<div class="small orig" lang="${esc(db === 'zh-cn' ? 'zh-Hans' : db === 'zh-tw' ? 'zh-Hant' : db)}">${esc(card.name)}${card._en && card._en !== title ? ' · ' + esc(card._en) : ''}</div>` : ''}
          <div class="muted">${esc(card.set?.name || '')}${asia && card.set?.id ? ' (' + esc(setCode(card.set.id)) + ')' : ''} · ${esc(card.localId)}${off ? '/' + off : ''}</div>
          <div class="small" style="margin-top:4px">${card.rarity ? `<span class="rar">${ic('star')} ${esc(card.rarity)}</span>` : ''}${card.illustrator ? ' ill. ' + esc(card.illustrator) : ''}</div>
          <div class="small" style="margin-top:10px">Langue de ta carte${detLang ? ' <b class="detv">détectée sur la photo</b>' : ''}</div>
          <div class="vseg lseg" role="group" aria-label="Langue de ta carte">${langs.map(l => { const n = lq(l); return `<button type="button" data-l="${l}" aria-pressed="${l === lang}" title="${esc(langLbl(l))}">${langTag(l)}${n ? ` <span class="cnt">×${n}</span>` : ''}</button>`; }).join('')}</div>
          ${sv ? `<div class="small" style="margin-top:10px">Version unique${SINGLE_FINISH.test(card.set?.id || '') ? ' : toutes les cartes de cette extension sont brillantes' : ''}</div>` : `<div class="small" style="margin-top:10px">Version${detected && opts.variant !== 'normal' ? ' <b class="detv">détectée sur la photo</b>' : ''}</div>
          <div class="vseg" role="group" aria-label="Version de la carte">${vars.map(([v, l, known]) => { const n = S.coll[key(v)]?.qty || 0; return `<button type="button" data-v="${v}" aria-pressed="${v === variant}" class="${known ? '' : 'unk'}" title="${known ? '' : 'Version non répertoriée dans la base pour cette carte'}">${l}${n ? ` <span class="cnt">×${n}</span>` : ''}</button>`; }).join('')}</div>
          <div class="small vhelp">${FINISH_HELP}</div>`}
          <div class="hero" style="margin-top:10px"><span class="small">${esc(priceLabel(card, p, lang))}</span><span class="v">${eur(p.value)}</span>${p.source === 'cm' ? chgHtml(pct(p.avg1 ?? p.trend, p.avg30)) + '<span class="small">sur 30 jours</span>' : ''}<span id="dayChg" class="small"></span></div>
        </div>
      </div>
      ${help ? `<p class="small langhelp">${esc(help)}</p>` : ''}
      ${p.source === 'tp-fix' ? `<p class="pricewarn">${ic('spark')} <span>Pour cette version, le prix Cardmarket fourni par la base (${eur(p.avg7 ?? p.avg30 ?? p.avg1)}) correspond manifestement à une autre version de la carte. J'affiche le prix TCGplayer à la place (${usd(p.usd)}, soit ${eur(p.tpEur)}). Vérifie le prix européen exact avec le lien Cardmarket ci-dessous.</span></p>` : ''}
      <div class="prices${p.source === 'tp-fix' ? ' dimcm' : ''}">
        <div><span>Plus bas</span><b>${eur(p.low)}</b></div>
        <div><span>Tendance</span><b>${eur(p.trend)}</b></div>
        <div><span>Moy. 1 j</span><b>${eur(p.avg1)}</b></div>
        <div><span>Moy. 7 j</span><b>${eur(p.avg7)}</b></div>
        <div><span>Moy. 30 j</span><b>${eur(p.avg30)}</b></div>
        <div class="tpcell"><span>TCGplayer</span><b>${usd(p.usd)}</b></div>
      </div>
      ${p.value == null ? '<p class="small">Pas encore de prix pour cette carte (sortie récente ou pas listée).</p>' : ''}
      ${card._img || card._price || card._virtual ? `<p class="small srcnote">${[card._img === 'ppd' ? 'Image : scan de la carte française (Poképédia).' : card._img === 'en' ? "Image de la version anglaise : aucun scan français trouvé pour l'instant." : card._img === 'ja' ? 'Image de la version japonaise (même carte, même numéro).' : card._img === 'tcgp' ? (asia ? 'Image TCGplayer Japon.' : 'Image TCGplayer (version anglaise) : aucun scan français trouvé pour l\'instant.') : '', card._virtual ? 'Carte absente de la base TCGdex : nom, image et prix viennent de TCGplayer Japon (mis à jour chaque semaine).' : '', card._price === 'cm' ? 'Prix Cardmarket retrouvé par PokéLoupe dans le guide des prix de Cardmarket (la base de cartes ne relie pas encore cette carte).' : card._price === 'tcgp' ? "Prix TCGplayer (États-Unis, converti en €) : cette carte n'a pas encore de prix sur Cardmarket." : ''].filter(Boolean).join(' ')}</p>` : ''}
      ${pokedexHtml(dexNums, shiny)}
      <h2 class="h">${ic('chart')} Évolution du prix</h2>
      <div id="cchart"></div>
      <h2 class="h">${ic('binder')} Dans mon classeur${sv ? '' : ' · ' + esc(vlbl)}${notBase ? ' · ' + esc(langTag(lang)) : ''}</h2>
      <div class="panel">
        <div class="row">
          <div class="qty"><button id="qm" aria-label="Retirer un exemplaire">−</button><output id="qv">${qty}</output><button id="qp" aria-label="Ajouter un exemplaire">+</button></div>
          <label class="grow small">Prix d'achat unitaire (€)<input type="number" id="buy" inputmode="decimal" min="0" step="0.01" value="${e?.buy ?? ''}" ${qty ? '' : 'disabled'}></label>
        </div>
        ${qty ? `<div class="condrow"><span class="small">État</span><div class="seg seg-s condseg" id="condCard" role="group" aria-label="État de ta carte">${CONDS.map(([k, l]) => `<button type="button" data-c="${k}" aria-pressed="${condOf(e) === k}" title="${l}">${k}</button>`).join('')}</div></div>
        <p class="small" style="margin:8px 0 0">${e.man != null ? `Ta carte vaut <b>${eur(e.value)}</b> : ta valeur perso.` : `Ta carte vaut ≈ <b>${eur(e.value)}</b> : ${condLbl(condOf(e))}, ${condPct(condOf(e))} % du prix du marché (réglable dans Réglages).`}</p>
        <label class="small manrow">Ma valeur perso (€, laisse vide pour l'estimation)<input type="number" id="man" inputmode="decimal" min="0" step="0.01" value="${e.man ?? ''}" placeholder="${p.value != null ? esc(String(condVal(p.value, condOf(e)) ?? '').replace('.', ',')) : ''}"></label>` : ''}
        ${qty && e?.buy ? `<p style="margin:10px 0 0">Plus-value : ${(() => { const g = ((e.value ?? p.value ?? 0) - e.buy) * qty; return `<b class="chg ${g >= 0 ? 'up' : 'down'}">${g >= 0 ? '+' : ''}${eur(g)}</b>`; })()}</p>` : ''}
        ${!qty ? `<button class="main big" id="add" style="width:100%;margin-top:10px">${ic('plus')} ${sv ? 'Ajouter au classeur' : 'Ajouter la version ' + esc(vlbl)}${notBase ? ' · ' + esc(langTag(lang)) : ''}</button>` : ''}
      </div>
      <div class="links">
        <a class="btn" href="${esc(asia ? `https://www.cardmarket.com/fr/Pokemon/Products/Search?searchString=${encodeURIComponent(enName)}` : cmLink(card._ref || card))}" target="_blank" rel="noopener">Cardmarket ↗</a>
        <a class="btn" href="https://www.ebay.fr/sch/i.html?LH_Sold=1&LH_Complete=1&_nkw=${encodeURIComponent(eq)}" target="_blank" rel="noopener">eBay vendues ↗</a>
        <a class="btn" href="https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(q)}" target="_blank" rel="noopener">Historique ancien (PriceCharting) ↗</a>
        ${card.set?.id ? `<a class="btn" href="#set-${encodeURIComponent(card.set.id)}${db || notBase ? '@' + encodeURIComponent(asia ? lang : db || lang) : ''}" id="toSet">Voir l'extension</a>` : ''}
      </div>`;
    priceWidget($('#cchart'), days => cardHistory(card, variant, days, lang), { range: chartRange, note: card._perso ? 'Ton suivi, enregistré les jours où tu ouvres l\'appli.' : p.source?.startsWith('tp') ? 'Prix TCGplayer converti en €, relevé chaque jour par le robot PokéLoupe.' : `Prix moyen des ventes Cardmarket du jour, relevé chaque jour par le robot PokéLoupe. Dernière mise à jour Cardmarket : ${p.updated ? esc(new Date(p.updated).toLocaleDateString('fr-FR')) : 'inconnue'}.` });
    $('#cchart').addEventListener('click', ev => { const b = ev.target.closest('[data-r]'); if (b) chartRange = b.dataset.r; });
    cardHistory(card, variant, 3, lang).then(h => {
      const el = $('#dayChg'); if (!el || h.length < 2) return;
      const [a, b] = h.slice(-2);
      if (b[0] === today() && a[0] === daysAgo(1)) el.innerHTML = `Aujourd'hui : ${chgHtml(pct(b[1], a[1]))} (hier ${eur(a[1])})`;
    }).catch(() => {});
    body.querySelectorAll('.vseg [data-v]').forEach(b => b.addEventListener('click', () => { variant = b.dataset.v; render(); }));
    body.querySelectorAll('.lseg [data-l]').forEach(b => b.addEventListener('click', () => {
      lang = b.dataset.l;
      // Version déjà possédée dans cette langue : on l'affiche
      const ov = vars.find(([v]) => S.coll[ownedKey(card.id, v, lang)]); if (ov && !S.coll[key(variant)]) variant = ov[0];
      render();
    }));
    const zb = body.querySelector('#zoomBtn');
    zb?.addEventListener('click', () => openZoom(card, variant));
    zb?.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openZoom(card, variant); } });
    $('#shinyBtn')?.addEventListener('click', () => { shiny = !shiny; render(); });
    const setQty = n => { upsert(card, variant, { qty: Math.max(0, n) }, lang); render(); refreshCurrent(); };
    body.querySelectorAll('#condCard [data-c]').forEach(b => b.addEventListener('click', () => {
      const ce = S.coll[key(variant)]; if (!ce) return;
      ce.cond = b.dataset.c; if (ce.mkt === undefined) ce.mkt = p.value ?? ce.value ?? null; setVal(ce);
      saveColl(); recordTotal(); render(); refreshCurrent();
    }));
    $('#man')?.addEventListener('change', ev => {
      const ce = S.coll[key(variant)]; if (!ce) return;
      const v = String(ev.target.value).trim() === '' ? null : num(String(ev.target.value).replace(',', '.'));
      if (v == null) delete ce.man; else ce.man = v;
      setVal(ce); saveColl(); recordTotal(); render(); refreshCurrent();
    });
    $('#qm').addEventListener('click', () => setQty(qty - 1));
    const vlabel = [sv ? '' : vlbl, notBase ? langLbl(lang).toLowerCase() : ''].filter(Boolean).join(', ');
    $('#qp').addEventListener('click', () => { setQty(qty + 1); if (!qty) toast(`Ajoutée au classeur${vlabel ? ` (${vlabel})` : ''}`); });
    $('#add')?.addEventListener('click', () => { setQty(1); toast(`Ajoutée au classeur${vlabel ? ` (${vlabel})` : ''}`); });
    $('#buy').addEventListener('change', ev => { const b = num(String(ev.target.value).replace(',', '.')); upsert(card, variant, { buy: b }, lang); render(); refreshCurrent(); });
    $('#toSet')?.addEventListener('click', closeSheet);
  };
  render();
}
function closeSheet() { $('#sheet').hidden = true; document.body.style.overflow = ''; }
// ---- Passer d'une carte à l'autre dans la fiche (glisser le doigt, flèches, boutons ‹ ›) ----
let sheetNav = { list: [], i: -1 };
function setSheetNav(list, id) {
  if (Array.isArray(list) && list.length) sheetNav.list = list;
  else if (!sheetNav.list.includes(id)) sheetNav.list = [];
  sheetNav.i = sheetNav.list.indexOf(id);
  let nav = $('#sheetNav');
  if (!nav) { nav = document.createElement('div'); nav.id = 'sheetNav'; nav.className = 'sheetnav'; $('.sheet-bar').prepend(nav); }
  const n = sheetNav.list.length, i = sheetNav.i;
  nav.innerHTML = n > 1 && i >= 0 ? `<button type="button" data-nav="-1" aria-label="Carte précédente" ${i ? '' : 'disabled'}>‹</button><span>${i + 1} / ${n}</span><button type="button" data-nav="1" aria-label="Carte suivante" ${i < n - 1 ? '' : 'disabled'}>›</button>` : '';
  // Précharge les voisines pour que le glissement soit instantané
  [sheetNav.list[i - 1], sheetNav.list[i + 1]].forEach(x => { if (!x) return; const r = parseRef(x); (r.db ? getCardIn(r.id, r.db) : getCard(r.id)).catch(() => {}); });
}
function sheetGo(d) {
  const j = sheetNav.i + d, id = sheetNav.list[j];
  if (sheetNav.i < 0 || !id) return;
  const b = $('#sheetBody'); b.classList.remove('slide-l', 'slide-r'); void b.offsetWidth; b.classList.add(d > 0 ? 'slide-l' : 'slide-r');
  $('#sheet').querySelector('.sheet-in')?.scrollTo?.(0, 0);
  openCard(id, { list: sheetNav.list });
}
$('.sheet-bar').addEventListener('click', e => { const b = e.target.closest('[data-nav]'); if (b) sheetGo(+b.dataset.nav); });
document.addEventListener('keydown', e => { if ($('#sheet').hidden || /input|textarea/i.test(e.target.tagName)) return; if (e.key === 'ArrowRight') sheetGo(1); else if (e.key === 'ArrowLeft') sheetGo(-1); });
(() => {
  let x0 = null, y0 = 0, t0 = 0;
  const body = $('#sheetBody');
  body.addEventListener('touchstart', e => { if (e.touches.length !== 1 || e.target.closest('#cchart, input, .vseg')) { x0 = null; return; } x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now(); }, { passive: true });
  body.addEventListener('touchend', e => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - t0 < 800) sheetGo(dx < 0 ? 1 : -1);
  }, { passive: true });
})();
$('#sheetClose').addEventListener('click', closeSheet);
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });
document.addEventListener('click', e => {
  const t = e.target.closest('[data-card]'); if (!t) return;
  e.preventDefault();
  // Liste des cartes de la même grille, dans l'ordre affiché : permet de glisser d'une carte à l'autre
  const box = t.closest('.grid, .binder, .toplist, .list, .dexgrid');
  const list = box ? [...new Set([...box.querySelectorAll('[data-card]')].map(refOfEl))] : [];
  openCard(refOfEl(t), { variant: t.dataset.variant || '', pick: t.dataset.pick || '', list });
});
// Rafraîchit la vue derrière la fiche (classeur / extension) sans perdre le scroll
let dzRedraw = null, pkRedraw = null; // vues Designs / Par Pokémon affichées : redessinent la grille après un ajout depuis la fiche
function refreshCurrent() { const y = scrollY; const h = location.hash.slice(1) || 'classeur'; if (h === 'classeur' || h.startsWith('set-')) { route(); scrollTo(0, y); } else if (h === 'designs') dzRedraw?.(); else if (h === 'pokemon') pkRedraw?.(); }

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
  news: '<path d="M4 5h12v14H6a2 2 0 0 1-2-2zM16 9h4v8a2 2 0 0 1-2 2h-2M7 9h6M7 12h6M7 15h4"/>',
  grade: '<path d="M9 12l2 2 4-4M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/>',
  paw: '<path d="M12 13c-3 0-6 3.2-6 5.6 0 1.5 1.3 2.4 2.8 2.4 1.2 0 2-.6 3.2-.6s2 .6 3.2.6c1.5 0 2.8-.9 2.8-2.4 0-2.4-3-5.6-6-5.6zM6.5 11a2 2.4 0 1 0 0-4.8 2 2.4 0 0 0 0 4.8zM17.5 11a2 2.4 0 1 0 0-4.8 2 2.4 0 0 0 0 4.8zM9.5 7.5a2 2.5 0 1 0 0-5 2 2.5 0 0 0 0 5zM14.5 7.5a2 2.5 0 1 0 0-5 2 2.5 0 0 0 0 5z"/>'
};
const ic = (n, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n] || ''}</svg>`;
const hueFor = p => Math.round(Math.max(0, Math.min(100, p)) * 1.2); // 0 % rouge → 100 % vert
function ring(p, size = 92) {
  const r = 38, c = 2 * Math.PI * r, h = hueFor(p);
  return `<svg class="ring" viewBox="0 0 92 92" width="${size}" height="${size}" aria-hidden="true"><circle cx="46" cy="46" r="${r}" fill="none" stroke="var(--line)" stroke-width="9"/><circle cx="46" cy="46" r="${r}" fill="none" stroke="hsl(${h} 72% 46%)" stroke-width="9" stroke-linecap="round" stroke-dasharray="${(c * p / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 46 46)"/><text x="46" y="52" text-anchor="middle" font-size="19" font-weight="800" fill="currentColor">${Math.round(p)}%</text></svg>`;
}
const VAR_LBL = { holo: 'Holo', reverse: 'Reverse', firstEdition: '1re éd.' };
const trendOf = e => { const h = e.hist || []; const old = h.find(x => x[0] >= daysAgo(30) && x[0] < today()); const v = e.mkt ?? e.value; return old && v ? pct(v, old[1]) : null; };

// --- Réglages : pack graphique ---
const packOpen = new Set(['Interface']);
function slotPreview(s) {
  if (s.t) { const d = dexInfo(25); const u = spriteSrc(s.k, 25); return u ? `<img class="pk" src="${esc(u)}" alt=""><span class="pkfb" hidden>${dexDisc(d, 44)}</span>` : dexDisc(d, 44); }
  const fb = s.k.startsWith('tab.') ? ic({ scan: 'scan', classeur: 'binder', extensions: 'grid', reglages: 'key' }[s.k.slice(4)]) : s.k.startsWith('type.') ? `<span class="tdot" style="--tc:${TYPE_COLORS[s.k.slice(5)]}"></span>` : '<span class="muted">—</span>';
  return slotHtml(s.k, fb, '');
}
function slotStatus(s) {
  const c = P.conf.slots?.[s.k];
  if (s.t) {
    const n = (P.local[SPRITE_VARIANTS[s.k]] || []).length;
    const parts = [];
    if (c?.kind === 'url') parts.push('Modèle : ' + c.v);
    if (n) parts.push(n + ' fichier' + (n > 1 ? 's' : '') + ' sur l\'appareil');
    return parts.length ? parts.join(' · ') : 'Vide : disque coloré par défaut';
  }
  if (!c) return 'Design de base';
  return c.kind === 'file' ? 'Fichier sur l\'appareil' : 'Adresse : ' + c.v;
}
function packSectionHtml() {
  const groups = [...new Set(PACK_SLOTS.map(s => s.g))];
  const filled = s => !!P.conf.slots?.[s.k] || (s.t && (P.local[SPRITE_VARIANTS[s.k]] || []).length);
  return `
    <h2 class="h">${ic('layers')} Pack graphique</h2>
    <div class="panel" id="packPanel">
      <p class="small" style="margin-top:0">Tes propres images pour l'interface. Elles restent sur cet appareil, ou sont chargées depuis les adresses que tu indiques : rien n'est envoyé sur GitHub. Un emplacement vide garde le design de base.</p>
      <div class="row">
        <input class="grow" type="text" id="pkName" maxlength="60" placeholder="Nom du pack" value="${esc(P.conf.name || '')}" aria-label="Nom du pack">
        <label class="toggle"><input type="checkbox" id="pkPixel" ${P.conf.pixel ? 'checked' : ''}> Pixel art net</label>
      </div>
      <div class="row" style="margin-top:10px">
        <label class="btn main grow" style="position:relative">${ic('save')} Importer (.zip, images, pack.json)<input type="file" id="pkImport" multiple accept=".zip,.json,application/json,application/zip,image/*" style="position:absolute;inset:0;opacity:0"></label>
        <button id="pkExport" class="grow">Exporter le pack</button>
        <button id="pkReset" class="grow">Tout réinitialiser</button>
      </div>
      <p class="small" id="pkSt" role="status" style="margin:8px 0 0"></p>
      ${groups.map(g => {
        const ss = PACK_SLOTS.filter(s => s.g === g);
        return `<details class="pkgroup" data-g="${esc(g)}" ${packOpen.has(g) ? 'open' : ''}><summary>${esc(g)} <span class="cnt">${ss.filter(filled).length}/${ss.length}</span></summary>
          ${ss.map(s => `<div class="slotrow" data-k="${s.k}">
            <span class="sprev">${slotPreview(s)}</span>
            <span class="sinfo"><b>${esc(s.l)}</b><span class="small sst">${esc(slotStatus(s))}</span>${s.h ? `<span class="small">${esc(s.h)}</span>` : ''}</span>
            <span class="sact">
              <label class="btn sm" style="position:relative">${s.t ? 'Fichiers' : 'Fichier'}<input type="file" accept="image/*" ${s.t ? 'multiple' : ''} data-file style="position:absolute;inset:0;opacity:0" aria-label="Choisir ${s.t ? 'des fichiers' : 'un fichier'} pour ${esc(s.l)}"></label>
              <button class="sm" type="button" data-url>${s.t ? 'Modèle' : 'Adresse'}</button>
              ${filled(s) ? `<button class="sm" type="button" data-clear aria-label="Retirer ${esc(s.l)}">✕</button>` : ''}
            </span>
            <form class="surl" hidden><input type="text" inputmode="url" placeholder="${s.t ? 'https://…/{dex}.png' : 'https://…/image.png'}" value="${esc(P.conf.slots?.[s.k]?.kind === 'url' ? P.conf.slots[s.k].v : '')}" aria-label="Adresse pour ${esc(s.l)}"><button class="sm main" type="submit">OK</button></form>
            ${s.t ? '<span class="small shelp">Variables : {dex} = 25, {dex3} = 025, {dex4} = 0025, {name} = nom anglais, {name_fr} = nom français. Fichiers : nommés par numéro (25.png, 025.png…).</span>' : ''}
          </div>`).join('')}
        </details>`;
      }).join('')}
      <p class="small" style="margin:10px 0 0">Mode d'emploi détaillé : fichier PACK.md du projet.</p>
    </div>`;
}
async function bindPackSection(rerender) {
  const st = t => { const el = $('#pkSt'); if (el) el.textContent = t; };
  const after = async msg => { await refreshPack(); await rerender(); if (msg) { const el = $('#pkSt'); if (el) el.textContent = msg; } };
  $('#packPanel').querySelectorAll('details.pkgroup').forEach(d => d.addEventListener('toggle', () => { d.open ? packOpen.add(d.dataset.g) : packOpen.delete(d.dataset.g); }));
  $('#pkName').addEventListener('change', async ev => { P.conf.name = ev.target.value.trim().slice(0, 60); await savePackConf(); });
  $('#pkPixel').addEventListener('change', async ev => { P.conf.pixel = ev.target.checked; await savePackConf(); applyPackGlobals(); });
  $('#pkImport').addEventListener('change', async ev => {
    const files = [...ev.target.files]; ev.target.value = '';
    if (!files.length) return;
    st('Import en cours…');
    try {
      const r = await importPackFiles(files, (i, n) => st(`Import… ${i}/${n}`));
      await after(`Importé : ${r.slots} emplacement${r.slots > 1 ? 's' : ''}, ${r.sprites} sprite${r.sprites > 1 ? 's' : ''}.${r.ignored.length ? ' Non reconnus : ' + r.ignored.slice(0, 8).join(', ') + (r.ignored.length > 8 ? '…' : '') : ''}`);
    } catch (e) { st(e?.message === 'jszip' ? 'Impossible de charger le module .zip (connexion ?).' : e?.message === 'format' ? 'Ce fichier JSON n\'est pas un pack PokéLoupe.' : 'Import impossible : fichier illisible.'); }
  });
  $('#pkExport').addEventListener('click', async () => {
    st('Préparation de l\'export…');
    const blob = await exportPack();
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `pack-${normName(P.conf.name || 'pokeloupe').replace(/ /g, '-') || 'pokeloupe'}.json`;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    st(`Export prêt (${(blob.size / 1e6).toFixed(1).replace('.', ',')} Mo).`);
  });
  const rb = $('#pkReset');
  rb.addEventListener('click', async () => {
    if (rb.dataset.c !== '1') { rb.dataset.c = '1'; rb.textContent = 'Confirmer la réinitialisation'; setTimeout(() => { if (rb.isConnected) { rb.dataset.c = ''; rb.textContent = 'Tout réinitialiser'; } }, 4000); return; }
    await resetPack(); await after('Pack réinitialisé : design de base.');
  });
  $('#packPanel').querySelectorAll('.slotrow').forEach(row => {
    const k = row.dataset.k, s = SLOT[k];
    row.querySelector('[data-file]').addEventListener('change', async ev => {
      const files = [...ev.target.files]; ev.target.value = '';
      if (!files.length) return;
      if (s.t) {
        let n = 0; const bad = [];
        for (const f of files) { const m = f.name.match(/^(\d{1,4})/); if (m && f.size <= 8e6) { await addLocalSprite(SPRITE_VARIANTS[k], +m[1], f); n++; } else bad.push(f.name); }
        await idb.set('packsprites', P.local);
        await after(`${n} fichier${n > 1 ? 's' : ''} ajouté${n > 1 ? 's' : ''}.${bad.length ? ' Ignorés (pas de numéro au début du nom) : ' + bad.slice(0, 5).join(', ') : ''}`);
      } else {
        if (files[0].size > 8e6) { st('Image trop lourde (8 Mo max).'); return; }
        await setSlotFile(k, files[0]); await savePackConf(); await after(`${s.l} : image enregistrée.`);
      }
    });
    const form = row.querySelector('.surl');
    row.querySelector('[data-url]').addEventListener('click', () => { form.hidden = !form.hidden; if (!form.hidden) form.querySelector('input').focus(); });
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      const v = form.querySelector('input').value.trim();
      if (!v) { if (P.conf.slots[k]?.kind === 'url') delete P.conf.slots[k]; await savePackConf(); return after(); }
      if (!okUrl(v.replace(/\{(dex|dex3|dex4|name|name_fr)\}/g, '1'))) { st('Adresse invalide : elle doit commencer par https://'); return; }
      if (!s.t) await idb.del('packfile:' + k);
      P.conf.slots[k] = { kind: 'url', v }; await savePackConf(); await after(`${s.l} : adresse enregistrée.`);
    });
    row.querySelector('[data-clear]')?.addEventListener('click', async () => {
      if (s.t) { const kind = SPRITE_VARIANTS[k]; for (const n of P.local[kind] || []) await idb.del('packsprite:' + kind + ':' + n); P.local[kind] = []; await idb.set('packsprites', P.local); }
      await resetPack([k]); await after(`${s.l} : retour au design de base.`);
    });
  });
}

// --- Classeur : vue « Par Pokémon » ---
let pokSel = null;
function pocketHtml(e) {
  const t = trendOf(e);
  const im = imgOf(e, 'high');
  const foil = e.variant === 'reverse' || e.variant === 'holo' ? ' foil' : '';
  const price = `<span class="price ${t == null ? '' : t >= 0 ? 'up' : 'down'}">${t != null ? (t >= 0 ? '▲' : '▼') + ' ' : ''}${eur(e.value)}</span>`;
  const lt = isBase(e) ? '' : `<span class="ltag">${esc(langTag(e.lang))}</span>`;
  return `<button class="pocket${foil}" data-card="${esc(e.id)}"${entryAttrs(e)}><span class="pimg">${im ? `<img loading="lazy" src="${esc(im)}" alt="${esc(e.name)}">` : ''}${e.qty > 1 ? `<span class="badge">${ownedBadgeImg()}×${e.qty}</span>` : ''}${VAR_LBL[e.variant] ? `<span class="vtag">${VAR_LBL[e.variant]}</span>` : ''}${lt}</span><span class="pname">${esc(e.name)}</span>${price}</button>`;
}
// Attributs d'un exemplaire étranger (ouvre la fiche dans la bonne langue)
const entryAttrs = e => (e.db ? ` data-db="${esc(e.db)}"` : '') + (isBase(e) ? '' : ` data-lang="${esc(e.lang)}"`) + ` data-pick="${esc(e.variant)}"`;
const ownedBadgeImg = () => packUrl('ui.owned') ? `<img class="pk bimg" src="${esc(packUrl('ui.owned'))}" alt="">` : '';
async function drawPokemon(box, rows) {
  box.className = 'dexwrap';
  box.innerHTML = '<p class="empty"><span class="spin"></span> Classement par Pokémon…</p>';
  DEX = await getDex();
  if (!DEX) { box.innerHTML = '<p class="empty">Données Pokédex indisponibles (connexion ?).</p>'; return; }
  const groups = new Map();
  for (const e of rows) { const n = entryDex(e)[0] ?? 0; if (!groups.has(n)) groups.set(n, []); groups.get(n).push(e); }
  const nums = [...groups.keys()].filter(n => n > 0).sort((a, b) => a - b);
  if (hasSprites('pkm.sprite')) await ensureSprites('pkm.sprite', nums);
  if (pokSel != null && groups.has(pokSel)) {
    const list = groups.get(pokSel), d = pokSel ? dexInfo(pokSel) : null;
    const val = list.reduce((a, e) => a + (e.value || 0) * e.qty, 0), qty = list.reduce((a, e) => a + e.qty, 0);
    box.innerHTML = `
      <button class="backlink" type="button" id="pokBack">${ic('back')} Tous les Pokémon</button>
      <div class="pdx panel">
        <div class="pdx-sprite">${d ? spriteHtml('pkm.sprite', d, 88) : `<span class="disc" style="--s:88px;background:var(--card2);color:var(--mute)">?</span>`}</div>
        <div><div class="pdx-name"><b>${esc(d ? d.fr : 'Dresseurs, Énergies et autres')}</b>${d ? ` <span class="small">#${String(d.n).padStart(3, '0')}</span>` : ''}</div>
        ${d ? `<div class="small">${esc(d.genus)}</div><div class="tchips">${typeChips(d)}</div>` : ''}
        <div class="small" style="margin-top:6px">${qty} carte${qty > 1 ? 's' : ''} · ${eur(val)}</div>
        ${d ? `<a class="btn sm" href="#pokemon" id="pokAll" style="margin-top:8px;display:inline-flex">Toutes ses cartes</a>` : ''}</div>
      </div>
      <div class="binder" style="margin-top:12px">${list.sort((a, b) => (b.value || 0) - (a.value || 0)).map(pocketHtml).join('')}</div>`;
    $('#pokBack').addEventListener('click', () => { pokSel = null; drawPokemon(box, rows); });
    $('#pokAll')?.addEventListener('click', () => { pkQ = d.fr; pkOwn = 'all'; pkMax = 120; });
    return;
  }
  pokSel = null;
  const tile = n => {
    const list = groups.get(n), d = n ? dexInfo(n) : null;
    const val = list.reduce((a, e) => a + (e.value || 0) * e.qty, 0), qty = list.reduce((a, e) => a + e.qty, 0);
    return `<button class="dextile" type="button" data-dex="${n}"><span class="dt-sprite">${d ? spriteHtml('pkm.sprite', d, 72) : '<span class="disc" style="--s:72px;background:var(--card2);color:var(--mute)">+</span>'}</span><span class="dt-name">${esc(d ? d.fr : 'Autres')}</span><span class="small">${d ? '#' + String(d.n).padStart(3, '0') + ' · ' : ''}${qty} carte${qty > 1 ? 's' : ''}</span><span class="price">${eur(val)}</span></button>`;
  };
  box.innerHTML = `<p class="small" style="margin:0 0 8px">${nums.length} Pokémon différent${nums.length > 1 ? 's' : ''} dans ton classeur${hasSprites('pkm.sprite') ? '' : ' · ajoute tes sprites dans Réglages → Pack graphique'}.</p>
    <div class="dexgrid">${[...nums, ...(groups.has(0) ? [0] : [])].map(tile).join('')}</div>`;
  box.querySelectorAll('.dextile').forEach(b => b.addEventListener('click', () => { pokSel = +b.dataset.dex; drawPokemon(box, rows); window.scrollTo({ top: box.offsetTop - 80 }); }));
}

// --- Fiche carte : bloc Pokédex ---
async function prepareDexFor(card) {
  DEX = await getDex();
  const nums = DEX ? dexOf(card) : [];
  for (const v of ['pkm.sprite', 'pkm.shiny', 'pkm.art']) if (nums.length && hasSprites(v)) await ensureSprites(v, nums);
  return nums;
}
function pokedexHtml(nums, shiny) {
  if (!nums.length) return '';
  const showShiny = shiny && hasSprites('pkm.shiny');
  return `<h2 class="h">${hic('deco.pokemon', 'paw')} Pokédex</h2>
    <div class="panel pokedex">
      ${nums.map(n => {
        const d = dexInfo(n); if (!d) return '';
        const art = spriteSrc('pkm.art', n);
        return `<div class="pdx">
          <div class="pdx-sprite">${spriteHtml(showShiny ? 'pkm.shiny' : 'pkm.sprite', d, 96)}</div>
          <div>
            <div class="pdx-name"><b>${esc(d.fr)}</b> <span class="small">#${String(d.n).padStart(3, '0')}</span>${d.flag ? ` <span class="flag">${d.flag === 2 ? 'Fabuleux' : 'Légendaire'}</span>` : ''}</div>
            <div class="small">${esc(d.genus)}</div>
            <div class="tchips">${typeChips(d)}</div>
            <div class="facts"><span>Génération <b>${d.gen}</b></span><span>Taille <b>${String(d.h).replace('.', ',')} m</b></span><span>Poids <b>${String(d.w).replace('.', ',')} kg</b></span></div>
          </div>
        </div>${art ? `<div class="pdx-art"><img class="pk" src="${esc(art)}" alt="${esc(d.fr)}" decoding="async"><span class="pkfb" hidden></span></div>` : ''}`;
      }).join('')}
      ${hasSprites('pkm.shiny') ? `<button type="button" class="sm" id="shinyBtn" aria-pressed="${!!showShiny}">${ic('spark')} ${showShiny ? 'Normal' : 'Chromatique'}</button>` : ''}
      <p class="small" style="margin:8px 0 0">Données Pokédex : PokéAPI.</p>
    </div>`;
}

// --- Classeur ---
let collSort = 'value', collQ = '', collMode = 'grid', valMode = 'price';
function viewColl() {
  $('#title').textContent = 'Mon classeur';
  const { v, buy, n } = collValue();
  const entries = Object.values(S.coll);
  // Variation sur 7 jours : celle des prix de tes cartes, pas celle due aux cartes ajoutées
  const p7 = curveChange(7);
  const g = collGain(), gain = g ? g.gain : null;
  const topImgs = entries.filter(e => e.image).sort((a, b) => (b.value || 0) - (a.value || 0)).slice(0, 3).reverse().map(e => imgOf(e, 'high')).filter(Boolean);
  view.innerHTML = `
    <section class="holo-hero${topImgs.length >= 2 ? ' has-fan' : ''}">${fanHtml(topImgs)}
      <div class="hh-top"><span class="hh-lbl">${ic('coins')} Valeur du classeur</span>${p7 != null ? `<span class="pill ${p7 >= 0 ? 'up' : 'down'}">${ic(p7 >= 0 ? 'up' : 'down')} ${Math.abs(p7).toFixed(1).replace('.', ',')} % sur 7 j</span>` : ''}</div>
      <div class="hh-val">${eur(v)}</div>
      <div class="chips">
        <span class="chip">${ic('cards')} <b>${n}</b> carte${n > 1 ? 's' : ''}</span>
        <span class="chip">${ic('layers')} <b>${entries.length}</b> différente${entries.length > 1 ? 's' : ''}</span>
        ${gain != null ? `<span class="chip ${gain >= 0 ? 'up' : 'down'}" title="Plus-value sur les ${g.n} carte${g.n > 1 ? 's' : ''} dont tu as noté le prix d'achat">${ic(gain >= 0 ? 'up' : 'down')} ${gain >= 0 ? '+' : ''}${eur(gain)}</span>` : ''}
      </div>
    </section>
    <section class="panel" style="margin-top:14px">
      <h2 class="h">${ic('chart')} Évolution de la valeur</h2>
      <div class="seg seg-s" id="valModeSeg" role="group" aria-label="Courbe" style="margin-bottom:8px"><button type="button" data-vm="price" aria-pressed="${valMode === 'price'}">Prix de tes cartes</button><button type="button" data-vm="total" aria-pressed="${valMode === 'total'}">Avec les ajouts</button></div>
      <div id="tchart"></div>
      <p class="small" style="margin:4px 0 0">${S.lastRefresh ? 'Prix mis à jour le ' + new Date(S.lastRefresh).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Prix pas encore mis à jour.'}</p>
    </section>
    ${entries.length ? `
    <h2 class="h">${hic('deco.classeur', 'binder')} Mes cartes</h2>
    <div class="toolbar">
      <label class="search grow">${ic('search')}<input type="search" id="cq" placeholder="Nom, extension…" value="${esc(collQ)}" aria-label="Filtrer le classeur"></label>
      <select id="cs" aria-label="Trier">
        <option value="value">Plus chères</option><option value="recent">Ajout récent</option><option value="name">Nom</option><option value="set">Extension</option><option value="gain">Plus forte hausse</option><option value="loss">Plus forte baisse</option>
      </select>
      <div class="seg mini" role="group" aria-label="Affichage">
        <button type="button" data-m="grid" aria-pressed="${collMode === 'grid'}" aria-label="Classeur (images)">${ic('grid')}</button><button type="button" data-m="list" aria-pressed="${collMode === 'list'}" aria-label="Liste">${ic('list')}</button><button type="button" data-m="pokemon" aria-pressed="${collMode === 'pokemon'}" aria-label="Par Pokémon">${ic('paw')}</button>
      </div>
    </div>
    <div id="clist" style="margin-top:12px"></div>` : `
    <div class="empty-hero">
      ${packUrl('ui.empty') ? `<img class="pk emptyimg" src="${esc(packUrl('ui.empty'))}" alt=""><span class="pkfb" hidden><span class="stack"><span></span><span></span><span></span></span></span>` : '<div class="stack"><span></span><span></span><span></span></div>'}
      <h2>Ton classeur est vide</h2>
      <p class="muted">Scanne tes cartes : elles s'affichent ici avec leur vraie image, leur prix et leur évolution.</p>
      <a class="btn main big" href="#scan">${ic('camera')} Scanner ma première carte</a>
    </div>`}`;
  // Courbe par défaut : tes cartes d'aujourd'hui au prix de chaque jour (un ajout ne la fait pas monter)
  const drawVal = () => priceWidget($('#tchart'), async () => valMode === 'price' ? priceCurve() : S.totals, { range: '1M', note: valMode === 'price' ? "Tes cartes actuelles au prix de chaque jour : ajouter ou retirer une carte ne fait pas bouger la courbe, seules les variations de prix comptent." : 'Valeur totale, enregistrée chaque jour où tu ouvres l\'appli : elle monte aussi quand tu ajoutes des cartes.' });
  drawVal();
  view.querySelectorAll('[data-vm]').forEach(b => b.addEventListener('click', () => { valMode = b.dataset.vm; idb.set('valMode', valMode).catch(() => {}); view.querySelectorAll('[data-vm]').forEach(x => x.setAttribute('aria-pressed', x === b)); drawVal(); }));
  if (!entries.length) { if (packUrl('ui.empty')) return; featured().then(u => { const st = view.querySelector('.stack'); if (st && u.length) st.outerHTML = `<div class="fan-empty">${fanHtml(u)}</div>`; }); return; }
  $('#cs').value = collSort;
  const draw = () => {
    const q = norm(collQ);
    const rows = entries.filter(e => !q || norm(e.name + ' ' + e.setName + ' ' + e.localId + (isBase(e) ? '' : ' ' + langLbl(e.lang) + ' ' + langTag(e.lang)) + (e.orig ? ' ' + e.orig : '') + (e.en ? ' ' + e.en : '')).includes(q));
    const cmp = { value: (a, b) => (b.value || 0) * b.qty - (a.value || 0) * a.qty, recent: (a, b) => b.added - a.added, name: (a, b) => a.name.localeCompare(b.name, 'fr'), set: (a, b) => (a.setName || '').localeCompare(b.setName || '', 'fr') || parseInt(a.localId) - parseInt(b.localId), gain: (a, b) => (trendOf(b) ?? -1e9) - (trendOf(a) ?? -1e9), loss: (a, b) => (trendOf(a) ?? 1e9) - (trendOf(b) ?? 1e9) }[collSort];
    rows.sort(cmp);
    const box = $('#clist');
    if (collMode === 'pokemon') return drawPokemon(box, rows);
    box.className = collMode === 'grid' ? 'binder' : 'list';
    box.innerHTML = rows.map(e => {
      const t = trendOf(e);
      const im = imgOf(e, collMode === 'grid' ? 'high' : 'low');
      const foil = e.variant === 'reverse' || e.variant === 'holo' ? ' foil' : '';
      const price = `<span class="price ${t == null ? '' : t >= 0 ? 'up' : 'down'}">${t != null ? (t >= 0 ? '▲' : '▼') + ' ' : ''}${eur(e.value)}</span>`;
      if (collMode === 'grid') return pocketHtml(e);
      return `<button class="item" data-card="${esc(e.id)}"${entryAttrs(e)}>${im ? `<img loading="lazy" src="${esc(im)}" alt="">` : '<span class="ph"></span>'}<span><span class="nm" style="display:block">${esc(e.name)}${e.qty > 1 ? ' ×' + e.qty : ''}</span><span class="sb" style="display:block">${esc(e.setName || '')} · ${esc(e.localId || '')}${e.official ? '/' + e.official : ''}${VAR_LBL[e.variant] ? ' · ' + VAR_LBL[e.variant] : ''}${isBase(e) ? '' : ' · ' + esc(langTag(e.lang))}</span></span><span class="pr">${price}<small>${t != null ? chgHtml(t) + ' 30 j' : ''}</small></span></button>`;
    }).join('') || '<p class="empty">Aucune carte ne correspond.</p>';
  };
  $('#cq').addEventListener('input', ev => { collQ = ev.target.value; draw(); });
  $('#cs').addEventListener('change', ev => { collSort = ev.target.value; draw(); });
  view.querySelectorAll('[data-m]').forEach(b => b.addEventListener('click', () => { collMode = b.dataset.m; pokSel = null; idb.set('collMode', collMode); view.querySelectorAll('[data-m]').forEach(x => x.setAttribute('aria-pressed', x === b)); draw(); }));
  draw();
}

// --- Extensions ---
let setQ = '', setMode = 'list', setLang = null;
// Langue des extensions affichées (français par défaut ; anglais, japonais, coréen, chinois…)
const langSegHtml = (id, cur) => `<div class="seg seg-s langseg" id="${id}" role="group" aria-label="Langue des cartes">${BROWSE.map(l => `<button type="button" data-l="${l}" aria-pressed="${l === cur}" title="${esc(langLbl(l))}">${langTag(l)}</button>`).join('')}</div>`;
async function viewSets() {
  $('#title').textContent = 'Extensions';
  setLang ||= baseLang();
  if (setLang !== baseLang()) return viewSetsLang(setLang);
  view.innerHTML = `${langSegHtml('setLangSeg', setLang)}<div class="seg" id="setModeSeg" role="group" aria-label="Affichage" style="margin-top:10px"><button type="button" data-m="list" aria-pressed="${setMode === 'list'}">${ic('layers')} Toutes</button><button type="button" data-m="rank" aria-pressed="${setMode === 'rank'}">${ic('spark')} Meilleur booster</button></div>
    <div id="setListBox"${setMode === 'rank' ? ' hidden' : ''}><a class="set dzlink" href="#designs" style="margin-top:12px"><span class="lgbox"><span class="lgph">${ic('spark')}</span></span><span><span class="nm">Chercher par design</span><span class="small" style="display:block">Caractères japonais, illustrations, gold, full art…</span></span><span class="pct">${ic('back', 'flip')}</span></a><a class="set dzlink" href="#pokemon" style="margin-top:8px"><span class="lgbox"><span class="lgph">${ic('paw')}</span></span><span><span class="nm">Chercher par Pokémon</span><span class="small" style="display:block">Toutes ses cartes, de toutes les extensions, en ajout rapide</span></span><span class="pct">${ic('back', 'flip')}</span></a><label class="search" style="margin-top:12px">${ic('search')}<input type="search" id="sq" placeholder="Règne Delta, 30ᵉ Anniversaire, 151…" value="${esc(setQ)}" aria-label="Chercher une extension"></label><div id="slist" class="list" style="margin-top:12px"><p class="empty"><span class="spin"></span> Chargement des extensions…</p></div></div>
    <div id="setRankBox"${setMode === 'list' ? ' hidden' : ''}></div>`;
  let sets;
  try { sets = await getSets(); } catch { $('#slist').innerHTML = '<p class="empty">Impossible de charger les extensions (connexion ?).</p>'; return; }
  const perSet = new Map(), seen = new Set();
  for (const e of Object.values(S.coll)) { if (!isBase(e) || seen.has(e.id) || !e.setId) continue; seen.add(e.id); perSet.set(e.setId, (perSet.get(e.setId) || 0) + 1); }
  const row = s => {
    const have = perSet.get(s.id) || 0, off = s.cardCount?.official || s.cardCount?.total || 0;
    const p = off ? Math.min(100, have / off * 100) : 0, h = hueFor(p);
    const lg = s.logo ? safeImg(s.logo + '.webp') : '';
    return `<a class="set${p >= 100 ? ' done' : ''}" href="#set-${encodeURIComponent(s.id)}"><span class="lgbox">${lg ? `<img class="lg" loading="lazy" src="${esc(lg)}" alt="">` : `<span class="lgph">${esc(s.id.toUpperCase())}</span>`}</span><span><span class="nm">${esc(s.name)}${p >= 100 ? ' ' + (packUrl('ui.setdone') ? `<img class="pk donebadge" src="${esc(packUrl('ui.setdone'))}" alt="Complété">` : ic('star', 'gold')) : ''}</span><span class="small" style="display:block">${have}/${off} cartes${have && p < 100 ? ` · il en manque <b>${Math.max(0, off - have)}</b>` : ''}</span><span class="setsum small" data-sum="${esc(s.id)}"></span><span class="bar"><i style="width:${p}%;background:hsl(${h} 72% 46%)"></i></span></span>${have ? `<span class="pct" style="color:hsl(${h} 72% 40%)">${Math.floor(p)}%</span>` : ''}</a>`;
  };
  const draw = () => {
    const q = norm(setQ);
    const list = sets.filter(s => !q || norm(s.name + ' ' + s.id).includes(q));
    const mine = list.filter(s => perSet.get(s.id));
    $('#slist').innerHTML = (mine.length && !q ? `<h2 class="h" style="margin-top:0">${hic('deco.sets', 'star')} Mes extensions</h2>${mine.map(row).join('')}<h2 class="h">${hic('deco.sets', 'layers')} Toutes les extensions</h2>` : '') + (list.map(row).join('') || '<p class="empty">Aucune extension trouvée.</p>');
    fillSummaries();
  };
  // Valeur du set et rentabilité du booster pour les extensions suivies par le robot
  const fillSummaries = async () => {
    const idx = await getHistIndex(); if (!idx?.sets) return;
    const els = [...view.querySelectorAll('[data-sum]')].filter(el => idx.sets.includes(el.dataset.sum));
    const q = [...new Set(els.map(el => el.dataset.sum))].slice(0, 40);
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (q.length) {
        const id = q.shift(); const sm = await setSummary(id).catch(() => null); if (!sm) continue;
        const pc = sm.ratio != null ? Math.round(sm.ratio * 100) : null;
        view.querySelectorAll(`[data-sum="${CSS.escape(id)}"]`).forEach(el => { el.innerHTML = `Set complet ≈ <b>${eur(sm.total)}</b>${pc != null ? ` · booster <b class="rq ${rqCls(pc)}">${pc} %</b>` : ''}`; });
      }
    }));
  };
  // Classement : valeur moyenne des cartes d'un booster comparée à son prix, pour chaque extension suivie
  const drawRank = async () => {
    const box = $('#setRankBox'); if (!box) return;
    box.innerHTML = '<p class="empty"><span class="spin"></span> Calcul de la rentabilité de chaque extension…</p>';
    const idx = await getHistIndex().catch(() => null);
    const q = [...(idx?.sets || [])], res = [];
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (q.length) { const sm = await setSummary(q.shift()).catch(() => null); if (sm?.ratio != null) res.push(sm); }
    }));
    res.sort((a, b) => b.ratio - a.ratio || b.ev - a.ev);
    const byId = new Map(sets.map(s => [s.id, s]));
    const row = (r, i) => {
      const s = byId.get(r.id), lg = s?.logo ? safeImg(s.logo + '.webp') : '', pc = Math.round(r.ratio * 100);
      return `<a class="set" href="#set-${encodeURIComponent(r.id)}"><span class="lgbox">${lg ? `<img class="lg" loading="lazy" src="${esc(lg)}" alt="">` : `<span class="lgph">${esc(r.id.toUpperCase())}</span>`}</span><span><span class="nm">${i + 1}. ${esc(s?.name || r.name)}</span><span class="small" style="display:block">≈ <b>${eur(r.ev)}</b> de cartes par booster à ${eur(r.price)}</span><span class="small" style="display:block">Booster rentable : ${winTxt(r.pWin)}</span>${SET_RATES[r.id]?.special ? '<span class="small" style="display:block">Set spécial : vendu en coffrets, souvent plus cher</span>' : ''}</span><span class="pct rq ${rqCls(pc)}">${pc} %</span></a>`;
    };
    if ($('#setRankBox') !== box) return;
    box.innerHTML = res.length ? `<p class="small" style="margin:12px 2px 10px">Valeur moyenne des cartes d'un booster comparée à son prix (6 € par défaut, à régler dans chaque extension). Les boosters des anciennes extensions et des sets spéciaux coûtent souvent plus cher : mets leur vrai prix pour un classement juste.</p><div class="list">${res.map(row).join('')}</div>` : '<p class="empty">Pas encore de données de prix pour le classement.</p>';
  };
  const setModeTo = m => {
    setMode = m;
    view.querySelectorAll('#setModeSeg button').forEach(x => x.setAttribute('aria-pressed', x.dataset.m === m));
    $('#setListBox').hidden = m !== 'list'; $('#setRankBox').hidden = m !== 'rank';
    if (m === 'rank') drawRank();
  };
  view.querySelectorAll('#setModeSeg button').forEach(b => b.addEventListener('click', () => setModeTo(b.dataset.m)));
  bindLangSeg();
  $('#sq').addEventListener('input', ev => { setQ = ev.target.value; draw(); });
  draw();
  if (setMode === 'rank') drawRank();
}

// --- Extensions dans une autre langue (anglais, japonais, coréen, chinois…) ---
const setQL = {};
function langNote(L) {
  if (L === 'en') return 'Cartes anglaises : les mêmes extensions que les françaises, avec leurs noms et leurs images en anglais. Prix : TCGplayer (marché des cartes anglaises).';
  if (L === 'ja') return 'Cartes japonaises : base japonaise de TCGdex, complétée chaque semaine avec TCGplayer Japon (images manquantes, extensions récentes ou absentes). Noms des Pokémon en français. Prix : Cardmarket (produit japonais), sinon TCGplayer Japon.';
  if (L === 'zh-cn') return "Chinois simplifié (Chine continentale, codes « CS… », « CSV… ») : ces extensions n'existent pas ailleurs et la base n'a presque aucune de leurs cartes. Scanne ta carte ou ajoute-la à la main : tu choisis la même illustration en version française ou japonaise, qui sert d'image. Le prix français n'est jamais utilisé.";
  return `Cartes en ${langLbl(L).toLowerCase()} : mêmes extensions et mêmes numéros que les japonaises. Quand la base n'a pas la version en ${langLbl(L).toLowerCase()}, l'appli montre la japonaise. Aucun site ne cote ces cartes : le prix affiché est celui de la carte japonaise, comme repère.`;
}
function bindLangSeg(id = 'setLangSeg', onPick) {
  view.querySelectorAll(`#${id} [data-l]`).forEach(b => b.addEventListener('click', () => {
    if (onPick) return onPick(b.dataset.l);
    setLang = b.dataset.l; viewSets();
  }));
  const cur = view.querySelector(`#${id} [aria-pressed="true"]`), bar = view.querySelector('#' + id);
  if (cur && bar) bar.scrollLeft = cur.offsetLeft - bar.clientWidth / 2 + cur.clientWidth / 2;
}
const setCode = id => String(id).replace(/_\d+$/, '');
const monthYear = d => { const t = Date.parse(d + 'T12:00:00'); return t ? new Date(t).toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' }) : ''; };
async function viewSetsLang(L) {
  view.innerHTML = `${langSegHtml('setLangSeg', L)}
    <p class="small langnote">${esc(langNote(L))}</p>${L === 'zh-cn' ? manualBtn('Ajouter une carte chinoise à la main', '', L) : ''}
    <a class="set dzlink" href="#pokemon" id="toPkL"><span class="lgbox"><span class="lgph">${ic('paw')}</span></span><span><span class="nm">Chercher par Pokémon</span><span class="small" style="display:block">Toutes ses cartes en ${esc(langLbl(L).toLowerCase())}, en ajout rapide</span></span><span class="pct">${ic('back', 'flip')}</span></a>
    <label class="search" style="margin-top:12px">${ic('search')}<input type="search" id="sq" placeholder="${isAsia(L) ? 'Nom ou code : 151, SV2a, Eevee Heroes…' : "Nom de l'extension…"}" value="${esc(setQL[L] || '')}" aria-label="Chercher une extension"></label>
    <div id="slist" class="list" style="margin-top:12px"><p class="empty"><span class="spin"></span> Chargement des extensions…</p></div>`;
  bindLangSeg();
  $('#toPkL').addEventListener('click', () => { pkLang = L; });
  let sets;
  try { sets = await getSetsIn(L); } catch { if ($('#slist')) $('#slist').innerHTML = '<p class="empty">Impossible de charger les extensions (connexion ?).</p>'; return; }
  if (setLang !== L || !$('#slist')) return;
  const perSet = new Map(), seen = new Set();
  for (const e of Object.values(S.coll)) { if (langOf(e) !== L || !e.setId || seen.has(e.id)) continue; seen.add(e.id); const k = e.setId.toLowerCase(); perSet.set(k, (perSet.get(k) || 0) + 1); }
  const asia = isAsia(L);
  const row = s => {
    const have = perSet.get(s.id.toLowerCase()) || 0, off = s.cardCount?.official || s.cardCount?.total || 0;
    const p = off ? Math.min(100, have / off * 100) : 0, h = hueFor(p);
    const lg = s.logo ? safeImg(s.logo + '.webp') : '';
    const main = asia && s._en ? s._en : s.name;
    const sub = [asia && s._en && s.name !== s._en ? s.name : '', setCode(s.id), monthYear(s._d)].filter(Boolean).join(' · ');
    return `<a class="set${p >= 100 ? ' done' : ''}" href="#set-${encodeURIComponent(s.id)}@${L}"><span class="lgbox">${lg ? `<img class="lg" loading="lazy" src="${esc(lg)}" alt="">` : `<span class="lgph">${esc(setCode(s.id).toUpperCase())}</span>`}</span><span><span class="nm">${esc(main)}${p >= 100 ? ' ' + ic('star', 'gold') : ''}</span><span class="small" style="display:block">${esc(sub)}</span><span class="small" style="display:block">${have}/${off || '?'} cartes${have && p < 100 ? ` · il en manque <b>${Math.max(0, off - have)}</b>` : ''}</span><span class="bar"><i style="width:${p}%;background:hsl(${h} 72% 46%)"></i></span></span>${have ? `<span class="pct" style="color:hsl(${h} 72% 40%)">${Math.floor(p)}%</span>` : ''}</a>`;
  };
  const draw = () => {
    const q = norm(setQL[L] || '');
    const list = sets.filter(s => !q || norm(s.name + ' ' + (s._en || '') + ' ' + s.id).includes(q));
    const mine = list.filter(s => perSet.get(s.id.toLowerCase()));
    $('#slist').innerHTML = (mine.length && !q ? `<h2 class="h" style="margin-top:0">${hic('deco.sets', 'star')} Mes extensions</h2>${mine.map(row).join('')}<h2 class="h">${hic('deco.sets', 'layers')} Toutes les extensions</h2>` : '') + (list.map(row).join('') || '<p class="empty">Aucune extension trouvée.</p>');
  };
  $('#sq').addEventListener('input', ev => { setQL[L] = ev.target.value; draw(); });
  draw();
}
// Grille en ajout rapide : toucher = +1, « − » = −1, appui long = fiche
function bindQuickGrid(grid, isOn, onQuick) {
  let lpTimer = null, lpFired = false;
  grid.addEventListener('pointerdown', e => {
    if (!isOn()) return; const t = e.target.closest('[data-card]'); if (!t || e.target.closest('[data-minus]')) return;
    lpFired = false; clearTimeout(lpTimer);
    lpTimer = setTimeout(() => { lpFired = true; openCard(refOfEl(t), { list: [...grid.querySelectorAll('[data-card]')].map(refOfEl) }); }, 550);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => grid.addEventListener(ev, () => clearTimeout(lpTimer)));
  grid.addEventListener('contextmenu', e => { if (isOn()) e.preventDefault(); });
  grid.addEventListener('click', e => {
    if (!isOn()) return;
    const t = e.target.closest('[data-card]'); if (!t) return;
    e.preventDefault(); e.stopPropagation();
    if (lpFired) { lpFired = false; return; }
    onQuick(t, e.target.closest('[data-minus]') ? -1 : 1);
  });
}
// Ajoute ou retire un exemplaire d'une carte étrangère (version choisie si elle existe, sinon la normale ou celle qui existe)
async function quickAddIn(cid, L, delta) {
  const db = L === baseLang() ? '' : L;
  const card = await (db ? getCardIn(cid, db) : getCard(cid)).catch(() => null);
  if (!card) { toast('Carte indisponible (hors ligne ?)'); return null; }
  const vars = cardVars(card), known = vars.filter(([, , k]) => k).map(([v]) => v);
  let v = SINGLE_FINISH.test(card.set?.id || cid) ? 'normal' : known.includes(quickVar) ? quickVar : known.includes('normal') ? 'normal' : (known[0] || 'normal');
  if (delta < 0) { const mine = Object.values(S.coll).filter(e => e.id === cid && langOf(e) === L); const e = mine.find(e => e.variant === v) || mine[0]; if (!e) return null; v = e.variant; }
  upsert(card, v, { qty: Math.max(0, (S.coll[ownedKey(cid, v, L)]?.qty || 0) + delta) }, L);
  const lbl = (vars.find(([x]) => x === v) || [, ''])[1];
  toast(`${delta > 0 ? '+1' : '−1'} ${card._asia ? frNameOf(card, card._db) : card.name}${known.length > 1 ? ' · ' + lbl : ''} · ${langTag(L)}`);
  return card;
}
let setFilterL = 'all';
async function viewSetIn(id, L) {
  $('#title').textContent = 'Extension';
  view.innerHTML = '<p class="empty"><span class="spin"></span> Chargement…</p>';
  const asia = isAsia(L), db = L === baseLang() ? '' : L;
  await getDexNames();
  let set;
  try { set = await getSetIn(id, L); } catch {}
  if (location.hash.slice(1) && !decodeURIComponent(location.hash.slice(1)).startsWith('set-' + id + '@')) return;
  if (!set) { view.innerHTML = `<p class="empty">Extension introuvable ou hors ligne.</p><a class="btn" href="#extensions">${ic('back')} Retour</a>`; return; }
  setLang = L;
  const title = asia && set._en ? set._en : set.name;
  $('#title').textContent = title;
  const cards = (set.cards || []).map(c => ({ ...c, _title: asia ? frNameOf(c, set._src) : c.name }));
  let own = ownedIdsL(L);
  const off = set.cardCount?.official || cards.length;
  const isMain = c => { const n = parseInt(c.localId, 10); return Number.isFinite(n) && n <= off && /^\d+$/.test(c.localId); };
  const main = cards.filter(isMain), extra = cards.filter(c => !isMain(c));
  const mineVal = () => Object.values(S.coll).filter(e => langOf(e) === L && String(e.setId || '').toLowerCase() === String(set.id).toLowerCase()).reduce((a, e) => a + (e.value || 0) * e.qty, 0);
  const hm0 = main.filter(c => own.has(c.id)).length, ha0 = cards.filter(c => own.has(c.id)).length;
  const p = off ? hm0 / off * 100 : 0;
  const lg = set.logo ? safeImg(set.logo + '.webp') : '';
  const notes = [
    set._src === 'ja' && L !== 'ja' ? `Liste et images de la version japonaise : la base n'a pas encore les cartes en ${langLbl(L).toLowerCase()} de cette extension (mêmes numéros).` : '',
    set._virtual ? 'Extension absente de la base TCGdex : cartes, images et prix viennent de TCGplayer Japon (mis à jour chaque semaine), noms traduits depuis l\'anglais.' : set._added ? 'Cartes absentes de la base TCGdex complétées avec TCGplayer Japon.' : ''
  ].filter(Boolean);
  view.innerHTML = `
    <a href="#extensions" class="backlink">${ic('back')} Extensions en ${esc(langLbl(L).toLowerCase())}</a>
    <section class="set-hero">
      ${lg ? `<img class="set-logo" src="${esc(lg)}" alt="${esc(title)}">` : ''}
      <div class="sh-row">
        ${ring(p)}
        <div>
          <div class="sh-count"><b id="shHave">${hm0}</b>/${off}</div>
          <div>Il te manque <b id="shMiss">${Math.max(0, off - hm0)}</b> carte${off - hm0 > 1 ? 's' : ''}</div>
          ${extra.length ? `<div class="small">Secrètes et spéciales : <span id="shExtra">${ha0 - hm0}</span>/${extra.length}</div>` : ''}
          <div class="small">${esc([asia && set._en && set.name !== set._en ? set.name : '', setCode(set.id), set.releaseDate ? 'sortie le ' + new Date(set.releaseDate).toLocaleDateString('fr-FR') : ''].filter(Boolean).join(' · '))}</div>
        </div>
      </div>
      <div class="chips" style="margin-top:12px"><span class="chip">${ic('coins')} Tes cartes : <b id="shVal">${eur(mineVal())}</b></span><span class="chip">${esc(langLbl(L))}</span></div>
    </section>
    ${notes.length ? `<p class="small langnote">${notes.map(esc).join(' ')}</p>` : ''}
    <h2 class="h">${ic('grid')} Cartes de l'extension</h2>
    <div class="seg" id="setFilterSeg" role="group" aria-label="Filtre">
      <button data-f="all" aria-pressed="${setFilterL === 'all'}">Toutes <span class="cnt">${cards.length}</span></button><button data-f="miss" aria-pressed="${setFilterL === 'miss'}">Manquantes <span class="cnt" id="cntMiss">${cards.length - ha0}</span></button><button data-f="own" aria-pressed="${setFilterL === 'own'}">Possédées <span class="cnt" id="cntOwn">${ha0}</span></button>
    </div>
    ${cards.length ? `<div class="qa-bar">
      <button type="button" id="qaBtn" class="${quickAdd ? 'main' : ''}" aria-pressed="${quickAdd}">${ic('plus')} Ajout rapide${quickAdd ? ' : activé' : ''}</button>
      <div class="seg qa-vars" id="qaVars" role="group" aria-label="Version ajoutée"${quickAdd ? '' : ' hidden'}>${[['normal', 'Normale'], ['reverse', 'Reverse'], ['holo', 'Holo']].map(([v, l]) => `<button type="button" data-qv="${v}" aria-pressed="${quickVar === v}">${l}</button>`).join('')}</div>
      <p class="small qa-help"${quickAdd ? '' : ' hidden'}>Touche une carte pour en ajouter un exemplaire en ${esc(langLbl(L).toLowerCase())}, « − » pour en retirer un, appui long pour ouvrir sa fiche. Si la version choisie n'existe pas pour une carte, sa version normale est ajoutée.</p>
    </div>` : ''}
    <div class="grid${quickAdd ? ' quick' : ''}" id="sgrid" style="margin-top:12px"></div>
    ${!cards.length ? '<p class="empty">La liste des cartes de cette extension n\'existe pas dans la base. Tu peux quand même ajouter les tiennes.</p>' : ''}${manualBtn("Ajouter une carte de cette extension à la main", '', L, setCode(set.id))}`;
  const tile = c => tileHtml(c, { owned: own.get(c.id) || 0, miss: setFilterL === 'all' && !own.has(c.id), db, lang: L, vars: ownedVarsL(L).get(c.id) }).replace('</button>', quickAdd && own.has(c.id) ? `<span class="qminus" data-minus="1" role="button" aria-label="Retirer un exemplaire">−</span></button>` : '</button>');
  const draw = () => {
    const list = cards.filter(c => setFilterL === 'all' || (setFilterL === 'own') === own.has(c.id));
    $('#sgrid').innerHTML = list.map(tile).join('') || '<p class="empty">Rien ici.</p>';
  };
  const refreshHead = () => {
    const hm = main.filter(c => own.has(c.id)).length, ha = cards.filter(c => own.has(c.id)).length;
    const set1 = (sel, v) => { const el = $(sel); if (el) el.textContent = v; };
    set1('#shHave', hm); set1('#shMiss', Math.max(0, off - hm)); set1('#shExtra', ha - hm); set1('#cntMiss', cards.length - ha); set1('#cntOwn', ha);
    set1('#shVal', eur(mineVal()));
  };
  const grid = $('#sgrid');
  bindQuickGrid(grid, () => quickAdd, async (el, delta) => {
    el.classList.add('busy');
    const card = await quickAddIn(el.dataset.card, L, delta);
    el.classList.remove('busy');
    if (!card) return;
    own = ownedIdsL(L);
    const c = cards.find(x => x.id === el.dataset.card); if (!c || !el.isConnected) return;
    const tmp = document.createElement('div'); tmp.innerHTML = tile(c); const nt = tmp.firstElementChild;
    nt.classList.add(delta > 0 ? 'pop' : 'unpop'); el.replaceWith(nt);
    refreshHead();
  });
  $('#qaBtn')?.addEventListener('click', () => {
    quickAdd = !quickAdd;
    const b = $('#qaBtn'); b.classList.toggle('main', quickAdd); b.setAttribute('aria-pressed', quickAdd); b.innerHTML = `${ic('plus')} Ajout rapide${quickAdd ? ' : activé' : ''}`;
    $('#qaVars').hidden = !quickAdd; view.querySelector('.qa-help').hidden = !quickAdd;
    grid.classList.toggle('quick', quickAdd); draw();
  });
  view.querySelectorAll('[data-qv]').forEach(b => b.addEventListener('click', () => { quickVar = b.dataset.qv; view.querySelectorAll('[data-qv]').forEach(x => x.setAttribute('aria-pressed', x === b)); }));
  view.querySelectorAll('#setFilterSeg button').forEach(b => b.addEventListener('click', () => { setFilterL = b.dataset.f; view.querySelectorAll('#setFilterSeg button').forEach(x => x.setAttribute('aria-pressed', x === b)); draw(); }));
  draw();
}

// --- Designs : chercher des cartes par style d'illustration (index refait chaque matin par le robot des prix) ---
const DESIGNS = [
  { k: 'JP', l: 'Caractères japonais', d: "Le nom de l'attaque écrit en grand, en japonais, dans l'illustration. Récentes (Méga-Évolution) : les « Méga attaque rare » et 3 promos. XY (2014-2016) : les M-EX, d'où vient ce style." },
  { k: 'SIR', l: 'Illustration spéciale', d: "Une scène illustrée sur toute la carte, pour les Pokémon-ex et les Dresseurs." },
  { k: 'IR', l: 'Illustration rare', d: "Le Pokémon dans son décor, illustré sur toute la carte." },
  { k: 'GOLD', l: 'Gold', d: "Cartes dorées : hyper rares et méga hyper rares." },
  { k: 'FA', l: 'Full art', d: "Pokémon-ex et Dresseurs en pleine carte, texturés (ultra rares)." },
  { k: 'SHINY', l: 'Chromatiques', d: "Pokémon chromatiques (shiny), surtout dans Destinées de Paldea." },
  { k: 'SPE', l: 'Spéciales', d: "Pikachu des 30 ans, RGB et futuristes, Noir & Blanc." },
  { k: 'RETRO', l: 'Rétro', d: "Collection Classique des 30 ans : des cartes cultes dans leur design d'origine." }
];
let dzSel = 'JP', dzEra = 'all', dzOwn = 'all', dzSort = 'new', dzQ = '', dzMax = 120, designsP = null, designsT = 0;
const getDesigns = () => { if (!designsP || Date.now() - designsT > 6e5) { designsT = Date.now(); designsP = getJson('history/designs.json'); } return designsP; };
const tcgImg = u => !u ? '' : /^https:|^tcgp:|^ppd:/.test(u) ? u : 'https://assets.tcgdex.net/' + u;
async function viewDesigns() {
  $('#title').textContent = 'Designs';
  dzRedraw = null;
  view.innerHTML = `<a href="#extensions" class="backlink">${ic('back')} Toutes les extensions</a><div id="dzBox"><p class="empty"><span class="spin"></span> Chargement des designs…</p></div>`;
  const data = await getDesigns();
  const box = $('#dzBox'); if (!box) return;
  if (!data?.cards?.length) { box.innerHTML = '<p class="empty">Les designs arrivent avec le prochain relevé des prix (chaque matin).</p>'; return; }
  const sets = data.sets || {};
  const cards = data.cards.map(([id, name, k, set, img, v]) => ({ id, name, k, set, v, image: tcgImg(img), lid: id.slice(set.length + 1), era: sets[set]?.s === 'xy' ? 'xy' : 'me', sn: sets[set]?.n || set, sy: (sets[set]?.d || '').slice(0, 4) }));
  const nOf = k => cards.filter(c => c.k === k).length;
  const byId = new Map(cards.map(c => [c.id, c]));
  box.innerHTML = `<div class="seg nseg dzseg" id="dzSeg" role="group" aria-label="Design">${DESIGNS.filter(d => nOf(d.k)).map(d => `<button type="button" data-dz="${d.k}" aria-pressed="${d.k === dzSel}">${esc(d.l)} <span class="cnt">${nOf(d.k)}</span></button>`).join('')}</div>
    <p class="small dzdesc" id="dzDesc"></p>
    <div id="dzEra"></div>
    <div class="dzbar"><label class="search">${ic('search')}<input type="search" id="dzQ" placeholder="Pokémon, set…" value="${esc(dzQ)}" aria-label="Chercher dans ce design"></label>
      <select id="dzSort" aria-label="Ordre"><option value="new">Par extension</option><option value="exp">Plus chères</option><option value="cheap">Moins chères</option></select></div>
    <div class="seg seg-s dzfit" id="dzOwn" role="group" aria-label="Filtre"></div>
    <div class="qa-bar">
      <button type="button" id="qaBtn" class="${quickAdd ? 'main' : ''}" aria-pressed="${quickAdd}">${ic('plus')} Ajout rapide${quickAdd ? ' : activé' : ''}</button>
      <p class="small qa-help"${quickAdd ? '' : ' hidden'}>Touche une carte pour en ajouter un exemplaire, « − » pour en retirer un, appui long pour ouvrir sa fiche et choisir la version.</p>
    </div>
    <p class="small dzsum" id="dzSum"></p>
    <div class="grid${quickAdd ? ' quick' : ''}" id="dzGrid"></div><div id="dzMore"></div>
    <p class="small" style="margin:16px 2px 0">Classement refait chaque matin avec les prix (moyenne Cardmarket des 7 derniers jours)${data.updated ? `, dernier le ${new Date(data.updated + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}` : ''}. Les nouvelles cartes de ces raretés s'ajoutent toutes seules.</p>`;
  $('#dzSort').value = dzSort;
  // Cartes affichées selon le design, l'époque et la recherche
  const pick = () => {
    const def = DESIGNS.find(d => d.k === dzSel && nOf(d.k)) || DESIGNS.find(d => nOf(d.k));
    dzSel = def.k;
    const owned = ownedIds(), q = norm(dzQ);
    const inDz = cards.filter(c => c.k === def.k);
    const eras = def.k === 'JP' ? [['all', 'Toutes', inDz.length], ['me', 'Récentes', inDz.filter(c => c.era === 'me').length], ['xy', 'XY', inDz.filter(c => c.era === 'xy').length]] : [];
    if (!eras.length || eras.some(e => !e[2])) { eras.length = 0; dzEra = 'all'; }
    const all = inDz.filter(c => (dzEra === 'all' || c.era === dzEra) && (!q || norm(c.name + ' ' + c.sn).includes(q)));
    return { def, eras, owned, q, all, have: all.filter(c => owned.get(c.id)), miss: all.filter(c => !owned.get(c.id)) };
  };
  // Compteurs J'ai / Il me manque et total (mis à jour aussi après un ajout rapide)
  const head = r => {
    const sum = a => a.reduce((t, c) => t + (c.v || 0), 0);
    $('#dzOwn').innerHTML = [['all', 'Toutes', r.all.length], ['have', "J'ai", r.have.length], ['miss', 'Il me manque', r.miss.length]].map(([k, l, n]) => `<button type="button" data-own="${k}" aria-pressed="${dzOwn === k}">${l} <span class="cnt">${n}</span></button>`).join('');
    $('#dzSum').innerHTML = r.all.length ? `Tu en as <b>${r.have.length}</b> sur ${r.all.length}${r.have.length ? ` (≈ ${eur(sum(r.have))})` : ''}${r.miss.length ? ` · il t'en manque ${r.miss.length}, ≈ <b>${eur(sum(r.miss))}</b> pour toutes les avoir` : ' · collection complète !'}` : '';
  };
  const tile = (c, owned) => {
    const n = owned.get(c.id) || 0;
    return tileHtml({ id: c.id, name: c.name, image: c.image, localId: c.v != null ? `${c.lid} · ${eur(c.v)}` : c.lid }, { owned: n, miss: !n })
      .replace('</button>', quickAdd && n ? '<span class="qminus" data-minus="1" role="button" aria-label="Retirer un exemplaire">−</span></button>' : '</button>');
  };
  const draw = () => {
    if (!$('#dzGrid')) return;
    const r = pick();
    $('#dzDesc').textContent = r.def.d;
    $('#dzEra').innerHTML = r.eras.length ? `<div class="seg seg-s dzfit" role="group" aria-label="Époque" style="margin-bottom:10px">${r.eras.map(([k, l, n]) => `<button type="button" data-era="${k}" aria-pressed="${dzEra === k}">${l} <span class="cnt">${n}</span></button>`).join('')}</div>` : '';
    head(r);
    let list = dzOwn === 'have' ? r.have : dzOwn === 'miss' ? r.miss : r.all;
    if (dzSort === 'exp') list = list.slice().sort((a, b) => (b.v ?? -1) - (a.v ?? -1));
    else if (dzSort === 'cheap') list = list.slice().sort((a, b) => (a.v ?? 1e9) - (b.v ?? 1e9));
    let html = '', last = null;
    for (const c of list.slice(0, dzMax)) {
      if (dzSort === 'new' && c.set !== last) { last = c.set; html += `<div class="gsep"><span>${esc(c.sn)}</span><span>${esc(c.sy)}</span></div>`; }
      html += tile(c, r.owned);
    }
    $('#dzGrid').innerHTML = html || `<p class="empty" style="grid-column:1/-1">${r.q ? 'Aucune carte ne correspond à ta recherche.' : dzOwn === 'have' ? "Tu n'en as encore aucune." : 'Tu les as toutes !'}</p>`;
    $('#dzMore').innerHTML = list.length > dzMax ? `<button type="button" class="sm" id="dzMoreBtn" style="width:100%;margin-top:12px">Voir les ${list.length - dzMax} suivantes</button>` : '';
    $('#dzMoreBtn')?.addEventListener('click', () => { dzMax += 120; draw(); });
  };
  dzRedraw = draw;
  // Ajout rapide, comme dans une extension : +1 / −1 au toucher, la carte reste à sa place pour enchaîner
  const quick = async (el, delta) => {
    const cid = el.dataset.card;
    el.classList.add('busy');
    let card; try { card = await getCard(cid); } catch {}
    el.classList.remove('busy');
    if (!card) { toast('Carte indisponible (hors ligne ?)'); return; }
    const vars = cardVars(card), known = vars.filter(([, , k]) => k).map(([v]) => v);
    const mine = Object.values(S.coll).filter(e => e.id === cid && isBase(e));
    let v = mine[0]?.variant || known[0] || 'normal';
    if (delta < 0 && !mine.length) return;
    const q = (S.coll[ownedKey(cid, v)]?.qty || 0) + delta;
    upsert(card, v, { qty: Math.max(0, q) });
    const r = pick(); head(r);
    const c = byId.get(cid); if (!c || !el.isConnected) return;
    const tmp = document.createElement('div'); tmp.innerHTML = tile(c, r.owned); const nt = tmp.firstElementChild;
    nt.classList.add(delta > 0 ? 'pop' : 'unpop'); el.replaceWith(nt);
    const lbl = (vars.find(([x]) => x === v) || [, ''])[1];
    toast(`${delta > 0 ? '+1' : '−1'} ${card.name}${known.length > 1 ? ' · ' + lbl : ''}`);
  };
  const grid = $('#dzGrid');
  let lpTimer = null, lpFired = false;
  grid.addEventListener('pointerdown', e => {
    if (!quickAdd) return; const t = e.target.closest('[data-card]'); if (!t || e.target.closest('[data-minus]')) return;
    lpFired = false; clearTimeout(lpTimer);
    lpTimer = setTimeout(() => { lpFired = true; const list = [...grid.querySelectorAll('[data-card]')].map(x => x.dataset.card); openCard(t.dataset.card, { list }); }, 550);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => grid.addEventListener(ev, () => clearTimeout(lpTimer)));
  grid.addEventListener('contextmenu', e => { if (quickAdd) e.preventDefault(); });
  grid.addEventListener('click', e => {
    if (!quickAdd) return;
    const t = e.target.closest('[data-card]'); if (!t) return;
    e.preventDefault(); e.stopPropagation();
    if (lpFired) { lpFired = false; return; }
    quick(t, e.target.closest('[data-minus]') ? -1 : 1);
  });
  $('#qaBtn').addEventListener('click', () => {
    quickAdd = !quickAdd;
    const b = $('#qaBtn'); b.classList.toggle('main', quickAdd); b.setAttribute('aria-pressed', quickAdd); b.innerHTML = `${ic('plus')} Ajout rapide${quickAdd ? ' : activé' : ''}`;
    view.querySelector('.qa-help').hidden = !quickAdd;
    grid.classList.toggle('quick', quickAdd); draw();
  });
  $('#dzSeg').addEventListener('click', e => {
    const b = e.target.closest('[data-dz]'); if (!b) return;
    dzSel = b.dataset.dz; dzEra = 'all'; dzMax = 120;
    $('#dzSeg').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
    draw();
  });
  $('#dzEra').addEventListener('click', e => { const b = e.target.closest('[data-era]'); if (b) { dzEra = b.dataset.era; dzMax = 120; draw(); } });
  $('#dzOwn').addEventListener('click', e => { const b = e.target.closest('[data-own]'); if (b) { dzOwn = b.dataset.own; dzMax = 120; draw(); } });
  $('#dzSort').addEventListener('change', e => { dzSort = e.target.value; dzMax = 120; draw(); });
  $('#dzQ').addEventListener('input', e => { dzQ = e.target.value; dzMax = 120; draw(); });
  draw();
  $('#dzSeg [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
}

// --- Extensions : toutes les cartes d'un Pokémon, de toutes les extensions, avec ajout rapide ---
let pkQ = '', pkOwn = 'all', pkMax = 120, pkRun = 0, pkLang = null;
// Prix sous les vignettes : relevé du robot pour les extensions suivies, sinon fiche de la carte (gardée en cache)
const pkPrices = new Map();
const pkKey = (c, L) => L && L !== baseLang() ? L + ':' + c.id : c.id;
async function priceForSearch(c, L) {
  const db = L && L !== baseLang() ? L : '', k = pkKey(c, L);
  if (pkPrices.has(k)) return pkPrices.get(k);
  let v = null;
  if (!db) {
    const st = await loadSetStats(c.set).catch(() => null);
    const row = st?.cards?.find(r => r[0] === c.id);
    if (row) v = priceOf(rowToCard(row), 'normal').value;
  }
  if (v == null) {
    const card = await (db ? getCardIn(c.id, db) : getCard(c.id)).catch(() => null);
    if (card) { const vars = cardVars(card), dv = (vars.find(([, , k]) => k) || vars[0] || ['normal'])[0]; v = priceFor(card, dv, L || baseLang()).value; }
  }
  pkPrices.set(k, v ?? null);
  return v ?? null;
}
async function runPool(items, n, fn) { const q = items.slice(); await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => { while (q.length) await fn(q.shift()); })); }
const setOfId = id => id.slice(0, id.lastIndexOf('-'));
async function cardsNamed(q, lang = S.lang) {
  const out = [];
  for (let page = 1; page <= 8; page++) {
    const l = await api(`/cards?name=${encodeURIComponent(q)}&pagination:page=${page}&pagination:itemsPerPage=100`, 24, false, lang) || [];
    out.push(...l); if (l.length < 100) break;
  }
  return out;
}
// Recherche « nom + numéro » : « Reptincel 79 », « reptincel n°079 », « Reptincel MEP 79 », « Dracaufeu 4/102 »
const PROMO_CODES = /^(mep|svp|swshp|smp|xyp|bwp|hgssp|dpp|np|basep|wp|sv-p|m-p|s-p|sm-p|xy-p|bw-p)$/i;
function parsePkQuery(q) {
  const t = String(q || '').trim().split(/\s+/).filter(Boolean);
  let num = null, total = null, code = null;
  const last = (t[t.length - 1] || '').replace(/^(n°|no\.?|#)/i, '');
  const m = last.match(/^(\d{1,3})(?:\/(\d{1,3}))?$/);
  if (m && t.length > 1) {
    num = parseInt(m[1], 10); total = m[2] ? parseInt(m[2], 10) : null; t.pop();
    if (/^(n°|no\.?|#|numero|numéro)$/i.test(t[t.length - 1] || '')) t.pop();
    if (PROMO_CODES.test(t[t.length - 1] || '') && t.length > 1) code = t.pop().toLowerCase();
  }
  return { name: t.join(' '), num, total, code };
}
// Distance d'édition (fautes de frappe)
function lev(a, b) {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
// Nom de Pokémon tapé (français ou anglais, même avec une faute : « Reptincelle ») → numéro de Pokédex
function resolveDex(q) {
  if (!DEX?.species) return null;
  const k = normName(q); if (k.length < 3) return null;
  const enOf = n => normName(DN?.en?.[n] || DEX.species[n]?.[1] || '');
  for (let n = 1; n < DEX.species.length; n++) { const sp = DEX.species[n]; if (sp && (normName(sp[0]) === k || enOf(n) === k)) return { n, name: sp[0], exact: true }; }
  const inName = matchDex(q)[0] || matchDexL(q, 'en')[0];
  if (inName) return { n: inName, name: DEX.species[inName][0], exact: false, part: true };
  let best = null, bd = 99;
  for (let n = 1; n < DEX.species.length; n++) {
    const sp = DEX.species[n]; if (!sp) continue;
    for (const c of [normName(sp[0]), enOf(n)]) { if (Math.abs(c.length - k.length) > 3) continue; const d = lev(k, c); if (d < bd) { bd = d; best = { n, name: sp[0] }; } }
  }
  const tol = k.length >= 8 ? 3 : k.length >= 5 ? 2 : 1;
  return best && bd <= tol ? { ...best, exact: false } : null;
}
// Cartes d'un Pokémon dans une autre langue, par numéro de Pokédex
async function cardsByDex(n, L) {
  const fetchAll = async db => { const out = []; for (let page = 1; page <= 6; page++) { const l = await api(`/cards?dexId=eq:${n}&pagination:page=${page}&pagination:itemsPerPage=100`, 24, false, db).catch(() => null) || []; out.push(...l); if (l.length < 100) break; } return out; };
  const list = (await fetchAll(L)).map(c => ({ ...c }));
  if (isAsia(L)) {
    const sets = await getSetsIn(L).catch(() => []);
    const inL = new Set(sets.map(s => s.id.toLowerCase()));
    const have = new Set(list.map(c => c.id.toLowerCase()));
    // Coréen, chinois… : les cartes japonaises des extensions sorties dans cette langue
    if (L !== 'ja') for (const c of await fetchAll('ja')) if (!have.has(c.id.toLowerCase()) && inL.has(setOfId(c.id).toLowerCase())) { list.push({ ...c, _jaData: 1 }); have.add(c.id.toLowerCase()); }
    // Extensions ajoutées par le robot (absentes de TCGdex)
    const idx = await getAsiaIdx();
    for (const sid of (idx.vdex?.[n] || []).filter(id => inL.has(id.toLowerCase()))) {
      const f = await asiaFile(sid);
      for (const [lid, t] of Object.entries(f?.cards || {})) if ((t[4] || []).includes(n) && !have.has(`${sid}-${lid}`.toLowerCase())) list.push(virtualCard(sid, lid, t, asiaEnName(idx, sid) || sid));
    }
    // Images manquantes : version japonaise (TCGplayer Japon)
    await runPool(list.filter(c => !c.image), 4, async c => { const t = (await asiaFile(setOfId(c.id)))?.cards?.[lid3(c.localId)]; if (t) { c.image = 'tcgp:' + t[0]; c._en ||= t[2]; } });
  }
  return list.filter(c => !isPocket(setOfId(c.id)));
}
// Cartes d'un Pokémon dans la langue de l'appli (recherche par nom, en mot entier)
async function baseCards(name) {
  const k = normName(name);
  const [list, sets] = await Promise.all([cardsNamed(name), getSets()]);
  const fb = await getFallback();
  const rank = new Map(sets.map((x, i) => [x.id, i])), sname = new Map(sets.map(x => [x.id, x.name]));
  // Le nom du Pokémon en mot entier : « Mew » ne ramène pas Mewtwo, « Dracaufeu » ramène Méga-Dracaufeu X-ex
  const rx = new RegExp('(^| )' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '( |$)');
  const cards = [...new Map(list.filter(c => { const sid = setOfId(c.id); return !isPocket(sid) && rank.has(sid) && rx.test(normName(c.name)); })
    .map(c => [c.id, { ...c, set: setOfId(c.id), image: c.image || (fb[c.id]?.f ? 'ppd:' + fb[c.id].f : fb[c.id]?.p ? 'tcgp:' + fb[c.id].p : '') }])).values()]
    .sort((a, b) => rank.get(a.set) - rank.get(b.set) || String(a.localId).localeCompare(String(b.localId), 'fr', { numeric: true }));
  return { cards, sname };
}
async function foreignCards(n, L) {
  const [list, sets] = await Promise.all([cardsByDex(n, L), getSetsIn(L)]);
  const rank = new Map(sets.map((x, i) => [x.id.toLowerCase(), i]));
  const sname = new Map(sets.map(x => [x.id.toLowerCase(), isAsia(L) && x._en ? x._en : x.name]));
  const cards = [...new Map(list.map(c => [c.id, { ...c, set: setOfId(c.id), _title: isAsia(L) ? frNameOf(c, c._jaData ? 'ja' : L) : c.name }])).values()]
    .sort((a, b) => (rank.get(a.set.toLowerCase()) ?? 1e9) - (rank.get(b.set.toLowerCase()) ?? 1e9) || String(a.localId).localeCompare(String(b.localId), 'fr', { numeric: true }));
  return { cards, sname };
}
async function viewPokemon() {
  $('#title').textContent = 'Par Pokémon';
  pkRedraw = null;
  pkLang ||= baseLang();
  DEX = DEX || await getDex();
  const names = (DEX?.species || []).map(x => x?.[0]).filter(Boolean);
  view.innerHTML = `<a href="#extensions" class="backlink">${ic('back')} Toutes les extensions</a>
    ${langSegHtml('pkLangSeg', pkLang)}
    <form id="pkForm" class="dzbar" autocomplete="off" style="margin-top:10px"><label class="search">${ic('search')}<input type="search" id="pkQ" list="pkList" placeholder="Dracaufeu, Évoli, Reptincel 79…" value="${esc(pkQ)}" aria-label="Nom du Pokémon" enterkeyhint="search"></label><button type="submit" class="main">Chercher</button></form>
    <datalist id="pkList">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    <div id="pkBox">${pkQ ? '' : `<p class="empty">Tape le nom d'un Pokémon, avec son numéro si tu le connais (ex. « Reptincel 79 ») : toutes ses cartes${pkLang !== baseLang() ? ' en ' + esc(langLbl(pkLang).toLowerCase()) : ''}, de toutes les extensions, s'affichent ici. Active « Ajout rapide » pour les ajouter d'un toucher.</p>`}</div>`;
  let curQ = null;
  const go = v => { v = v.trim(); if (!v || v + '|' + pkLang === curQ) return; pkQ = v; pkOwn = 'all'; pkMax = 120; run(); };
  bindLangSeg('pkLangSeg', l => { pkLang = l; pkOwn = 'all'; pkMax = 120; viewPokemon(); });
  const run = async () => {
    const box = $('#pkBox'); if (!box || !pkQ) return;
    curQ = pkQ + '|' + pkLang;
    const myRun = ++pkRun;
    const L = pkLang, foreign = L !== baseLang(), db = foreign ? L : '';
    const qq = parsePkQuery(pkQ);
    const k = normName(qq.name);
    if (k.length < 3) { box.innerHTML = '<p class="empty">Tape au moins 3 lettres.</p>'; return; }
    box.innerHTML = `<p class="empty"><span class="spin"></span> Recherche de toutes ses cartes${foreign ? ' en ' + esc(langLbl(L).toLowerCase()) : ''}…</p>`;
    let res, note = '', dn = -1;
    try {
      if (!foreign) {
        res = await baseCards(qq.name);
        dn = (DEX?.species || []).findIndex(x => x && normName(x[0]) === k);
        // Rien sous ce nom : faute de frappe ou nom anglais (« Reptincelle », « Charmeleon ») → le Pokémon le plus proche
        if (!res.cards.length) {
          await getDexNames();
          const r = resolveDex(qq.name);
          if (r && normName(r.name) !== k) { const r2 = await baseCards(r.name); if (r2.cards.length) { res = r2; dn = r.n; note = `Aucune carte « ${esc(qq.name)} » : voici celles de <b>${esc(r.name)}</b>.`; } }
        }
      } else {
        await getDexNames();
        const r = resolveDex(qq.name);
        if (!r) { if (myRun === pkRun) box.innerHTML = `<p class="empty">Pokémon inconnu : « ${esc(qq.name)} ». Tape son nom en français (ou en anglais).</p>${manualBtn()}`; return; }
        if (normName(r.name) !== k) note = `Résultats pour <b>${esc(r.name)}</b>.`;
        dn = r.n; res = await foreignCards(r.n, L);
      }
    } catch { if (myRun === pkRun && $('#pkBox') === box) box.innerHTML = '<p class="empty">Impossible de joindre la base de cartes (connexion ?).</p>'; return; }
    if ($('#pkBox') !== box || myRun !== pkRun) return;
    let { cards } = res;
    const { sname } = res;
    if (!cards.length) { box.innerHTML = `<p class="empty">Aucune carte trouvée pour « ${esc(qq.name)} »${foreign ? ' en ' + esc(langLbl(L).toLowerCase()) : ''}. Vérifie l'orthographe (nom français du Pokémon).</p>${manualBtn('Ajouter la carte à la main', qq.name, L)}`; return; }
    // Numéro tapé après le nom : seulement cette carte (« Reptincel 79 »)
    let numNote = '';
    if (qq.num != null) {
      const f = cards.filter(c => parseInt(String(c.localId).replace(/\D/g, ''), 10) === qq.num && (!qq.code || c.set.toLowerCase() === qq.code));
      if (f.length) { cards = f; numNote = `N° ${qq.num}${qq.code ? ' ' + qq.code.toUpperCase() : ''} : ${f.length} carte${f.length > 1 ? 's' : ''}. <button type="button" class="linkbtn" id="pkAllNum">Voir toutes ses cartes</button>`; }
      else numNote = `Aucune carte n° ${qq.num} : voici toutes ses cartes.`;
    }
    const d = dn > 0 ? dexInfo(dn) : null;
    if (d && hasSprites('pkm.sprite')) await ensureSprites('pkm.sprite', [d.n]).catch(() => {});
    const nsets = new Set(cards.map(c => c.set)).size;
    const ownMap = () => foreign ? ownedIdsL(L) : ownedIds();
    const setName = id => sname.get(id) ?? sname.get(String(id).toLowerCase()) ?? id;
    box.innerHTML = `${d ? `<div class="pdx panel" style="margin-top:12px"><div class="pdx-sprite">${spriteHtml('pkm.sprite', d, 72)}</div><div><div class="pdx-name"><b>${esc(d.fr)}</b> <span class="small">#${String(d.n).padStart(3, '0')}</span></div><div class="small">${esc(d.genus)}</div><div class="tchips">${typeChips(d)}</div></div></div>` : ''}
      ${note || numNote ? `<p class="small pknote">${[note, numNote].filter(Boolean).join(' ')}</p>` : ''}
      <p class="small dzsum" id="pkSum"></p>
      <div class="seg seg-s dzfit" id="pkOwnSeg" role="group" aria-label="Filtre"></div>
      <div class="qa-bar">
        <button type="button" id="qaBtn" class="${quickAdd ? 'main' : ''}" aria-pressed="${quickAdd}">${ic('plus')} Ajout rapide${quickAdd ? ' : activé' : ''}</button>
        <div class="seg qa-vars" id="qaVars" role="group" aria-label="Version ajoutée"${quickAdd ? '' : ' hidden'}>${[['normal', 'Normale'], ['reverse', 'Reverse'], ['holo', 'Holo']].map(([v, l]) => `<button type="button" data-qv="${v}" aria-pressed="${quickVar === v}">${l}</button>`).join('')}</div>
        <p class="small qa-help"${quickAdd ? '' : ' hidden'}>Touche une carte pour en ajouter un exemplaire${foreign ? ' en ' + esc(langLbl(L).toLowerCase()) : ''}, « − » pour en retirer un, appui long pour ouvrir sa fiche. Si la version choisie n'existe pas pour une carte, c'est sa version normale, ou celle qui existe, qui est ajoutée.</p>
      </div>
      <div class="grid${quickAdd ? ' quick' : ''}" id="pkGrid" style="margin-top:12px"></div><div id="pkMore"></div>${manualBtn("Ta carte n'est pas là ? Ajoute-la à la main", d?.fr || qq.name, L)}`;
    $('#pkAllNum')?.addEventListener('click', () => { pkQ = qq.name; const i = $('#pkQ'); if (i) i.value = pkQ; curQ = null; run(); });
    const head = () => {
      const own = ownMap(), have = cards.filter(c => own.get(c.id)).length;
      $('#pkSum').innerHTML = `<b>${cards.length}</b> carte${cards.length > 1 ? 's' : ''} dans ${nsets} extension${nsets > 1 ? 's' : ''} · tu en as <b>${have}</b>${foreign ? ' en ' + esc(langLbl(L).toLowerCase()) : ''}`;
      $('#pkOwnSeg').innerHTML = [['all', 'Toutes', cards.length], ['have', "J'ai", have], ['miss', 'Il me manque', cards.length - have]].map(([kk, l, n]) => `<button type="button" data-own="${kk}" aria-pressed="${pkOwn === kk}">${l} <span class="cnt">${n}</span></button>`).join('');
    };
    const tile = (c, own) => {
      const n = own.get(c.id) || 0, v = pkPrices.get(pkKey(c, L));
      const opt = foreign ? { owned: n, miss: !n, db, lang: L, vars: ownedVarsL(L).get(c.id) } : { owned: n, miss: !n };
      return tileHtml({ ...c, localId: v != null ? `${c.localId} · ${eur(v)}` : c.localId }, opt).replace('</button>', quickAdd && n ? '<span class="qminus" data-minus="1" role="button" aria-label="Retirer un exemplaire">−</span></button>' : '</button>');
    };
    // Les prix arrivent au fur et à mesure, sous chaque carte affichée
    const loadPrices = list => runPool(list.filter(c => !pkPrices.has(pkKey(c, L))), 6, async c => {
      if (myRun !== pkRun) return;
      const v = await priceForSearch(c, L);
      if (myRun !== pkRun || v == null) return;
      const el = $('#pkGrid')?.querySelector(`[data-card="${CSS.escape(c.id)}"] .n`);
      if (el) el.textContent = `${c.localId} · ${eur(v)}`;
    });
    const draw = () => {
      if (!$('#pkGrid')) return;
      head();
      const own = ownMap();
      const l = pkOwn === 'have' ? cards.filter(c => own.get(c.id)) : pkOwn === 'miss' ? cards.filter(c => !own.get(c.id)) : cards;
      let html = '', last = null;
      for (const c of l.slice(0, pkMax)) {
        if (c.set !== last) { last = c.set; html += `<div class="gsep"><span>${esc(setName(c.set))}</span><span>${esc(setCode(c.set).toUpperCase())}</span></div>`; }
        html += tile(c, own);
      }
      $('#pkGrid').innerHTML = html || `<p class="empty" style="grid-column:1/-1">${pkOwn === 'have' ? "Tu n'en as encore aucune." : 'Tu les as toutes !'}</p>`;
      $('#pkMore').innerHTML = l.length > pkMax ? `<button type="button" class="sm" id="pkMoreBtn" style="width:100%;margin-top:12px">Voir les ${l.length - pkMax} suivantes</button>` : '';
      $('#pkMoreBtn')?.addEventListener('click', () => { pkMax += 120; draw(); });
      loadPrices(l.slice(0, pkMax));
    };
    pkRedraw = draw;
    const quick = async (el, delta) => {
      const cid = el.dataset.card;
      el.classList.add('busy');
      if (foreign) {
        const card = await quickAddIn(cid, L, delta);
        el.classList.remove('busy');
        if (!card) return;
      } else {
        let card; try { card = await getCard(cid); } catch {}
        el.classList.remove('busy');
        if (!card) { toast('Carte indisponible (hors ligne ?)'); return; }
        const vars = cardVars(card), known = vars.filter(([, , kk]) => kk).map(([v]) => v);
        let v = SINGLE_FINISH.test(card.set?.id || cid) ? 'normal' : known.includes(quickVar) ? quickVar : known.includes('normal') ? 'normal' : (known[0] || 'normal');
        if (delta < 0) { const mine = Object.values(S.coll).filter(e => e.id === cid && isBase(e)); const e = mine.find(e => e.variant === v) || mine[0]; if (!e) return; v = e.variant; }
        upsert(card, v, { qty: Math.max(0, (S.coll[ownedKey(cid, v)]?.qty || 0) + delta) });
        const lbl = (vars.find(([x]) => x === v) || [, ''])[1];
        toast(`${delta > 0 ? '+1' : '−1'} ${card.name}${known.length > 1 ? ' · ' + lbl : ''}`);
      }
      head();
      const c = cards.find(x => x.id === cid); if (!c || !el.isConnected) return;
      const tmp = document.createElement('div'); tmp.innerHTML = tile(c, ownMap()); const nt = tmp.firstElementChild;
      nt.classList.add(delta > 0 ? 'pop' : 'unpop'); el.replaceWith(nt);
    };
    const grid = $('#pkGrid');
    bindQuickGrid(grid, () => quickAdd, quick);
    $('#qaBtn').addEventListener('click', () => {
      quickAdd = !quickAdd;
      const b = $('#qaBtn'); b.classList.toggle('main', quickAdd); b.setAttribute('aria-pressed', quickAdd); b.innerHTML = `${ic('plus')} Ajout rapide${quickAdd ? ' : activé' : ''}`;
      $('#qaVars').hidden = !quickAdd; view.querySelector('.qa-help').hidden = !quickAdd;
      grid.classList.toggle('quick', quickAdd); draw();
    });
    view.querySelectorAll('[data-qv]').forEach(b => b.addEventListener('click', () => { quickVar = b.dataset.qv; view.querySelectorAll('[data-qv]').forEach(x => x.setAttribute('aria-pressed', x === b)); }));
    $('#pkOwnSeg').addEventListener('click', e => { const b = e.target.closest('[data-own]'); if (b) { pkOwn = b.dataset.own; pkMax = 120; draw(); } });
    draw();
  };
  $('#pkForm').addEventListener('submit', e => { e.preventDefault(); $('#pkQ').blur(); go($('#pkQ').value); });
  // Choisir un nom dans la liste lance la recherche directement
  $('#pkQ').addEventListener('change', e => { if (names.includes(e.target.value.trim())) go(e.target.value); });
  if (pkQ) run();
}

// ---------- Valeur de l'extension et rentabilité d'un booster ----------
// Un booster = des cartes fixes (communes, peu communes) + des emplacements « chanceux » : chacun contient sa carte habituelle
// (reverse, rare, commune) ou, avec une certaine probabilité, une rareté supérieure. Taux = 1 booster sur N (non officiels).
const STD_PACK = {
  base: { C: 4, U: 3 },
  slots: [
    { label: '1re reverse (ou ACE SPEC, chromatique)', fill: 'rev', hits: ['ACE', 'SR', 'SUR'] },
    { label: 'Emplacement illustration (illustration rare, spéciale, gold) ou 2e reverse', fill: 'rev', hits: ['IR', 'SIR', 'HR', 'BWR'] },
    { label: 'Emplacement rare (rare, ex, ultra rare)', fill: 'R', hits: ['DR', 'UR', 'MAR'] }
  ]
};
// 30ᵉ Anniversaire : 5 cartes brillantes dont un Pikachu à chaque booster ; les cartes Collection Classique forment une extension à part
const PACK_30TH = {
  base: { C: 2 },
  slots: [
    { label: '3e carte : commune, illustration rare ou Collection Classique', fill: 'C', hits: ['IR', 'CC'] },
    { label: 'Emplacement rare (rare, ex, illustration spéciale, futuriste, RGB)', fill: 'R', hits: ['DR', 'SIR', 'FUR', 'RGB'] },
    { label: 'Pikachu (1 par booster)', fill: null, hits: ['PIKA'] }
  ],
  extra: { CC: '30th-c' }
};
// Taux moyens d'une série, pour une extension qui n'a pas encore de mesure propre
const PACK_RATES = {
  me: { DR: 5, UR: 12, IR: 9, SIR: 80, HR: 1081 },
  sv: { DR: 6, UR: 15, ACE: 20, IR: 13, SIR: 86, HR: 140 }
};
// Taux mesurés extension par extension (TCGplayer Authentication Center, sauf mention contraire)
const TCG = 'mesurés par TCGplayer sur cette extension';
const TCG8K = 'mesurés par TCGplayer sur plus de 8 000 boosters de cette extension';
const NOPATTERN = 'Les motifs Poké Ball et Master Ball ne sont pas comptés : la base de prix ne les distingue pas.';
const BBWF = { rates: { DR: 5, UR: 17, IR: 6, SIR: 80, BWR: 1800 }, src: 'mesurés par TCGplayer (Rare Noir Blanc : estimation de la communauté)', note: NOPATTERN, special: true };
const SET_RATES = {
  sv01: { rates: { DR: 7, UR: 15, IR: 13, SIR: 32, HR: 54 }, src: TCG },
  sv02: { rates: { DR: 7.3, UR: 15, IR: 13, SIR: 31.5, HR: 54 }, src: TCG },
  sv03: { rates: { DR: 7.3, UR: 15, IR: 13, SIR: 32, HR: 52 }, src: TCG8K },
  'sv03.5': { rates: { DR: 7.5, UR: 16, IR: 13, SIR: 32, HR: 51.5 }, src: TCG, special: true },
  sv04: { rates: { DR: 6.4, UR: 15, IR: 13, SIR: 47, HR: 82 }, src: TCG },
  'sv04.5': { rates: { SR: 4, SUR: 13, DR: 7.5, UR: 15, IR: 14, SIR: 58, HR: 62 }, src: 'mesurés par TCGplayer sur 1 500 boosters de cette extension', special: true },
  sv05: { rates: { DR: 6, UR: 15, ACE: 20, IR: 13, SIR: 86, HR: 139 }, src: TCG8K },
  sv06: { rates: { DR: 6, UR: 15, ACE: 20, IR: 13, SIR: 86, HR: 146 }, src: TCG8K },
  'sv06.5': { rates: { DR: 5, UR: 15, ACE: 20, IR: 12, SIR: 65, HR: 143 }, src: 'estimés par la communauté (TCGplayer n\'a pas publié de mesure pour cette extension)', special: true },
  sv07: { rates: { DR: 6, UR: 15, ACE: 20, IR: 13, SIR: 90, HR: 137 }, src: TCG8K },
  sv08: { rates: { DR: 6, UR: 15, ACE: 20, IR: 13, SIR: 87, HR: 189 }, src: TCG8K },
  'sv08.5': { rates: { DR: 6, UR: 13, ACE: 21, SIR: 45, HR: 180 }, src: 'mesurés par TCGplayer sur 1 200 boosters de cette extension', note: NOPATTERN, special: true },
  sv09: { rates: { DR: 6, UR: 15, IR: 13, SIR: 86, HR: 137 }, src: TCG8K },
  sv10: { rates: { DR: 5, UR: 16, IR: 12, SIR: 94, HR: 149 }, src: TCG8K },
  'sv10.5b': BBWF,
  'sv10.5w': BBWF,
  me01: { rates: { DR: 5, UR: 12, IR: 9, SIR: 101, HR: 1260 }, src: TCG },
  me02: { rates: { DR: 5, UR: 12, IR: 9, SIR: 80, HR: 1260 }, src: 'mesurés par TCGplayer sur 5 000 boosters de cette extension' },
  'me02.5': { rates: { DR: 5, UR: 21, MAR: 29, IR: 9, SIR: 70, HR: 540 }, src: 'mesurés par TCGplayer sur plus de 2 000 boosters de cette extension', special: true },
  me03: { rates: { DR: 5, UR: 12, IR: 9, SIR: 81, HR: 1786 }, src: TCG },
  me04: { rates: { DR: 5, UR: 12, IR: 9, SIR: 83, HR: 956 }, src: 'mesurés par TCGplayer sur plus de 8 500 boosters de cette extension' },
  me05: { rates: { DR: 5, UR: 12, IR: 9, SIR: 80, HR: 1081 }, src: 'mesurés par TCGplayer sur plus de 4 000 boosters de cette extension' },
  me06: { rates: { DR: 5, UR: 12, IR: 9, SIR: 80, HR: 1081 }, src: 'de Nuit Noire mesurés par TCGplayer (même structure de booster), en attendant ceux de cette extension' },
  '30th': { pack: PACK_30TH, rates: { IR: 5, CC: 10, DR: 4.5, SIR: 21, FUR: 100, RGB: 3200, PIKA: 1 }, src: 'comptés par la communauté sur plus de 4 000 boosters ouverts en vidéo (RGB : estimation)', special: true }
};
const TIER_LBL = { C: 'Commune', U: 'Peu commune', R: 'Rare', DR: 'Double rare (ex)', ACE: 'ACE SPEC', SR: 'Chromatique (shiny)', SUR: 'Chromatique ultra rare', UR: 'Ultra rare', MAR: 'Méga attaque rare', IR: 'Illustration rare', SIR: 'Illustration spéciale', HR: 'Hyper rare (gold)', BWR: 'Rare Noir Blanc', PIKA: 'Pikachu', CC: 'Collection Classique', FUR: 'Futuriste rare', RGB: 'RGB rare' };
const BASE_LBL = { C: ['commune', 'communes'], U: ['peu commune', 'peu communes'] };
const TIER_ORDER = ['C', 'U', 'R', 'DR', 'ACE', 'SR', 'SUR', 'UR', 'MAR', 'IR', 'SIR', 'HR', 'BWR', 'PIKA', 'CC', 'FUR', 'RGB'];
const TIER_RX = [['SIR', /speciale|special illustration/], ['HR', /hyper/], ['IR', /^illustration rare$/], ['SUR', /(shiny|chromatique) ultra/], ['SR', /^(shiny|chromatique) rare$|^rare (shiny|chromatique)$/], ['MAR', /mega attaq|mega attack/], ['BWR', /noir blanc|black white/], ['PIKA', /pikachu/], ['FUR', /futuris/], ['RGB', /\brgb\b/], ['DR', /double/], ['UR', /^ultra/], ['ACE', /\bace\b|high tech/], ['U', /^peu commune$/], ['C', /^commune$/], ['R', /^rare( holo)?$|^holo rare$/]];
function tierOf(r) { const n = normName(r); for (const [t, rx] of TIER_RX) if (rx.test(n)) return t; return null; }
const CM_KEYS = ['avg7', 'avg30', 'avg1', 'trend', 'avg', 'avg7-holo', 'avg30-holo', 'avg1-holo', 'trend-holo', 'avg-holo'];
function rowToCard(row) {
  const [id, name, rarity, cmA, tpA] = row;
  const cm = cmA?.length ? Object.fromEntries(CM_KEYS.map((k, i) => [k, cmA[i] || null])) : null;
  const tp = {};
  if (tpA?.[0]) tp.normal = { marketPrice: tpA[0] };
  if (tpA?.[1]) tp.holofoil = { marketPrice: tpA[1] };
  if (tpA?.[2]) tp['reverse-holofoil'] = { marketPrice: tpA[2] };
  return { id, name, rarity, localId: id.slice(id.lastIndexOf('-') + 1), pricing: { cardmarket: cm, tcgplayer: Object.keys(tp).length ? tp : null } };
}
function cardToRow(c) {
  const cm = c.pricing?.cardmarket, tp = c.pricing?.tcgplayer || {};
  const z = v => num(v) || 0, tpp = k => z(tp[k]?.marketPrice ?? tp[k]?.midPrice);
  return [c.id, c.name, c.rarity || '', cm ? CM_KEYS.map(k => z(cm[k])) : [], [tpp('normal'), tpp('holofoil'), tpp('reverse-holofoil') || tpp('reverseHolofoil')]];
}
const statsMem = new Map();
function loadSetStats(setId) {
  if (!statsMem.has(setId)) statsMem.set(setId, (async () => {
    try { const r = await fetch(`history/${encodeURIComponent(setId)}/stats.json`); if (r.ok) return await r.json(); } catch {}
    try { const l = await idb.get('setstats:' + setId); if (l && l.updated >= daysAgo(3)) return l; } catch {}
    return null;
  })());
  return statsMem.get(setId);
}
// Calcul sur l'appareil quand le robot ne suit pas l'extension (anciennes extensions)
async function computeSetStatsLocal(set, onProg) {
  const ids = (set.cards || []).map(c => c.id), rows = [];
  let done = 0; const q = ids.slice();
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (q.length) { const id = q.shift(); try { const c = await getCard(id); if (c) rows.push(cardToRow(c)); } catch {} onProg?.(++done, ids.length); }
  }));
  const st = { format: 'pokeloupe-setstats', v: 1, updated: today(), set: set.id, name: set.name, serie: set.serie?.id || '', official: set.cardCount?.official || 0, total: set.cardCount?.total || 0, cards: rows, local: true };
  idb.set('setstats:' + set.id, st).catch(() => {});
  statsMem.set(set.id, Promise.resolve(st));
  return st;
}
const eraOf = st => st?.serie === 'me' ? 'me' : st?.serie === 'sv' ? 'sv' : null;
const packFor = st => SET_RATES[st?.set]?.pack || STD_PACK;
const noBooster = (id, name) => /^(mep|svp|mee|sve|swshp|smp)$|^\d{4}/i.test(id) || /promo|énergie|energie|mcdonald|collection classique/i.test(name || '');
// Taux de l'extension (mesurés, sinon moyens de la série), avec les corrections faites à la main pour cette extension
async function ratesFor(st) {
  const base = SET_RATES[st?.set]?.rates || PACK_RATES[eraOf(st)]; if (!base) return null;
  const o = (await idb.get('rates:set:' + st.set).catch(() => null)) || {};
  return Object.fromEntries(Object.entries(base).map(([k, v]) => [k, num(o[k]) ?? v]));
}
// Raretés tirées d'une autre extension (Collection Classique dans les boosters 30ᵉ Anniversaire)
async function extraFor(pack) {
  const out = {};
  for (const [t, setId] of Object.entries(pack.extra || {})) {
    const st = await loadSetStats(setId).catch(() => null);
    const vals = (st?.cards || []).map(r => priceOf(rowToCard(r), 'normal').value).filter(v => v != null);
    if (vals.length) out[t] = vals;
  }
  return out;
}
async function packPriceFor(setId) {
  const m = (await idb.get('packPrices').catch(() => null)) || {};
  return num(m[setId]) ?? num(m._default) ?? 6;
}
async function savePackPrice(setId, v) {
  const m = (await idb.get('packPrices').catch(() => null)) || {};
  m[setId] = v;
  await idb.set('packPrices', m);
}
function analyzeSet(st, rates, price, pack = STD_PACK, extra = {}) {
  const cards = (st.cards || []).map(rowToCard).map(c => {
    const pn = priceOf(c, 'normal'), pr = priceOf(c, 'reverse');
    return { ...c, tier: tierOf(c.rarity), vN: pn.value, vR: pr.value, src: pn.source };
  });
  const priced = cards.filter(c => c.vN != null);
  const sum = a => a.reduce((x, y) => x + y, 0);
  const total = sum(priced.map(c => c.vN));
  const revCards = cards.filter(c => ['C', 'U', 'R'].includes(c.tier));
  const totalRev = total + sum(revCards.map(c => c.vR ?? 0));
  const tiers = {};
  for (const c of cards) {
    if (!c.tier) continue;
    const t = tiers[c.tier] ||= { n: 0, vals: [] };
    t.n++; if (c.vN != null) t.vals.push(c.vN);
  }
  for (const [t, vals] of Object.entries(extra || {})) tiers[t] = { n: vals.length, vals: vals.slice(), extra: true };
  for (const t of Object.values(tiers)) { t.sum = sum(t.vals); t.avg = t.vals.length ? t.sum / t.vals.length : null; t.max = t.vals.length ? Math.max(...t.vals) : null; }
  const top = priced.slice().sort((a, b) => b.vN - a.vN).slice(0, 6);
  const out = { cards, priced: priced.length, missing: cards.length - priced.length, total, totalRev, tiers, top, fixed: cards.filter(c => c.src === 'tp-fix').length };
  const has = t => !!tiers[t]?.vals.length, avg = t => tiers[t]?.avg ?? 0;
  // Structure de booster reconnue seulement si les cartes fixes et les rares sont là
  out.boosterOk = Object.keys(pack.base).every(has) && (has('R') || has('DR'));
  if (!rates || !out.boosterOk) return out;
  const revVals = revCards.map(c => c.vR ?? c.vN).filter(v => v != null);
  const avgRev = revVals.length ? sum(revVals) / revVals.length : 0;
  const p = k => (rates[k] > 0 && has(k)) ? 1 / rates[k] : 0;
  const parts = Object.entries(pack.base).map(([t, n]) => [`${n} ${BASE_LBL[t]?.[n > 1 ? 1 : 0] || TIER_LBL[t]}`, n * avg(t)]);
  const base = sum(parts.map(x => x[1]));
  const dists = [];
  for (const s of pack.slots) {
    const hp = s.hits.map(t => [t, p(t)]).filter(([, q]) => q > 0);
    if (!hp.length && !s.fill) continue;
    const ps = sum(hp.map(x => x[1])), k = ps > 1 ? 1 / ps : 1; // jamais plus d'une carte par emplacement
    const rest = Math.max(0, 1 - ps * k), fv = s.fill === 'rev' ? avgRev : s.fill ? avg(s.fill) : 0;
    const d = [];
    for (const [t, q] of hp) { const vs = tiers[t].vals; for (const v of vs) d.push([v, q * k / vs.length]); }
    if (rest > 0) d.push([fv, rest]);
    parts.push([s.label, sum(d.map(([v, q]) => v * q))]);
    dists.push(d);
  }
  const ev = sum(parts.map(x => x[1]));
  // Probabilité qu'un booster vaille au moins son prix : toutes les combinaisons des emplacements « chanceux »
  let dist = [[base, 1]];
  for (const d of dists) { const nd = []; for (const [v1, p1] of dist) for (const [v2, p2] of d) nd.push([v1 + v2, p1 * p2]); dist = nd; }
  const pWin = sum(dist.filter(([v]) => v >= price).map(x => x[1]));
  return { ...out, ev, parts, ratio: price > 0 ? ev / price : null, pWin, price, rates, pack };
}
function verdict(ratio) {
  if (ratio == null) return ['', ''];
  if (ratio >= 1.1) return ['up', 'Bon plan : en moyenne, un booster vaut plus que son prix.'];
  if (ratio >= 0.9) return ['mid', 'À peu près à l\'équilibre : tu récupères en moyenne le prix du booster.'];
  if (ratio >= 0.6) return ['low', 'Tu perds un peu en moyenne : on ouvre surtout pour le plaisir.'];
  return ['down', 'Mauvais rapport qualité-prix : acheter les cartes voulues à l\'unité revient bien moins cher.'];
}
const winTxt = pw => pw >= 0.995 ? 'presque toujours' : pw > 0 ? '1 sur ' + Math.max(1, Math.round(1 / pw)) : 'quasi jamais';
const rqCls = pc => pc == null ? '' : pc >= 110 ? 'up' : pc >= 90 ? 'mid' : pc >= 60 ? 'low' : 'down';
// Bloc « Valeur de l'extension » + « Ouvrir un booster » sur la page d'une extension
async function renderSetValue(host, set) {
  host.innerHTML = `<h2 class="h">${ic('coins')} Valeur de l'extension</h2><div class="panel"><p class="small" style="margin:0"><span class="spin"></span> Calcul de la valeur des cartes…</p></div>`;
  let st = await loadSetStats(set.id);
  if (!st?.cards?.length) {
    host.innerHTML = `<h2 class="h">${ic('coins')} Valeur de l'extension</h2>
      <div class="panel"><p style="margin:0 0 10px">Le robot ne suit pas encore cette extension (il relève toute la série Écarlate et Violet et les extensions des 3 dernières années).</p>
      <button class="main" id="svCompute" style="width:100%">${ic('chart')} Calculer maintenant (${(set.cards || []).length} cartes)</button><p class="small" id="svProg" style="margin:8px 0 0"></p></div>`;
    $('#svCompute')?.addEventListener('click', async ev => {
      ev.target.disabled = true;
      await computeSetStatsLocal(set, (d, t) => { const el = $('#svProg'); if (el) el.textContent = `Récupération des prix… ${d}/${t}`; });
      renderSetValue(host, set);
    });
    return;
  }
  const era = eraOf(st), price = await packPriceFor(set.id), def = SET_RATES[set.id];
  const noBoosterSet = noBooster(set.id, set.name);
  const rates = noBoosterSet ? null : await ratesFor(st), pack = packFor(st);
  const a = analyzeSet(st, rates, price, pack, rates ? await extraFor(pack) : {});
  const special = !def && (/\.5|^30th/i.test(set.id) || /anniversaire/i.test(set.name || ''));
  const [vcls, vtxt] = verdict(a.ratio);
  const pct100 = a.ratio != null ? Math.round(a.ratio * 100) : null;
  const tierRows = TIER_ORDER.filter(t => a.tiers[t] && !a.tiers[t].extra).map(t => { const x = a.tiers[t]; return `<tr><td>${TIER_LBL[t]}</td><td class="num">${x.n}</td><td class="num">${eur(x.avg)}</td><td class="num">${eur(x.sum)}</td></tr>`; }).join('');
  const rateKeys = TIER_ORDER.filter(k => k !== 'PIKA' && pack.slots.some(s => s.hits.includes(k)) && a.tiers[k]?.vals.length);
  const maxPart = Math.max(...(a.parts || [[0, 1]]).map(x => x[1]), 0.01);
  const srcTxt = def ? def.src : era === 'me' ? 'moyens de la série Méga-Évolution, mesurés par TCGplayer' : 'moyens de la série Écarlate et Violet, mesurés par TCGplayer';
  host.innerHTML = `
    <h2 class="h">${ic('coins')} Valeur de l'extension</h2>
    <div class="panel">
      <div class="kpis">
        <div><span>Toutes les cartes (1 de chaque)</span><b>${eur(a.total)}</b></div>
        <div><span>Avec les reverses</span><b>${eur(a.totalRev)}</b></div>
      </div>
      <h3 class="h3">Les plus chères</h3>
      <div class="toplist">${a.top.map((c, i) => `<button class="toprow" data-card="${esc(c.id)}"><span class="rk">${i + 1}</span><span class="tn">${esc(c.name)}<span class="small"> · ${esc(c.localId)} · ${esc(c.rarity)}</span></span><b>${eur(c.vN)}</b></button>`).join('')}</div>
      <details class="tiers"><summary>Valeur par rareté</summary>
        <div class="scroll"><table><thead><tr><th>Rareté</th><th class="num">Cartes</th><th class="num">Moyenne</th><th class="num">Total</th></tr></thead><tbody>${tierRows}</tbody></table></div>
      </details>
      <p class="small" style="margin:10px 0 0">Prix du ${esc(new Date(st.updated).toLocaleDateString('fr-FR'))}, même calcul que les fiches${a.fixed ? ` (${a.fixed} version${a.fixed > 1 ? 's' : ''} spéciale${a.fixed > 1 ? 's' : ''} au prix TCGplayer converti)` : ''}.${a.missing ? ` ${a.missing} carte${a.missing > 1 ? 's' : ''} sans prix non comptée${a.missing > 1 ? 's' : ''}.` : ''}</p>
    </div>
    <h2 class="h">${ic('spark')} Ouvrir un booster</h2>
    <div class="panel">
      ${!rates || !a.boosterOk ? `<p style="margin:0">${noBoosterSet ? 'Cette extension n\'est pas vendue en boosters classiques (promos, énergies, coffrets) : pas de calcul de booster.' : rates ? 'Composition des boosters inhabituelle pour cette extension (raretés différentes) : calcul désactivé pour ne pas te donner un chiffre faux.' : 'Le calcul du booster est disponible pour les extensions Écarlate et Violet et Méga-Évolution (structure des boosters connue).'}</p>` : `
      ${def?.special ? '<p class="small" style="margin:0 0 8px">Set spécial : pas de display, les boosters sont vendus en coffrets (ETB, blisters…). Mets le prix d\'un booster dans le coffret que tu achètes.</p>' : ''}
      <label class="pprice">Prix d'un booster <span class="row" style="gap:6px;flex-wrap:nowrap"><input type="number" id="ppIn" inputmode="decimal" min="0.5" step="0.1" value="${price.toFixed(2)}" aria-label="Prix d'un booster en euros"><span>€</span></span></label>
      <div class="gauge ${vcls}">
        <div class="gnum">${pct100}<small>%</small></div>
        <div><b>Rapport qualité-prix</b><div>Pour <b>${eur(price)}</b>, un booster contient en moyenne <b>${eur(a.ev)}</b> de cartes.</div><div class="gv">${vtxt}</div></div>
      </div>
      <div class="kpis" style="margin-top:12px">
        <div><span>Booster rentable</span><b>${winTxt(a.pWin)}</b></div>
        <div><span>Prix pour être à l'équilibre</span><b>${eur(a.ev)}</b></div>
      </div>
      <h3 class="h3">D'où vient la valeur moyenne</h3>
      <div class="parts">${a.parts.map(([l, v]) => `<div class="prow"><span>${esc(l)}</span><span class="pbar"><i style="width:${Math.max(2, v / maxPart * 100)}%"></i></span><b>${eur(v)}</b></div>`).join('')}</div>
      <details class="rates"><summary>Taux de tirage utilisés (modifiables)</summary>
        <div class="rgrid">${rateKeys.map(k => `<label>${TIER_LBL[k]}<span>1 sur <input type="number" min="1" step="any" inputmode="decimal" data-rate="${k}" value="${rates[k] || ''}"></span></label>`).join('')}</div>
        <button type="button" class="sm" id="rtReset">Rétablir les taux par défaut</button>
      </details>
      <p class="small" style="margin:10px 0 0">Estimation : taux de tirage ${srcTxt}, non officiels ; prix de revente actuels, sans frais de vente ni état des cartes.${def?.note ? ' ' + def.note : ''}${special ? ' Extension spéciale : la composition des boosters peut différer, résultat approximatif.' : ''}</p>`}
    </div>`;
  const rerender = () => { statsMem.set(set.id, Promise.resolve(st)); renderSetValue(host, set); };
  $('#ppIn')?.addEventListener('change', async ev => { const v = num(String(ev.target.value).replace(',', '.')); if (v) { await savePackPrice(set.id, v); rerender(); } });
  host.querySelectorAll('[data-rate]').forEach(inp => inp.addEventListener('change', async () => {
    const o = (await idb.get('rates:set:' + set.id).catch(() => null)) || {};
    const v = parseFloat(String(inp.value).replace(',', '.')); if (v >= 1) o[inp.dataset.rate] = v; else delete o[inp.dataset.rate];
    await idb.set('rates:set:' + set.id, o); rerender();
  }));
  $('#rtReset')?.addEventListener('click', async () => { await idb.del('rates:set:' + set.id); await idb.del('rates:' + era); rerender(); });
}
// Résumé pour la liste et le classement des extensions (valeur du set et rentabilité du booster)
async function setSummary(setId) {
  const st = await loadSetStats(setId);
  if (!st?.cards?.length) return null;
  const rates = noBooster(setId, st.name) ? null : await ratesFor(st), pack = packFor(st), price = await packPriceFor(setId);
  const a = analyzeSet(st, rates, price, pack, rates ? await extraFor(pack) : {});
  return { id: setId, name: st.name, total: a.total, ratio: a.ratio ?? null, ev: a.ev ?? null, pWin: a.pWin ?? null, price };
}

let setFilter = 'all', quickAdd = false, quickVar = 'normal';
async function viewSet(id) {
  $('#title').textContent = 'Extension';
  view.innerHTML = '<p class="empty"><span class="spin"></span> Chargement…</p>';
  let set;
  try { set = await getSet(id); } catch {}
  if (!set) { view.innerHTML = `<p class="empty">Extension introuvable ou hors ligne.</p><a class="btn" href="#extensions">${ic('back')} Retour</a>`; return; }
  $('#title').textContent = set.name;
  let own = ownedIds();
  const cards = set.cards || [];
  const off = set.cardCount?.official || cards.length;
  const isMain = c => { const n = parseInt(c.localId, 10); return Number.isFinite(n) && n <= off && /^\d+$/.test(c.localId); };
  const main = cards.filter(isMain), extra = cards.filter(c => !isMain(c));
  const haveMain = main.filter(c => own.has(c.id)).length, haveAll = cards.filter(c => own.has(c.id)).length;
  const value = Object.values(S.coll).filter(e => e.setId === set.id && isBase(e)).reduce((a, e) => a + (e.value || 0) * e.qty, 0);
  const p = off ? haveMain / off * 100 : 0;
  const lg = set.logo ? safeImg(set.logo + '.webp') : '';
  view.innerHTML = `
    <a href="#extensions" class="backlink">${ic('back')} Toutes les extensions</a>
    <section class="set-hero">
      ${lg ? `<img class="set-logo" src="${esc(lg)}" alt="${esc(set.name)}">` : ''}
      <div class="sh-row">
        ${ring(p)}${p >= 100 && packUrl('ui.setdone') ? `<img class="pk donebig" src="${esc(packUrl('ui.setdone'))}" alt="Set complété">` : ''}
        <div>
          <div class="sh-count"><b id="shHave">${haveMain}</b>/${off}</div>
          <div>Il te manque <b id="shMiss">${Math.max(0, off - haveMain)}</b> carte${off - haveMain > 1 ? 's' : ''}</div>
          ${extra.length ? `<div class="small">Secrètes et spéciales : <span id="shExtra">${haveAll - haveMain}</span>/${extra.length}</div>` : ''}
          <div class="small">${esc(set.serie?.name || '')}${set.releaseDate ? ' · sortie le ' + esc(new Date(set.releaseDate).toLocaleDateString('fr-FR')) : ''}</div>
        </div>
      </div>
      <div class="chips" style="margin-top:12px"><span class="chip">${ic('coins')} Tes cartes : <b id="shVal">${eur(value)}</b></span></div>
    </section>
    <div id="setValue"></div>
    <h2 class="h">${ic('grid')} Cartes de l'extension</h2>
    <div class="seg" id="setFilterSeg" role="group" aria-label="Filtre">
      <button data-f="all" aria-pressed="${setFilter === 'all'}">Toutes <span class="cnt">${cards.length}</span></button><button data-f="miss" aria-pressed="${setFilter === 'miss'}">Manquantes <span class="cnt">${cards.length - haveAll}</span></button><button data-f="own" aria-pressed="${setFilter === 'own'}">Possédées <span class="cnt">${haveAll}</span></button>
    </div>
    ${cards.length ? `<div class="qa-bar">
      <button type="button" id="qaBtn" class="${quickAdd ? 'main' : ''}" aria-pressed="${quickAdd}">${ic('plus')} Ajout rapide${quickAdd ? ' : activé' : ''}</button>
      ${SINGLE_FINISH.test(set.id) ? '' : `<div class="seg qa-vars" id="qaVars" role="group" aria-label="Version ajoutée"${quickAdd ? '' : ' hidden'}>${[['normal', 'Normale'], ['reverse', 'Reverse'], ['holo', 'Holo']].map(([v, l]) => `<button type="button" data-qv="${v}" aria-pressed="${quickVar === v}">${l}</button>`).join('')}</div>`}
      <p class="small qa-help"${quickAdd ? '' : ' hidden'}>Touche une carte pour en ajouter un exemplaire, « − » pour en retirer un, appui long pour ouvrir sa fiche.${SINGLE_FINISH.test(set.id) ? '' : ' Si la version choisie n\'existe pas pour une carte, sa version normale est ajoutée.'}</p>
    </div>` : ''}
    <div class="grid${quickAdd ? ' quick' : ''}" id="sgrid" style="margin-top:12px"></div>
    ${!cards.length ? '<p class="empty">La liste des cartes de cette extension n\'est pas encore disponible dans la base TCGdex.</p>' : ''}`;
  const tile = c => tileHtml(c, { owned: own.get(c.id) || 0, miss: setFilter === 'all' && !own.has(c.id) }).replace('</button>', quickAdd && own.has(c.id) ? `<span class="qminus" data-minus="1" role="button" aria-label="Retirer un exemplaire">−</span></button>` : '</button>');
  const draw = () => {
    const list = cards.filter(c => setFilter === 'all' || (setFilter === 'own') === own.has(c.id));
    $('#sgrid').innerHTML = list.map(tile).join('') || '<p class="empty">Rien ici.</p>';
  };
  // Ajout rapide : +1 / −1 au toucher, sans ouvrir la fiche ; la carte reste à sa place pour enchaîner
  const refreshHead = () => {
    const hm = main.filter(c => own.has(c.id)).length, ha = cards.filter(c => own.has(c.id)).length;
    const set1 = (sel, v) => { const el = $(sel); if (el) el.textContent = v; };
    set1('#shHave', hm); set1('#shMiss', Math.max(0, off - hm)); set1('#shExtra', ha - hm);
    set1('#shVal', eur(Object.values(S.coll).filter(e => e.setId === set.id && isBase(e)).reduce((a, e) => a + (e.value || 0) * e.qty, 0)));
  };
  const quick = async (el, delta) => {
    const cid = el.dataset.card;
    el.classList.add('busy');
    let card; try { card = await getCard(cid); } catch {}
    el.classList.remove('busy');
    if (!card) { toast('Carte indisponible (hors ligne ?)'); return; }
    const vars = cardVars(card), known = vars.filter(([, , k]) => k).map(([v]) => v);
    let v = SINGLE_FINISH.test(set.id) ? 'normal' : known.includes(quickVar) ? quickVar : known.includes('normal') ? 'normal' : (known[0] || 'normal');
    if (delta < 0) {
      const mine = Object.values(S.coll).filter(e => e.id === cid && isBase(e));
      const e = mine.find(e => e.variant === v) || mine[0]; if (!e) return; v = e.variant;
    }
    const q = (S.coll[ownedKey(cid, v)]?.qty || 0) + delta;
    upsert(card, v, { qty: Math.max(0, q) });
    own = ownedIds();
    const c = cards.find(x => x.id === cid) || card;
    const tmp = document.createElement('div'); tmp.innerHTML = tile(c); const nt = tmp.firstElementChild;
    nt.classList.add(delta > 0 ? 'pop' : 'unpop'); el.replaceWith(nt);
    refreshHead();
    const lbl = (vars.find(([x]) => x === v) || [, ''])[1];
    toast(`${delta > 0 ? '+1' : '−1'} ${card.name}${!SINGLE_FINISH.test(set.id) && known.length > 1 ? ' · ' + lbl : ''}`);
  };
  const grid = $('#sgrid');
  let lpTimer = null, lpFired = false;
  grid.addEventListener('pointerdown', e => {
    if (!quickAdd) return; const t = e.target.closest('[data-card]'); if (!t || e.target.closest('[data-minus]')) return;
    lpFired = false; clearTimeout(lpTimer);
    lpTimer = setTimeout(() => { lpFired = true; const list = [...grid.querySelectorAll('[data-card]')].map(x => x.dataset.card); openCard(t.dataset.card, { list }); }, 550);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => grid.addEventListener(ev, () => clearTimeout(lpTimer)));
  grid.addEventListener('contextmenu', e => { if (quickAdd) e.preventDefault(); });
  grid.addEventListener('click', e => {
    if (!quickAdd) return;
    const t = e.target.closest('[data-card]'); if (!t) return;
    e.preventDefault(); e.stopPropagation();
    if (lpFired) { lpFired = false; return; }
    quick(t, e.target.closest('[data-minus]') ? -1 : 1);
  });
  $('#qaBtn')?.addEventListener('click', () => {
    quickAdd = !quickAdd;
    const b = $('#qaBtn'); b.classList.toggle('main', quickAdd); b.setAttribute('aria-pressed', quickAdd); b.innerHTML = `${ic('plus')} Ajout rapide${quickAdd ? ' : activé' : ''}`;
    if ($('#qaVars')) $('#qaVars').hidden = !quickAdd; view.querySelector('.qa-help').hidden = !quickAdd;
    grid.classList.toggle('quick', quickAdd); draw();
  });
  view.querySelectorAll('[data-qv]').forEach(b => b.addEventListener('click', () => { quickVar = b.dataset.qv; view.querySelectorAll('[data-qv]').forEach(x => x.setAttribute('aria-pressed', x === b)); }));
  view.querySelectorAll('#setFilterSeg button').forEach(b => b.addEventListener('click', () => { setFilter = b.dataset.f; view.querySelectorAll('#setFilterSeg button').forEach(x => x.setAttribute('aria-pressed', x === b)); draw(); }));
  draw();
  if (cards.length) renderSetValue($('#setValue'), set);
}

// --- Actu : prochaines sorties, nouveautés, articles, marché, ton classeur ---
let newsFilter = 'all', newsShow = 12, marketTab = 'up', calAll = false, dealsAll = false;
const NEWS_TAGS = { sortie: 'Sortie', produit: 'Produit', cartes: 'Cartes', bonplan: 'Bon plan', jeu: 'Jeu', actu: 'Actu' };
const getJson = async url => { try { const r = await fetch(url, { cache: 'no-cache' }); if (r.ok) return await r.json(); } catch {} return null; };
function agoTxt(d) {
  const t = Date.parse(d); if (!t) return '';
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 60) return `il y a ${Math.max(1, m)} min`;
  const h = Math.round(m / 60); if (h < 24) return `il y a ${h} h`;
  const j = Math.round(h / 24); if (j === 1) return 'hier'; if (j < 7) return `il y a ${j} jours`;
  return 'le ' + new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}
const dayDiff = date => Math.round((new Date(date + 'T12:00:00') - new Date(today() + 'T12:00:00')) / 864e5);
const untilTxt = date => { const d = dayDiff(date); return d < 0 ? (d === -1 ? 'hier' : `il y a ${-d} jours`) : d === 0 ? "aujourd'hui" : d === 1 ? 'demain' : `dans ${d} jours`; };
// Fusionne les calendriers (page « prochaines sorties », repères ajoutés à la main, dates repérées dans les articles) sans doublons
const CAL_STOP = new Set(['pokemon', 'extension', 'evolution', 'collection', 'coffret', 'sortie', 'arrive', 'premium', 'booster', 'boosters', 'cartes', 'nouvelle', 'nouveau', 'revealed', 'release', 'janvier', 'fevrier', 'avril', 'juillet', 'septembre', 'octobre', 'novembre', 'decembre', 'february', 'january']);
const calWords = t => new Set(normName(t).split(' ').filter(w => w.length >= 5 && !CAL_STOP.has(w)));
function mergeCalendar(lists) {
  const out = [];
  for (const e of lists.flat()) {
    if (!e?.date || !e.t || e.date < today() || e.region || (e.lang && e.lang !== 'fr')) continue;
    const w = calWords(e.t);
    const dup = out.find(x => x.date === e.date && (x.t === e.t || ((x.auto || e.auto) && [...w].some(k => x.w.has(k)))));
    if (dup) { if (dup.price == null && e.price != null) dup.price = e.price; if (!dup.desc && e.desc) dup.desc = e.desc; continue; }
    out.push({ ...e, w });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.auto ? 1 : 0) - (b.auto ? 1 : 0)));
}
// Regroupe les produits d'un même jour (« Monopack » ×5 au même prix → une ligne)
function calDayRows(items) {
  const suffix = s => (String(s).match(/\s[—–-]\s([^—–-]+)$/) || [])[1]?.trim() || '';
  const sfx = items.length > 1 && items.every(e => !e.auto && suffix(e.t) && suffix(e.t) === suffix(items[0].t)) ? suffix(items[0].t) : '';
  const strip = t => sfx ? t.replace(/\s[—–-]\s[^—–-]+$/, '').trim() : t;
  const groups = [];
  for (const e of items) {
    const name = strip(e.t), first = name.split(/\s+/)[0];
    const g = !e.auto && /^(boosters?|monopacks?|mini-?bo[iî]tes?|pok[ée]box|tripacks?|blisters?|duopacks?|decks?|coffrets?)$/i.test(first) && groups.find(x => x.first === first && x.price === e.price && !x.e.auto);
    if (g) g.more.push(name); else groups.push({ first, price: e.price, e: { ...e, name }, more: [] });
  }
  const plural = w => /s$|x$/i.test(w) ? w : w + 's';
  return { sfx, rows: groups.map(g => g.more.length ? { ...g.e, name: `${plural(g.first)} (${g.more.length + 1} modèles)`, sub: [g.e.name, ...g.more].map(n => n.replace(new RegExp('^' + g.first + '\\s*', 'i'), '')).join(' · ') } : g.e) };
}
// Bons plans : type de produit, nombre de boosters, prix habituel en France (prix des produits récents relevés sur Pokekalos)
function dealInfo(t) {
  const n = normName(t);
  const nb = n.match(/\b(\d{1,2}) boosters?\b/);
  let packs = null, kind = '', usual = null;
  if (/demi display|18 boosters/.test(n)) { packs = 18; kind = 'Demi-display'; }
  else if (/display|boite de 36|36 boosters/.test(n)) { packs = 36; kind = 'Display'; }
  else if (/coffret dresseur d ?elite|\betb\b|elite trainer/.test(n)) { packs = 9; kind = 'ETB'; usual = 54.99; }
  else if (/\bbundle\b/.test(n)) { packs = 6; kind = 'Bundle'; usual = 35.99; }
  else if (/tripack|3 boosters/.test(n)) { packs = 3; kind = 'Tripack'; usual = 17.99; }
  else if (/pokebox/.test(n)) { packs = 4; kind = 'Pokébox'; usual = 26.99; }
  else if (/mini (boite|tin)/.test(n)) { packs = 2; kind = 'Mini-boîte'; usual = 14.99; }
  else if (/\bbooster\b/.test(n) && !/boosters/.test(n)) { packs = 1; kind = 'Booster'; usual = 5.99; }
  if (!packs && nb) packs = +nb[1];
  return { packs, kind, usual };
}
// Extension d'un produit, d'après son nom (« Règne Delta », « ME06 », « 151 »…)
async function dealSet(t) {
  const sets = await getSets().catch(() => []);
  const n = ' ' + normName(t) + ' ';
  const weak = /^(mega evolution|ecarlate et violet)$/;
  let best = null;
  for (const pass of [0, 1]) {
    for (const s of sets) {
      const sn = normName(s.name);
      if (sn.length < 4 || (pass === 0) === weak.test(sn) || noBooster(s.id, s.name)) continue;
      if (n.includes(' ' + sn + ' ') && (!best || sn.length > best.len)) best = { id: s.id, len: sn.length };
    }
    if (best) return best.id;
  }
  const code = t.match(/\b(ME|EV)\s?0?(\d{1,2}(?:[.,]5)?)\b/i);
  if (code) {
    const v = code[2].replace(',', '.'), id = (code[1].toUpperCase() === 'ME' ? 'me' : 'sv') + (v.includes('.') ? v.padStart(4, '0') : v.padStart(2, '0'));
    if (sets.some(s => s.id === id) || SET_RATES[id]) return id;
  }
  if (/\b151\b/.test(t)) return 'sv03.5';
  if (/\b30 ?(ans|e anniversaire|eme anniversaire)\b|30th/i.test(normName(t))) return '30th';
  return null;
}
async function viewNews() {
  $('#title').textContent = 'Actu';
  view.innerHTML = '<p class="empty"><span class="spin"></span> Chargement de l\'actu…</p>';
  const [news, market, cur] = await Promise.all([getJson('history/news.json'), getJson('history/market.json'), getJson('data/calendar.json')]);
  if (location.hash.slice(1) !== 'actu') return;
  const srcName = id => news?.sources?.find(s => s.id === id)?.name || (id === 'pokekalos-cal' ? 'Pokekalos' : id);
  const cal = mergeCalendar([(news?.calendar || []).filter(e => !e.auto), (cur?.items || []), (news?.calendar || []).filter(e => e.auto)]);
  const days = [...new Set(cal.map(e => e.date))];
  const shownDays = calAll ? days : days.slice(0, 5);
  const dayHtml = date => {
    const { sfx, rows } = calDayRows(cal.filter(e => e.date === date));
    const d = new Date(date + 'T12:00:00');
    return `<div class="calday">
      <div class="cdate"><b>${d.getDate()}</b><span>${d.toLocaleDateString('fr-FR', { month: 'short' })}</span>${date.slice(0, 4) !== today().slice(0, 4) ? `<small>${date.slice(0, 4)}</small>` : ''}</div>
      <div class="cbody">
        <div class="cwhen">${(w => w[0].toUpperCase() + w.slice(1))(d.toLocaleDateString('fr-FR', { weekday: 'long' }))} · ${untilTxt(date)}${sfx ? ` · <b>${esc(sfx)}</b>` : ''}</div>
        ${rows.map(e => `<div class="crow">
          <div class="cline">${e.u ? `<a href="${esc(e.u)}" target="_blank" rel="noopener">${esc(e.name || e.t)}</a>` : `<span>${esc(e.name || e.t)}</span>`}${e.price != null ? `<b class="cp">${eur(e.price)}</b>` : ''}</div>
          <div class="cmeta">${e.type ? `<span class="ctag">${esc(e.type)}</span>` : ''}${e.auto ? `<span class="small">repéré dans l'actu · ${esc(srcName(e.src))}</span>` : ''}</div>
          ${e.sub ? `<div class="small">${esc(e.sub)}</div>` : ''}${e.desc ? `<div class="small">${esc(e.desc)}</div>` : ''}
        </div>`).join('')}
      </div></div>`;
  };
  // Nouveautés : extensions sorties récemment, cartes et extensions ajoutées à la base
  const fresh = [
    ...(market?.base || []).filter(e => e.d >= daysAgo(30)).map(e => ({ d: e.d, html: `<a class="frow" href="#set-${encodeURIComponent(e.id)}">${ic('plus')}<span>${e.type === 'set' ? `Nouvelle extension dans l'appli : <b>${esc(e.name)}</b> (${e.n} cartes)` : `<b>${e.n} nouvelle${e.n > 1 ? 's' : ''} carte${e.n > 1 ? 's' : ''}</b> dans ${esc(e.name)}`}</span><span class="small">${agoTxt(e.d + 'T12:00:00')}</span></a>` })),
    ...(market?.releases || []).filter(r => r.date <= today()).map(r => ({ d: r.date, html: `<a class="frow" href="#set-${encodeURIComponent(r.id)}">${r.logo ? `<img src="${esc(safeImg(r.logo + '.webp'))}" alt="" loading="lazy">` : ic('layers')}<span><b>${esc(r.name)}</b> · ${r.n} cartes</span><span class="small">sortie ${untilTxt(r.date)}</span></a>` }))
  ].sort((a, b) => (a.d < b.d ? 1 : -1)).slice(0, 6);
  const sources = (news?.sources || []).filter(s => s.ok).map(s => s.name);
  view.innerHTML = `
    <h2 class="h" style="margin-top:0">${ic('clock')} Prochaines sorties</h2>
    ${days.length ? `<div class="panel cal">${shownDays.map(dayHtml).join('')}
      ${days.length > shownDays.length ? `<button type="button" class="sm" id="calMore" style="width:100%;margin-top:10px">Voir tout le calendrier (${days.length} dates)</button>` : ''}</div>` : '<p class="empty">Pas encore de dates : le robot relève le calendrier toutes les 6 heures.</p>'}
    <h2 class="h">${ic('flame')} Bons plans</h2>
    <div id="dealsBox"></div>
    ${fresh.length ? `<h2 class="h">${ic('spark')} Nouveau dans l'appli</h2><div class="panel fresh">${fresh.map(x => x.html).join('')}</div>` : ''}
    <h2 class="h">${ic('list')} Actus</h2>
    <div class="seg nseg" id="newsSeg" role="group" aria-label="Type d'actu">${[['all', 'Tout'], ['sortie', 'Sorties'], ['produit', 'Produits'], ['cartes', 'Cartes'], ['jeu', 'Jeu']].map(([k, l]) => `<button type="button" data-nf="${k}" aria-pressed="${newsFilter === k}">${l}</button>`).join('')}</div>
    <div id="newsList" class="nlist"></div>
    <h2 class="h">${ic('chart')} Marché</h2>
    <div class="seg" id="mkSeg" role="group" aria-label="Marché">${[['up', 'Ça monte'], ['down', 'Ça baisse'], ['top', 'Les + chères'], ['sets', 'Extensions']].map(([k, l]) => `<button type="button" data-mk="${k}" aria-pressed="${marketTab === k}">${l}</button>`).join('')}</div>
    <div id="mkList" style="margin-top:10px"></div>
    <h2 class="h">${ic('binder')} Ton classeur</h2>
    <div class="panel" id="myNews"><p class="small" style="margin:0"><span class="spin"></span> Calcul…</p></div>
    <h2 class="h">${ic('coins')} Meilleur booster du moment</h2>
    <div class="panel" id="bestPack"><p class="small" style="margin:0"><span class="spin"></span> Calcul…</p></div>
    <p class="small" style="margin:16px 2px 0">Actus, calendrier et bons plans relevés automatiquement toutes les 6 heures${news?.updated ? ` (dernière nouveauté ${agoTxt(news.updated)})` : ''}, prix chaque matin. Sources : ${esc(sources.concat(['Pokekalos (calendrier)', 'TCGdex', 'Cardmarket', 'TCGplayer']).filter((x, i, a) => a.indexOf(x) === i).join(', '))}. L'appli affiche les titres et renvoie vers les articles d'origine.</p>`;
  $('#calMore')?.addEventListener('click', () => { calAll = true; viewNews(); });
  // Bons plans des 14 derniers jours, avec ce que PokéLoupe en pense (prix habituel, valeur moyenne des cartes)
  (async () => {
    const box = $('#dealsBox'); if (!box) return;
    const deals = (news?.deals || []).filter(x => x.d >= daysAgo(14) + 'T00:00:00');
    if (!deals.length) { box.innerHTML = `<p class="empty">${news?.deals ? 'Aucun bon plan sur les cartes Pokémon repéré ces 14 derniers jours.' : 'Les bons plans arrivent avec le prochain relevé (toutes les 6 heures).'} En attendant, regarde les cartes qui baissent dans « Marché » : c'est le bon moment pour les acheter à l'unité.</p>`; return; }
    const shown = dealsAll ? deals : deals.slice(0, 6);
    const rows = await Promise.all(shown.map(async x => {
      const info = dealInfo(x.t), setId = await dealSet(x.t);
      const sm = setId && info.packs ? await setSummary(setId).catch(() => null) : null;
      const val = sm?.ev != null && info.packs ? sm.ev * info.packs : null;
      const disc = x.price != null && info.usual ? Math.round((1 - x.price / info.usual) * 100) : null;
      const hints = [];
      if (x.price != null && info.packs > 1) hints.push(`soit ${eur(x.price / info.packs)} le booster${info.usual ? '' : ` (${eur(5.99)} à l'unité en boutique)`}`);
      if (disc != null && disc >= 3) hints.push(`<b class="chg up">−${disc} %</b> vs prix boutique (${eur(info.usual)})`);
      else if (disc != null && disc <= -3) hints.push(`plus cher que le prix boutique (${eur(info.usual)})`);
      if (val != null && x.price) hints.push(`≈ ${eur(val)} de cartes en moyenne (${Math.round(val / x.price * 100)} %)`);
      const hot = (disc != null && disc >= 15) || (val != null && x.price && val / x.price >= 0.7);
      return `<a class="nrow deal" href="${esc(x.u)}" target="_blank" rel="noopener">
        <span class="ntag ${hot ? 't-hot' : 't-bonplan'}">${hot ? 'À saisir' : 'Bon plan'}</span>
        <span class="nt">${esc(x.t)}${x.price != null ? ` <b class="cp">${eur(x.price)}</b>` : ''}</span>
        <span class="nm">${x.merchant ? esc(x.merchant) + ' · ' : ''}Dealabs · ${agoTxt(x.d)}${hints.length ? '<br>' + hints.join(' · ') : ''}</span></a>`;
    }));
    if (!$('#dealsBox')) return;
    box.innerHTML = `<div class="nlist">${rows.join('')}</div>${deals.length > shown.length ? `<button type="button" class="sm" id="dealsMore" style="width:100%;margin-top:8px">Voir les ${deals.length} bons plans</button>` : ''}<p class="small" style="margin:8px 2px 0">Bons plans de la communauté Dealabs, en français. Vérifie sur le lien que l'offre est toujours valable : elles partent vite. Prix boutique = prix conseillé des derniers produits sortis (Pokekalos). « À saisir » = au moins 15 % sous ce prix, ou des cartes qui valent en moyenne 70 % du prix ou plus.</p>`;
    $('#dealsMore')?.addEventListener('click', () => { dealsAll = true; viewNews(); });
  })();
  // Articles
  const drawNews = () => {
    const list = (news?.items || []).filter(i => i.lang === 'fr' && (newsFilter === 'all' || i.tag === newsFilter || (newsFilter === 'produit' && i.tag === 'bonplan')));
    $('#newsList').innerHTML = list.length ? list.slice(0, newsShow).map(i => `<a class="nrow" href="${esc(i.u)}" target="_blank" rel="noopener">
        <span class="ntag t-${esc(i.tag)}">${NEWS_TAGS[i.tag] || 'Actu'}</span>
        <span class="nt">${esc(i.t)}</span>
        <span class="nm">${esc(srcName(i.src))} · ${agoTxt(i.d)}${i.price != null ? ' · ' + eur(i.price) : ''}</span></a>`).join('')
      + (list.length > newsShow ? `<button type="button" class="sm" id="newsMore" style="width:100%">Plus d'actus (${list.length - newsShow})</button>` : '')
      : `<p class="empty">${news ? 'Rien dans cette catégorie pour le moment.' : 'L\'actu n\'est pas encore disponible : le robot la relève toutes les 6 heures.'}</p>`;
    $('#newsMore')?.addEventListener('click', () => { newsShow += 12; drawNews(); });
  };
  view.querySelectorAll('[data-nf]').forEach(b => b.addEventListener('click', () => { newsFilter = b.dataset.nf; newsShow = 12; view.querySelectorAll('[data-nf]').forEach(x => x.setAttribute('aria-pressed', x === b)); drawNews(); }));
  drawNews();
  // Marché
  const drawMarket = () => {
    const el = $('#mkList');
    if (!market) { el.innerHTML = '<p class="empty">Les données du marché arrivent avec le prochain relevé des prix (chaque matin).</p>'; return; }
    const cardRow = c => `<button type="button" class="mrow" data-card="${esc(c.id)}"><span class="mtx"><span class="mn">${esc(c.name)}</span><span class="ms">${esc(c.setName)}${c.rarity ? ' · ' + esc(c.rarity) : ''}</span></span><span class="mv"><b>${eur(c.v)}</b>${c.p != null ? chgHtml(c.p) : ''}</span></button>`;
    const note = { up: 'Prix moyen des ventes Cardmarket des 7 derniers jours comparé aux 30 derniers jours (cartes à 3 € et plus).', down: 'Prix moyen des ventes Cardmarket des 7 derniers jours comparé aux 30 derniers jours (cartes à 3 € et plus). Les extensions qui viennent de sortir baissent souvent beaucoup.', top: 'Cartes les plus chères des extensions suivies par le robot.', sets: 'Évolution de la valeur des cartes de chaque extension (7 derniers jours contre 30 derniers jours).' }[marketTab];
    const list = marketTab === 'sets'
      ? (market.sets || []).slice().sort((a, b) => Math.abs(b.p) - Math.abs(a.p)).slice(0, 12).map(s => `<a class="mrow" href="#set-${encodeURIComponent(s.id)}"><span class="mtx"><span class="mn">${esc(s.name)}</span><span class="ms">Set complet ≈ ${eur(s.v)}</span></span><span class="mv">${chgHtml(s.p)}</span></a>`)
      : (market[marketTab] || []).slice(0, 12).map(cardRow);
    el.innerHTML = list.length ? `<div class="list mk">${list.join('')}</div><p class="small" style="margin:8px 2px 0">${note} Relevé du ${esc(new Date(market.updated + 'T12:00:00').toLocaleDateString('fr-FR'))}.</p>` : '<p class="empty">Rien de notable aujourd\'hui.</p>';
  };
  view.querySelectorAll('[data-mk]').forEach(b => b.addEventListener('click', () => { marketTab = b.dataset.mk; view.querySelectorAll('[data-mk]').forEach(x => x.setAttribute('aria-pressed', x === b)); drawMarket(); }));
  drawMarket();
  // Ton classeur : évolution de la valeur et cartes qui bougent
  (async () => {
    const el = $('#myNews'); if (!el) return;
    const entries = Object.values(S.coll);
    if (!entries.length) { el.innerHTML = '<p style="margin:0">Ajoute des cartes à ton classeur pour suivre ici leur évolution de prix.</p>'; return; }
    const { v } = collValue();
    const ch7 = curveChange(7);
    const moves = [];
    for (const setId of [...new Set(entries.map(e => e.setId).filter(Boolean))]) {
      const st = await loadSetStats(setId).catch(() => null);
      if (!st?.cards) continue;
      const rows = new Map(st.cards.map(r => [r[0], r]));
      for (const e of entries.filter(x => x.setId === setId)) {
        const cm = rows.get(e.id)?.[3] || [];
        const [c7, c30] = e.variant === 'reverse' ? [cm[5], cm[6]] : [cm[0], cm[1]];
        if (c7 >= 0.5 && c30 >= 0.5) moves.push({ id: e.id, variant: e.variant, name: e.name, setName: e.setName, v: c7, p: (c7 / c30 - 1) * 100, gain: (c7 - c30) * e.qty });
      }
    }
    const ups = moves.filter(m => m.p >= 5).sort((a, b) => b.gain - a.gain).slice(0, 3), downs = moves.filter(m => m.p <= -5).sort((a, b) => a.gain - b.gain).slice(0, 3);
    const row = m => `<button type="button" class="mrow" data-card="${esc(m.id)}" data-pick="${esc(m.variant)}"><span class="mtx"><span class="mn">${esc(m.name)}</span><span class="ms">${esc(m.setName || '')}${m.variant !== 'normal' ? ' · ' + esc(VAR_LBL[m.variant] || m.variant) : ''}</span></span><span class="mv"><b>${eur(m.v)}</b>${chgHtml(m.p)}</span></button>`;
    const month = moves.reduce((a, m) => a + m.gain, 0);
    if (!$('#myNews')) return;
    el.innerHTML = `<div class="kpis"><div><span>Valeur du classeur</span><b>${eur(v)}</b></div><div><span>Prix de tes cartes sur 7 jours</span><b>${ch7 != null ? chgHtml(ch7) || '=' : '–'}</b></div></div>
      ${moves.length ? `<p class="small" style="margin:10px 0 0">Tendance du mois sur tes cartes : <b class="chg ${month >= 0 ? 'up' : 'down'}">${month >= 0 ? '+' : ''}${eur(month)}</b> (prix moyen 7 jours contre 30 jours).</p>` : ''}
      ${ups.length ? `<h3 class="h3">Tes cartes qui montent</h3><div class="list mk">${ups.map(row).join('')}</div>` : ''}
      ${downs.length ? `<h3 class="h3">Tes cartes qui baissent</h3><div class="list mk">${downs.map(row).join('')}</div>` : ''}
      ${!ups.length && !downs.length ? '<p class="small" style="margin:10px 0 0">Aucune de tes cartes ne bouge de plus de 5 % ce mois-ci.</p>' : ''}`;
  })();
  // Meilleur booster du moment (classement de l'onglet Extensions)
  (async () => {
    const idx = await getHistIndex().catch(() => null);
    const q = [...(idx?.sets || [])], res = [];
    await Promise.all(Array.from({ length: 4 }, async () => { while (q.length) { const sm = await setSummary(q.shift()).catch(() => null); if (sm?.ratio != null) res.push(sm); } }));
    res.sort((a, b) => b.ratio - a.ratio);
    const el = $('#bestPack'); if (!el) return;
    el.innerHTML = res.length ? `<div class="list mk">${res.slice(0, 3).map((r, i) => `<a class="mrow" href="#set-${encodeURIComponent(r.id)}"><span class="mtx"><span class="mn">${i + 1}. ${esc(r.name)}</span><span class="ms">≈ ${eur(r.ev)} de cartes par booster à ${eur(r.price)}${SET_RATES[r.id]?.special ? ' · set spécial (coffrets)' : ''}</span></span><span class="mv"><b class="rq ${rqCls(Math.round(r.ratio * 100))}">${Math.round(r.ratio * 100)} %</b></span></a>`).join('')}</div>
      <button type="button" class="sm" id="toRank" style="width:100%;margin-top:10px">Voir le classement complet</button>` : '<p class="small" style="margin:0">Pas encore de données de prix.</p>';
    $('#toRank')?.addEventListener('click', () => { setMode = 'rank'; location.hash = '#extensions'; });
  })();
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
      <p class="small" style="margin-top:0">Le scan n'en a plus besoin : les cartes sont reconnues sur ton téléphone. La clé Google Gemini gratuite ne sert plus qu'au pré-grading. <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Créer ma clé gratuite ↗</a></p>
      <form class="row" id="gform">
        <input class="grow" type="password" id="gkey" placeholder="Clé API Gemini (AIza…)" autocomplete="off" value="${esc(S.gkey)}" aria-label="Clé API Gemini">
        <button class="main" type="submit">Enregistrer</button>
      </form>
      <p class="small" id="gst" style="margin:8px 0 0">${S.gkey ? 'Clé enregistrée' + (S.gmodel ? ' · modèle ' + esc(S.gmodel) : '') + '.' : 'Aucune clé : le scan lit seulement le numéro.'}</p>
      <p class="small" style="margin:6px 0 0">La clé reste sur cet appareil. Avec l'offre gratuite, Google peut utiliser les photos envoyées pour améliorer ses modèles : n'envoie que des photos de cartes.</p>
    </div>
    ${packSectionHtml()}
    <h2 class="h">${ic('coins')} Prix</h2>
    <div class="panel">
      <button id="refresh" style="width:100%">Mettre à jour tous les prix maintenant</button>
      <p class="small" id="refSt" style="margin:8px 0 0">Les prix se mettent à jour tout seuls une fois par jour à l'ouverture. Cardmarket publie ses moyennes une fois par jour.</p>
      <label class="small" style="display:block;margin-top:10px">Langue des cartes
        <select id="lang"><option value="fr">Français</option><option value="en">Anglais</option></select></label>
    </div>
    <h2 class="h">${ic('grade')} État de tes cartes</h2>
    <div class="panel">
      <p class="small" style="margin:0 0 10px">Cardmarket ne publie pas ses prix par état. La valeur de ton classeur = prix Cardmarket × le pourcentage de l'état de chaque carte. Ces pourcentages sont des estimations : ajuste-les en comparant sur Cardmarket les offres en Good et en Near Mint de quelques cartes. Tu peux aussi changer l'état d'une carte dans sa fiche.</p>
      <span class="small">État par défaut de tes cartes</span>
      <div class="seg seg-s condseg" id="condDef" role="group" aria-label="État par défaut">${CONDS.map(([k, l]) => `<button type="button" data-c="${k}" aria-pressed="${(S.cond?.def || 'MT') === k}" title="${l}">${k}</button>`).join('')}</div>
      <button type="button" class="sm" id="condAll" style="width:100%;margin-top:8px">Mettre toutes mes cartes dans cet état</button>
      <div class="condpct">${CONDS.map(([k, l]) => `<label class="small">${l}<span><input type="number" min="1" max="100" step="1" inputmode="numeric" data-cp="${k}" value="${condPct(k)}"> %</span></label>`).join('')}</div>
    </div>
    <h2 class="h">${ic('save')} Sauvegarde et synchro</h2>
    <div class="panel">
      <p class="small" style="margin-top:0">Ton classeur est enregistré sur cet appareil. Pour l'avoir sur le PC et le téléphone, exporte ici puis importe le fichier sur l'autre appareil.</p>
      <div class="row"><button id="exp" class="grow">Exporter (.json)</button><label class="btn grow" style="position:relative">Importer<input type="file" id="imp" accept="application/json,.json" style="position:absolute;inset:0;opacity:0"></label></div>
      <button id="clr" style="width:100%;margin-top:10px">Vider le cache des cartes</button>
    </div>
    <h2 class="h">${ic('robot')} Robot des prix</h2>
    <div class="panel"><p class="small" style="margin:0" id="robot">…</p></div>
    <p class="small" style="margin-top:16px">Version ${APP_VERSION}. Données cartes et prix : TCGdex (Cardmarket, TCGplayer). Données Pokédex : PokéAPI (licence dans data/LICENSE-pokeapi.txt). Appli non officielle, sans lien avec The Pokémon Company, Nintendo, Game Freak ni Cardmarket.</p>`;
  $('#lang').value = S.lang;
  bindPackSection(async () => { const y = scrollY; viewSettings(); scrollTo(0, y); });
  Promise.all(['pkm.sprite', 'pkm.shiny', 'pkm.art'].map(v => hasSprites(v) ? ensureSprites(v, [25]) : null)).then(() => {
    for (const k of ['pkm.sprite', 'pkm.shiny', 'pkm.art']) { const el = view.querySelector(`.slotrow[data-k="${k}"] .sprev`); if (el) el.innerHTML = slotPreview(SLOT[k]); }
  });
  $('#gform').addEventListener('submit', async ev => {
    ev.preventDefault();
    const k = $('#gkey').value.trim();
    S.gkey = k; S.gmodel = null; S.gmodels = {}; aiNames = null; await idb.set('gkey', k); await idb.del('gmodel'); await idb.del('gmodels');
    if (!k) { $('#gst').textContent = 'Clé supprimée.'; return; }
    $('#gst').innerHTML = '<span class="spin"></span> Vérification de la clé…';
    try { const m = await geminiModel(); $('#gst').textContent = `Clé valide ✓ · IA prête (modèle ${m})`; }
    catch (e) { $('#gst').textContent = aiMsg(e); }
  });
  $('#lang').addEventListener('change', async e => { S.lang = e.target.value; S.sets = null; mem.clear(); setLang = null; pkLang = null; for (const k in setsIn) delete setsIn[k]; S.collVer++; await idb.set('lang', S.lang); toast(S.lang === 'fr' ? 'Cartes en français' : 'Cartes en anglais'); });
  $('#inst')?.addEventListener('click', async () => { S.installEvt.prompt(); await S.installEvt.userChoice; S.installEvt = null; viewSettings(); });
  // État des cartes : défaut et pourcentages
  const saveCond = () => { idb.set('cond', S.cond).catch(() => {}); applyCond(); };
  view.querySelectorAll('#condDef [data-c]').forEach(b => b.addEventListener('click', () => {
    S.cond = { ...(S.cond || {}), def: b.dataset.c };
    view.querySelectorAll('#condDef [data-c]').forEach(x => x.setAttribute('aria-pressed', x === b));
    saveCond(); toast(`Classeur estimé en ${condLbl(b.dataset.c)} (${condPct(b.dataset.c)} % du prix Cardmarket)`);
  }));
  $('#condAll')?.addEventListener('click', () => {
    let n = 0; for (const e of Object.values(S.coll)) if (e.cond) { delete e.cond; n++; }
    applyCond(); toast(`Toutes tes cartes sont en ${condLbl(S.cond?.def || 'MT')}${n ? ` (${n} réglée${n > 1 ? 's' : ''} à la main remise${n > 1 ? 's' : ''})` : ''}`);
  });
  view.querySelectorAll('[data-cp]').forEach(inp => inp.addEventListener('change', () => {
    const v = Math.round(Number(inp.value));
    S.cond = { ...(S.cond || {}), pct: { ...(S.cond?.pct || {}) } };
    if (v >= 1 && v <= 100) S.cond.pct[inp.dataset.cp] = v; else { delete S.cond.pct[inp.dataset.cp]; inp.value = condPct(inp.dataset.cp); }
    saveCond();
  }));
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
    S.coll = (await idb.get('coll')) || {}; S.collVer++;
    S.totals = (await idb.get('totals')) || [];
    S.lastRefresh = (await idb.get('lastRefresh')) || 0;
    S.lang = (await idb.get('lang')) || 'fr';
    S.gkey = (await idb.get('gkey')) || '';
    S.gmodel = (await idb.get('gmodel')) || null;
    S.gmodels = (await idb.get('gmodels')) || {};
    S.cond = (await idb.get('cond')) || { def: 'MT', pct: {} };
    // Une fois : valeur du marché gardée à part, valeur de chaque carte selon son état
    if (Object.values(S.coll).some(e => e.mkt === undefined)) applyCond();
    // Une fois (demande du 27/12/2026) : toutes les cartes du classeur en Mint, et Mint par défaut pour les prochaines
    // (cartes mises sous sleeve dès l'ouverture). Réglable dans Réglages → État de tes cartes.
    if (!(await idb.get('mig-mint-1'))) {
      S.cond = { ...(S.cond || {}), def: 'MT', pct: { ...(S.cond?.pct || {}) } };
      for (const e of Object.values(S.coll)) delete e.cond;
      await idb.set('cond', S.cond); await idb.set('mig-mint-1', 1);
      if (Object.keys(S.coll).length) { applyCond(); setTimeout(() => toast('Toutes tes cartes sont maintenant en Mint (réglable dans Réglages)'), 1200); }
    }
    // Une fois : cartes ajoutées à la main, retrait du prix d'une autre langue
    if (!(await idb.get('mig-perso-1'))) {
      const l = Object.values(S.coll).filter(e => e.perso && !persoSame(e.perso));
      const px = l.length ? await manPx() : {};
      for (const e of l) { const x = px[e.id.replace(/^perso-/, '')]; e.mkt = x ? Math.round(x.usd * fxUsdEur() * 100) / 100 : null; e.hist = e.mkt != null ? [[today(), e.mkt]] : []; setVal(e); }
      if (l.length) { await saveColl(); recordTotal(); }
      await idb.set('mig-perso-1', 1);
    }
    valMode = (await idb.get('valMode')) || 'price';
    await refreshPack();
    DEX = await getDex();
    getDexNames();
    await loadFx();
    collMode = (await idb.get('collMode')) || 'grid';
  } catch { toast('Stockage indisponible : le classeur ne sera pas enregistré'); }
  netUpd(); route();
  // Une fois : recalcul des valeurs du classeur avec la correction des prix des versions spéciales
  try {
    if (!(await idb.get('mig-price-322')) && Object.keys(S.coll).length && navigator.onLine) {
      await refreshPrices(false); await idb.set('mig-price-322', 1);
      if ((location.hash.slice(1) || 'classeur') === 'classeur') route();
    }
  } catch {}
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
