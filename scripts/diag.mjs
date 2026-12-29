const UA = { headers: { 'User-Agent': 'PokeLoupe-vision-robot (personal collection app; github.com/tokyoto57/pokeloupe)' } };
const j = async u => { try { const r = await fetch(u, UA); return r.ok ? await r.json() : null; } catch { return null; } };
for (const l of ['fr', 'en', 'de', 'it', 'es', 'es-mx', 'pt', 'pt-br', 'ja', 'ko', 'zh-tw', 'zh-cn', 'th', 'id']) {
  const c = await j(`https://api.tcgdex.net/v2/${l}/cards`) || [], im = c.filter(x => x.image && !/\/tcgp\//.test(x.image));
  let rec = im.filter(x => /\/(sv|swsh|sm|xy|me|S|SV|M|SM|XY)\//.test(x.image));
  let ok = 0, sz = 0; for (const x of im.filter((_, i) => i % Math.ceil(im.length / 6) === 0)) { const r = await fetch(x.image + '/high.webp', UA); if (r.ok) { ok++; sz += (await r.arrayBuffer()).byteLength; } }
  const d = im[0] ? await j(`https://api.tcgdex.net/v2/${l}/cards/${encodeURIComponent((c.find(x => /^(SV|sv)/.test(x.id)) || im[0]).id)}`) : null;
  console.log(`IMG ${l} ${c.length} cartes, ${im.length} images (${rec.length} récentes), high ${ok}/6 ${Math.round(sz / 6000)} ko | ${im[0]?.image} | ${JSON.stringify(d?.attacks || d?.effect || '').slice(0, 200)}`);
}
