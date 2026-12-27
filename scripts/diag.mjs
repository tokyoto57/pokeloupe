// Diagnostic ponctuel (à supprimer ensuite) : couverture des extensions japonaises (TCGdex ja) et correspondance TCGplayer Japon
const UA = { headers: { 'User-Agent': 'PokeLoupe-diagnostic (personal collection app; github.com/tokyoto57/pokeloupe)' } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const j = async u => { for (let i = 0; i < 3; i++) { try { const r = await fetch(u, UA); if (r.status === 404) return null; if (r.ok) return await r.json(); } catch {} await sleep(1000); } return { __fail: 1 }; };
const T = 'https://api.tcgdex.net/v2';
const pool = async (items, n, fn) => { const q = items.slice(), out = []; await Promise.all(Array.from({ length: n }, async () => { while (q.length) { const it = q.shift(); out.push(await fn(it)); } })); return out; };
// 1) Toutes les extensions japonaises : cartes, images, prix
const ja = await j(`${T}/ja/sets`);
const det = await pool(ja, 8, async s => { const d = await j(`${T}/ja/sets/${encodeURIComponent(s.id)}`); return { s, d }; });
const rows = [];
for (const { s, d } of det) {
  const cs = d?.cards || [];
  rows.push(`${s.id}|${d?.releaseDate || '?'}|${cs.length}/${s.cardCount?.total ?? '?'}|img ${cs.filter(c => c.image).length}|${(d?.serie?.id) || ''}|${s.name}`);
}
rows.sort((a, b) => (a.split('|')[1] < b.split('|')[1] ? 1 : -1));
console.log('JASETS ' + rows.length);
for (const r of rows) console.log('JASET ' + r);
// Prix présents ? (échantillon d'une carte par extension récente)
const recent = det.filter(x => (x.d?.releaseDate || '') >= '2023-01-01').slice(0, 60);
let withCm = 0, tot = 0;
await pool(recent, 8, async ({ d }) => { const c0 = d?.cards?.[Math.floor((d.cards.length || 1) / 2)]; if (!c0) return; const c = await j(`${T}/ja/cards/${encodeURIComponent(c0.id)}`); tot++; if (c?.pricing?.cardmarket) withCm++; });
console.log(`JAPRICE ${withCm}/${tot} cartes récentes avec prix Cardmarket`);
// Carte japonaise : champs utiles
const c1 = await j(`${T}/ja/cards/SV2a-006`);
console.log('JACARD ' + JSON.stringify({ name: c1?.name, dexId: c1?.dexId, category: c1?.category, rarity: c1?.rarity, localId: c1?.localId, set: c1?.set, variants: c1?.variants, stage: c1?.stage }).slice(0, 600));
// 2) Chinois traditionnel / simplifié et coréen : même produit Cardmarket que le japonais ?
for (const [l, id] of [['zh-tw', 'S12a-001'], ['zh-tw', 'SV9-001'], ['zh-cn', null], ['ko', 'SV4M-001'], ['ko', 'SV5K-001']]) {
  let cid = id;
  if (!cid) { const s = await j(`${T}/${l}/sets`); const d = s?.length ? await j(`${T}/${l}/sets/${encodeURIComponent(s[s.length - 1].id)}`) : null; cid = d?.cards?.[0]?.id; console.log(`ZHCN set ${s?.[s.length - 1]?.id} ${s?.[s.length - 1]?.name}`); }
  if (!cid) continue;
  const a = await j(`${T}/${l}/cards/${encodeURIComponent(cid)}`), b = await j(`${T}/ja/cards/${encodeURIComponent(cid)}`);
  console.log(`CMP ${l} ${cid}: ${a?.name} img=${!!a?.image} cm=${a?.pricing?.cardmarket?.idProduct ?? '-'} avg=${a?.pricing?.cardmarket?.avg ?? '-'} | ja: ${b?.name} img=${!!b?.image} cm=${b?.pricing?.cardmarket?.idProduct ?? '-'} avg=${b?.pricing?.cardmarket?.avg ?? '-'} | dex ${JSON.stringify(a?.dexId)}`);
}
for (const id of ['SV4M', 'SV5K', 'SV2a']) {
  const a = await j(`${T}/ko/sets/${id}`), b = await j(`${T}/ja/sets/${id}`);
  console.log(`KOJA ${id}: ko ${a?.cards?.length}/${a?.cardCount?.total} [${(a?.cards || []).slice(0, 3).map(c => c.localId + ' ' + c.name).join(', ')}] | ja ${b?.cards?.length}/${b?.cardCount?.total} [${(b?.cards || []).slice(0, 3).map(c => c.localId + ' ' + c.name).join(', ')}]`);
}
// 3) TCGplayer Japon : groupes et produits
const G = 'https://tcgcsv.com/tcgplayer/85';
const groups = (await j(G + '/groups'))?.results || [];
console.log('TPGROUPS ' + groups.length);
for (const g of groups.sort((a, b) => (a.publishedOn < b.publishedOn ? 1 : -1))) console.log(`TPG ${g.groupId}|${(g.publishedOn || '').slice(0, 10)}|${g.abbreviation || ''}|${g.name}`);
for (const g of groups.filter(g => /^SV2a|^M2a|^SV-P|^M7/i.test(g.name)).slice(0, 4)) {
  const p = (await j(`${G}/${g.groupId}/products`))?.results || [], pr = (await j(`${G}/${g.groupId}/prices`))?.results || [];
  const ex = p.slice(0, 400).filter(x => x.extendedData?.some(e => e.name === 'Number')).slice(-4);
  console.log(`TPP ${g.name}: ${p.length} produits, ${pr.length} prix ; ex. ${ex.map(x => `${x.productId} « ${x.name} » n=${x.extendedData.find(e => e.name === 'Number')?.value} r=${x.extendedData.find(e => e.name === 'Rarity')?.value}`).join(' ; ')}`);
  console.log(`TPPR ${JSON.stringify(pr.slice(0, 2))}`);
}
