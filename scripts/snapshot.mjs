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
let fbPrev = {};
try { fbPrev = JSON.parse(await fs.readFile('history/fallback.json', 'utf8')); } catch {}
const weekAgo = new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10);
const weekly = !fbPrev.checked || fbPrev.checked < weekAgo || !fbPrev.v || fbPrev.v < 5;
const ckey = x => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'et').replace(/[^a-z0-9]+/g, '');

// 1c) Cardmarket : guide des prix et catalogue publiés par Cardmarket (fichiers complets, lus une fois par jour).
// Sert aux cartes que TCGdex ne relie pas à Cardmarket : même extension Cardmarket que leurs voisines, même nom et mêmes attaques.
const CMF = 'https://downloads.s3.cardmarket.com/productCatalog';
const cmGuide = new Map(), cmByExp = new Map(), cmProd = new Map();
try {
  const pg = await jget(CMF + '/priceGuide/price_guide_6.json');
  for (const g of pg?.priceGuides || []) cmGuide.set(g.idProduct, g);
  const ps = await jget(CMF + '/productList/products_singles_6.json');
  for (const x of ps?.products || []) {
    const m = String(x.name).match(/^(.*?)\s*\[(.*)\]/);
    const e = { id: x.idProduct, exp: x.idExpansion, base: ckey(m ? m[1] : x.name), atk: m ? m[2].split('|').map(ckey).filter(Boolean).sort().join(',') : '' };
    cmProd.set(x.idProduct, e);
    if (!cmByExp.has(e.exp)) cmByExp.set(e.exp, []); cmByExp.get(e.exp).push(e);
  }
  console.log(`Cardmarket : ${cmGuide.size} prix, ${cmProd.size} cartes au catalogue.`);
} catch (e) { console.error('Guide des prix Cardmarket indisponible :', e.message); }
// Extensions Cardmarket de chaque extension TCGdex, d'après les cartes que TCGdex relie déjà (gardé d'un jour à l'autre)
const cmExp = new Map(Object.entries(fbPrev.exp || {}).map(([k, v]) => [k, new Map(v.map(x => [x, 1]))]));
const noteExp = (setId, idProduct) => { const pr = cmProd.get(idProduct); if (!pr) return; const m = cmExp.get(setId) || new Map(); m.set(pr.exp, (m.get(pr.exp) || 0) + 1); cmExp.set(setId, m); };
const cmUsed = new Map(); // setId -> produits déjà pris
const cmVals = g => [g.avg, g.low, g.trend, g.avg1, g.avg7, g.avg30].map(v => num(v) || 0);
// ref : prix TCGplayer de la même carte (en $, retrouvé par numéro) quand il existe. Sert à départager plusieurs versions
// d'une carte au même nom et aux mêmes attaques (ex. Dracaufeu-GX normal et chromatique) et à écarter un produit manifestement faux.
async function cmFor(setId, cardId, ref = null) {
  const exps = [...(cmExp.get(setId) || new Map()).entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]);
  if (!exps.length || !cmGuide.size) return null;
  const en = await get('en', '/cards/' + encodeURIComponent(cardId)); if (!en?.name) return null;
  const base = ckey(en.name), atk = [...(en.abilities || []), ...(en.attacks || [])].map(a => ckey(a.name)).filter(Boolean).sort().join(',');
  const used = cmUsed.get(setId) || new Set();
  for (const x of exps) {
    let c = (cmByExp.get(x) || []).filter(e => e.base === base && !used.has(e.id));
    if (c.length > 1 && atk) { const f = c.filter(e => e.atk === atk); if (f.length) c = f; }
    c = c.map(e => ({ e, g: cmGuide.get(e.id) })).filter(x => x.g && cmVals(x.g).some(Boolean)).map(x => ({ ...x, p: num(x.g.avg7) ?? num(x.g.avg30) ?? num(x.g.trend) ?? num(x.g.avg) }));
    if (ref > 0) {
      const eur = ref * 0.9, d = x => x.p ? Math.abs(Math.log(x.p / eur)) : 99;
      c.sort((a, b) => d(a) - d(b));
      c = c.filter(x => d(x) < Math.log(4)); // plus de 4 fois d'écart avec TCGplayer : pas la bonne carte
    } else c.sort((a, b) => a.e.id - b.e.id);
    if (c.length) { used.add(c[0].e.id); cmUsed.set(setId, used); return { id: c[0].e.id, v: cmVals(c[0].g) }; }
  }
  return null;
}
const cmRow = v => [v[4], v[5], v[3], v[2], v[0], 0, 0, 0, 0, 0]; // ordre des colonnes de stats.json : avg7, avg30, avg1, trend, avg…

// 1d) Scans français de Poképédia pour les cartes que TCGdex n'a pas en image française (recherchés une fois par semaine)
const PPD = 'https://www.pokepedia.fr/api.php';
const ppq = params => jget(PPD + '?' + new URLSearchParams({ format: 'json', ...params }));
const ppImg = new Map(Object.entries(fbPrev.cards || {}).filter(([, e]) => e.f).map(([k, e]) => [k, e.f]));
if (weekly) {
  try {
    const cats = [], catTitle = new Map();
    for (const pre of ['Scan de carte de ', "Scan de carte d'", 'Scan de carte du ', "Scan de carte de l'"]) {
      let cont = {};
      do {
        const d = await ppq({ action: 'query', list: 'allcategories', acprefix: pre, aclimit: '500', ...cont });
        for (const c of d?.query?.allcategories || []) { const t = c['*'], n = t.slice(pre.length); if (t.startsWith(pre) && n && !catTitle.has(n)) { cats.push(n); catTitle.set(n, t); } }
        cont = d?.continue || null;
      } while (cont);
    }
    const PP_FIX = { mep: 'Promo ME', svp: 'Promo SV', swshp: 'Promo SWSH', smp: 'Promo SM', xyp: 'Promo XY', hgssp: 'Promo HGSS', dpp: 'Promo DP', np: 'Promo Nintendo', basep: 'Promo Wizards',
      bwp: 'Promo BW', mee: 'Méga-Évolution Énergie de base', '2022swsh': 'Combat Express (2022)', '2023sv': 'Combat Express (2023)', '2018sm-fr': "Collection McDonald's 2018 (France)",
      '2019sm-fr': "Collection McDonald's 2019 (France)", hgss1: 'HeartGold SoulSilver', dp4: 'Diamant & Perle Duels au sommet' };
    const SKIP = new Set(['30th-c', 'cel25cc']); // collections classiques : scans rangés sous la carte d'origine
    const strip = x => ckey(String(x || '').replace(/galerie de dresseurs|galerie galaroise|coffre [ée]tincelant/gi, '')
      .replace(/^(soleil et lune|[ée]p[ée]e et bouclier|[ée]carlate et violet|noir (et|&) blanc|diamant (et|&) perle|m[ée]ga-[ée]volution|platine|hs|xy|ex) /i, ''));
    const catFor = d => {
      if (PP_FIX[d.id]) return cats.includes(PP_FIX[d.id]) ? PP_FIX[d.id] : null;
      const exact = cats.find(c => ckey(c) === ckey(d.name)); if (exact) return exact;
      const k = strip(d.name); if (!k) return null;
      const hits = cats.filter(c => strip(c) === k); return hits.length === 1 ? hits[0] : null;
    };
    let nf = 0, ns = 0;
    for (const d of details) {
      if (!d || d.serie?.id === 'tcgp' || SKIP.has(d.id)) continue;
      const miss = (d.cards || []).filter(c => !c.image); if (!miss.length) continue;
      const cat = catFor(d); if (!cat) continue;
      const files = new Map(); let c2 = {};
      do {
        const r = await ppq({ action: 'query', generator: 'categorymembers', gcmtitle: 'Catégorie:' + catTitle.get(cat), gcmtype: 'file', gcmlimit: '500', prop: 'imageinfo', iiprop: 'url', ...c2 });
        for (const pg of Object.values(r?.query?.pages || {})) {
          const t = String(pg.title || '').replace(/^Fichier:Carte /, '').replace(/\.(png|jpe?g|webp)$/i, '');
          if (!t.startsWith(cat + ' ')) continue;
          const tok = t.slice(cat.length + 1); if (/[\s(]/.test(tok)) continue; // versions tamponnées (Pokémon Center, Pack Récompense…)
          const u = pg.imageinfo?.[0]?.url || ''; const path = u.replace(/^https:\/\/www\.pokepedia\.fr\/images\//, '');
          if (path && path !== u) files.set(nnum(tok), path);
        }
        c2 = r?.continue || null;
        await sleep(300);
      } while (c2);
      let n = 0; for (const c of miss) { const f = files.get(nnum(c.localId)); if (f) { ppImg.set(c.id, f); n++; } }
      if (n) { nf += n; ns++; }
    }
    // Collections classiques : scans rangés sous la carte d'origine (« Carte Set de Base 4 (30e Anniversaire).png »),
    // retrouvés par le nom de la carte écrit dans la page du fichier
    const CLASSIC = { '30th-c': '30e Anniversaire', cel25cc: 'Célébrations' };
    for (const [sid, cat] of Object.entries(CLASSIC)) {
      const d = details.find(x => x?.id === sid); const miss = (d?.cards || []).filter(c => !c.image && !ppImg.has(c.id));
      if (!miss.length || !catTitle.has(cat)) continue;
      const files = []; let c3 = {};
      do {
        const r = await ppq({ action: 'query', generator: 'categorymembers', gcmtitle: 'Catégorie:' + catTitle.get(cat), gcmtype: 'file', gcmlimit: '500', prop: 'imageinfo', iiprop: 'url', ...c3 });
        for (const pg of Object.values(r?.query?.pages || {})) if (String(pg.title).includes(`(${cat}).`)) { const u = pg.imageinfo?.[0]?.url || ''; const path = u.replace(/^https:\/\/www\.pokepedia\.fr\/images\//, ''); if (path !== u) files.push({ t: pg.title, path }); }
        c3 = r?.continue || null; await sleep(300);
      } while (c3);
      const byName = new Map();
      for (let i = 0; i < files.length; i += 40) {
        const batch = files.slice(i, i + 40);
        const r = await ppq({ action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: batch.map(f => f.t).join('|') });
        for (const pg of Object.values(r?.query?.pages || {})) {
          const txt = String(pg.revisions?.[0]?.slots?.main?.['*'] ?? pg.revisions?.[0]?.['*'] ?? '');
          const m = txt.match(/Scan de la carte \[\[([^\]|]+)(?:\|([^\]]+))?\]\]/); if (!m) continue;
          const k = ckey(m[2] || m[1].replace(/\s*\(.*\)$/, '')); const f = batch.find(x => x.t === pg.title); if (!f) continue;
          if (!byName.has(k)) byName.set(k, []); byName.get(k).push(f);
        }
        await sleep(300);
      }
      let n = 0;
      for (const c of miss) {
        const list = byName.get(ckey(c.name)) || []; if (!list.length) continue;
        const f = list.find(x => /\d-\d/.test(x.t)) || list[0]; // cartes LÉGENDE : le scan des deux moitiés
        ppImg.set(c.id, f.path); n++;
      }
      nf += n; if (n) ns++;
    }
    console.log(`Poképédia : ${nf} scans français trouvés dans ${ns} extensions.`);
  } catch (e) { console.error('Poképédia indisponible :', e.message); }
}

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
    return [id, pick(cm, ''), pick(cm, '-holo'), num(tv?.marketPrice) ?? num(tv?.midPrice), row, c?.image || brief?.image || '', Object.values(tp || {}).find(v => v?.productId)?.productId || null, cm?.idProduct || null];
  });
  // Trous de TCGdex. Image : scan français (Poképédia), sinon anglaise (TCGdex), sinon TCGplayer.
  // Prix : Cardmarket (guide des prix public), sinon TCGplayer en dernier recours.
  try {
    for (const r of res) { if (r[7]) { noteExp(set.id, r[7]); (cmUsed.get(set.id) || cmUsed.set(set.id, new Set()).get(set.id)).add(r[7]); } }
    const en = res.some(r => !r[5] && !ppImg.has(r[0])) ? await enImgs(set.id) : null;
    for (const r of res) {
      const row = r[4], lid = (set.cards || []).find(x => x.id === r[0])?.localId ?? r[0].slice(set.id.length + 1);
      const noCm = !(row[3] || []).some(v => v > 0);
      if (!r[5] && ppImg.has(r[0])) { (fbOut[r[0]] ||= {}).f = ppImg.get(r[0]); r[5] = 'ppd:' + ppImg.get(r[0]); }
      const noImg = !r[5] && !en?.get(String(lid));
      if (noCm) {
        const ref = tcGroups.length && !NO_NUM.has(set.id) ? await fbFor(set.id, lid) : null;
        const m = await cmFor(set.id, r[0], ref?.t?.h?.[0] || ref?.t?.n?.[0] || ref?.t?.r?.[0] || null);
        if (m) { const e = fbOut[r[0]] ||= {}; e.c = m.v; e.m = m.id; row[3] = cmRow(m.v); r[1] = num(m.v[3]) ?? num(m.v[4]) ?? num(m.v[5]) ?? num(m.v[2]); }
      }
      const noPrice = !(row[3] || []).some(v => v > 0) && !(row[4] || []).some(v => v > 0);
      if ((!noImg && !noPrice) || !tcGroups.length) continue;
      // Produit TCGplayer donné par TCGdex : sûr ; sinon recherche par numéro (sauf collections classiques, numérotées comme les cartes d'origine)
      const exact = r[6], hit = (noPrice || !exact) && !NO_NUM.has(set.id) ? await fbFor(set.id, lid) : null;
      if (noImg && (exact || hit)) { const e = fbOut[r[0]] ||= {}; e.p = exact || hit.pid; e.i = 1; r[5] = 'tcgp:' + e.p; }
      if (noPrice && hit?.t) { const e = fbOut[r[0]] ||= {}; e.p ||= hit.pid; e.t = hit.t; row[4] = tpArr(hit.t); r[3] ??= row[4][0] || row[4][1] || row[4][2] || null; }
    }
  } catch (e) { console.error('Secours (' + set.id + ') :', e.message); }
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

// 2b) Les autres extensions : images manquantes (Poképédia, sinon anglais, sinon TCGplayer), et chaque semaine les prix
//     absents de TCGdex dans les promos et collections spéciales (Coffres étincelants, galeries…) : Cardmarket, sinon TCGplayer
try {
  const trackedIds = new Set(tracked.map(d => d.id));
  for (const d of details) {
    if (!d || trackedIds.has(d.id) || d.serie?.id === 'tcgp') continue;
    const miss = (d.cards || []).filter(c => !c.image); if (!miss.length) continue;
    for (const c of miss) if (ppImg.has(c.id)) (fbOut[c.id] ||= {}).f = ppImg.get(c.id);
    const left = miss.filter(c => !ppImg.has(c.id));
    if (!left.length || !tcGroups.length || !groupsFor(d.id).length) continue;
    const en = await enImgs(d.id);
    for (const c of left) { if (en.get(String(c.localId))) continue; const hit = await fbFor(d.id, c.localId); if (hit) { const e = fbOut[c.id] ||= {}; e.p = hit.pid; e.i = 1; } }
  }
  // Extension Cardmarket de chaque extension (lien direct vers la carte dans l'appli) : quelques cartes suffisent
  if (weekly && cmProd.size) {
    const todo = details.filter(d => d && d.serie?.id !== 'tcgp' && !cmExp.has(d.id) && (d.cards || []).length);
    await pool(todo, 4, async d => {
      const cs = d.cards, pickIds = [...new Set([cs[0], cs[Math.floor(cs.length / 2)], cs[cs.length - 1]].map(c => c.id))];
      for (const cid of pickIds) { const c = await get(lang, '/cards/' + encodeURIComponent(cid)); const ip = c?.pricing?.cardmarket?.idProduct; if (ip) noteExp(d.id, ip); }
    });
    console.log(`Cardmarket : extension connue pour ${cmExp.size} extensions.`);
  }
  const CM_MAIN = { sma: 'sm115', 'swsh4.5sv': 'swsh4.5', 'swsh12.5gg': 'swsh12.5', swsh9tg: 'swsh9', swsh10tg: 'swsh10', swsh11tg: 'swsh11', swsh12tg: 'swsh12', cel25cc: 'cel25' };
  const EXTRA = ['sma', 'swsh4.5sv', 'swsh12.5gg', 'swsh9tg', 'swsh10tg', 'swsh11tg', 'swsh12tg', 'cel25cc', 'xyp', 'smp', 'swshp', 'svp', 'g1', 'sm7.5', 'sm3.5', 'det1', 'xya', 'dpp', 'np', 'basep', 'hgssp', 'bwp'];
  if (weekly) {
    let nc = 0, nt = 0;
    for (const id of EXTRA) {
      const d = details.find(x => x?.id === id); if (!d || trackedIds.has(id)) continue;
      const all = await pool((d.cards || []).map(c => c.id), 8, cid => get(lang, '/cards/' + encodeURIComponent(cid)));
      for (const c of all) { const ip = c?.pricing?.cardmarket?.idProduct; if (ip) { noteExp(id, ip); (cmUsed.get(id) || cmUsed.set(id, new Set()).get(id)).add(ip); } }
      // Coffres étincelants, galeries, collections classiques : rangés chez Cardmarket avec leur extension principale
      const main = CM_MAIN[id];
      if (main && all.some(c => c && !c.pricing?.cardmarket && !c.pricing?.tcgplayer)) {
        const md = details.find(x => x?.id === main);
        const mall = await pool((md?.cards || []).map(c => c.id), 8, cid => get(lang, '/cards/' + encodeURIComponent(cid)));
        for (const c of mall) { const ip = c?.pricing?.cardmarket?.idProduct; if (ip) { noteExp(id, ip); (cmUsed.get(id) || cmUsed.set(id, new Set()).get(id)).add(ip); } }
      }
      for (const c of all) {
        if (!c || c.pricing?.cardmarket || c.pricing?.tcgplayer) continue;
        const hit = tcGroups.length ? await fbFor(id, c.localId) : null;
        const m = await cmFor(id, c.id, hit?.t?.h?.[0] || hit?.t?.n?.[0] || hit?.t?.r?.[0] || null);
        if (m) { const e = fbOut[c.id] ||= {}; e.c = m.v; e.m = m.id; nc++; continue; }
        if (hit?.t) { const e = fbOut[c.id] ||= {}; e.p ||= hit.pid; e.t = hit.t; nt++; }
      }
    }
    console.log(`Secours : vérification hebdomadaire des prix absents de TCGdex, ${nc} retrouvés sur Cardmarket, ${nt} seulement chez TCGplayer.`);
  } else {
    // Entre deux vérifications : mêmes cartes, prix du jour (Cardmarket par son identifiant, TCGplayer par numéro)
    for (const [cid, e] of Object.entries(fbPrev.cards || {})) {
      const sid = EXTRA.find(x => cid.startsWith(x + '-')); if (!sid) continue;
      if (e.m && cmGuide.get(e.m) && !fbOut[cid]?.c) { const o = fbOut[cid] ||= {}; o.c = cmVals(cmGuide.get(e.m)); o.m = e.m; continue; }
      if (e.t && !fbOut[cid]?.t && tcGroups.length) { const hit = await fbFor(sid, cid.slice(sid.length + 1)); if (hit?.t) { const o = fbOut[cid] ||= {}; o.p ||= hit.pid; o.t = hit.t; } }
    }
  }
} catch (e) { console.error('Secours des autres extensions non calculé :', e.message); }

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
      // Trous de TCGdex (promos XY surtout) : scan français, prix Cardmarket, sinon TCGplayer
      if (ppImg.has(b.id) && !(c?.image || b.image)) { img = 'ppd:' + ppImg.get(b.id); (fbOut[b.id] ||= {}).f = ppImg.get(b.id); }
      if (!row[3].some(v => v > 0)) {
        const o = fbOut[b.id];
        const m = o?.m && cmGuide.get(o.m) ? { id: o.m, v: cmVals(cmGuide.get(o.m)) } : await cmFor(d.id, b.id);
        if (m) { const e = fbOut[b.id] ||= {}; e.c = m.v; e.m = m.id; row[3] = cmRow(m.v).slice(0, 5); }
      }
      if (!img || (!row[3].some(v => v > 0) && !row[4].some(v => v > 0))) {
        const hit = await fbFor(d.id, b.localId);
        if (hit) {
          const e = fbOut[b.id] ||= {};
          if (!img) { img = 'tcgp:' + hit.pid; e.p = hit.pid; e.i = 1; }
          if (!row[3].some(v => v > 0) && !row[4].some(v => v > 0) && hit.t) { e.p ||= hit.pid; e.t = hit.t; row[4] = tpArr(hit.t); }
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

  // Fichier de secours lu par l'appli : f = scan français Poképédia, c/m = prix Cardmarket (guide public) et produit,
  // p/i = image TCGplayer, t = prix TCGplayer (dernier recours)
  try {
    const exp = Object.fromEntries([...cmExp.entries()].map(([k, m]) => [k, [...m.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0])]));
    await fs.writeFile('history/fallback.json', JSON.stringify({ format: 'pokeloupe-fallback', v: 5, updated: today, checked: weekly ? today : fbPrev.checked,
      src: 'Poképédia (scans français), Cardmarket (guide des prix), TCGplayer (tcgcsv.com)', exp, cards: fbOut }));
    const v = Object.values(fbOut);
    console.log(`Secours : ${v.length} cartes (${v.filter(e => e.f).length} scans français, ${v.filter(e => e.i).length} images TCGplayer, ${v.filter(e => e.c).length} prix Cardmarket, ${v.filter(e => e.t && !e.c).length} prix TCGplayer seuls).`);
  } catch (e) { console.error('Fichier de secours non écrit :', e.message); }
} catch (e) { console.error('Données de l\'onglet Actu non calculées :', e.message); }

console.log(`OK : ${priced}/${cards} cartes avec un prix, ${calls} appels, ${fails} échecs.`);
if (cards > 0 && priced === 0) { console.error('Aucun prix récupéré : TCGdex en panne ?'); process.exit(1); }
