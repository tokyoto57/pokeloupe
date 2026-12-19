// Diagnostic ponctuel (à supprimer ensuite) : champs de prix renvoyés par TCGdex pour quelques cartes
const API = 'https://api.tcgdex.net/v2';
const HDR = { headers: { 'User-Agent': 'PokeLoupe-diagnostic (personal collection app)' } };
const get = async (l, p) => { try { const r = await fetch(`${API}/${l}${p}`, HDR); return r.ok ? await r.json() : null; } catch { return null; } };
const ids = ['me02.5-265', 'me02.5-120', 'me03-001', 'sv03.5-199', 'sv08.5-161', 'mep-104', 'mep-117', '30th-157', '30th-c-001', 'xy7-43', 'sma-SV49', 'swsh12.5gg-GG69', 'sv10-001'];
for (const id of ids) {
  for (const l of ['fr', 'en']) {
    const c = await get(l, '/cards/' + encodeURIComponent(id));
    const cm = c?.pricing?.cardmarket, tp = c?.pricing?.tcgplayer;
    console.log(`${id} [${l}] ${c ? c.name : '404'} | rareté ${c?.rarity || '-'} | variants ${JSON.stringify(c?.variants || {})} | image ${c?.image ? 'oui' : 'non'}`);
    console.log(`   cardmarket: ${cm ? JSON.stringify(cm) : 'aucun'}`);
    console.log(`   tcgplayer: ${tp ? JSON.stringify(tp).slice(0, 400) : 'aucun'}`);
  }
}
