// Diagnostic ponctuel (à supprimer ensuite) : promos SVP du coffret Flâmigator-ex (Destinées de Paldea)
const UA = { headers: { 'User-Agent': 'PokeLoupe-diagnostic (personal collection app; github.com/tokyoto57/pokeloupe)' } };
const j = async u => { try { const r = await fetch(u, UA); return r.ok ? await r.json() : { __s: r.status }; } catch (e) { return { __e: e.message }; } };
const T = 'https://api.tcgdex.net/v2';
const s = await j(`${T}/fr/sets/svp`);
console.log(`SVPSET ${s.name} | ${s.cardCount?.total}/${s.cardCount?.official} | ${s.cards?.length} cartes | sans image : ${s.cards?.filter(c => !c.image).length}`);
for (const lid of ['076', '077', '078', '079', '080', '081', '082', '083', '084', '069', '070', '071', '072', '073', '074', '075']) {
  const c = await j(`${T}/fr/cards/svp-${lid}`);
  const cm = c?.pricing?.cardmarket, tp = c?.pricing?.tcgplayer;
  console.log(`SVPCARD ${lid} ${c?.name || JSON.stringify(c)} | img ${c?.image ? 'oui' : 'non'} | rar ${c?.rarity} | cm ${cm ? [cm.avg7, cm.avg30, cm.trend, cm.idProduct].join('/') : '-'} | tp ${tp ? JSON.stringify(tp).slice(0, 120) : '-'} | var ${JSON.stringify(c?.variants || {})}`);
}
