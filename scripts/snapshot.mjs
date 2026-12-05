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

// 2) Prix de chaque carte
let priced = 0, cards = 0;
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
    return [id, pick(cm, ''), pick(cm, '-holo'), num(tv?.marketPrice) ?? num(tv?.midPrice), row];
  });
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

// 3) Index lu par l'appli
let index = { start: today, updated: today, sets: [] };
try { index = JSON.parse(await fs.readFile('history/index.json', 'utf8')); } catch {}
const have = new Set(index.sets || []);
for (const s of tracked) { try { await fs.access(path.join('history', s.id)); have.add(s.id); } catch {} }
index.sets = [...have].filter(id => !/^(A|B)\d+[a-z]?$|^P-[A-Z]$/i.test(id)).sort();
index.updated = today;
index.start ||= today;
await fs.writeFile('history/index.json', JSON.stringify(index, null, 1));
console.log(`OK : ${priced}/${cards} cartes avec un prix, ${calls} appels, ${fails} échecs.`);
if (cards > 0 && priced === 0) { console.error('Aucun prix récupéré : TCGdex en panne ?'); process.exit(1); }
