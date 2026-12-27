// Diagnostic ponctuel (à supprimer ensuite) : promos introuvables, langues asiatiques (TCGdex, TCGplayer, Cardmarket)
const UA = { headers: { 'User-Agent': 'PokeLoupe-diagnostic (personal collection app; github.com/tokyoto57/pokeloupe)' } };
const j = async u => { try { const r = await fetch(u, UA); if (!r.ok) { console.log(`  ${u} → ${r.status}`); return null; } return await r.json(); } catch (e) { console.log(`  ${u} → ${e.message}`); return null; } };
const T = 'https://api.tcgdex.net/v2';
// 1) Reptincelle / Charmeleon
for (const [l, n] of [['fr', 'Reptincelle'], ['en', 'Charmeleon'], ['ja', 'リザード'], ['ko', '리자드']]) {
  const r = await j(`${T}/${l}/cards?name=${encodeURIComponent(n)}&pagination:itemsPerPage=200`);
  console.log(`SEARCH ${l} ${n} : ${(r || []).length} → ` + (r || []).map(c => `${c.id}${c.image ? '' : '(sans img)'}`).join(' '));
}
// 2) Langues TCGdex
for (const l of ['ja', 'ko', 'zh-tw', 'zh-cn', 'th', 'id', 'en']) {
  const s = await j(`${T}/${l}/sets`);
  if (!s) continue;
  console.log(`LANG ${l} : ${s.length} extensions ; premières : ${s.slice(0, 4).map(x => `${x.id}=${x.name}(${x.cardCount?.total})`).join(' | ')} ; dernières : ${s.slice(-8).map(x => `${x.id}=${x.name}(${x.cardCount?.total})`).join(' | ')}`);
  if (l === 'en') continue;
  const last = s[s.length - 1];
  const d = await j(`${T}/${l}/sets/${encodeURIComponent(last.id)}`);
  const cs = d?.cards || [];
  console.log(`  set ${last.id} : ${cs.length} cartes, ${cs.filter(c => c.image).length} avec image, ex. ${cs.slice(0, 3).map(c => `${c.id} ${c.name} ${c.image || ''}`).join(' | ')}`);
  if (cs[0]) { const c = await j(`${T}/${l}/cards/${encodeURIComponent(cs[0].id)}`); console.log(`  carte ${cs[0].id} : rareté ${c?.rarity} dexId ${JSON.stringify(c?.dexId)} pricing ${JSON.stringify(c?.pricing || null).slice(0, 200)} serie ${c?.set?.serie?.id || ''}`); }
}
// 3) TCGplayer (tcgcsv) : catégories et groupes japonais
const cats = (await j('https://tcgcsv.com/tcgplayer/categories'))?.results || [];
console.log('CATS ' + cats.filter(c => /pok/i.test(c.name)).map(c => `${c.categoryId}=${c.name}`).join(' ; '));
for (const c of cats.filter(c => /pok/i.test(c.name) && c.categoryId !== 3)) {
  const g = (await j(`https://tcgcsv.com/tcgplayer/${c.categoryId}/groups`))?.results || [];
  console.log(`GROUPS ${c.categoryId} (${g.length}) : ` + g.slice().sort((a, b) => String(b.publishedOn).localeCompare(String(a.publishedOn))).slice(0, 25).map(x => `${x.groupId}=${x.name} [${x.abbreviation}]`).join(' ; '));
  const g1 = g.find(x => /151/.test(x.name)) || g[0];
  if (g1) { const p = (await j(`https://tcgcsv.com/tcgplayer/${c.categoryId}/${g1.groupId}/products`))?.results || []; console.log(`  ${g1.name} : ${p.length} produits ; ex. ` + p.filter(x => /Charizard|Lizard/i.test(x.name)).slice(0, 5).map(x => `${x.productId} ${x.name} n°${(x.extendedData || []).find(e => e.name === 'Number')?.value} img=${x.imageUrl ? 'oui' : 'non'}`).join(' | ')); }
}
// 4) Cardmarket : produits japonais / coréens / chinois
const ns = (await j('https://downloads.s3.cardmarket.com/productCatalog/productList/products_nonsingles_6.json'))?.products || [];
for (const rx of [/japanese/i, /korean/i, /chinese/i]) {
  const m = ns.filter(x => rx.test(x.name));
  console.log(`CM ${rx} : ${m.length} produits scellés, ${new Set(m.map(x => x.idExpansion)).size} extensions ; ex. ` + m.slice(-6).map(x => `${x.name} (exp ${x.idExpansion})`).join(' | '));
}
const si = (await j('https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_6.json'))?.products || [];
const jpExp = ns.find(x => /151/.test(x.name) && /japanese/i.test(x.name))?.idExpansion;
console.log(`CM singles exp japonaise 151 (${jpExp}) : ` + si.filter(x => x.idExpansion === jpExp).slice(0, 8).map(x => `${x.idProduct} ${x.name}`).join(' | '));
