# Test de la chaîne complète (coins → illustration → numéro → décision) sur des cartes jamais vues à l'entraînement.
# 5 images abîmées par carte, posée sur un fond quelconque, comme devant la caméra. Mêmes règles que vision-worker.js et app.js.
import asyncio, glob, hashlib, io, json, math, os, random, re, sys
import cv2, numpy as np, onnxruntime as ort
from PIL import Image
V = 'data/vision/'; J = json.load(open(V + 'cards.json')); C = [c[0] for c in J['cards']]; NAME = [str(c[1]) for c in J['cards']]; OFF = J['off']; E = np.fromfile(V + 'emb.bin', np.int8).reshape(-1, 128) / J['scale']; E = E.astype(np.float32); BASE = np.array([c[0] for c in C])
o = ort.SessionOptions(); o.intra_op_num_threads = 4; S = {m: ort.InferenceSession(V + m + '.onnx', o) for m in ('loc', 'emb', 'num')}; EW, EH = J['dim']['emb']
MAX = int(sys.argv[1]); BG = glob.glob('/tmp/val2017/*.jpg'); D = '/tmp/hi'; os.makedirs(D, exist_ok=True)
K = sorted(C); HE = {K[i] for i in np.random.RandomState(7).choice(len(K), 2500, replace=False)}  # jamais vues par le modèle d'illustration
# Cartes jamais vues par le lecteur de numéro (même découpage que vision_num.py) ; part n sur 4
hold = [k for k in K if int(hashlib.md5(k[2:].encode()).hexdigest(), 16) % 14 == 0][int(sys.argv[2])::4][:MAX]
async def fetch():
    import aiohttp
    sem = asyncio.Semaphore(12)
    async with aiohttp.ClientSession(headers={'User-Agent': 'PokeLoupe-vision-robot (personal collection app; github.com/tokyoto57/pokeloupe)'}) as s:
        im = {}
        for l, b in (('en', 'f'), ('fr', 'f'), ('ja', 'j')):
            async with s.get(f'https://api.tcgdex.net/v2/{l}/cards') as r:
                for c in await r.json():
                    if c.get('image'): im[b + ':' + c['id']] = c['image'] + '/high.webp'
        async def one(k):
            try:
                async with sem, s.get(im[k]) as r:
                    if r.status == 200: Image.open(io.BytesIO(await r.read())).convert('RGBA').resize((640, 892), Image.LANCZOS).save(f"{D}/{re.sub('[^A-Za-z0-9.-]', '_', k)}.png")
            except Exception: pass
        await asyncio.gather(*(one(k) for k in hold if k in im))
asyncio.run(fetch())
U = random.uniform; exec('def photo(im):' + open('scripts/vision_train.py').read().split('def photo(im):')[1].split('def bg(')[0].replace('U(.3, 1.8)', 'U(.3, 1.7)').replace('U(.02, .35)*w/4', 'U(.02, .25)*w/4'))
T = lambda a: (a[..., ::-1].transpose(2, 0, 1)[None].astype(np.float32) / 127.5 - 1); sq = lambda w, h: np.float32([[0, 0], [w, 0], [w, h], [0, h]])
def rect(im, q, w, h, k=2): return cv2.resize(cv2.warpPerspective(im, cv2.getPerspectiveTransform(np.float32(q), sq(w * k, h * k)), (w * k, h * k)), (w, h), interpolation=cv2.INTER_AREA)
CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ/-'
def side(b, s): return (0 if re.match('^(S|SV|M|MC|SM|CS|SC|AC|SN)', s) else 1) if b == 'j' else (0 if re.match('^(sv|swsh|sm|me|30th|cel25|det)', s) else 1)
def printed(k):
    b, (sid, lid) = k[0], k[2:].rsplit('-', 1); lid = lid.upper()
    if sid in ('30th-c', 'cel25cc', 'cel25c'): return None
    g = re.match(r'^(TG|GG)\d+$', lid)
    if g: return [f"{lid}/{'TG30' if g.group(1) == 'TG' else 'GG70'}"]
    if not re.match(r'^\d+$', lid): return [lid] if re.match(r'^[A-Z]{2,}\d+$', lid) and sid.endswith('p') else None
    f = OFF[b].get(sid)
    if not f or re.search(r'(^|\W|[a-z])p$|-P$|^mc|^tk|^2\d{3}|^fut|^pop', sid, re.I): return ['~' + lid]
    n = str(int(lid)); return list({f'{lid}/{f}', f'{lid}/{str(f).zfill(3)}', f'{n}/{f}', f'{n.zfill(3)}/{str(f).zfill(3)}'})
def ctc(P, t):
    L = [0]
    for c in t: L += [CH.index(c) + 1, 0]
    L = np.array(L); a = np.full(len(L), -1e9); a[0] = P[0, 0]; a[1] = P[0, L[1]]; sk = np.zeros(len(L), bool); sk[2:] = (L[2:] != 0) & (L[2:] != L[:-2])
    for p in P[1:]: b = np.logaddexp(a, np.r_[-1e9, a[:-1]]); b = np.where(sk, np.logaddexp(b, np.r_[-1e9, -1e9, a[:-2]]), b); a = b + p[L]
    return np.logaddexp(a[-1], a[-2])
def look(im, b, usenum):
    h, w = im.shape[:2]; r = S['loc'].run(None, {'x': T(cv2.resize(im, (160, 224), interpolation=cv2.INTER_AREA))})[0][0]
    if r[8] < 0: return [], []
    q = r[:8].reshape(4, 2) * [w, h]; s = E @ S['emb'].run(None, {'x': T(rect(im, q, EW, EH))})[0][0]; s = np.where(BASE == b, s, -9); top = [[int(i), float(s[i])] for i in np.argsort(-s)[:30]]; vis = [list(x) for x in top[:6]]
    if top[0][1] < .5 or not (top[0][1] - top[1][1] < .12 or top[0][1] < .68): return vis, vis
    use = [x for x in top if x[1] > top[0][1] - .16]; R = {}
    M = cv2.getPerspectiveTransform(sq(1, 1), np.float32(q))
    for sd in {side(b, C[x[0]][2:].rsplit('-', 1)[0]) for x in use}:
        x0, x1 = (.55, 1) if sd else (0, .45); g = cv2.cvtColor(rect(im, cv2.perspectiveTransform(np.float32([[[x0, .89], [x1, .89], [x1, .99], [x0, .99]]]), M)[0], 320, 96, 1), cv2.COLOR_BGR2GRAY).astype(np.float32)
        P = S['num'].run(None, {'x': ((g - g.mean()) / (g.std() + 12))[None, None]})[0][0]; a = P.argmax(1); t = ''.join(CH[c - 1] for i, c in enumerate(a) if c and (i == 0 or a[i-1] != c)); lp = P.max(1).sum()
        if re.match(r'^([A-Z]{0,4}\d{1,3}/[A-Z]{0,2}\d{2,3}|[A-Z]{2,4}\d{2,3})$', t) and lp > -2.5: R[sd] = (P, lp)
    for x in use:
        k = C[x[0]]; r2 = R.get(side(b, k[2:].rsplit('-', 1)[0])); tx = printed(k)
        if r2 and tx: x[1] -= min(.16, .02 * (12 if tx[0][0] == '~' else min(12, max(0, r2[1] - max(ctc(r2[0], t) for t in tx)))))
    return vis, sorted(top, key=lambda x: -x[1])[:6]
good = lambda l: bool(l) and (l[0][1] >= .64 or (l[0][1] >= .55 and l[0][1] - l[1][1] >= .045))
def decide(fr):  # règle de app.js
    votes = []
    for l in fr:
        votes.append(l if good(l) else None); vs = [dict(map(tuple, v)) for v in votes if v]
        if not votes[-1]: continue
        sm = {}
        for v in vs:
            for i, x in v.items(): sm[i] = sm.get(i, 0) + x
        rk = sorted(sm.items(), key=lambda x: -x[1]); n = len(vs); best = rk[0][0]; lead = sum(max(v.values()) - v.get(best, 0) < .035 for v in vs); r2 = rk[1][1] if len(rk) > 1 else 0
        if lead >= (2 if rk[0][1] / n >= .68 and (rk[0][1] - r2) / n >= .08 else 3) and good([[i, x / n] for i, x in rk[:2]] + [[0, 0]]) and max(vs[-1].values()) - vs[-1].get(best, 0) < .035: return best
    return None
random.seed(3); np.random.seed(3); res = {}; bad = []
for n, k in enumerate(hold):
    f = f"{D}/{re.sub('[^A-Za-z0-9.-]', '_', k)}.png"
    if not os.path.exists(f): continue
    a = cv2.imread(f, cv2.IMREAD_UNCHANGED); W, H = 720, 1008; w = U(.55, .9) * W; ang = random.gauss(0, 4); bi = cv2.imread(random.choice(BG)); s0 = max(W / bi.shape[1], H / bi.shape[0]); bi = cv2.resize(bi, None, fx=s0 * 1.02, fy=s0 * 1.02)[:H, :W]; fr = []
    for _ in range(5):
        c, s1 = math.cos(math.radians(ang + U(-2, 2))), math.sin(math.radians(ang)); p = np.array([[-.5, -.698], [.5, -.698], [.5, .698], [-.5, .698]]) * w; p = p @ np.array([[c, s1], [-s1, c]]) + [W / 2 + U(-25, 25), H / 2 + U(-25, 25)] + np.random.uniform(-.02, .02, (4, 2)) * w
        M = cv2.getPerspectiveTransform(sq(640, 892), np.float32(p)); x = cv2.warpPerspective(a[..., :3], M, (W, H), flags=cv2.INTER_AREA); m = cv2.warpPerspective(a[..., 3], M, (W, H))[..., None] / 255.; fr.append(look(photo((x * m + bi * (1 - m)).astype(np.uint8)), k[0], True))
    i = C.index(k)
    for z, lab in ((0, 'sans numéro'), (1, 'avec numéro')):
        d = decide([v[z] for v in fr]); o1 = [v[z][0][0] if v[z] else -1 for v in fr]; e = 'rien' if d is None else 'exact' if d == i else 'autre édition' if NAME[d] == NAME[i] else 'autre carte'
        r = res.setdefault((k[0] + ('*' if k in HE else ''), lab), {}); r[e] = r.get(e, 0) + 1; r['img'] = r.get('img', 0) + 5; r['img1'] = r.get('img1', 0) + o1.count(i)
        if z and e not in ('exact', 'rien'): bad.append((k, NAME[i], C[d], NAME[d]))
    if n % 400 == 399: print(n + 1, res, flush=True)
for (b, lab), r in sorted(res.items()):
    print('COMPTE', json.dumps([b, lab, r], ensure_ascii=False))
    n = sum(v for e, v in r.items() if not e.startswith('img')); a = n - r.get('rien', 0)
    print(f"BILAN chaîne {b} {lab} : {n} cartes ; réponse {a/n:.3f} ; parmi les réponses : exact {r.get('exact', 0)/a:.4f}, autre édition {r.get('autre édition', 0)/a:.4f}, autre carte {r.get('autre carte', 0)/a:.4f} ; une seule image exacte {r['img1']/r['img']:.3f}")
print('BILAN erreurs', len(bad), bad[:45])

