# Robot PokéLoupe, reconnaissance visuelle : lecture du numéro imprimé en bas de la carte (« 182/189 », « TG20/TG30 »…).
# Il départage les cartes à l'illustration identique rééditées dans plusieurs extensions. Réseau CTC sur la bande du bas.
import asyncio, hashlib, io, json, math, os, random, re, sys, time
import cv2, numpy as np
from PIL import Image
OUT, MINUTES, PER = sys.argv[1], float(sys.argv[2]), int(sys.argv[3]); D = '/tmp/num'; os.makedirs(D, exist_ok=True); os.makedirs(OUT, exist_ok=True)
UA = {'User-Agent': 'PokeLoupe-vision-robot (personal collection app; github.com/tokyoto57/pokeloupe)'}; T = 'https://api.tcgdex.net/v2'
CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ/-'; IDX = {c: i + 1 for i, c in enumerate(CH)}
FW, FH = 640, 892; Y0 = .86  # carte entière redressée ; bande gardée : du bas de la carte jusqu'à 14 % de hauteur
SW, SH = 576, 88
def printed(lid, off):  # texte imprimé attendu
    lid = str(lid).upper()
    if not off: return lid
    m = re.match(r'^(TG|GG|RC|SV|SL|SH|CC)(\d+)$', lid)
    if m: return None  # galeries : le total imprimé n'est pas dans la base (« TG20/TG30 ») → numéro seul, voir plus bas
    if not re.match(r'^\d+$', lid): return lid
    return f'{lid}/{str(off).zfill(3) if len(lid) == 3 and lid[0] == "0" or int(lid) > 99 and off < 100 else off}'
GAL = {'TG': 'TG30', 'GG': 'GG70', 'RC': None, 'SV': None}
async def fetch():
    import aiohttp
    sem = asyncio.Semaphore(12); items = []; R = random.Random(4)
    async with aiohttp.ClientSession(headers=UA, timeout=aiohttp.ClientTimeout(total=40)) as s:
        async def get(u, js=False):
            for i in range(3):
                try:
                    async with sem, s.get(u) as r:
                        if r.status == 200: return await (r.json() if js else r.read())
                        if r.status == 404: return None
                except Exception: pass
                await asyncio.sleep(1 + i)
        async def one(l, c, t):
            b = await get(c['image'] + '/high.webp')
            if not b: return
            try: im = Image.open(io.BytesIO(b)).convert('RGBA'); g = Image.new('RGBA', im.size, (128, 128, 128, 255)); im = np.asarray(Image.alpha_composite(g, im).convert('RGB').resize((FW, FH), Image.LANCZOS))[..., ::-1]
            except Exception: return
            f = f"{D}/{l}_{re.sub(r'[^A-Za-z0-9.-]', '_', c['id'])}.jpg"; cv2.imwrite(f, im[int(FH * Y0) - 30:], [1, 94]); items.append([f, l, c['id'], t])
        jobs = []
        for l, n in (('fr', PER), ('en', PER * 2 // 3), ('ja', PER), ('zh-tw', PER // 4)):
            sets = {x['id']: x for x in await get(f'{T}/{l}/sets', True) or []}; cs = [c for c in await get(f'{T}/{l}/cards', True) or [] if c.get('image') and '/tcgp/' not in c['image']]; R.shuffle(cs); k = 0
            for c in cs:
                sid = c['id'].rsplit('-', 1)[0]; off = (sets.get(sid, {}).get('cardCount') or {}).get('official'); lid = str(c['localId']).upper(); promo = bool(re.search(r'(^|\W|[a-z])p$|-P$|promo|^mc|^tk|^2\d{3}|^fut|^pop', sid, re.I))
                m = re.match(r'^(TG|GG)\d+$', lid); t = f'{lid}/{GAL[m.group(1)]}' if m else lid if promo or not re.match(r'^\d+$', lid) else printed(lid, off)
                if t and k < n: k += 1; jobs.append(one(l, c, t))
        await asyncio.gather(*jobs)
    print(len(items), 'bandes', items[:3], flush=True); json.dump(items, open(D + '/meta.json', 'w'))
if not os.path.exists(D + '/meta.json'): asyncio.run(fetch())
ITEMS = [x for x in json.load(open(D + '/meta.json')) if all(ch in IDX for ch in x[3])]
import torch, torch.nn as nn, torch.nn.functional as F
cv2.setNumThreads(1); U = random.uniform; hold = lambda i: int(hashlib.md5(i.encode()).hexdigest(), 16) % 14 == 0
TR = [x for x in ITEMS if not hold(x[2])]; TE = [x for x in ITEMS if hold(x[2])]
exec('def photo(im):' + open('scripts/vision_train.py').read().split('def photo(im):')[1].split('def bg(')[0].replace('U(.3, 1.8)', 'U(.3, 1.35)').replace('[3, 5, 7]', '[3]').replace('U(.02, .35)*w/4', 'U(.02, .12)*w/4').replace("random.randint(30, 85)", "random.randint(50, 92)"))
def strip(f, aug=True, hard=1.):
    im = cv2.imread(f); h, w = im.shape[:2]; j = .02 * hard if aug else 0
    # coins de la carte lus avec quelques % d'erreur → la bande est décalée, inclinée, étirée
    y0, y1 = 30 + FH * U(-j, j), h + FH * U(-j, j); q = np.float32([[U(-j, j) * w, y0 + U(-j, j) * w * .5], [w + U(-j, j) * w, y0 + U(-j, j) * w * .5], [w + U(-j, j) * w, y1 + U(-j, j) * w * .5], [U(-j, j) * w, y1 + U(-j, j) * w * .5]])
    if aug and random.random() < .75: k = U(.42, 1); im = cv2.resize(cv2.resize(im, None, fx=k, fy=k, interpolation=cv2.INTER_AREA), (w, h), interpolation=cv2.INTER_LINEAR)
    o = cv2.warpPerspective(im, cv2.getPerspectiveTransform(q, np.float32([[0, 0], [SW, 0], [SW, SH], [0, SH]])), (SW, SH), flags=cv2.INTER_LINEAR, borderValue=[U(0, 255)] * 3)
    if aug: o = photo(o)
    return cv2.cvtColor(o, cv2.COLOR_BGR2GRAY)
def T_(g): g = g.astype(np.float32); return torch.from_numpy((g - g.mean()) / (g.std() + 12))[None]
class DS(torch.utils.data.IterableDataset):
    def __iter__(self):
        s = torch.initial_seed() % 2**31; random.seed(s); np.random.seed(s); by = {}
        for x in TR: by.setdefault(x[2].rsplit('-', 1)[0], []).append(x)
        ks = list(by)
        while True: x = random.choice(by[random.choice(ks)] if random.random() < .4 else TR); yield T_(strip(x[0])), torch.tensor([IDX[c] for c in x[3]] + [0] * (12 - len(x[3]))), len(x[3])
def cb(i, o, s=(1, 1), k=3): return nn.Sequential(nn.Conv2d(i, i, k, s, k // 2, groups=i, bias=False), nn.BatchNorm2d(i), nn.Hardswish(), nn.Conv2d(i, o, 1, bias=False), nn.BatchNorm2d(o), nn.Hardswish())
class R(nn.Module):
    def __init__(s, m): super().__init__(); s.m = m
    def forward(s, x): return x + s.m(x)
class Net(nn.Module):
    def __init__(s):
        super().__init__()
        s.f = nn.Sequential(nn.Conv2d(1, 24, 3, 2, 1, bias=False), nn.BatchNorm2d(24), nn.Hardswish(), cb(24, 48), R(cb(48, 48)), cb(48, 72, (2, 2)), R(cb(72, 72)), R(cb(72, 72)), cb(72, 112, (2, 1)), R(cb(112, 112)), R(cb(112, 112)), R(cb(112, 112)), cb(112, 160, (2, 1)), R(cb(160, 160)), R(cb(160, 160)))
        s.h = nn.Sequential(nn.Conv2d(160, 192, (6, 1), bias=False), nn.BatchNorm2d(192), nn.Hardswish()); s.c = nn.Sequential(*[R(nn.Sequential(nn.Conv1d(192, 192, 9, padding=4, groups=192, bias=False), nn.BatchNorm1d(192), nn.Hardswish(), nn.Conv1d(192, 192, 1, bias=False), nn.BatchNorm1d(192))) for _ in range(4)]); s.o = nn.Conv1d(192, len(CH) + 1, 1)
    def forward(s, x): return s.o(s.c(s.h(s.f(x))[:, :, 0])).transpose(1, 2).log_softmax(-1)  # n × 144 × 39
def dec(p): a = p.argmax(-1); return ''.join(CH[c - 1] for i, c in enumerate(a) if c and (i == 0 or a[i - 1] != c))
if __name__ == '__main__':
    net = Net(); print(sum(p.numel() for p in net.parameters()), 'paramètres,', len(TR), 'cartes'); BS = 48; dl = iter(torch.utils.data.DataLoader(DS(), batch_size=BS, num_workers=2 if '--test' in sys.argv else 4, prefetch_factor=4)); opt = torch.optim.AdamW(net.parameters(), lr=1e-3, weight_decay=.01); t0 = time.time(); step = 0; run = 5.
    while (e := (time.time() - t0) / 60 / MINUTES) < 1:
        for g in opt.param_groups: g['lr'] = 2.5e-3 * min(1, step / 400) * (.5 + .5 * math.cos(math.pi * e)) + 1e-6
        x, y, n = next(dl); p = net(x); l = F.ctc_loss(p.transpose(0, 1), y, torch.full((len(x),), p.shape[1]), n, reduction='none', zero_infinity=True) / n
        if step > 1500: k = max(1, int(len(l) * .04)); l = l.sort().values[:-k]  # étiquettes douteuses (total imprimé différent) : ignorées
        loss = l.mean(); opt.zero_grad(); loss.backward(); nn.utils.clip_grad_norm_(net.parameters(), 3); opt.step(); step += 1; run = run * .98 + loss.item() * .02
        if step % 300 == 0: print(f'{step} {e:.2f} perte {run:.4f} {step*BS/(time.time()-t0):.0f} img/s', flush=True)
    net.eval(); random.seed(5); np.random.seed(5)
    with torch.no_grad():
        for l in ('fr', 'en', 'ja', 'zh-tw'):
            for lab, aug in (('nettes', False), ('abîmées', True)):
                xs = [x for x in TE if x[1] == l]; xs = random.sample(xs, min(400, len(xs)))
                if not xs: continue
                o = torch.cat([net(torch.stack([T_(strip(x[0], aug)) for x in xs[i:i+50]])) for i in range(0, len(xs), 50)]).numpy(); d = [dec(q) for q in o]; bad = [(x[2], x[3], y) for x, y in zip(xs, d) if x[3] != y]
                print(f'BILAN numéro {l} {lab} : exact {1-len(bad)/len(xs):.3f} ; numéro sans total {np.mean([x[3].split("/")[0] == y.split("/")[0] for x, y in zip(xs, d)]):.3f} ; erreurs {bad[:10]}')
    torch.save(net.state_dict(), OUT + '/num.pt'); torch.onnx.export(net, torch.zeros(1, 1, SH, SW), OUT + '/num.onnx', input_names=['x'], output_names=['y'], opset_version=17, dynamo=False)
