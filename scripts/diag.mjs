// Diagnostic ponctuel (à supprimer ensuite) : images TCGplayer et données publiques tcgcsv.com (prix TCGplayer)
const UA = { headers: { 'User-Agent': 'PokeLoupe-diagnostic (personal collection app)' } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 1) Images TCGplayer à partir de l'identifiant produit fourni par TCGdex
for (const pid of [713289, 714372, 676077]) for (const sz of ['200w', '400w', 'in_1000x1000']) {
  const u = `https://tcgplayer-cdn.tcgplayer.com/product/${pid}_${sz}.jpg`;
  try { const r = await fetch(u, UA); const b = await r.arrayBuffer(); console.log(`IMG ${u} → ${r.status} ${r.headers.get('content-type')} ${b.byteLength} o, cors ${r.headers.get('access-control-allow-origin')}`); } catch (e) { console.log(`IMG ${u} → erreur ${e.message}`); }
}
// 2) tcgcsv : groupes Pokémon (catégorie 3)
const j = async u => { try { const r = await fetch(u, UA); console.log(`GET ${u} → ${r.status} cors=${r.headers.get('access-control-allow-origin')}`); return r.ok ? await r.json() : null; } catch (e) { console.log(`GET ${u} → ${e.message}`); return null; } };
const groups = (await j('https://tcgcsv.com/tcgplayer/3/groups'))?.results || [];
console.log(`${groups.length} groupes Pokémon`);
const pick = groups.filter(g => /promo|shiny vault|gallery|galarian|classic|30th|celebration|mega evolution|^me[: ]|generations|radiant|energ|mcdonald|trainer kit/i.test(g.name));
console.log(pick.map(g => `${g.groupId}=${g.name} [${g.abbreviation}]`).join(' ; '));
console.log('Derniers groupes : ' + groups.slice().sort((a, b) => (b.publishedOn || '').localeCompare(a.publishedOn || '')).slice(0, 25).map(g => `${g.groupId}=${g.name} [${g.abbreviation}] ${String(g.publishedOn).slice(0, 10)}`).join(' ; '));
const num = p => (p.extendedData || []).find(x => x.name === 'Number')?.value;
for (const rx of [/^XY Promos$/i, /Mega Evolution Promo|^ME[: ].*Promo/i, /Shiny Vault/i, /Generations/i]) {
  for (const g of groups.filter(g => rx.test(g.name)).slice(0, 2)) {
    await sleep(300);
    const prods = (await j(`https://tcgcsv.com/tcgplayer/3/${g.groupId}/products`))?.results || [];
    const prices = (await j(`https://tcgcsv.com/tcgplayer/3/${g.groupId}/prices`))?.results || [];
    const pr = new Map(); for (const p of prices) (pr.get(p.productId) || pr.set(p.productId, []).get(p.productId)).push(`${p.subTypeName}:${p.marketPrice ?? p.midPrice}`);
    const sample = prods.filter(p => /^M |Mega|Kyogre|Charizard|Diancie|Mewtwo/i.test(p.name)).slice(0, 12);
    console.log(`== ${g.name} (${prods.length} produits) : ` + sample.map(p => `${p.productId} "${p.name}" n°${num(p)} img=${p.imageUrl ? 'oui' : 'non'} prix=${(pr.get(p.productId) || []).join('/')}`).join(' | '));
  }
}
