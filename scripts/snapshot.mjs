// Robot PokéLoupe : relève chaque jour les prix Cardmarket (via TCGdex) de toutes les extensions récentes
// et les ajoute à history/<extension>/<AAAA-MM>.json. Lancé par .github/workflows/prices.yml.
// Format d'un fichier mensuel : { "days": ["2026-12-01", ...], "cards": { "<id>": { "n": [prix normal...], "r": [prix reverse...] } } }
import fs from 'node:fs/promises';
import path from 'node:path';

const API = 'https://api.tcgdex.net/v2';
const cfg = JSON.parse(await fs.readFile('tracked.json', 'utf8'));
const lang = cfg.lang || 'fr';
const today = new Date().toISOString().slice(0, 10);
const month = today.slice(0, 7);
const since = new Date(Date.now() - (cfg.yearsBack ?? 3) * 365.25 * 864e5).toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));

let calls = 0, fails = 0;
async function get(l, p) {
  for (let i = 0; i < 4; i++) {
    try {
      calls++;
      const r = await fetch(`${API}/${l}${p}`, { headers: { 'User-Agent': 'PokeLoupe-price-robot (personal collection app)' } });
      if (r.status === 404) return null;
      if (r.ok) return await r.json();
    } catch {}
    await sleep(1500 * (i + 1));
  }
  fails++;
  return null;
}
async function pool(items, n, fn) {
  const q = items.slice(); const out = [];
  await Promise.all(Array.from({ length: n }, async () => { while (q.length) { const it = q.shift(); out.push(await fn(it)); await sleep(40); } }));
  return out;
}
const num = v => { const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.round(x * 100) / 100 : null; };
// Prix du jour = moyenne des ventes du jour (avg1), sinon moyennes 7 j / 30 j. La « tendance » Cardmarket est parfois aberrante.
const pick = (cm, sfx) => cm ? num(cm['avg1' + sfx]) ?? num(cm['avg7' + sfx]) ?? num(cm['avg30' + sfx]) ?? num(cm['trend' + sfx]) : null;

// 1) Extensions à suivre : sorties depuis `since`, plus celles listées à la main
const sets = (await get(lang, '/sets')) || [];
if (!sets.length) { console.error('Liste des extensions vide, abandon.'); process.exit(1); }
const details = await pool(sets, 6, s => get(lang, '/sets/' + encodeURIComponent(s.id)));
const tracked = details.filter(d => d && d.serie?.id !== 'tcgp' && (((d.releaseDate || '') >= since) || (cfg.sets || []).includes(d.id)) && !(cfg.exclude || []).includes(d.id));
console.log(`${tracked.length} extensions suivies sur ${sets.length}.`);

// 1b) Secours pour les cartes que TCGdex n'a ni en image (français et anglais) ni en prix :
// données publiques de TCGplayer (tcgcsv.com), retrouvées par extension et numéro. Lu par l'appli : history/fallback.json
const TCSV = 'https://tcgcsv.com/tcgplayer/3';
async function jget(u) {
  for (let i = 0; i < 3; i++) {
    try { const r = await fetch(u, { headers: { 'User-Agent': 'PokeLoupe-price-robot (personal collection app)' } }); if (r.ok) return await r.json(); if (r.status === 404) return null; } catch {}
    await sleep(1500 * (i + 1));
  }
  return null;
}
const tcGroups = (await jget(TCSV + '/groups'))?.results || [];
const enNames = new Map(((await get('en', '/sets')) || []).map(s => [s.id, s.name]));
const gkey = x => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/^(swsh|sv|sm|xy|me|mee|sve|bw|dp|hgss)\d*( \d+)? /, '');
const byKey = new Map(), byName = new Map();
for (const g of tcGroups) { byName.set(g.name, g.groupId); const k = gkey(g.name); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(g.groupId); }
// Extensions dont le nom diffère entre TCGdex et TCGplayer
const GROUP_FIX = { mep: ['ME: Mega Evolution Promo'], mee: ['MEE: Mega Evolution Energies'], svp: ['SV: Scarlet & Violet Promo Cards'], sve: ['SVE: Scarlet & Violet Energies'],
  swshp: ['SWSH: Sword & Shield Promo Cards'], smp: ['SM Promos'], xyp: ['XY Promos'], g1: ['Generations', 'Generations: Radiant Collection'], '30th': ['ME: 30th Celebration'],
  '30th-c': ['ME: 30th Celebration Classic Collection'], cel25cc: ['Celebrations: Classic Collection'], '2024sv': ["McDonald's Promos 2024"], '2023sv': ["McDonald's Promos 2023"],
  '2022swsh': ["McDonald's Promos 2022"], '2021swsh': ["McDonald's 25th Anniversary Promos"] };
const groupsFor = id => [...new Set([...(GROUP_FIX[id] || []).map(n => byName.get(n)).filter(Boolean), ...(GROUP_FIX[id] ? [] : byKey.get(gkey(enNames.get(id))) || [])])];
const nnum = x => { const t = String(x ?? '').split('/')[0].trim().toUpperCase().replace(/\s+/g, ''); const m = t.match(/^([A-Z]*)0*(\d+)([A-Z]*)$/); return m ? m[1] + m[2] + m[3] : t; };
const tcCache = new Map();
const productsOf = gid => {
  if (!tcCache.has(gid)) tcCache.set(gid, (async () => {
    const [pr, pc] = [await jget(`${TCSV}/${gid}/products`), await jget(`${TCSV}/${gid}/prices`)];
    const prices = new Map();
    for (const p of pc?.results || []) {
      const k = p.subTypeName === 'Normal' ? 'n' : p.subTypeName === 'Reverse Holofoil' ? 'r' : /holo/i.test(p.subTypeName || '') ? 'h' : 'n';
      const v = [p.marketPrice, p.midPrice, p.lowPrice].map(x => num(x) || 0);
      if (!v.some(Boolean)) continue;
      const e = prices.get(p.productId) || {}; e[k] ||= v; prices.set(p.productId, e);
    }
    const by = new Map();
    for (const p of pr?.results || []) {
      const no = (p.extendedData || []).find(x => x.name === 'Number')?.value; if (!no) continue;
      const bad = (/[[\]]/.test(p.name) ? 2 : 0) + (/\(/.test(p.name) ? 1 : 0) + (/code card|jumbo|oversized|deck/i.test(p.name) ? 4 : 0);
      const k = nnum(no), cur = by.get(k);
      if (!cur || bad < cur.bad) by.set(k, { pid: p.productId, bad, t: prices.get(p.productId) || null });
    }
    return by;
  })());
  return tcCache.get(gid);
};
const NO_NUM = new Set(['30th-c', 'cel25cc']);
async function fbFor(setId, localId) {
  if (NO_NUM.has(setId)) return null; for (const g of groupsFor(setId)) { const hit = (await productsOf(g)).get(nnum(localId)); if (hit) return hit; } return null; }
const enSetCache = new Map();
const enImgs = id => { if (!enSetCache.has(id)) enSetCache.set(id, get('en', '/sets/' + encodeURIComponent(id)).then(d => new Map((d?.cards || []).map(c => [String(c.localId), c.image || '']))).catch(() => new Map())); return enSetCache.get(id); };
const fbOut = {};
const tpArr = t => [t?.n?.[0] || t?.n?.[1] || 0, t?.h?.[0] || t?.h?.[1] || 0, t?.r?.[0] || t?.r?.[1] || 0];
console.log(`Secours TCGplayer : ${tcGroups.length} groupes.`);

// 2) Prix de chaque carte
let priced = 0, cards = 0;
const allRows = []; // pour l'onglet Actu (marché)
for (const set of tracked) {
  const ids = (set.cards || []).map(c => c.id);
  if (!ids.length) continue;
  const res = await pool(ids, 8, async id => {
    let c = await get(lang, '/cards/' + encodeURIComponent(id));
    let cm = c?.pricing?.cardmarket;
    if (!cm && lang !== 'en') { const en = await get('en', '/cards/' + encodeURIComponent(id)); cm = en?.pricing?.cardmarket; }
    // Prix TCGplayer (USD) en plus : sert quand la base relie une version spéciale au mauvais produit Cardmarket
    let tp = c?.pricing?.tcgplayer;
    const tv = tp && ['holofoil', 'normal', 'unlimited', 'reverse-holofoil', 'reverseHolofoil'].map(k => tp[k]).find(Boolean);
    // Ligne compacte pour la valeur de l'extension et le calcul du booster (l'appli applique ses propres règles de prix)
    const z = v => num(v) || 0;
    const tpp = k => z(tp?.[k]?.marketPrice ?? tp?.[k]?.midPrice);
    const brief = (set.cards || []).find(x => x.id === id);
    const row = [id, c?.name || brief?.name || id, c?.rarity || '',
      cm ? ['avg7', 'avg30', 'avg1', 'trend', 'avg', 'avg7-holo', 'avg30-holo', 'avg1-holo', 'trend-holo', 'avg-holo'].map(k => z(cm[k])) : [],
      [tpp('normal'), tpp('holofoil'), tpp('reverse-holofoil') || tpp('reverseHolofoil')]];
    return [id, pick(cm, ''), pick(cm, '-holo'), num(tv?.marketPrice) ?? num(tv?.midPrice), row, c?.image || brief?.image || '', Object.values(tp || {}).find(v => v?.productId)?.productId || null];
  });
  // Secours TCGplayer : image si ni le français ni l'anglais n'en ont, prix si TCGdex n'en a aucun
  try { if (tcGroups.length && groupsFor(set.id).length) {
    const en = res.some(r => !r[5]) ? await enImgs(set.id) : null;
    for (const r of res) {
      const row = r[4], lid = (set.cards || []).find(x => x.id === r[0])?.localId ?? r[0].slice(set.id.length + 1);
      const noImg = !r[5] && !en?.get(String(lid)), noPrice = !(row[3] || []).some(v => v > 0) && !(row[4] || []).some(v => v > 0);
      if (!noImg && !noPrice) continue;
      // Produit TCGplayer donné par TCGdex : sûr ; sinon recherche par numéro (sauf collections classiques, numérotées comme les cartes d'origine)
      const exact = r[6], hit = (noPrice || !exact) && !NO_NUM.has(set.id) ? await fbFor(set.id, lid) : null;
      if (noImg && (exact || hit)) { const e = fbOut[r[0]] ||= { p: exact || hit.pid }; e.i = 1; r[5] = 'tcgp:' + e.p; }
      if (noPrice && hit?.t) { const e = fbOut[r[0]] ||= { p: hit.pid }; e.t = hit.t; row[4] = tpArr(hit.t); r[3] ??= row[4][0] || row[4][1] || row[4][2] || null; }
    }
  } } catch (e) { console.error('Secours TCGplayer (' + set.id + ') :', e.message); }
  for (const r of res) allRows.push({ set: set.id, setName: set.name, row: r[4], img: r[5] });
  // Valeurs de toutes les cartes de l'extension (écrasées à chaque relevé)
  await fs.mkdir(path.join('history', set.id), { recursive: true });
  await fs.writeFile(path.join('history', set.id, 'stats.json'), JSON.stringify({
    format: 'pokeloupe-setstats', v: 1, updated: today, set: set.id, name: set.name, serie: set.serie?.id || '',
    official: set.cardCount?.official || 0, total: set.cardCount?.total || 0,
    cols: ['id', 'nom', 'rareté', 'cardmarket[avg7,avg30,avg1,trend,avg,avg7-holo,avg30-holo,avg1-holo,trend-holo,avg-holo]', 'tcgplayer[normal,holofoil,reverse]'],
    cards: res.map(r => r[4])
  }));
  const file = path.join('history', set.id, month + '.json');
  let data = { days: [], cards: {} };
  try { data = JSON.parse(await fs.readFile(file, 'utf8')); } catch {}
  let i = data.days.indexOf(today);
  if (i < 0) { data.days.push(today); i = data.days.length - 1; }
  const len = data.days.length;
  let any = false;
  for (const [id, n, rv, u] of res) {
    cards++;
    if (n == null && rv == null && u == null && !data.cards[id]) continue;
    const e = data.cards[id] ||= { n: [], r: [], u: [] };
    e.u ||= [];
    for (const k of ['n', 'r', 'u']) { while (e[k].length < len) e[k].push(null); }
    e.n[i] = n; e.r[i] = rv; e.u[i] = u;
    if (n != null || rv != null || u != null) { priced++; any = true; }
  }
  for (const e of Object.values(data.cards)) for (const k of ['n', 'r', 'u']) { e[k] ||= []; while (e[k].length < len) e[k].push(null); if (e[k].every(v => v == null)) e[k] = []; }
  if (!any && !data.days.length) continue;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data));
}

// 2b) Secours TCGplayer pour les autres extensions : images manquantes partout, et chaque semaine les prix absents de TCGdex
//     dans les promos et collections spéciales (Coffres étincelants, galeries…)
try {
  if (tcGroups.length) {
    const trackedIds = new Set(tracked.map(d => d.id));
    let prev = {};
    try { prev = JSON.parse(await fs.readFile('history/fallback.json', 'utf8')); } catch {}
    for (const d of details) {
      if (!d || trackedIds.has(d.id) || d.serie?.id === 'tcgp' || !groupsFor(d.id).length) continue;
      const miss = (d.cards || []).filter(c => !c.image); if (!miss.length) continue;
      const en = await enImgs(d.id);
      for (const c of miss) { if (en.get(String(c.localId))) continue; const hit = await fbFor(d.id, c.localId); if (hit) (fbOut[c.id] ||= { p: hit.pid }).i = 1; }
    }
    const EXTRA = ['sma', 'swsh4.5sv', 'swsh12.5gg', 'swsh9tg', 'swsh10tg', 'swsh11tg', 'swsh12tg', 'cel25cc', 'xyp', 'smp', 'swshp', 'svp', 'g1', 'sm7.5', 'sm3.5', 'det1', 'xya', 'dpp', 'np', 'basep', 'hgssp', 'bwp'];
    const weekAgo = new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10);
    let checked = prev.checked || '';
    if (!checked || checked < weekAgo) {
      let n = 0;
      for (const id of EXTRA) {
        const d = details.find(x => x?.id === id); if (!d || trackedIds.has(id) || !groupsFor(id).length) continue;
        await pool((d.cards || []).map(c => c.id), 8, async cid => {
          const c = await get(lang, '/cards/' + encodeURIComponent(cid));
          if (!c || c.pricing?.cardmarket || c.pricing?.tcgplayer) return;
          const hit = await fbFor(id, c.localId); if (hit?.t) { (fbOut[cid] ||= { p: hit.pid }).t = hit.t; n++; }
        });
      }
      checked = today;
      console.log(`Secours : vérification hebdomadaire des prix, ${n} cartes sans prix dans TCGdex retrouvées chez TCGplayer.`);
    } else {
      // Entre deux vérifications : mêmes cartes, prix TCGplayer du jour
      for (const [cid, e] of Object.entries(prev.cards || {})) {
        if (!e.t || fbOut[cid]?.t) continue;
        const sid = EXTRA.find(x => cid.startsWith(x + '-')); if (!sid) continue;
        const hit = await fbFor(sid, cid.slice(sid.length + 1)); if (hit?.t) (fbOut[cid] ||= { p: hit.pid }).t = hit.t;
      }
    }
    globalThis.__fbChecked = checked;
  }
} catch (e) { console.error('Secours TCGplayer non calculé :', e.message); }

// 3) Index lu par l'appli
let index = { start: today, updated: today, sets: [] };
try { index = JSON.parse(await fs.readFile('history/index.json', 'utf8')); } catch {}
const have = new Set(index.sets || []);
for (const s of tracked) { try { await fs.access(path.join('history', s.id)); have.add(s.id); } catch {} }
index.sets = [...have].filter(id => !/^(A|B)\d+[a-z]?$|^P-[A-Z]$/i.test(id)).sort();
index.updated = today;
index.start ||= today;
await fs.writeFile('history/index.json', JSON.stringify(index, null, 1));
// 4) Données de l'onglet Actu : sorties récentes, nouveautés de la base de cartes, marché (hausses, baisses, cartes les plus chères)
try {
  const isPocketId = id => /^(A|B)\d+[a-z]?$|^P-[A-Z]$/i.test(id);
  const dayStr = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  let fx = 0.92;
  try { const r = await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR'); if (r.ok) fx = (await r.json())?.rates?.EUR || fx; } catch {}
  // Nouveautés de la base : extensions apparues et cartes ajoutées depuis le dernier relevé
  const nowSets = {};
  for (const d of details) if (d && d.serie?.id !== 'tcgp' && !isPocketId(d.id)) nowSets[d.id] = { n: (d.cards || []).length, name: d.name };
  let known = null, base = [];
  try { known = JSON.parse(await fs.readFile('history/known-sets.json', 'utf8')); } catch {}
  try { base = JSON.parse(await fs.readFile('history/market.json', 'utf8')).base || []; } catch {}
  if (known?.sets) for (const [id, s] of Object.entries(nowSets)) {
    const k = known.sets[id];
    if (!k) base.push({ d: today, type: 'set', id, name: s.name, n: s.n });
    else if (s.n > k.n) base.push({ d: today, type: 'cards', id, name: s.name, n: s.n - k.n, total: s.n });
  }
  base = base.filter(e => e.d >= dayStr(60)).slice(-60);
  await fs.writeFile('history/known-sets.json', JSON.stringify({ updated: today, sets: Object.fromEntries(Object.entries(nowSets).map(([id, s]) => [id, { n: s.n }])) }));
  // Sorties des 75 derniers jours (et à venir si la base les connaît déjà)
  const releases = details.filter(d => d && d.serie?.id !== 'tcgp' && !isPocketId(d.id) && d.releaseDate && d.releaseDate >= dayStr(75))
    .map(d => ({ id: d.id, name: d.name, date: d.releaseDate, n: (d.cards || []).length, official: d.cardCount?.official || 0, logo: d.logo || '' }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  // Valeur d'une carte : même règle que l'appli (moyenne Cardmarket 7 j, ou TCGplayer converti si la base relie la mauvaise version)
  const val = row => {
    const cm = row[3] || [], tp = row[4] || [];
    const c7 = cm[0] || null, c30 = cm[1] || null, c1 = cm[2] || null, tr = cm[3] || null;
    const usd = tp[0] || tp[1] || null, tpE = usd ? Math.round(usd * fx * 100) / 100 : null;
    const cmv = c7 ?? c30 ?? c1 ?? tr;
    const bad = tpE != null && cmv != null && ((tpE >= 2 && tpE > cmv * 5) || (cmv >= 2 && cmv > tpE * 5));
    return { v: bad || cmv == null ? tpE : cmv, c7, c30, bad };
  };
  const card = (x, extra) => ({ id: x.row[0], name: x.row[1], rarity: x.row[2] || '', set: x.set, setName: x.setName, ...extra });
  const rows = allRows.map(x => ({ x, ...val(x.row) })).filter(r => r.v != null);
  const top = rows.slice().sort((a, b) => b.v - a.v).slice(0, 15).map(r => card(r.x, { v: r.v }));
  // Hausses et baisses : prix moyen des 7 derniers jours comparé à celui des 30 derniers jours (cartes à 3 € et plus)
  const mv = rows.filter(r => !r.bad && r.c7 >= 3 && r.c30 >= 1).map(r => ({ ...r, p: Math.round((r.c7 / r.c30 - 1) * 1000) / 10 }));
  const up = mv.filter(r => r.p >= 10).sort((a, b) => b.p - a.p).slice(0, 15).map(r => card(r.x, { v: r.v, v30: r.c30, p: r.p }));
  const down = mv.filter(r => r.p <= -10).sort((a, b) => a.p - b.p).slice(0, 15).map(r => card(r.x, { v: r.v, v30: r.c30, p: r.p }));
  // Extensions qui prennent ou perdent de la valeur
  const bySet = new Map();
  for (const r of rows) {
    const g = bySet.get(r.x.set) || { id: r.x.set, name: r.x.setName, v: 0, s7: 0, s30: 0, n: 0 };
    g.v += r.v;
    if (!r.bad && r.c7 && r.c30) { g.s7 += r.c7; g.s30 += r.c30; g.n++; }
    bySet.set(r.x.set, g);
  }
  const sets = [...bySet.values()].filter(g => g.v >= 50 && g.n >= 20 && g.s30 > 0)
    .map(g => ({ id: g.id, name: g.name, v: Math.round(g.v), p: Math.round((g.s7 / g.s30 - 1) * 1000) / 10 }))
    .sort((a, b) => b.p - a.p);
  await fs.writeFile('history/market.json', JSON.stringify({ format: 'pokeloupe-market', v: 1, updated: today, fx: Math.round(fx * 10000) / 10000, releases, base, top, up, down, sets }));
  console.log(`Actu : ${releases.length} sorties récentes, ${base.length} nouveautés de la base, ${up.length} hausses, ${down.length} baisses.`);

  // 5) Designs (Extensions → Designs dans l'appli) : cartes classées par style d'illustration, avec image et prix
  try {
    let D = {};
    try { D = JSON.parse(await fs.readFile('data/designs.json', 'utf8')); } catch {}
    const nrm = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const RX = [['JP', /mega attack|mega attaque/], ['SIR', /speciale|special illustration/], ['IR', /^illustration rare$/], ['GOLD', /hyper/],
      ['SHINY', /shiny|chromatique/], ['FA', /^ultra rare$/], ['SPE', /pikachu rare|rgb|futuris|noir blanc|black white/]];
    const designOf = x => {
      if (D.extra?.[x.row[0]]) return D.extra[x.row[0]];
      if ((D.retroSets || []).includes(x.set)) return 'RETRO';
      const n = nrm(x.row[2]);
      for (const [k, rx] of RX) if (rx.test(n)) return k;
      return null;
    };
    const rel = u => (u || '').replace(/^https:\/\/assets\.tcgdex\.net\//, '');
    const info = new Map(details.filter(Boolean).map(d => [d.id, d]));
    const setsOut = {}, out = [];
    const add = (setId, row, k, img) => {
      const d = info.get(setId);
      if (d && !setsOut[setId]) setsOut[setId] = { n: d.name, d: d.releaseDate || '', s: d.serie?.id || '' };
      out.push([row[0], row[1], k, setId, rel(img), val(row).v ?? null]);
    };
    for (const x of allRows) { const k = designOf(x); if (k) add(x.set, x.row, k, x.img); }
    // M-EX de l'ère XY : le nom de l'attaque y est écrit en japonais, dans l'illustration
    const cand = [];
    for (const d of details) if (d && d.serie?.id === 'xy') for (const b of d.cards || []) if (/EX\b/.test(b.name || '') && !/primo|primal/i.test(b.name)) cand.push({ d, b });
    const megas = (await pool(cand, 6, async ({ d, b }) => {
      const c = await get(lang, '/cards/' + encodeURIComponent(b.id));
      const isMega = /^M[\s-]|^M[ée]ga[\s-]/.test(b.name) || /m[ée]ga/i.test(c?.stage || '') || /EX\b/.test(c?.evolveFrom || '');
      if (!isMega) return null;
      let img = c?.image || b.image || '', cm = c?.pricing?.cardmarket, tp = c?.pricing?.tcgplayer;
      if (!img || !cm) { const en = await get('en', '/cards/' + encodeURIComponent(b.id)); img ||= en?.image || ''; cm ||= en?.pricing?.cardmarket; tp ||= en?.pricing?.tcgplayer; }
      const z = v => num(v) || 0, tpp = k => z(tp?.[k]?.marketPrice ?? tp?.[k]?.midPrice);
      const row = [b.id, c?.name || b.name, c?.rarity || '', cm ? ['avg7', 'avg30', 'avg1', 'trend', 'avg'].map(k => z(cm[k])) : [], [tpp('normal'), tpp('holofoil'), 0]];
      const tpid = Object.values(tp || {}).find(v => v?.productId)?.productId;
      if (!img && tpid) { img = 'tcgp:' + tpid; (fbOut[b.id] ||= { p: tpid }).i = 1; }
      // Ni prix ni image dans TCGdex (promos XY surtout) : secours TCGplayer
      if (!img || (!row[3].some(v => v > 0) && !row[4].some(v => v > 0))) {
        const hit = await fbFor(d.id, b.localId);
        if (hit) {
          const e = fbOut[b.id] ||= { p: hit.pid };
          if (!img) { img = 'tcgp:' + hit.pid; e.i = 1; }
          if (!row[3].some(v => v > 0) && !row[4].some(v => v > 0) && hit.t) { e.t = hit.t; row[4] = tpArr(hit.t); }
        }
      }
      return { set: d.id, img, stage: c?.stage || '', row };
    })).filter(Boolean);
    for (const m of megas) add(m.set, m.row, 'JP', m.img);
    // Image absente en français (promos récentes surtout) : on prend l'anglaise, le design est le même
    const noImg = out.filter(c => !c[4]);
    await pool(noImg, 6, async c => { const en = await get('en', '/cards/' + encodeURIComponent(c[0])); if (en?.image) c[4] = rel(en.image); });
    const lid = (c) => c[0].slice(c[3].length + 1);
    out.sort((a, b) => ((setsOut[b[3]]?.d || '').localeCompare(setsOut[a[3]]?.d || '')) || a[3].localeCompare(b[3]) || lid(a).localeCompare(lid(b), 'fr', { numeric: true }));
    await fs.writeFile('history/designs.json', JSON.stringify({ format: 'pokeloupe-designs', v: 1, updated: today, sets: setsOut, cards: out }));
    const cnt = {}; for (const c of out) cnt[c[2]] = (cnt[c[2]] || 0) + 1;
    console.log(`Designs : ${out.length} cartes ${JSON.stringify(cnt)}, ${noImg.filter(c => !c[4]).length}/${noImg.length} toujours sans image. M-EX XY (${megas.length}/${cand.length} candidates) : ${megas.map(m => `${m.row[0]} ${m.row[1]} [${m.stage}]${m.img ? '' : ' sans image'}`).join(' ; ')}`);
  } catch (e) { console.error('Designs non calculés :', e.message); }

  // Fichier de secours lu par l'appli (images et prix TCGplayer des cartes absentes de TCGdex)
  try {
    if (tcGroups.length) {
      await fs.writeFile('history/fallback.json', JSON.stringify({ format: 'pokeloupe-fallback', v: 1, updated: today, checked: globalThis.__fbChecked || today, src: 'TCGplayer (tcgcsv.com)', cards: fbOut }));
      const v = Object.values(fbOut);
      console.log(`Secours : ${v.length} cartes (${v.filter(e => e.i).length} images, ${v.filter(e => e.t).length} prix).`);
    }
  } catch (e) { console.error('Fichier de secours non écrit :', e.message); }
} catch (e) { console.error('Données de l\'onglet Actu non calculées :', e.message); }

console.log(`OK : ${priced}/${cards} cartes avec un prix, ${calls} appels, ${fails} échecs.`);
if (cards > 0 && priced === 0) { console.error('Aucun prix récupéré : TCGdex en panne ?'); process.exit(1); }
