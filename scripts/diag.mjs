// Diagnostic ponctuel (à supprimer ensuite) : liens directs vers la page Cardmarket d'une carte
const UA = 'PokeLoupe-diagnostic (personal collection app; github.com/tokyoto57/pokeloupe)';
for (const u of ['https://www.cardmarket.com/en/Pokemon/Products?idProduct=922655', 'https://www.cardmarket.com/en/Pokemon/Products/Singles?idProduct=922655',
  'https://www.cardmarket.com/fr/Pokemon/Products/Search?searchString=Kyogre&idExpansion=6232', 'https://prices.pokemontcg.io/cardmarket/sv3pt5-199', 'https://prices.pokemontcg.io/cardmarket/me2pt5-265']) {
  try {
    const r = await fetch(u, { headers: { 'User-Agent': UA }, redirect: 'manual' });
    const t = await r.text();
    console.log(`LINK ${u} → ${r.status} location=${r.headers.get('location')} server=${r.headers.get('server')} : ${t.slice(0, 160).replace(/\s+/g, ' ')}`);
  } catch (e) { console.log(`LINK ${u} → ${e.message}`); }
}
