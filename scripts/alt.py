# Robot PokéLoupe : éditions thaïlandaises et indonésiennes absentes de la base japonaise (« numéro/total » → extension, n° Pokédex). Source : TCGdex.
import asyncio, collections, json, re, aiohttp
T = 'https://api.tcgdex.net/v2'; UA = {'User-Agent': 'PokeLoupe-asia-robot (personal collection app; github.com/tokyoto57/pokeloupe)'}
async def main():
    sem = asyncio.Semaphore(8)
    async with aiohttp.ClientSession(headers=UA) as s:
        async def get(u):
            for i in range(4):
                try:
                    async with sem, s.get(u) as r:
                        if r.status == 200: return await r.json()
                        if r.status == 404: return None
                except Exception: pass
                await asyncio.sleep(1 + i)
        J = {c['id'].lower() for c in await get(T + '/ja/cards')}; J |= {f"{f}-{l}".lower() for f in json.load(open('history/asia/index.json'))['files'] for l in json.load(open(f'history/asia/{f}.json'))['cards']}
        for lang in ('th', 'id'):
            S = {x['id']: x for x in await get(f'{T}/{lang}/sets')}; cs = [c for c in await get(f'{T}/{lang}/cards') if c['id'].lower() not in J]; o = collections.defaultdict(list); nm = {}
            D = await asyncio.gather(*(get(f"{T}/{lang}/cards/{c['id']}") for c in cs))
            for c, d in zip(cs, D):
                sid = c['id'].rsplit('-', 1)[0]; t = (S.get(sid, {}).get('cardCount') or {}).get('official')
                if t and str(c['localId']).isdigit(): o[f"{int(c['localId'])}/{t}"].append([sid, ((d or {}).get('dexId') or [0])[0]]); nm[sid] = S[sid]['name']
            print('ALT', lang, json.dumps({'src': 'TCGdex', 'n': nm, 'c': o}, ensure_ascii=False, separators=(',', ':')))
asyncio.run(main())
