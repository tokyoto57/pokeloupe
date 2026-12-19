// Diagnostic ponctuel (à supprimer ensuite) : noms des scans français sur Poképédia
const UA = 'PokeLoupe-diagnostic (personal collection app; github.com/tokyoto57/pokeloupe)';
const API = 'https://www.pokepedia.fr/api.php';
const q = async params => { try { const r = await fetch(API + '?' + new URLSearchParams({ format: 'json', ...params }), { headers: { 'User-Agent': UA } }); return r.ok ? r.json() : null; } catch { return null; } };
let cats = [], cont = {};
do { const d = await q({ action: 'query', list: 'allcategories', acprefix: 'Scan de carte de', aclimit: '500', ...cont }); cats.push(...(d?.query?.allcategories || []).map(c => c['*'])); cont = d?.continue || null; } while (cont);
console.log('CATS ' + cats.length + ' : ' + cats.map(c => c.replace('Scan de carte de ', '')).join(' ; '));
const files = async cat => { const out = []; let c = {}; do { const d = await q({ action: 'query', list: 'categorymembers', cmtitle: 'Catégorie:' + cat, cmtype: 'file', cmlimit: '500', ...c }); out.push(...(d?.query?.categorymembers || []).map(m => m.title)); c = d?.continue || null; } while (c); return out; };
for (const c of ['Promo ME', '30e Anniversaire', "Collection McDonald's 2024", 'Zénith Suprême', 'Tempête Argentée', 'Destinées Occultes', 'Destinées Radieuses', 'Célébrations', 'Promo SV', 'Méga-Évolution', 'Promo SWSH', 'Promo SM', 'Promo XY']) {
  const f = await files('Scan de carte de ' + c);
  const odd = f.filter(t => !/ \d+\.(png|jpg)$/i.test(t));
  console.log(`FILES ${c} (${f.length}) : ${f.slice(0, 4).join(' | ')} … autres formats : ${odd.slice(0, 12).join(' | ')}`);
}
const pages = await q({ action: 'query', list: 'allpages', apprefix: "Collection McDonald's", aplimit: '50' });
console.log('PAGES McDo : ' + (pages?.query?.allpages || []).map(p => p.title).join(' ; '));
const p2 = await q({ action: 'query', list: 'search', srsearch: "McDonald's 2026 cartes Pokémon", srlimit: '10' });
console.log('SEARCH 2026 : ' + (p2?.query?.search || []).map(p => p.title).join(' ; '));
const p3 = await q({ action: 'query', list: 'search', srsearch: "Collection McDonald's 2025", srlimit: '10' });
console.log('SEARCH 2025 : ' + (p3?.query?.search || []).map(p => p.title).join(' ; '));
