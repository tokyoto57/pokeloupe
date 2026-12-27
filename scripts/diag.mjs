// Diagnostic ponctuel (à supprimer ensuite) : cartes en chinois simplifié (Écrapince, n° 341)
const UA = { headers: { 'User-Agent': 'PokeLoupe-diagnostic (personal collection app; github.com/tokyoto57/pokeloupe)' } };
const j = async u => { try { const r = await fetch(u, UA); return r.ok ? await r.json() : { __s: r.status }; } catch (e) { return { __e: e.message }; } };
const T = 'https://api.tcgdex.net/v2';
const s = await j(`${T}/zh-cn/sets`);
for (const x of s) { const d = await j(`${T}/zh-cn/sets/${encodeURIComponent(x.id)}`); console.log(`CN ${x.id} | ${x.name} | ${x.cardCount?.official}/${x.cardCount?.total} | ${d.cards?.length} cartes | ${d.cards?.filter(c => c.image).length} img | ${d.releaseDate}`); }
for (const l of ['zh-cn', 'zh-tw', 'ja', 'en', 'fr']) { const r = await j(`${T}/${l}/cards?dexId=eq:341`); console.log(`DEX ${l} ${JSON.stringify(r).slice(0, 3500)}`); }
for (const id of ['swsh1-37']) console.log('X', id);
const ja = await j(`${T}/ja/cards?dexId=eq:341`);
for (const c of (Array.isArray(ja) ? ja : [])) { const d = await j(`${T}/ja/cards/${c.id}`); console.log(`JA ${c.id} | ill ${d.illustrator} | hp ${d.hp} | ${(d.attacks || []).map(a => a.name + ' ' + a.damage).join(', ')} | cm ${d.pricing?.cardmarket?.avg7}`); }
const fr = await j(`${T}/fr/cards?dexId=eq:341`);
for (const c of (Array.isArray(fr) ? fr : [])) { const d = await j(`${T}/fr/cards/${c.id}`); console.log(`FR ${c.id} ${d.set?.name} | ill ${d.illustrator} | hp ${d.hp} | ${(d.attacks || []).map(a => a.name + ' ' + a.damage).join(', ')} | cm ${d.pricing?.cardmarket?.avg7} | img ${d.image}`); }
