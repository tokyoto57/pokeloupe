// Diagnostic ponctuel (à supprimer ensuite) : catégories « Scan de carte d'… » et contenu d'une page de fichier
const UA = 'PokeLoupe-diagnostic (personal collection app; github.com/tokyoto57/pokeloupe)';
const API = 'https://www.pokepedia.fr/api.php';
const q = async params => { try { const r = await fetch(API + '?' + new URLSearchParams({ format: 'json', ...params }), { headers: { 'User-Agent': UA } }); return r.ok ? r.json() : null; } catch { return null; } };
for (const pre of ["Scan de carte d'", 'Scan de carte du ', 'Scan de carte des ', 'Scan de carte de la ', "Scan de carte de l'"]) {
  let cats = [], cont = {};
  do { const d = await q({ action: 'query', list: 'allcategories', acprefix: pre, aclimit: '500', ...cont }); cats.push(...(d?.query?.allcategories || []).map(c => c['*'])); cont = d?.continue || null; } while (cont);
  console.log(`PREFIX ${pre} (${cats.length}) : ` + cats.join(' ; ').slice(0, 2500));
}
const m = await q({ action: 'query', list: 'categorymembers', cmtitle: "Catégorie:Scan de carte d'Épée et Bouclier Stars Étincelantes", cmtype: 'file', cmlimit: '20' });
console.log('SAMPLE TG : ' + (m?.query?.categorymembers || []).map(x => x.title).join(' | '));
const t = await q({ action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: 'Fichier:Carte Set de Base 4 (30e Anniversaire).png|Fichier:Carte EX Espèces Delta 11 (30e Anniversaire).png' });
for (const p of Object.values(t?.query?.pages || {})) console.log('PAGE ' + p.title + ' : ' + JSON.stringify(p.revisions?.[0]?.slots?.main?.['*'] || p.revisions?.[0]?.['*'] || '').slice(0, 700));
