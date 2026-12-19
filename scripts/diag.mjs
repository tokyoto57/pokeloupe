// Diagnostic ponctuel (à supprimer ensuite) : catégories Poképédia des galeries de dresseurs, énergies, Aquapolis
const UA = 'PokeLoupe-diagnostic (personal collection app; github.com/tokyoto57/pokeloupe)';
const API = 'https://www.pokepedia.fr/api.php';
const q = async params => { try { const r = await fetch(API + '?' + new URLSearchParams({ format: 'json', ...params }), { headers: { 'User-Agent': UA } }); return r.ok ? r.json() : null; } catch { return null; } };
let cats = [], cont = {};
do { const d = await q({ action: 'query', list: 'allcategories', acprefix: 'Scan de carte de', aclimit: '500', ...cont }); cats.push(...(d?.query?.allcategories || []).map(c => c['*'].replace('Scan de carte de ', ''))); cont = d?.continue || null; } while (cont);
console.log('CATS É : ' + cats.filter(c => /^[ÉE]/.test(c) || /toiles|tincel|Galerie|Temp|Origine|Astres|nergie|Aquapolis/i.test(c)).join(' ; '));
const files = async cat => { const out = []; let c = {}; do { const d = await q({ action: 'query', list: 'categorymembers', cmtitle: 'Catégorie:Scan de carte de ' + cat, cmtype: 'file', cmlimit: '500', ...c }); out.push(...(d?.query?.categorymembers || []).map(m => m.title)); c = d?.continue || null; } while (c); return out; };
for (const c of cats.filter(c => /Stars [ÉE]tincelantes|Temp[êe]te Argent|Origine Perdue|Astres Radieux|[ÉE]carlate et Violet [ÉE]nergie|Aquapolis/i.test(c))) {
  const f = await files(c);
  console.log(`FILES ${c} (${f.length}) : ` + f.filter(t => /TG|GG|H\d|nergie/i.test(t)).slice(0, 6).join(' | ') + ' … ' + f.slice(0, 3).join(' | '));
}
const f30 = await files('30e Anniversaire');
console.log('30e classiques : ' + f30.filter(t => /\(30e Anniversaire\)/.test(t)).join(' | '));
