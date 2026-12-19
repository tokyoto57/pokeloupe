// Diagnostic ponctuel (à supprimer ensuite) : guide des prix Cardmarket public, scans français de Poképédia
const UA = 'PokeLoupe-diagnostic (personal collection app; contact via github.com/tokyoto57/pokeloupe)';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(u, opt = {}) { try { const r = await fetch(u, { headers: { 'User-Agent': UA, ...(opt.headers || {}) }, redirect: opt.redirect || 'follow' }); return r; } catch (e) { console.log('ERR ' + u + ' ' + e.message); return null; } }
// 1) Cardmarket : fichiers publics du guide des prix et du catalogue
for (const u of ['https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json', 'https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_6.json', 'https://downloads.s3.cardmarket.com/productCatalog/productList/products_nonsingles_6.json']) {
  const r = await get(u); if (!r) continue;
  const t = r.ok ? await r.text() : '';
  console.log(`CM ${u} → ${r.status} ${t.length} o : ${t.slice(0, 600).replace(/\s+/g, ' ')}`);
  if (r.ok && /singles/.test(u)) {
    const j = JSON.parse(t); const p = j.products || [];
    const find = id => p.find(x => x.idProduct === id);
    for (const id of [895620, 869876, 907940, 284224]) console.log('  produit ' + id + ' : ' + JSON.stringify(find(id)));
    const exp = find(895620)?.idExpansion;
    const same = p.filter(x => x.idExpansion === exp);
    console.log(`  extension ${exp} (promos MEP) : ${same.length} produits ; derniers : ` + same.slice(-12).map(x => `${x.idProduct} ${x.name}`).join(' | '));
    const xy = find(284224)?.idExpansion; console.log('  XY7 ext ' + xy);
    const xyp = p.filter(x => /M Diancie/i.test(x.name)).map(x => `${x.idProduct} ${x.name} exp${x.idExpansion}`); console.log('  M Diancie : ' + xyp.join(' | '));
    const mc = p.filter(x => /mcdonald/i.test(x.name || '')).slice(0, 5); console.log('  noms McDonald : ' + mc.map(x => x.name).join(' | '));
  }
  if (r.ok && /price_guide/.test(u)) { const j = JSON.parse(t); const g = j.priceGuides || []; console.log('  ' + g.length + ' prix ; ex. ' + JSON.stringify(g.find(x => x.idProduct === 895620))); }
}
// 2) Poképédia : API MediaWiki (scans de cartes françaises)
const API = 'https://www.pokepedia.fr/api.php';
const rb = await get('https://www.pokepedia.fr/robots.txt'); console.log('robots.txt → ' + rb?.status + ' : ' + (rb?.ok ? (await rb.text()).slice(0, 700).replace(/\n/g, ' ¶ ') : ''));
const q = async params => { const r = await get(API + '?' + new URLSearchParams({ format: 'json', ...params })); console.log(`API ${JSON.stringify(params).slice(0, 120)} → ${r?.status}`); return r?.ok ? r.json() : null; };
const cats = await q({ action: 'query', list: 'allcategories', acprefix: 'Scan de carte de', aclimit: '500' });
const names = (cats?.query?.allcategories || []).map(c => c['*']);
console.log(`${names.length} catégories de scans : ` + names.filter(n => /promo|mcdo|anniv|classique|énergie|energie|méga|mega|kit|galerie|coffre/i.test(n)).join(' ; '));
const mem = await q({ action: 'query', generator: 'categorymembers', gcmtitle: 'Catégorie:Scan de carte de Promo ME', gcmtype: 'file', gcmlimit: '500', prop: 'imageinfo', iiprop: 'url|size', iiurlwidth: '400' });
const pages = Object.values(mem?.query?.pages || {});
console.log(`Promo ME : ${pages.length} fichiers ; ex. ` + pages.slice(0, 3).map(p => `${p.title} → ${p.imageinfo?.[0]?.thumburl} (${p.imageinfo?.[0]?.width}x${p.imageinfo?.[0]?.height})`).join(' | '));
const t1 = pages[0]?.imageinfo?.[0]?.thumburl;
if (t1) { for (const ref of ['', 'https://tokyoto57.github.io/']) { const r = await get(t1, { headers: ref ? { Referer: ref } : {} }); console.log(`miniature (referer ${ref || 'aucun'}) → ${r?.status} ${r?.headers.get('content-type')} cors=${r?.headers.get('access-control-allow-origin')}`); } }
const mc = await q({ action: 'query', list: 'allcategories', acprefix: 'Scan de carte de Promo McDo', aclimit: '50' });
console.log('McDo : ' + (mc?.query?.allcategories || []).map(c => c['*']).join(' ; '));
const s30 = await q({ action: 'query', list: 'allcategories', acprefix: 'Scan de carte de 30', aclimit: '50' });
console.log('30 : ' + (s30?.query?.allcategories || []).map(c => c['*']).join(' ; '));
