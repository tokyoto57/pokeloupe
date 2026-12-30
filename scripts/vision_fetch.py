# Robot PokéLoupe, reconnaissance visuelle, étape 1 : liste des cartes et images de référence (petites, non republiées)
import asyncio, io, json, os, re, sys, urllib.parse
import aiohttp
from PIL import Image
UA = {'User-Agent': 'PokeLoupe-vision-robot (personal collection app; github.com/tokyoto57/pokeloupe)'}
T = 'https://api.tcgdex.net/v2'
OUT = sys.argv[1]; os.makedirs(OUT, exist_ok=True)
KNOWN = set(json.load(open(sys.argv[2]))) if len(sys.argv) > 2 and os.path.exists(sys.argv[2]) else set()
def url_of(img):
    if img.startswith('tcgp:'): return f'https://tcgplayer-cdn.tcgplayer.com/product/{img[5:]}_200w.jpg'
    if img.startswith('ppd:'):
        p = img[4:]; f = p.split('/')[-1]; return f'https://www.pokepedia.fr/images/thumb/{p}/300px-{f}'
    if img.startswith('cn:'): return f'https://raw.githubusercontent.com/duanxr/PTCG-CHS-Datasets/main/img/{img[3:]}.png'
    return img + '/low.webp'
async def main():
    sem = asyncio.Semaphore(10); stat = {}
    async with aiohttp.ClientSession(headers=UA, timeout=aiohttp.ClientTimeout(total=40)) as s:
        async def get(u, js=False):
            for i in range(4):
                try:
                    async with sem, s.get(u) as r:
                        if r.status in (403, 404): return None
                        if r.status == 200: return await (r.json() if js else r.read())
                except Exception: pass
                await asyncio.sleep(1.5 * (i + 1))
            return None
        cards = {}  # clé « base:id » → (image, nom)
        pocket = {x['id'] for x in ((await get(f'{T}/fr/series/tcgp', True)) or {}).get('sets', [])}
        fb = json.load(open('history/fallback.json'))['cards']
        for lang in ('fr', 'en', 'ja'):
            l = await get(f'{T}/{lang}/cards', True) or []
            print(lang, len(l), 'cartes,', sum(1 for c in l if c.get('image')), 'images', flush=True)
            for c in l:
                sid = c['id'].rsplit('-', 1)[0]
                if sid in pocket: continue
                img = c.get('image')
                if lang == 'ja': cards['j:' + c['id']] = [img, c.get('name')]
                else:
                    k = 'f:' + c['id']; cur = cards.get(k)
                    if not cur: cards[k] = [img, c.get('name')]
                    elif not cur[0] and img: cur[0] = img
        for k, c in cards.items():
            f = fb.get(k[2:]) if k[0] == 'f' else None
            if not c[0] and f: c[0] = 'ppd:' + f['f'] if f.get('f') else 'tcgp:' + str(f['p']) if f.get('p') else None
        idx = json.load(open('history/asia/index.json'))
        low = {k.lower(): k for k in cards}
        for f in idx['files']:
            d = json.load(open(f'history/asia/{f}.json'))
            for lid, t in d['cards'].items():
                k = low.get(f'j:{f}-{lid}'.lower()) or f'j:{f}-{lid}'
                if k not in cards or not cards[k][0]: cards[k] = ['tcgp:' + str(t[0]), t[2]]
        for f in os.listdir('history/cn'):  # chinois simplifié
            d = json.load(open('history/cn/' + f))
            if 'o' in d:
                for lid, t in d['cards'].items(): cards[f"c:{d['id']}-{lid}"] = ['cn:' + t[0], t[1]]
        todo = [(k, c) for k, c in cards.items() if c[0] and k not in KNOWN]
        print(len(cards), 'cartes,', len(todo), 'images à lire', flush=True)
        done = 0; meta = {}
        async def one(k, c):
            nonlocal done
            b = await get(url_of(c[0]))
            done += 1
            if done % 4000 == 0: print(done, flush=True)
            if not b: stat['ko'] = stat.get('ko', 0) + 1; return
            try:
                im = Image.open(io.BytesIO(b))
                if im.mode in ('RGBA', 'LA', 'P'):
                    im = im.convert('RGBA'); bg = Image.new('RGBA', im.size, (128, 128, 128, 255)); im = Image.alpha_composite(bg, im)
                im = im.convert('RGB').resize((160, 222), Image.LANCZOS)
            except Exception: stat['bad'] = stat.get('bad', 0) + 1; return
            fn = re.sub(r'[^\w.+-]', '_', k) + '.jpg'
            im.save(os.path.join(OUT, fn), quality=85); meta[k] = [fn, c[1]]
        await asyncio.gather(*(one(k, c) for k, c in todo))
        json.dump(meta, open(os.path.join(OUT, 'meta.json'), 'w'), ensure_ascii=False)
        print('OK', len(meta), stat)
asyncio.run(main())
