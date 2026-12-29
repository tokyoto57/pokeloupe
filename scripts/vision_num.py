# Robot PokéLoupe, reconnaissance visuelle : lecture du numéro imprimé en bas de la carte (« 182/189 », « TG20/TG30 »…).
# Il départage les cartes à l'illustration identique rééditées dans plusieurs extensions. Réseau CTC sur le coin bas gauche
# (cartes récentes) ou bas droit (cartes plus anciennes). Des numéros écrits par ordinateur l'aident à démarrer.
import asyncio, glob, hashlib, io, json, math, os, random, re, sys, time
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
OUT, MINUTES, PER = sys.argv[1], float(sys.argv[2]), int(sys.argv[3]); D = '/tmp/num'; os.makedirs(D, exist_ok=True); os.makedirs(OUT, exist_ok=True)
UA = {'User-Agent': 'PokeLoupe-vision-robot (personal collection app; github.com/tokyoto57/pokeloupe)'}; T = 'https://api.tcgdex.net/v2'
CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ/-'; IDX = {c: i + 1 for i, c in enumerate(CH)}
FW, FH = 640, 892; Y0 = .84; SW, SH = 320, 96
WX, WY = .45, .1; YB = .99  # fenêtre : 45 % de la largeur, 10 % de la hauteur, jusqu'à 99 % de la hauteur
def side(sid, lang):  # côté où le numéro est imprimé
    if lang in ('ja', 'zh-tw'): return 0 if re.match(r'^(S|SV|M|MC|SM|CS|SC|AC|SN)', sid) else 1
    return 0 if re.match(r'^(sv|swsh|sm|me|30th|cel25|det)', sid) or sid in ('svp', 'mep', 'swshp', 'smp') else 1
GAL = {'TG': 'TG30', 'GG': 'GG70'}
def label(sid, lid, off):
    lid = str(lid).upper(); m = re.match(r'^(TG|GG)\d+$', lid)
    if m: return f'{lid}/{GAL[m.group(1)]}'
    if re.search(r'(^|\W|[a-z])p$|-P$|promo|^mc|^tk|^2\d{3}|^fut|^pop|^cel25cc|30th-c', sid, re.I) or not off: return lid if re.match(r'^[A-Z]{2,}\d', lid) else None  # promos « 079 » seules : trop ambiguës pour apprendre
    if not re.match(r'^\d+$', lid): return None
    return f'{lid}/{str(off).zfill(3) if len(lid) == 3 and re.match("^(sv|swsh|me|30th|S|M)", sid) else off}'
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
        async def one(l, c, t, sd):
            b = await get(c['image'] + '/high.webp')
            if not b: return
            try: im = Image.open(io.BytesIO(b)).convert('RGBA'); g = Image.new('RGBA', im.size, (128, 128, 128, 255)); im = np.asarray(Image.alpha_composite(g, im).convert('RGB').resize((FW, FH), Image.LANCZOS))[..., ::-1]
            except Exception: return
            f = f"{D}/{l}_{re.sub(r'[^A-Za-z0-9.-]', '_', c['id'])}.jpg"; cv2.imwrite(f, im[int(FH * Y0):], [1, 94]); items.append([f, l, c['id'], t, sd])
        jobs = []
        for l, n in (('fr', PER), ('en', PER * 2 // 3), ('ja', PER), ('zh-tw', PER // 4)):
            sets = {x['id']: x for x in await get(f'{T}/{l}/sets', True) or []}; cs = [c for c in await get(f'{T}/{l}/cards', True) or [] if c.get('image') and '/tcgp/' not in c['image']]; R.shuffle(cs); k = 0
            for c in cs:
                sid = c['id'].rsplit('-', 1)[0]; t = label(sid, c['localId'], (sets.get(sid, {}).get('cardCount') or {}).get('official'))
                if t and k < n: k += 1; jobs.append(one(l, c, t, side(sid, l)))
        await asyncio.gather(*jobs)
    print(len(items), 'bandes', flush=True); json.dump(items, open(D + '/meta.json', 'w'))
if not os.path.exists(D + '/meta.json'): asyncio.run(fetch())
ITEMS = [x for x in json.load(open(D + '/meta.json')) if all(ch in IDX for ch in x[3])]
import torch, torch.nn as nn, torch.nn.functional as F
cv2.setNumThreads(1); U = random.uniform; hold = lambda i: int(hashlib.md5(i.encode()).hexdigest(), 16) % 14 == 0
TR = [x for x in ITEMS if not hold(x[2])]; TE = [x for x in ITEMS if hold(x[2])]
exec('def photo(im):' + open('scripts/vision_train.py').read().split('def photo(im):')[1].split('def bg(')[0].replace('U(.3, 1.8)', 'U(.3, 1.3)').replace('[3, 5, 7]', '[3]').replace('U(.02, .35)*w/4', 'U(.02, .12)*w/4').replace("random.randint(30, 85)", "random.randint(50, 92)"))
FONTS = [p for p in glob.glob('/usr/share/fonts/truetype/**/*.ttf', recursive=True) if re.search(r'(DejaVuSans|LiberationSans|Lato|Carlito|OpenSans|Roboto)[^/]*(Bold|Italic|Regular|Black|Semibold|Medium|Condensed|Narrow|Sans)[^/]*\.ttf$|DejaVuSans\.ttf', p)]; fc = {}
def synth(im):  # numéro écrit par ordinateur dans une vraie bande vidée de son texte
    r = random.random(); n = random.randint(1, 280); o = random.choice([64, 66, 78, 86, 91, 94, 98, 100, 102, 111, 128, 131, 142, 149, 162, 165, 167, 181, 182, 189, 190, 193, 197, 198, 202, 217, 230, 236]); t = f'{n:03d}/{o:03d}' if r < .6 else f'{n}/{o}' if r < .85 else random.choice(['TG%02d/TG30', 'GG%02d/GG70', 'SWSH%03d', 'SM%03d', 'XY%02d']) % (n % (30 if r < .9 else 199) + 1)
    h, w = im.shape[:2]; im = cv2.blur(cv2.medianBlur(im, 21), (21, 21)); p = Image.fromarray(im[..., ::-1].copy()); d = ImageDraw.Draw(p); sz = random.randint(13, 22); k = (random.choice(FONTS), sz); fc.setdefault(k, ImageFont.truetype(*k)); x, y = U(.04, .2) * w, U(FH * (.905 - Y0), FH * (.965 - Y0)); dark = im[int(y):int(y) + 15, int(x):int(x) + 80].mean() > 105; ink = (12, 12, 12) if dark else (248, 248, 248)
    kw = dict(stroke_width=1, stroke_fill=(255, 255, 255) if dark else (0, 0, 0)) if random.random() < .35 else {}
    d.text((x, y), t, font=fc[k], fill=ink, **kw)
    if random.random() < .7: d.text((x + 90, y + U(-14, 14)), random.choice(['Illus. Mochizuki', '©2023 Pokémon', 'Nintendo/Creatures', '★', '●', 'RR', 'SAR']), font=fc[k], fill=ink)
    f = fc[k]; pos = [(x + (d.textlength(t[:i], font=f) + d.textlength(t[:i + 1], font=f)) / 2, y + sz * .6) for i in range(len(t))]  # centre de chaque caractère
    return np.asarray(p)[..., ::-1].copy(), t, pos
def strip(im, sd, aug=True, pos=None):
    j = .018 if aug else 0; x0, x1 = (0, WX) if sd == 0 else (1 - WX, 1); y0, y1 = YB - WY, YB
    if aug and random.random() < .7: k = U(.45, 1); h, w = im.shape[:2]; im = cv2.resize(cv2.resize(im, None, fx=k, fy=k, interpolation=cv2.INTER_AREA), (w, h), interpolation=cv2.INTER_LINEAR)
    dx, dy = U(-j, j), U(-j, j); q = np.float32([[(x + dx + U(-j, j) * .4) * FW, (y + dy + U(-j, j) * .4 - Y0) * FH] for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))])
    M = cv2.getPerspectiveTransform(q, np.float32([[0, 0], [SW, 0], [SW, SH], [0, SH]])); o = cv2.warpPerspective(im, M, (SW, SH), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    g = cv2.cvtColor(photo(o) if aug else o, cv2.COLOR_BGR2GRAY)
    return g if pos is None else (g, cv2.perspectiveTransform(np.float32(pos)[None], M)[0, :, 0])
def columns(t, xs):  # classe attendue pour chaque colonne de sortie (-1 : peu importe)
    c = np.zeros(SW // 2, np.int64); w = max(2., (xs[-1] - xs[0]) / max(1, len(xs) - 1) / 2)
    for ch, x in zip(t, xs):
        x = x / 2; a, b = int(round(x - w * .5)), int(round(x + w * .5)); c[max(0, a):max(0, b + 1)] = -1
        k = int(round(x - .5)); c[max(0, k):max(0, k + 1)] = IDX[ch]
    return torch.from_numpy(c)
def T_(g): g = g.astype(np.float32); return torch.from_numpy((g - g.mean()) / (g.std() + 12))[None]
EP = torch.zeros(1).share_memory_()
class DS(torch.utils.data.IterableDataset):
    def __iter__(self):
        s = torch.initial_seed() % 2**31; random.seed(s); np.random.seed(s); by = {}
        for x in TR: by.setdefault(x[2].rsplit('-', 1)[0], []).append(x)
        ks = list(by)
        while True:
            x = random.choice(by[random.choice(ks)] if random.random() < .4 else TR); im = cv2.imread(x[0]); e = float(EP[0]); sy = random.random() < max(.12, .85 - 2.5 * e); easy = e < .06 and random.random() < .7
            cl = torch.full((SW // 2,), -1)
            if sy: im, t, ps = synth(im); g, xs = strip(im, 0, not easy, ps); cl = columns(t, xs)
            else: t = x[3]; g = strip(im, x[4], not easy)
            yield T_(g), torch.tensor([IDX[c] for c in t] + [0] * (12 - len(t))), len(t), int(sy), cl
def cb(i, o, s=1): return nn.Sequential(nn.Conv2d(i, o, 3, s, 1, bias=False), nn.BatchNorm2d(o), nn.ReLU(inplace=True))
class Net(nn.Module):
    def __init__(s):
        super().__init__(); s.f = nn.Sequential(cb(1, 24, 2), cb(24, 32), cb(32, 48, (2, 1)), cb(48, 48), cb(48, 64, (2, 1)), cb(64, 64), cb(64, 96, (2, 1)), cb(96, 96)); s.h = nn.Sequential(nn.Conv2d(96, 160, (6, 3), padding=(0, 1), bias=False), nn.BatchNorm2d(160), nn.ReLU(inplace=True)); s.c = nn.Sequential(nn.Conv1d(160, 160, 7, padding=3, bias=False), nn.BatchNorm1d(160), nn.ReLU(inplace=True), nn.Conv1d(160, 160, 7, padding=3, bias=False), nn.BatchNorm1d(160), nn.ReLU(inplace=True)); s.o = nn.Conv1d(160, len(CH) + 1, 1)
    def forward(s, x): return s.o(s.c(s.h(s.f(x))[:, :, 0])).transpose(1, 2).log_softmax(-1)  # n × 160 × 39
def dec(p): a = p.argmax(-1); return ''.join(CH[c - 1] for i, c in enumerate(a) if c and (i == 0 or a[i - 1] != c))
if __name__ == '__main__':
    WG = torch.ones(len(CH) + 1); WG[0] = .15; test = '--test' in sys.argv; net = Net(); print(sum(p.numel() for p in net.parameters()), 'paramètres,', len(TR), 'cartes,', len(FONTS), 'polices'); BS = 48; dl = iter(torch.utils.data.DataLoader(DS(), batch_size=BS, num_workers=1 if test else 4, prefetch_factor=4)); opt = torch.optim.AdamW(net.parameters(), lr=1e-3, weight_decay=.01); t0 = time.time(); step = 0; run = [4., 4.]
    while (e := (time.time() - t0) / 60 / MINUTES) < 1:
        EP[0] = e if not test else 0
        for g in opt.param_groups: g['lr'] = 1.5e-3 * min(1, step / 200) * (.5 + .5 * math.cos(math.pi * e)) + 1e-6
        x, y, n, sy, cl = next(dl); p = net(x); l = F.ctc_loss(p.transpose(0, 1), y, torch.full((len(x),), p.shape[1]), n, reduction='none', zero_infinity=True) / n
        for k in (0, 1):
            if (sy == k).any(): run[k] = run[k] * .98 + l[sy == k].mean().item() * .02
        ce = F.nll_loss(p.transpose(1, 2), cl, WG, ignore_index=-1) if (sy == 1).any() else 0
        # Début : position des caractères (numéros écrits) ; puis lecture libre sur les vraies cartes
        l = l * torch.where(sy == 1, .3, min(1., max(.05, e * 12)))
        if e > .4: l = l.sort().values[:-max(1, len(l) // 25)]  # étiquettes douteuses ignorées
        opt.zero_grad(); (l.mean() + ce * max(.2, 2 - 6 * e)).backward(); nn.utils.clip_grad_norm_(net.parameters(), 3); opt.step(); step += 1
        if step % (20 if test else 300) == 0: print(f'{step} {e:.2f} perte vraies {run[0]:.3f} écrites {run[1]:.3f} {step*BS/(time.time()-t0):.0f} img/s', flush=True)
        if not test and .12 < e < .2 and run[1] > 1: print('Le réseau ne démarre pas, arrêt'); sys.exit(1)
    net.eval(); random.seed(5); np.random.seed(5)
    with torch.no_grad():
        for l in ('fr', 'en', 'ja', 'zh-tw'):
            for sd in (0, 1):
                for lab, aug in (('nettes', False), ('abîmées', True)):
                    xs = [x for x in TE if x[1] == l and x[4] == sd]; xs = random.sample(xs, min(300, len(xs)))
                    if len(xs) < 20: continue
                    o = torch.cat([net(torch.stack([T_(strip(cv2.imread(x[0]), sd, aug)) for x in xs[i:i+50]])) for i in range(0, len(xs), 50)]).numpy(); d = [dec(q) for q in o]; bad = [(x[2], x[3], y) for x, y in zip(xs, d) if x[3] != y]
                    print(f'BILAN numéro {l} {"gauche" if sd == 0 else "droite"} {lab} : exact {1-len(bad)/len(xs):.3f} ; numéro sans total {np.mean([x[3].split("/")[0] == y.split("/")[0] for x, y in zip(xs, d)]):.3f} ; erreurs {bad[:6]}')
    torch.save(net.state_dict(), OUT + '/num.pt'); torch.onnx.export(net, torch.zeros(1, 1, SH, SW), OUT + '/num.onnx', input_names=['x'], output_names=['y'], opset_version=17, dynamo=False)
