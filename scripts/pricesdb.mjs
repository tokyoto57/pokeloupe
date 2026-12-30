// Robot PokéLoupe : base de prix quotidienne de TOUTES les cartes, lue d'un coup par le scan en direct (aucune recherche carte par carte).
// Sources : guide des prix public de Cardmarket, TCGplayer via tcgcsv.com. Publiée sur la branche « prix » (toujours un seul commit).
//   map.json    « f:<id> » / « j:<id> » → [produit Cardmarket, produit TCGplayer, versions (1 normale, 2 reverse, 4 holo)]
//   prices.json { d: date, p: { clé: [prix €, prix reverse €] } }  (mêmes règles que priceOf() dans app.js)
import fs from 'node:fs/promises';
const OUT = process.argv[2], UA = { headers: { 'User-Agent': 'PokeLoupe-price-robot (personal collection app; github.com/tokyoto57/pokeloupe)' } };
const T = 'https://api.tcgdex.net/v2', sleep = ms => new Promise(r => setTimeout(r, ms));
async function jget(u) { for (let i = 0; i < 4; i++) { try { const r = await fetch(u, UA); if (r.status === 404) return null; if (r.ok) return await r.json(); } catch {} await sleep(1500 * (i + 1)); } return null; }
async function pool(items, n, fn) { const q = items.slice(); await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); })); }
const num = v => { v = Number(v); return v > 0 ? v : null; }, r2 = v => Math.round(v * 100) / 100;
const cnm = {}; let map = {}; try { map = JSON.parse(await fs.readFile(OUT + '/map.json', 'utf8')); } catch {}
const pocket = new Set(((await jget(`${T}/fr/series/tcgp`))?.sets || []).map(s => s.id)), setOf = id => id.slice(0, id.lastIndexOf('-'));
const day = Math.floor(Date.now() / 864e5), todo = [];
for (const [b, langs] of [['f', ['fr', 'en']], ['j', ['ja']]]) {
  const ids = new Map();
  for (const l of langs) for (const c of (await jget(`${T}/${l}/cards`)) || []) if (!pocket.has(setOf(c.id)) && !ids.has(c.id)) ids.set(c.id, l);
  // Nouvelles cartes tout de suite ; cartes sans produit relié : nouvel essai une fois par semaine
  let i = 0; for (const [id, l] of ids) { const m = map[b + ':' + id]; if (!m || (!m[0] && !m[1] && i++ % 7 === day % 7)) todo.push([b + ':' + id, id, l]); }
}
console.log(`${Object.keys(map).length} cartes connues, ${todo.length} à lire.`);
let n = 0;
await pool(todo, 10, async ([k, id, l]) => {
  const c = await jget(`${T}/${l}/cards/${encodeURIComponent(id)}`); if (++n % 5000 === 0) console.log(n); if (!c) return;
  const tp = Object.values(c.pricing?.tcgplayer || {}).find(x => x?.productId)?.productId || 0, v = c.variants || {};
  map[k] = [c.pricing?.cardmarket?.idProduct || 0, tp, (v.normal ? 1 : 0) + (v.reverse ? 2 : 0) + (v.holo ? 4 : 0)];
});
const fb = JSON.parse(await fs.readFile('history/fallback.json', 'utf8')).cards;
for (const [id, f] of Object.entries(fb)) { const m = map['f:' + id] ||= [0, 0, 1]; m[0] ||= f.m || 0; m[1] ||= f.p || 0; }
const low = new Map(Object.keys(map).map(k => [k.toLowerCase(), k])), idx = JSON.parse(await fs.readFile('history/asia/index.json', 'utf8'));
for (const f of idx.files) for (const [lid, t] of Object.entries(JSON.parse(await fs.readFile(`history/asia/${f}.json`, 'utf8')).cards)) { const k = low.get(`j:${f}-${lid}`.toLowerCase()) || `j:${f}-${lid}`; (map[k] ||= [0, 0, 1])[1] ||= t[0]; }
const cm = new Map(((await jget('https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json'))?.priceGuides || []).map(g => [g.idProduct, g]));
const tp = new Map();
for (const cat of [3, 85]) { const gs = (await jget(`https://tcgcsv.com/tcgplayer/${cat}/groups`))?.results || []; await pool(gs, 4, async g => { for (const x of (await jget(`https://tcgcsv.com/tcgplayer/${cat}/${g.groupId}/prices`))?.results || []) { const v = num(x.marketPrice) ?? num(x.midPrice); if (v) { if (!tp.has(x.productId)) tp.set(x.productId, {}); tp.get(x.productId)[x.subTypeName] = v; } } await sleep(100); }); }
if (cm.size < 20000 || tp.size < 10000) { console.error('Sources incomplètes', cm.size, tp.size); process.exit(1); }
for (const [id, ic] of Object.entries(JSON.parse(await fs.readFile('history/cn/market.json', 'utf8').catch(() => '{}')))) cnm['c:' + id] = [ic, 0]; // cartes chinoises : produit chinois
const fx = Number((await jget('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR'))?.rates?.EUR) || 0.86, p = {};
for (const [k, [ic, it]] of Object.entries({ ...map, ...cnm })) {
  const g = cm.get(ic), t = tp.get(it) || {}, val = s => g ? ['avg7', 'avg30', 'avg1', 'trend', 'avg'].map(x => num(g[x + s])).find(Boolean) ?? null : null;
  const mix = (c, u) => { const e = u ? r2(u * fx) : null; return e != null && (c == null || (e >= 2 && e > c * 5) || (c >= 2 && c > e * 5)) ? e : c; };
  const a = mix(val(''), t.Normal ?? t.Holofoil ?? t.Unlimited ?? t['Unlimited Holofoil']), rv = mix(val('-holo'), t['Reverse Holofoil']);
  if (a != null || rv != null) p[k] = rv != null ? [a, rv] : [a];
}
await fs.writeFile(OUT + '/map.json', JSON.stringify(map)); await fs.writeFile(OUT + '/prices.json', JSON.stringify({ d: new Date().toISOString().slice(0, 10), fx, p }));
console.log(`OK : ${Object.keys(map).length} cartes, ${Object.keys(p).length} avec prix ; Cardmarket ${cm.size}, TCGplayer ${tp.size}, taux ${fx}. Ex. ${['f:sv03-207', 'f:sv03.5-006', 'j:SV2a-201', 'f:base1-4', 'f:mep-079'].map(k => k + ' ' + JSON.stringify(map[k]) + ' ' + JSON.stringify(p[k])).join(' ; ')}`);
