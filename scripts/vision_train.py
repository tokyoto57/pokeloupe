# Robot PokéLoupe, reconnaissance visuelle, étape 2 : entraînement de deux petits réseaux (exécutés ensuite sur le téléphone)
#   loc : trouve les 4 coins de la carte dans l'image de la caméra (+ présence d'une carte)
#   emb : transforme la carte redressée en empreinte de 128 nombres, comparée à celles de toutes les cartes connues
# Les images de référence sont abîmées au hasard (reflets, holo, flou, sleeve, angle, lumière) pour apprendre à les ignorer.
import glob, json, math, os, random, sys, time
import cv2, numpy as np, torch, torch.nn as nn, torch.nn.functional as F, timm
cv2.setNumThreads(1)
MODE, REF, OUT, MINUTES = sys.argv[1], sys.argv[2], sys.argv[3], float(sys.argv[4])
BG = sorted(glob.glob(sys.argv[5] + '/*.jpg')) if len(sys.argv) > 5 else []
os.makedirs(OUT, exist_ok=True)
meta = json.load(open(REF + '/meta.json')); KEYS = sorted(meta)
RW, RH = 160, 222
R = np.lib.format.open_memmap('/tmp/ref.npy', 'w+', np.uint8, (len(KEYS), RH, RW, 3)) if not os.path.exists('/tmp/ref.npy') else np.load('/tmp/ref.npy', mmap_mode='r')
if R.flags.writeable:
    for i, k in enumerate(KEYS): R[i] = cv2.imread(f'{REF}/{meta[k][0]}')
rng0 = np.random.RandomState(7); hold = np.zeros(len(KEYS), bool); hold[rng0.choice(len(KEYS), min(2500, len(KEYS)//10), replace=False)] = True
U = random.uniform
MASK = np.zeros((RH, RW), np.uint8); r = 8
cv2.rectangle(MASK, (r, 0), (RW-r-1, RH-1), 255, -1); cv2.rectangle(MASK, (0, r), (RW-1, RH-r-1), 255, -1)
for c in ((r, r), (RW-r-1, r), (r, RH-r-1), (RW-r-1, RH-r-1)): cv2.circle(MASK, c, r, 255, -1)

def photo(im):  # im uint8 BGR -> uint8, défauts d'une vraie photo
    h, w = im.shape[:2]; x = im.astype(np.float32) / 255
    if random.random() < .45:  # brillance holo : dégradé arc-en-ciel
        a = U(0, math.pi); yy, xx = np.mgrid[0:h, 0:w].astype(np.float32); t = (xx*math.cos(a) + yy*math.sin(a)) / w * U(1, 5) + U(0, 6)
        rb = np.stack([np.sin(t*2 + p) * .5 + .5 for p in (0, 2.1, 4.2)], -1); m = (np.sin(t*U(.5, 2)) * .5 + .5)[..., None] * U(.05, .5)
        if random.random() < .4: m = m * (cv2.resize(np.random.rand(h//2, w//2).astype(np.float32), (w, h))[..., None] * 1.6)
        x = 1 - (1 - x) * (1 - rb * m) if random.random() < .6 else x * (1 - m) + rb * m
    if random.random() < .35: v = U(.03, .35); x = x * (1 - v) + v * U(.6, 1)  # voile de la sleeve
    for _ in range(random.choice([0, 0, 1, 1, 2, 3])):  # reflets
        g = np.zeros((h//4, w//4), np.float32); cv2.ellipse(g, (int(U(0, w//4)), int(U(0, h//4))), (max(1, int(U(.02, .35)*w/4)), max(1, int(U(.02, .5)*h/4))), U(0, 180), 0, 360, 1, -1)
        g = cv2.GaussianBlur(g, (0, 0), U(.5, 6)); x = x + cv2.resize(g, (w, h))[..., None] * U(.15, 1)
    if random.random() < .4:  # ombre
        a = U(0, 2*math.pi); yy, xx = np.mgrid[0:h, 0:w].astype(np.float32); t = ((xx/w-.5)*math.cos(a) + (yy/h-.5)*math.sin(a)) * U(1, 8) + U(-1, 1); x = x * (1 - U(.1, .6) / (1 + np.exp(-t * 3)))[..., None]
    x = np.clip(x, 0, 1) ** U(.65, 1.5); x = (x - .5) * U(.65, 1.25) + .5 + U(-.15, .15)
    x = x * np.array([U(.8, 1.2) for _ in range(3)], np.float32)
    if random.random() < .5: x = cv2.GaussianBlur(x, (0, 0), U(.3, 1.8))
    if random.random() < .2:
        n = random.choice([3, 5, 7]); k = np.zeros((n, n), np.float32); k[n//2] = 1/n; k = cv2.warpAffine(k, cv2.getRotationMatrix2D((n/2-.5, n/2-.5), U(0, 180), 1), (n, n)); x = cv2.filter2D(x, -1, k / max(k.sum(), .1))
    x = x + np.random.randn(h, w, 3).astype(np.float32) * U(0, .05)
    x = (np.clip(x, 0, 1) * 255).astype(np.uint8)
    if random.random() < .3: x = cv2.imdecode(cv2.imencode('.jpg', x, [1, random.randint(30, 85)])[1], 1)
    return x

def bg(w, h):
    if BG and random.random() < .85:
        im = cv2.imread(random.choice(BG))
        if im is not None:
            H, W = im.shape[:2]; s = U(.4, 1); cw = int(min(W, H * w / h) * s); ch = int(cw * h / w); y, x0 = random.randint(0, H-ch), random.randint(0, W-cw)
            return cv2.resize(im[y:y+ch, x0:x0+cw], (w, h), interpolation=cv2.INTER_AREA)
    c = np.array([U(0, 255) for _ in range(3)]); n = random.choice([2, 8, 40]); t = cv2.resize(np.random.rand(n, n, 1).astype(np.float32), (w, h)); return np.clip(c + (t[..., None] - .5) * U(0, 120), 0, 255).astype(np.uint8)

EW, EH = map(int, os.environ.get('EMB', '128x176').split('x')); LW, LH = 160, 224; ARCH = os.environ.get('ARCH', 'mobilenetv3_small_100')
SRC = np.float32([[0, 0], [RW, 0], [RW, RH], [0, RH]])
def clean(i): return cv2.resize(np.asarray(R[i]), (EW, EH), interpolation=cv2.INTER_AREA)
def crop_aug(i):
    s = U(-.035, .035); j = .035 if random.random() < .8 else .07
    q = np.float32([[(cx + (cx-.5)*2*s + U(-j, j)) * EW, (cy + (cy-.5)*2*s + U(-j, j)) * EH] for cx, cy in ((0, 0), (1, 0), (1, 1), (0, 1))])
    M = cv2.getPerspectiveTransform(SRC, q); im = cv2.warpPerspective(np.asarray(R[i]), M, (EW, EH), flags=cv2.INTER_AREA); m = cv2.warpPerspective(MASK, M, (EW, EH))[..., None] / 255.
    return photo((im * m + bg(EW, EH) * (1 - m)).astype(np.uint8))
def paste(canvas, i, q, sleeve):
    if sleeve:
        c = q.mean(0); e = U(1.03, 1.16); qq = (c + (q - c) * e).astype(np.int32); ov = canvas.copy(); cv2.fillConvexPoly(ov, qq, [U(120, 255)]*3); a = U(.05, .4); canvas[:] = cv2.addWeighted(ov, a, canvas, 1-a, 0)
        if random.random() < .7: cv2.polylines(canvas, [qq], True, [U(60, 255)]*3, 1, cv2.LINE_AA)
    M = cv2.getPerspectiveTransform(SRC, q); im = cv2.warpPerspective(np.asarray(R[i]), M, (LW, LH), flags=cv2.INTER_AREA); m = cv2.warpPerspective(MASK, M, (LW, LH))[..., None] / 255.
    canvas[:] = (im * m + canvas * (1 - m)).astype(np.uint8)
def quad(cx, cy, w, rot, persp):
    h = w * 88 / 63; p = np.array([[-w/2, -h/2], [w/2, -h/2], [w/2, h/2], [-w/2, h/2]]); p = p + np.random.uniform(-persp, persp, (4, 2)) * w; c, s = math.cos(rot), math.sin(rot); return np.float32(p @ np.array([[c, s], [-s, c]]) + [cx, cy])
def scene(i):
    cv = bg(LW, LH); w = U(.42, 1.0) * LW; pos = random.random() > .15; rot = random.gauss(0, .1); cx, cy = LW*U(.4, .6), LH*U(.4, .6); sl = random.random() < .5
    if random.random() < .35:  # autres cartes autour (posées à côté)
        for _ in range(random.randint(1, 3)): a = U(0, 2*math.pi); d = U(1.15, 1.6) * w; paste(cv, random.randrange(len(KEYS)), quad(cx + d*math.cos(a), cy + d*1.4*math.sin(a), w*U(.85, 1.1), U(-.5, .5), .02), sl) if pos else None
    q = quad(cx, cy, w, rot, .05)
    if pos: paste(cv, i, q, sl)
    return photo(cv), np.concatenate([(q / [LW, LH]).reshape(-1), [float(pos)]]).astype(np.float32)

def T(a): return torch.from_numpy(np.ascontiguousarray(a[..., ::-1])).permute(2, 0, 1).float() / 127.5 - 1
names = {}
for n, k in enumerate(KEYS): names.setdefault(str(meta[k][1]).split(' ')[0].split('-')[0], []).append(n)
NEI = None
if MODE == 'emb' and os.path.exists('data/vision/cards.json'):
    vc = json.load(open('data/vision/cards.json'))['cards']; VE = np.fromfile('data/vision/emb.bin', np.int8).reshape(-1, 128).astype(np.float32); VE /= np.linalg.norm(VE, axis=1, keepdims=True); pos = {k: n for n, k in enumerate(KEYS)}; NEI = {}
    for s0 in range(0, len(vc), 1000):
        S = VE[s0:s0+1000] @ VE.T
        for a, row in enumerate(np.argpartition(-S, 24, 1)[:, :24]):
            i = pos.get(vc[s0+a][0])
            if i is not None: NEI[i] = [pos[vc[x][0]] for x in row if vc[x][0] in pos and x != s0+a and S[a, x] < .997 and not hold[pos[vc[x][0]]]]
    print('voisines difficiles :', len(NEI), flush=True)
class DS(torch.utils.data.IterableDataset):
    def __iter__(self):
        s = torch.initial_seed() % 2**31; random.seed(s); np.random.seed(s)
        tr = np.flatnonzero(~hold)
        while True:
            i = int(random.choice(tr))
            if MODE == 'loc': im, y = scene(i); yield T(im), torch.from_numpy(y), 0
            else:
                yield T(crop_aug(i)), T(clean(i)), i
                l = [x for x in names[str(meta[KEYS[i]][1]).split(' ')[0].split('-')[0]] if not hold[x] and x != i]
                if NEI and NEI.get(i):
                    for i in random.sample(NEI[i], min(2, len(NEI[i]))): yield T(crop_aug(i)), T(clean(i)), i
                elif l: i = random.choice(l); yield T(crop_aug(i)), T(clean(i)), i
class Net(nn.Module):
    def __init__(s, w, h, ch, out):
        super().__init__(); s.b = timm.create_model(ARCH, pretrained=True, num_classes=0, global_pool='')
        with torch.no_grad(): f = s.fe(torch.zeros(2, 3, h, w))
        s.c = nn.Sequential(nn.Conv2d(f.shape[1], ch, 1, bias=False), nn.BatchNorm2d(ch), nn.Hardswish()); s.l = nn.Linear(ch * f.shape[2] * f.shape[3], out)
    def fe(s, x): return s.b.blocks(s.b.bn1(s.b.conv_stem(x)))
    def forward(s, x): return s.l(s.c(s.fe(x)).flatten(1))
class Emb(Net):
    def forward(s, x): return F.normalize(super().forward(x), dim=1)
net = Net(LW, LH, 48, 9) if MODE == 'loc' else Emb(EW, EH, 48, 128)
if MODE == 'loc': net.l.bias.data = torch.tensor([.2, .2, .8, .2, .8, .8, .2, .8, 0.])
BS = 64 if MODE == 'loc' else 160
dl = iter(torch.utils.data.DataLoader(DS(), batch_size=BS, num_workers=4, prefetch_factor=4))
tau = nn.Parameter(torch.tensor(math.log(14.)))
opt = torch.optim.AdamW([{'params': net.parameters()}, {'params': [tau], 'weight_decay': 0}], lr=1e-3, weight_decay=.02)
t0 = time.time(); step = 0; run = None
while (e := (time.time() - t0) / 60 / MINUTES) < 1:
    lr = 1.5e-3 * min(1, step / 300) * (.5 + .5 * math.cos(math.pi * e)) + 1e-6
    for g in opt.param_groups: g['lr'] = lr
    a, b, ix = next(dl)
    if MODE == 'loc':
        o = net(a); p = b[:, 8] > .5; loss = F.smooth_l1_loss(o[p, :8], b[p, :8], beta=.02) * 10 + .2 * F.binary_cross_entropy_with_logits(o[:, 8], b[:, 8])
    else:
        z = net(torch.cat([a, b])); q, k = z.chunk(2); s = q @ k.T * tau.exp().clamp(max=60); same = (ix[:, None] == ix[None]) & ~torch.eye(len(ix), dtype=bool); s = s.masked_fill(same, -1e4); y = torch.arange(len(ix)); loss = (F.cross_entropy(s, y) + F.cross_entropy(s.T, y)) / 2
    opt.zero_grad(); loss.backward(); nn.utils.clip_grad_norm_(net.parameters(), 2); opt.step(); step += 1; run = loss.item() if run is None else run * .98 + loss.item() * .02
    if step % 200 == 0: print(f'{step} {e:.2f} perte {run:.4f} {step*BS/(time.time()-t0):.0f} img/s', flush=True)
net.eval(); random.seed(1); np.random.seed(1)
with torch.no_grad():
    if MODE == 'loc':
        er, pr = [], []
        for _ in range(40):
            xs = [scene(int(i)) for i in random.choices(list(np.flatnonzero(hold)), k=64)]; o = net(torch.stack([T(x) for x, _ in xs])).numpy(); y = np.stack([v for _, v in xs]); p = y[:, 8] > .5
            er += list(np.abs(o[p, :8] - y[p, :8]).max(1)); pr += list((o[:, 8] > 0) == p)
        print('BILAN loc : erreur max des coins, médiane %.4f, p90 %.4f, p97 %.4f ; présence juste %.3f' % (*np.percentile(er, [50, 90, 97]), np.mean(pr)))
    else:
        G = torch.cat([net(torch.stack([T(clean(i)) for i in range(s, min(s+256, len(KEYS)))])) for s in range(0, len(KEYS), 256)]).numpy(); np.save(OUT + '/emb_f32.npy', G)
        for lab, pool in (('jamais vues', np.flatnonzero(hold)), ('vues', np.flatnonzero(~hold))):
            ids = rng0.choice(pool, 2000, replace=False); Q = torch.cat([net(torch.stack([T(crop_aug(int(i))) for i in ids[s:s+200]])) for s in range(0, 2000, 200)]).numpy(); S = Q @ G.T; top = np.argsort(-S, 1)[:, :5]
            base = np.array([KEYS[i][0] for i in range(len(KEYS))]); Sf = np.where(base[None] == base[ids][:, None], S, -9); t1 = Sf.argmax(1); nm = np.array([str(meta[k][1]) for k in KEYS])
            srt = np.sort(Sf, 1); ok = t1 == ids
            print(f'BILAN emb cartes {lab} : 1re {np.mean(top[:,0]==ids):.3f}, top5 {np.mean((top==ids[:,None]).any(1)):.3f} ; même langue : 1re {ok.mean():.3f}, même nom {np.mean(nm[t1]==nm[ids]):.3f} ; score juste p5 {np.percentile(srt[ok,-1],5):.3f} ; écart juste p10 {np.percentile((srt[:,-1]-srt[:,-2])[ok],10):.3f} ; faux : score p90 {np.percentile(srt[~ok,-1],90) if (~ok).any() else 0:.3f}')
x = torch.zeros(1, 3, *((LH, LW) if MODE == 'loc' else (EH, EW)))
torch.onnx.export(net, x, f'{OUT}/{MODE}.onnx', input_names=['x'], output_names=['y'], opset_version=17, dynamic_axes={'x': {0: 'n'}, 'y': {0: 'n'}}, dynamo=False)
json.dump(KEYS, open(OUT + '/keys.json', 'w'))
