# Robot PokéLoupe : relie chaque carte en chinois simplifié à son produit Cardmarket (vrai prix chinois, pas celui d'une autre langue).
# Cardmarket ne publie ni nom d'extension ni numéro : on retrouve l'extension par la liste de ses Pokémon, puis les cartes dans l'ordre.
# Une extension ou une carte douteuse n'est pas reliée (mieux vaut « pas de prix » qu'un faux prix).  Sortie : history/cn/market.json { "<code>-<numéro>": produit }
import collections, glob, json, os, re, urllib.request
import numpy as np
UA = {'User-Agent': 'PokeLoupe-price-robot (personal collection app; github.com/tokyoto57/pokeloupe)'}
get = lambda u: json.loads(urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=180).read())
S3 = 'https://downloads.s3.cardmarket.com/productCatalog/'
P = get(S3 + 'productList/products_singles_6.json')['products']; G = {g['idProduct']: g for g in get(S3 + 'priceGuide/price_guide_6.json')['priceGuides']}
MP = get('https://raw.githubusercontent.com/tokyoto57/pokeloupe/prix/map.json'); known = {v[0] for k, v in MP.items() if k[0] != 'c' and v[0]}
X = collections.defaultdict(list)
for p in P: X[p['idExpansion']].append(p)
X = {e: sorted(v, key=lambda p: p['idProduct']) for e, v in X.items() if sum(p['idProduct'] in known for p in v) < len(v) * .5}
DN = json.load(open('data/dex-names.json'))['en']; norm = lambda s: re.sub(r'[^a-z0-9]', '', s.lower().replace('♀', 'f').replace('♂', 'm').replace('é', 'e'))
SP = sorted({norm(n) for n in DN if n}, key=len, reverse=True)
def species(n):
    n = norm(n.split('[')[0]); return next((s for s in SP if len(s) > 2 and s in n), None)
kind = lambda n: next((k for k, r in (('VMAX', r'V-?MAX'), ('VSTAR', r'V-?STAR'), ('GX', r'GX'), ('ex', r'ex\b|ex$|EX'), ('V', r'V$|V ')) if re.search(r, n)), '')
tr = lambda n: 't:' + norm(re.sub(r'\(.*', '', n.split('[')[0]))
XS = {e: [(species(p['name']) if '[' in p['name'] else tr(p['name']), kind(p['name'].split('[')[0].strip()), p) for p in v] for e, v in X.items()}; XB = {e: collections.Counter(s for s, _, _ in v if s) for e, v in XS.items()}
# Nom anglais des Dresseurs : celui de l'illustration jumelle européenne (empreintes de data/vision)
VC = json.load(open('data/vision/cards.json')); VK = [c[0] for c in VC['cards']]; VE = np.fromfile('data/vision/emb.bin', np.int8).reshape(-1, 128).astype(np.float32) / VC['scale']
EN = {c['id']: c['name'] for c in get('https://api.tcgdex.net/v2/en/cards')}; fi = [i for i, k in enumerate(VK) if k[0] == 'f' and k[2:] in EN]; FE = VE[fi]
ci = [i for i, k in enumerate(VK) if k[0] == 'c']; TW = {}
for a in range(0, len(ci), 500):
    q = VE[ci[a:a+500]] @ FE.T
    for i, j, v in zip(ci[a:a+500], q.argmax(1), q.max(1)): TW[VK[i][2:]] = (EN[VK[fi[j]][2:]], float(v))
ATT = json.load(open('/tmp/cn_att.json')) if os.path.exists('/tmp/cn_att.json') else {}
natt = lambda p: len([a for a in p['name'].split('[')[1].rstrip(']').split('|') if a.strip() and not re.fullmatch(r'[A-Z]{2,4}\w?', a.strip())]) if '[' in p['name'] else 0
RH = {'AR', 'SR', 'SAR', 'UR', 'CHR', 'CSR', 'SSR', 'HR'}
out = {}; rows = []; best = {}
import datetime
day = lambda s: datetime.date.fromisoformat(s[:10]).toordinal() if s and s[:4] > '2000' else 0
DT = {x[0]: day(x[3]) for x in json.load(open('history/cn/index.json'))['sets']}; MD = {e: day(v[len(v)//2]['dateAdded']) for e, v in X.items()}; near = lambda e, t: bool(t and MD[e] and -40 < MD[e] - t < 150)
for f in sorted(glob.glob('history/cn/*.json')):
    d = json.load(open(f))
    if 'cards' not in d: continue
    C = [(lid, norm(DN[c[3]]) if c[3] and c[3] < len(DN) and DN[c[3]] else ('t:' + norm(TW[f"{d['id']}-{lid}"][0]) if TW.get(f"{d['id']}-{lid}", (0, 0))[1] > .72 else None), kind(c[1]) if c[3] else '', c) for lid, c in d['cards'].items()]
    B = collections.Counter(s for _, s, _, _ in C if s); n = sum(B.values())
    if n < 12: continue
    r = sorted(((2 * sum((B & b).values()) / (n + sum(b.values()) or 1) - abs(len(X[e]) - len(C)) / max(len(X[e]), len(C)) + (.1 if near(e, DT.get(d['id'])) else 0), e) for e, b in XB.items()), reverse=True)[:2]
    best[d['id']] = (r, C)
use = collections.Counter(r[0][1] for r, _ in best.values() if r[0][0] > .7)
for sid, (r, C) in best.items():
    (s, e), (s2, e2) = r
    if s < .7 or s - s2 < .08 or use[e] > 1: rows.append((sid, len(C), 'NON', round(s, 2), e, round(s2, 2), e2)); continue
    Q = XS[e]; n, m = len(C), len(Q); W = np.zeros((n + 1, m + 1)); T = np.zeros((n + 1, m + 1), int)
    def sc(a, b):
        if not a[1]: return .2 if b[0] and b[0][:2] == 't:' else -9  # Dresseur au nom inconnu
        if a[1] != b[0]: return -9
        k = ATT.get(f'{sid}-{a[0]}', -1); return 3 + (a[2] == b[1]) + (0 if k < 0 else 1 if k == natt(b[2]) else -1.5)
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            o = (W[i-1, j], W[i, j-1], W[i-1, j-1] + sc(C[i-1], Q[j-1])); T[i, j] = int(np.argmax(o)); W[i, j] = max(o)
    i, j, pr = n, m, []
    while i and j:
        if T[i, j] == 2: pr.append((i - 1, j - 1)); i -= 1; j -= 1
        elif T[i, j] == 1: j -= 1
        else: i -= 1
    # Hors ordre : même Pokémon, même type, autant d'exemplaires restants des deux côtés → reliés dans l'ordre
    A = {i: j for i, j in pr if C[i][1]}; ri = [i for i in range(n) if i not in A]; rj = [j for j in range(m) if j not in set(A.values())]; g1, g2 = collections.defaultdict(list), collections.defaultdict(list)
    for i in ri: C[i][1] and g1[C[i][1:3]].append(i)
    for j in rj: Q[j][0] and g2[Q[j][:2]].append(j)
    for k, v in g1.items():
        if len(v) == len(g2[k]): A.update(zip(v, g2[k]))
    ok = sum(1 for i in A if C[i][1]) / max(1, sum(1 for c in C if c[1])); diag = sum(1 for i, j in A.items() if i == j) / n; kd = sum(C[i][2] == Q[j][1] for i, j in A.items() if C[i][1]) / max(1, sum(1 for i in A if C[i][1]))
    # Ordre peu fiable : seulement les Pokémon présents une seule fois
    if ok < .85 or kd < .9:
        c1, c2 = collections.Counter(c[1:3] for c in C), collections.Counter(q[:2] for q in Q); A = {i: next(j for j, q in enumerate(Q) if q[:2] == c[1:3]) for i, c in enumerate(C) if c[1] and c1[c[1:3]] == 1 and c2[c[1:3]] == 1}
    # Contrôle : la version illustrée (AR, SR, SAR…) ne vaut pas moins que la carte normale du même Pokémon ; sinon l'ordre est douteux → ni l'une ni l'autre
    pr30 = lambda j: (lambda g: g.get('avg30') or g.get('trend') or 0)(G.get(Q[j][2]['idProduct']) or {}); gr = collections.defaultdict(list); bad = set()
    for i in A: gr[C[i][1:3]].append(i)
    for v in gr.values():
        hi, lo = [i for i in v if C[i][3][2] in RH], [i for i in v if C[i][3][2] not in RH]
        if hi and lo and all(map(pr30, [A[i] for i in v])) and min(pr30(A[i]) for i in hi) < max(pr30(A[i]) for i in lo) * .8: bad |= set(v)
    for i in bad: del A[i]
    for i, j in A.items(): out[f'{sid}-{C[i][0]}'] = Q[j][2]['idProduct']
    rows.append((sid, n, m, 'exp', e, 'score', round(s, 2), 'reliées', len(A), 'même place', round(diag, 2), 'type', round(kd, 2), 'retirées', len(bad), 'jumeaux', sum(1 for v in gr.values() if len(v) > 1), 'prix', sum(1 for j in A.values() if (G.get(Q[j][2]['idProduct']) or {}).get('avg30'))))
if len(out) < 8000: raise SystemExit('Liaisons incomplètes')
json.dump(out, open('history/cn/market.json', 'w'), separators=(',', ':'), sort_keys=True)
for r in rows: print('LIEN', *r)
print('TOTAL', len(out), 'reliées')
gp = lambda k: (lambda g: (g.get('avg7'), g.get('avg30'), g.get('trend'), g.get('low')))(G.get(out.get(k)) or {}); nm = {p['idProduct']: p['name'] for p in P}
for k in ['CSV4C-134', 'CSV4C-136', 'CSV4C-137', 'CSV5C-162', 'CSV5C-160', 'CSV5C-075', 'CSV7C-242', 'CSV7C-209', 'CSV7C-244', 'CSV7C-253', 'CS5DC-030', '151C-199']:
    s, l = k.split('-'); c = json.load(open(f'history/cn/{s}.json'))['cards'].get(l); print('EX', k, c and c[1:4], nm.get(out.get(k)), gp(k))
