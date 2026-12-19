// Diagnostic ponctuel (à supprimer ensuite) : images et prix absents de TCGdex en français, et ce que l'anglais peut combler
const API = 'https://api.tcgdex.net/v2';
const HDR = { headers: { 'User-Agent': 'PokeLoupe-diagnostic (personal collection app)' } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(l, p) {
  for (let i = 0; i < 3; i++) {
    try { const r = await fetch(`${API}/${l}${p}`, HDR); if (r.status === 404) return null; if (r.ok) return await r.json(); } catch {}
    await sleep(1000 * (i + 1));
  }
  return null;
}
async function pool(items, n, fn) {
  const q = items.map((x, i) => [x, i]), out = new Array(items.length);
  await Promise.all(Array.from({ length: n }, async () => { while (q.length) { const [x, i] = q.shift(); out[i] = await fn(x); await sleep(30); } }));
  return out;
}
const isPocket = id => /^(A|B)\d+[a-z]?$|^P-[A-Z]$/i.test(id);
const fr = ((await get('fr', '/sets')) || []).filter(s => !isPocket(s.id));
const enList = ((await get('en', '/sets')) || []).filter(s => !isPocket(s.id));
const enIds = new Set(enList.map(s => s.id));
console.log(`${fr.length} extensions en français, ${enList.length} en anglais.`);
const frD = (await pool(fr, 6, s => get('fr', '/sets/' + encodeURIComponent(s.id)))).filter(Boolean);
const enD = new Map((await pool(frD.filter(d => enIds.has(d.id)), 6, d => get('en', '/sets/' + encodeURIComponent(d.id)))).filter(Boolean).map(d => [d.id, d]));
// Extensions anglaises absentes en français (pour repérer des identifiants différents)
console.log('EN sans équivalent FR (série me/sv) : ' + enList.filter(s => !frD.some(d => d.id === s.id) && /^(me|sv|mep|svp)/i.test(s.id)).map(s => `${s.id} ${s.name}`).join(' ; '));
// 1) Images
let tot = 0, noImg = 0, fixable = 0;
const rows = [];
for (const d of frD) {
  const cards = d.cards || [];
  const en = enD.get(d.id);
  const enBy = new Map((en?.cards || []).flatMap(c => [[c.id, c], ['#' + c.localId, c]]));
  const no = cards.filter(c => !c.image);
  const fix = no.filter(c => (enBy.get(c.id) || enBy.get('#' + c.localId))?.image);
  tot += cards.length; noImg += no.length; fixable += fix.length;
  if (no.length) rows.push(`${d.id} | ${d.name} | ${d.releaseDate || '?'} | ${no.length}/${cards.length} sans image | ${fix.length} en anglais${en ? '' : ' (pas d\'anglais)'}${no.length > fix.length ? ' | ex. ' + no.filter(c => !fix.includes(c)).slice(0, 3).map(c => c.id + ' ' + c.name).join(', ') : ''}`);
}
console.log(`IMAGES : ${noImg}/${tot} cartes sans image en français, ${fixable} récupérables en anglais.`);
rows.sort((a, b) => b.split(' | ')[2].localeCompare(a.split(' | ')[2]));
rows.forEach(r => console.log('  ' + r));
// 2) Prix : échantillon par extension (toutes les cartes récentes échantillonnées, quelques-unes des anciennes)
const priced = p => {
  const cm = p?.cardmarket, tp = p?.tcgplayer;
  return { cm: !!cm && ['avg7', 'avg30', 'avg1', 'trend', 'avg', 'low'].some(k => Number(cm[k]) > 0), tp: !!tp && Object.values(tp).some(v => v && (Number(v.marketPrice) > 0 || Number(v.midPrice) > 0)) };
};
const sample = (a, n) => a.length <= n ? a : Array.from({ length: n }, (_, i) => a[Math.floor(i * a.length / n)]);
const jobs = [];
for (const d of frD) { const recent = (d.releaseDate || '') >= '2023-01-01'; for (const c of sample(d.cards || [], recent ? 40 : 6)) jobs.push({ d, c }); }
console.log(`Prix : ${jobs.length} cartes échantillonnées…`);
const res = await pool(jobs, 8, async ({ d, c }) => {
  const f = await get('fr', '/cards/' + encodeURIComponent(c.id));
  const p = priced(f?.pricing);
  let e = { cm: false, tp: false };
  if (!p.cm || !p.tp) e = priced((await get('en', '/cards/' + encodeURIComponent(c.id)))?.pricing);
  return { d, c, p, e, rar: f?.rarity || '' };
});
const by = new Map();
for (const r of res) { const g = by.get(r.d.id) || { d: r.d, n: 0, cm: 0, none: 0, enFix: 0, enCmFix: 0, ex: [] }; g.n++; if (r.p.cm) g.cm++; if (!r.p.cm && !r.p.tp) { g.none++; if (r.e.cm || r.e.tp) g.enFix++; else if (g.ex.length < 2) g.ex.push(r.c.id + ' ' + r.c.name + ' (' + r.rar + ')'); } if (!r.p.cm && r.e.cm) g.enCmFix++; by.set(r.d.id, g); }
let n = 0, none = 0, enFix = 0, enCm = 0;
const prow = [];
for (const g of by.values()) { n += g.n; none += g.none; enFix += g.enFix; enCm += g.enCmFix; if (g.none || g.enCmFix) prow.push(`${g.d.id} | ${g.d.name} | ${g.d.releaseDate || '?'} | ${g.n} testées | Cardmarket fr ${g.cm} | aucun prix fr ${g.none} (dont ${g.enFix} avec prix en anglais) | Cardmarket récupérable en anglais ${g.enCmFix}${g.ex.length ? ' | ex. sans rien : ' + g.ex.join(', ') : ''}`); }
console.log(`PRIX : ${n} cartes testées, ${none} sans aucun prix en français, dont ${enFix} avec un prix en anglais ; ${enCm} sans Cardmarket fr mais avec Cardmarket en anglais.`);
prow.sort((a, b) => b.split(' | ')[2].localeCompare(a.split(' | ')[2]));
prow.forEach(r => console.log('  ' + r));
