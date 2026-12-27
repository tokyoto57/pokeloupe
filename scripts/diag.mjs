// Diagnostic ponctuel (à supprimer ensuite) : données coréennes et japonaises de TCGdex, filtre par numéro de Pokédex
const UA = { headers: { 'User-Agent': 'PokeLoupe-diagnostic (personal collection app; github.com/tokyoto57/pokeloupe)' } };
const j = async u => { try { const r = await fetch(u, UA); if (!r.ok) { return { __s: r.status }; } return await r.json(); } catch (e) { return { __e: e.message }; } };
const T = 'https://api.tcgdex.net/v2';
for (const l of ['ko', 'ja', 'zh-tw']) {
  const s = await j(`${T}/${l}/sets`);
  if (!Array.isArray(s)) { console.log(`LANG ${l} → ${JSON.stringify(s)}`); continue; }
  // Détail de quelques extensions récentes (ères SV et Méga)
  const pick = s.filter(x => /^(SV|M|sv|m)/.test(x.id)).slice(-10).concat(s.slice(0, 2));
  let full = 0, withImg = 0;
  const out = [];
  for (const x of pick) {
    const d = await j(`${T}/${l}/sets/${encodeURIComponent(x.id)}`);
    const cs = d?.cards || []; full += cs.length ? 1 : 0; withImg += cs.filter(c => c.image).length ? 1 : 0;
    out.push(`${x.id}=${x.name}: ${cs.length}/${x.cardCount?.total} cartes, ${cs.filter(c => c.image).length} img, sortie ${d?.releaseDate || '?'}`);
  }
  console.log(`LANG ${l} : ${s.length} extensions ; ${out.join(' | ')}`);
  // Combien d'extensions ont des cartes ? (échantillon de 30 au hasard)
  const sample = s.filter((_, i) => i % Math.max(1, Math.floor(s.length / 30)) === 0).slice(0, 30);
  let n = 0, ni = 0;
  for (const x of sample) { const d = await j(`${T}/${l}/sets/${encodeURIComponent(x.id)}`); if ((d?.cards || []).length) n++; if ((d?.cards || []).some(c => c.image)) ni++; }
  console.log(`  échantillon ${sample.length} extensions : ${n} avec cartes, ${ni} avec images`);
}
// Filtre par numéro de Pokédex
for (const [l, q] of [['fr', 'dexId=5'], ['fr', 'dexId=eq:5'], ['ja', 'dexId=5'], ['ja', 'dexId=eq:5'], ['ko', 'dexId=5']]) {
  const r = await j(`${T}/${l}/cards?${q}&pagination:itemsPerPage=50`);
  console.log(`DEX ${l} ${q} → ${Array.isArray(r) ? r.length + ' cartes : ' + r.slice(0, 8).map(c => c.id + ' ' + c.name).join(', ') : JSON.stringify(r)}`);
}
// Carte japonaise récente : prix et image
for (const id of ['M2a-223', 'SV2a-201', 'M6a-137', 'M7-001', 'SV11B-001']) {
  const c = await j(`${T}/ja/cards/${encodeURIComponent(id)}`);
  console.log(`JA ${id} → ${c?.name || JSON.stringify(c)} | rareté ${c?.rarity} | img ${c?.image || 'non'} | cm ${JSON.stringify(c?.pricing?.cardmarket || null).slice(0, 160)} | tp ${c?.pricing?.tcgplayer ? 'oui' : 'non'} | variants ${JSON.stringify(c?.variants || {})}`);
}
