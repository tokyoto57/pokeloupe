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
XS = {e: [(species(p['name']), kind(p['name'].split('[')[0].strip()), p) for p in v] for e, v in X.items()}; XB = {e: collections.Counter(s for s, _, _ in v if s) for e, v in XS.items()}
out = {}; rows = []; best = {}
for f in sorted(glob.glob('history/cn/*.json')):
    d = json.load(open(f))
    if 'cards' not in d: continue
    C = [(lid, norm(DN[c[3]]) if c[3] and c[3] < len(DN) and DN[c[3]] else None, kind(c[1]), c) for lid, c in d['cards'].items()]
    B = collections.Counter(s for _, s, _, _ in C if s); n = sum(B.values())
    if n < 12: continue
    r = sorted(((2 * sum((B & b).values()) / (n + sum(b.values()) or 1) - .4 * abs(len(X[e]) - len(C)) / max(len(X[e]), len(C)), e) for e, b in XB.items()), reverse=True)[:2]
    best[d['id']] = (r, C)
use = collections.Counter(r[0][1] for r, _ in best.values() if r[0][0] > .7)
for sid, (r, C) in best.items():
    (s, e), (s2, e2) = r
    if s < .7 or s - s2 < .08 or use[e] > 1: rows.append((sid, len(C), 'NON', round(s, 2), e, round(s2, 2), e2)); continue
    Q = XS[e]; n, m = len(C), len(Q); W = np.zeros((n + 1, m + 1)); T = np.zeros((n + 1, m + 1), int)
    def sc(a, b): return (3 + (a[2] == b[1]) if a[1] == b[0] else -9) if a[1] or b[0] else 1
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            o = (W[i-1, j], W[i, j-1], W[i-1, j-1] + sc(C[i-1], Q[j-1])); T[i, j] = int(np.argmax(o)); W[i, j] = max(o)
    i, j, pr = n, m, []
    while i and j:
        if T[i, j] == 2: pr.append((i - 1, j - 1)); i -= 1; j -= 1
        elif T[i, j] == 1: j -= 1
        else: i -= 1
    # Hors ordre : même Pokémon, même type, autant d'exemplaires restants des deux côtés → reliés dans l'ordre
    A = {i: j for i, j in pr if C[i][1] or n == m}; ri = [i for i in range(n) if i not in A]; rj = [j for j in range(m) if j not in set(A.values())]; g1, g2 = collections.defaultdict(list), collections.defaultdict(list)
    for i in ri: C[i][1] and g1[C[i][1:3]].append(i)
    for j in rj: Q[j][0] and g2[Q[j][:2]].append(j)
    for k, v in g1.items():
        if len(v) == len(g2[k]): A.update(zip(v, g2[k]))
    ok = sum(1 for i in A if C[i][1]) / max(1, sum(1 for c in C if c[1])); diag = sum(1 for i, j in A.items() if i == j) / n; kd = sum(C[i][2] == Q[j][1] for i, j in A.items() if C[i][1]) / max(1, sum(1 for i in A if C[i][1]))
    # Ordre peu fiable : seulement les Pokémon présents une seule fois
    if ok < .85 or kd < .9:
        c1, c2 = collections.Counter(c[1:3] for c in C), collections.Counter(q[:2] for q in Q); A = {i: next(j for j, q in enumerate(Q) if q[:2] == c[1:3]) for i, c in enumerate(C) if c[1] and c1[c[1:3]] == 1 and c2[c[1:3]] == 1}
    for i, j in A.items(): out[f'{sid}-{C[i][0]}'] = Q[j][2]['idProduct']
    rows.append((sid, n, m, 'exp', e, 'score', round(s, 2), 'reliées', len(A), 'même place', round(diag, 2), 'même type', round(kd, 2), 'prix', sum(1 for j in A.values() if (G.get(Q[j][2]['idProduct']) or {}).get('avg30'))))
json.dump(out, open('history/cn/market.json', 'w'), separators=(',', ':'), sort_keys=True)
for r in rows: print('LIEN', *r)
print('TOTAL', len(out), 'reliées')
gp = lambda k: (lambda g: (g.get('avg7'), g.get('avg30'), g.get('trend'), g.get('low')))(G.get(out.get(k)) or {}); nm = {p['idProduct']: p['name'] for p in P}
for k in ['CSV4C-134', 'CSV4C-136', 'CSV4C-137', 'CSV5C-162', 'CSV5C-160', 'CSV5C-075', 'CSV7C-242', 'CSV7C-209', 'CSV7C-244', 'CSV7C-253', 'CS5DC-030', '151C-199']:
    s, l = k.split('-'); c = json.load(open(f'history/cn/{s}.json'))['cards'].get(l); print('EX', k, c and c[1:4], nm.get(out.get(k)), gp(k))
