# Test de bout en bout, 12 langues : cartes jamais vues par le lecteur de langue, 5 images abîmées chacune, passées dans le vrai code de l'appli
import asyncio, collections, glob, hashlib, io, json, math, os, random, re, subprocess, sys
import cv2, numpy as np
from PIL import Image
PER = int(sys.argv[1]); LG = sys.argv[2].split(','); NF = 6; W, H = 720, 1008; BG = glob.glob('/tmp/val2017/*.jpg'); LOCAL = sys.argv[3] if len(sys.argv) > 3 else ''
K = [c[0] for c in json.load(open('data/vision/cards.json'))['cards']]; low = {k.lower(): k for k in K}; lz = {re.sub(r'-0*(\w+)$', r'-\1', k.lower()): k for k in K if k[0] == 'j'}
hold = lambda i: int(hashlib.md5(i.encode()).hexdigest(), 16) % 12 == 0
UA = {'User-Agent': 'PokeLoupe-vision-robot (personal collection app; github.com/tokyoto57/pokeloupe)'}; RAW = 'https://raw.githubusercontent.com/duanxr/PTCG-CHS-Datasets/main/img/'
def cn(): return [(f"CN{x['id']}-{n}", RAW + v[0] + '.png', f"c:{x['id']}-{n}") for x in (json.load(open('history/cn/' + f)) for f in sorted(os.listdir('history/cn')) if f not in ('index.json', 'market.json')) for n, v in x['cards'].items()]
async def fetch():
    import aiohttp
    out = []; sem = asyncio.Semaphore(8)
    async with aiohttp.ClientSession(headers=UA, timeout=aiohttp.ClientTimeout(total=60)) as s:
        async def one(l, u, k):
            try:
                async with sem, s.get(u) as r:
                    if r.status == 200: im = Image.open(io.BytesIO(await r.read())).convert('RGBA').resize((640, 892), Image.LANCZOS); im.load(); out.append((l, k, np.asarray(im)[..., [2, 1, 0, 3]]))
            except Exception: pass
        for l in LG:
            if l == 'zh-cn': cs = cn()
            elif l == 'ko': cs = [('KO' + p, 'https://cards.image.pokemonkorea.co.kr/data/' + p, 'j:' + re.sub(r'_(\w+)\.\w+$', r'-\1', p.split('/')[-1])) for p in json.load(open('scripts/ko_img.json'))]
            else:
                async with s.get(f'https://api.tcgdex.net/v2/{l}/cards') as r: j = await r.json()
                cs = [(c['id'], c['image'] + '/high.webp', ('f:' if l in ('fr', 'en', 'de', 'it', 'es', 'pt') else 'j:') + c['id']) for c in j if c.get('image') and '/tcgp/' not in c['image']]
            cs = [c for c in cs if hold(c[0])]; random.Random(11).shuffle(cs); await asyncio.gather(*(one(l, u, k) for _, u, k in cs[:PER]))
    return sorted(out, key=lambda x: x[:2])
if LOCAL: # images chinoises déjà sur place
    a = [c for c in cn() if hold(c[0])]; random.Random(11).shuffle(a); C = []
    for _, u, k in a[:PER]:
        im = cv2.imread(LOCAL + u[len(RAW):-4].replace('/', '_') + '.jpg'); C.append(('zh-cn', k, np.dstack([cv2.resize(im, (640, 892), interpolation=cv2.INTER_CUBIC), np.full((892, 640), 255, np.uint8)])))
else: C = asyncio.run(fetch())
U = random.uniform; exec('def photo(im):' + open('scripts/vision_train.py').read().split('def photo(im):')[1].split('def bg(')[0].replace('U(.3, 1.8)', 'U(.3, 1.5)').replace('U(.02, .35)*w/4', 'U(.02, .2)*w/4'))
sq = lambda w, h: np.float32([[0, 0], [w, 0], [w, h], [0, h]]); random.seed(3); np.random.seed(3); os.makedirs('/tmp/e2e', exist_ok=True); NP = os.cpu_count(); P = []
for part in range(NP):
    with open(f'/tmp/e2e/{part}', 'wb') as o:
        its = C[part::NP]; json.dump([{'l': l, 'k': k} for l, k, _ in its], open(f'/tmp/e2e/{part}.json', 'w'))
        for l, k, a in its:
            if BG: b = cv2.imread(random.choice(BG)); s0 = max(W / b.shape[1], H / b.shape[0]) * 1.02; b = cv2.resize(b, None, fx=s0, fy=s0)[:H, :W]
            else: b = cv2.resize(np.random.randint(0, 255, (9, 7, 3), np.uint8), (W, H))
            w = U(.62, .92) * W; ang = random.gauss(0, 3)
            for _ in range(NF):
                t = math.radians(ang + U(-1.5, 1.5)); c, s1 = math.cos(t), math.sin(t); p = np.array([[-.5, -.698], [.5, -.698], [.5, .698], [-.5, .698]]) * w @ np.array([[c, s1], [-s1, c]]) + [W / 2 + U(-15, 15), H / 2 + U(-15, 15)] + np.random.uniform(-.015, .015, (4, 2)) * w
                M = cv2.getPerspectiveTransform(sq(640, 892), np.float32(p)); m = cv2.warpPerspective(a[..., 3], M, (W, H))[..., None] / 255.; x = photo((cv2.warpPerspective(a[..., :3], M, (W, H), flags=cv2.INTER_AREA) * m + b * (1 - m)).astype(np.uint8))
                o.write(cv2.cvtColor(x, cv2.COLOR_BGR2RGBA).tobytes())
del C
P = [subprocess.Popen(['node', 'scripts/vision_e2e.mjs', f'/tmp/e2e/{i}', f'/tmp/e2e/{i}.out', str(NF)]) for i in range(NP)]; assert not any(p.wait() for p in P)
R = [x for i in range(NP) for x in json.load(open(f'/tmp/e2e/{i}.out'))]
ALT = {l: json.load(open(f'history/alt-{l}.json'))['c'] for l in ('ko', 'zh-tw', 'th', 'id') if os.path.exists(f'history/alt-{l}.json')}
for l in LG:
    r = [x for x in R if x['l'] == l]; n = len(r)
    if not n: continue
    t = collections.Counter(); conf = collections.Counter(); bad = []
    for x in r:
        a = x['ans']; key = low.get(x['k'].lower()) or lz.get(re.sub(r'-0*(\w+)$', r'-\1', x['k'].lower()))
        if not a: t['rien'] += 1; continue
        t['rép'] += 1; t['images'] += a['f']; lo = a['L'] == l; t['langue'] += lo; conf[a['L']] += not lo
        if not key: t['locale'] += 1; m = re.match(r'(\d+)/(\d+)$', a.get('no') or ''); t['locok'] += bool(m and x['k'][2:].rsplit('-', 1)[0].lower() in [z[0].lower() for z in ALT.get(l, {}).get(f'{int(m[1])}/{int(m[2])}', [])]); continue
        t['connue'] += 1; ok = a['k'] == key; t['carte'] += ok; t['tout'] += ok and lo
        if not ok: bad.append((key, a['k'], a['L'], a.get('no')))
    print(f"BILAN {l} : {n} cartes, réponse {t['rép']/n:.3f} en {t['images']/max(1,t['rép']):.1f} images ; langue {t['langue']/max(1,t['rép']):.4f} ; bonne édition {t['carte']/max(1,t['connue']):.4f} ; tout juste {t['tout']/max(1,t['connue']):.4f} ; éditions locales {t['locok']}/{t['locale']} ; confusions {dict(+conf)} ; erreurs {bad[:6]}")
