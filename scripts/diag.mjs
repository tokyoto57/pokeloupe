// Diagnostic ponctuel (à supprimer ensuite) : couverture des liens Cardmarket de pokemontcg.io
const UA = 'PokeLoupe-diagnostic (personal collection app; github.com/tokyoto57/pokeloupe)';
const ids = ['me1-1', 'me1-125', 'me2-1', 'mep-1', 'mep-32', 'svp-1', 'svp-100', 'sve-1', 'sv1-1', 'sv8pt5-161', 'sv10-1', 'zsv10pt5-1', 'rsv10pt5-1', 'swsh12pt5gg-GG01', 'swsh12tg-TG01', 'swsh45sv-SV107', 'sm115-1', 'sma-SV49', 'xyp-XY44', 'g1-RC31', 'cel25-4', 'cel25c-4_A', 'xy7-43', 'base1-4', 'swshp-SWSH001', 'smp-SM01'];
for (const id of ids) {
  try {
    const r = await fetch('https://prices.pokemontcg.io/cardmarket/' + id, { headers: { 'User-Agent': UA }, redirect: 'manual' });
    console.log(`PTCG ${id} → ${r.status} ${r.headers.get('location') || ''}`);
  } catch (e) { console.log(`PTCG ${id} → ${e.message}`); }
  await new Promise(r => setTimeout(r, 300));
}
// API pokemontcg.io : identifiants des extensions récentes (pour faire la correspondance)
try { const r = await fetch('https://api.pokemontcg.io/v2/sets?orderBy=-releaseDate&pageSize=30', { headers: { 'User-Agent': UA } }); const j = await r.json(); console.log('SETS ' + r.status + ' : ' + (j.data || []).map(s => `${s.id}=${s.name} (${s.releaseDate})`).join(' ; ')); } catch (e) { console.log('SETS ' + e.message); }
