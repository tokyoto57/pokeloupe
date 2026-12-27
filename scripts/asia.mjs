// Robot PokéLoupe, cartes japonaises (une fois par semaine). Lancé par .github/workflows/asia.yml.
// La base japonaise de TCGdex liste la plupart des extensions, mais beaucoup de cartes n'y ont pas d'image
// (ères Soleil et Lune, Épée et Bouclier, Méga-Évolution) et quelques extensions y sont vides ou absentes
// (Eevee Heroes, Shiny Star V, sorties récentes…). On complète avec les données publiques de TCGplayer Japon
// (tcgcsv.com, catégorie 85) : numéro de produit (image), prix TCGplayer, nom anglais, rareté.
// Sorties lues par l'appli :
//   history/asia/index.json        noms anglais des extensions, extensions ajoutées, extensions vides, index par Pokémon
//   history/asia/<extension>.json  cartes : { "<numéro sur 3 chiffres>": [produit TCGplayer, prix $, nom anglais, rareté, [Pokédex]] }
import fs from 'node:fs/promises';
import path from 'node:path';

const UA = { headers: { 'User-Agent': 'PokeLoupe-asia-robot (personal collection app; github.com/tokyoto57/pokeloupe)' } };
const T = 'https://api.tcgdex.net/v2', G = 'https://tcgcsv.com/tcgplayer/85';
const today = new Date().toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let calls = 0, fails = 0;
async function jget(u) {
  for (let i = 0; i < 4; i++) {
    try { calls++; const r = await fetch(u, UA); if (r.status === 404) return null; if (r.ok) return await r.json(); } catch {}
    await sleep(1500 * (i + 1));
  }
  fails++;
  return null;
}
async function pool(items, n, fn) {
  const q = items.slice();
  await Promise.all(Array.from({ length: n }, async () => { while (q.length) { await fn(q.shift()); await sleep(80); } }));
}

// 1) Extensions japonaises de TCGdex, avec leurs cartes (pour savoir lesquelles manquent d'image)
const jaList = (await jget(`${T}/ja/sets`)) || [];
if (!jaList.length) { console.error('Liste des extensions japonaises vide, abandon.'); process.exit(1); }
const jaDet = new Map();
await pool(jaList, 6, async s => jaDet.set(s.id, await jget(`${T}/ja/sets/${encodeURIComponent(s.id)}`)));
const jaByLow = new Map(jaList.map(s => [s.id.toLowerCase(), s.id]));
console.log(`TCGdex : ${jaList.length} extensions japonaises.`);

// 2) Groupes (extensions) de TCGplayer Japon
const groups = (await jget(G + '/groups'))?.results || [];
if (!groups.length) { console.error('TCGplayer Japon injoignable, abandon.'); process.exit(1); }
// Code de l'extension : celui imprimé en tête du nom (« M2a: … ») s'il correspond à l'abréviation, sinon l'abréviation
const codeOf = g => {
  const pre = (String(g.name || '').match(/^([A-Za-z0-9][\w.+-]*):\s/) || [])[1], ab = String(g.abbreviation || '').trim();
  if (pre && ab && pre.toLowerCase() === ab.toLowerCase()) return pre;
  return ab || null;
};
const enNameOf = g => String(g.name || '').replace(/^[^:]{1,10}:\s+/, '').trim();
// Identifiant sûr (sert dans les adresses et les noms de fichiers ; « - » sépare l'extension du numéro de la carte)
const safeId = c => String(c).replace(/:\s*/g, '-').replace(/[^\w.+-]+/g, '').replace(/^-+|-+$/g, '');
const dayDiff = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;
const plan = [], used = new Set(), names = {};
// Plusieurs produits TCGplayer peuvent porter le code d'une extension TCGdex (ex. « SC » : Shiny Collection 2013, « sC » : decks
// Dracaufeu VMAX 2020). Chaque extension TCGdex prend le produit au code identique (casse comprise) de date la plus proche,
// sinon un code à la casse près mais sorti à moins de 45 jours ; les autres produits deviennent des extensions ajoutées.
const coded = groups.map(g => ({ g, code: codeOf(g), gd: String(g.publishedOn || '').slice(0, 10) })).filter(x => x.code);
const claim = new Map();
for (const s of jaList) {
  const sd = jaDet.get(s.id)?.releaseDate || '';
  const score = x => {
    const dd = sd && x.gd ? dayDiff(sd, x.gd) : 9999;
    if (x.code === s.id) return dd;
    if (x.code.toLowerCase() === s.id.toLowerCase() && dd <= 45) return 10000 + dd;
    return null;
  };
  const best = coded.map(x => [x, score(x)]).filter(([, v]) => v != null).sort((a, b) => a[1] - b[1])[0];
  if (best && !claim.has(best[0].g.groupId)) claim.set(best[0].g.groupId, s.id);
}
for (const { g, code } of coded.sort((a, b) => a.g.groupId - b.g.groupId)) {
  const tid = claim.get(g.groupId);
  if (tid) {
    used.add(tid);
    names[tid] = enNameOf(g);
    const cs = jaDet.get(tid)?.cards || [];
    if (!cs.length) plan.push({ g, id: tid, kind: 'virtual' });
    else if (cs.some(c => !c.image)) plan.push({ g, id: tid, kind: 'fill' });
    continue;
  }
  // Absente de TCGdex : extension ajoutée (identifiant = code, rendu unique au besoin)
  let id = safeId(code.charAt(0).toUpperCase() + code.slice(1));
  if (!id) continue;
  if (used.has(id) || jaByLow.has(id.toLowerCase())) id = `${id}_${g.groupId}`;
  used.add(id);
  names[id] = enNameOf(g);
  plan.push({ g, id, kind: 'virtual', fresh: true });
}
console.log(`TCGplayer Japon : ${groups.length} groupes, ${plan.length} à lire (${plan.filter(p => p.kind === 'fill').length} images à compléter, ${plan.filter(p => p.kind === 'virtual').length} extensions à ajouter).`);

// 3) Pokédex : nom anglais → numéro (pour l'affichage en français et la recherche par Pokémon)
const dn = JSON.parse(await fs.readFile('data/dex-names.json', 'utf8'));
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9♀♂]+/g, ' ').trim();
const enIdx = dn.en.map((s, n) => s && { n, k: norm(s) }).filter(x => x && x.k.length >= 3).sort((a, b) => b.k.length - a.k.length);
const NOT_PKM = /^(trainer|supporter|item|stadium|tool|pokemon tool|energy|special energy|basic energy)/i;
function dexOfEn(name, type) {
  if (type && NOT_PKM.test(type)) return [];
  let s = ' ' + norm(name) + ' '; const found = [];
  for (const { n, k } of enIdx) {
    const i = s.indexOf(' ' + k + ' ');
    if (i >= 0) { found.push([i, n]); s = s.slice(0, i) + ' ' + '#'.repeat(k.length) + ' ' + s.slice(i + k.length + 2); if (found.length >= 3) break; }
  }
  return found.sort((a, b) => a[0] - b[0]).map(x => x[1]);
}

// 4) Cartes de chaque groupe retenu : produit de base (sans motif Poké Ball / Master Ball / reverse), prix, rareté
const ext = (p, k) => (p.extendedData || []).find(e => e.name === k)?.value;
const PATTERN = /\((?:[^)]*\b(?:pattern|mirror|reverse|holo|stamp(?:ed)?|cosmos|non-holo|alternate|alt\.?|textured)\b)[^)]*\)/i;
const out = new Map(), vdex = {}, virtual = [];
await pool(plan, 4, async pl => {
  const [prods, prices] = await Promise.all([jget(`${G}/${pl.g.groupId}/products`), jget(`${G}/${pl.g.groupId}/prices`)]);
  const pr = new Map();
  for (const x of prices?.results || []) { const v = x.marketPrice ?? x.midPrice; if (v != null && !(pr.get(x.productId) > v)) pr.set(x.productId, Math.round(v * 100) / 100); }
  const best = new Map();
  for (const p of prods?.results || []) {
    const raw = ext(p, 'Number'); if (!raw) continue;
    const m = String(raw).match(/^\s*[A-Za-z]{0,3}?(\d{1,4})/); if (!m) continue;
    const lid = m[1].padStart(3, '0');
    const cand = { p, pat: PATTERN.test(p.name || '') };
    const cur = best.get(lid);
    if (!cur || (cur.pat && !cand.pat) || (cur.pat === cand.pat && p.productId < cur.p.productId)) best.set(lid, cand);
  }
  const cards = {}, den = new Map();
  for (const { p } of best.values()) { const d = (String(ext(p, 'Number')).match(/\/\s*(\d{2,4})\s*$/) || [])[1]; if (d) den.set(+d, (den.get(+d) || 0) + 1); }
  const off = [...den.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  for (const [lid, { p }] of [...best.entries()].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true }))) {
    const en = String(p.name || '').replace(/\s*-\s*[\w.-]+\/[\w.-]+.*$/, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
    const rar = /^none$/i.test(ext(p, 'Rarity') || '') ? '' : (ext(p, 'Rarity') || ''), dex = dexOfEn(en, ext(p, 'Card Type') || ext(p, 'CardType'));
    cards[lid] = [p.productId, pr.get(p.productId) ?? null, en, rar, ...(dex.length ? [dex] : [])];
  }
  if (!Object.keys(cards).length) return;
  out.set(pl.id, { id: pl.id, g: pl.g.groupId, en: names[pl.id] || '', o: off, updated: today, cards });
  if (pl.kind === 'virtual') {
    virtual.push({ id: pl.id, en: names[pl.id] || '', d: String(pl.g.publishedOn || '').slice(0, 10), n: Object.keys(cards).length, o: off, ...(pl.fresh ? { fresh: 1 } : {}) });
    for (const c of Object.values(cards)) for (const n of c[4] || []) (vdex[n] ||= new Set()).add(pl.id);
  }
});

// 5) Écriture
await fs.mkdir('history/asia', { recursive: true });
for (const f of await fs.readdir('history/asia')) if (f !== 'index.json') await fs.unlink(path.join('history/asia', f));
for (const f of out.values()) await fs.writeFile(path.join('history/asia', f.id + '.json'), JSON.stringify(f));
// Extensions TCGdex sans aucune carte, ni chez TCGdex ni chez TCGplayer : masquées dans l'appli
const empty = jaList.filter(s => !(jaDet.get(s.id)?.cards || []).length && !out.has(s.id)).map(s => s.id);
virtual.sort((a, b) => (a.d < b.d ? 1 : -1));
await fs.writeFile('history/asia/index.json', JSON.stringify({
  format: 'pokeloupe-asia', v: 1, updated: today, src: 'TCGdex (base japonaise), TCGplayer Japon (tcgcsv.com)',
  names, files: [...out.keys()].sort(), virtual, empty,
  jd: Object.fromEntries(jaList.map(s => [s.id, jaDet.get(s.id)?.releaseDate || ''])),
  vdex: Object.fromEntries(Object.entries(vdex).map(([n, s]) => [n, [...s].sort()]))
}));
const nCards = [...out.values()].reduce((a, f) => a + Object.keys(f.cards).length, 0);
console.log(`OK : ${out.size} extensions complétées (${nCards} cartes), ${virtual.length} ajoutées, ${empty.length} vides masquées, ${calls} appels, ${fails} échecs.`);
