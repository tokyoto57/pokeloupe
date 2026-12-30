# Robot PokéLoupe : jumelle européenne et japonaise (même illustration) de chaque carte en chinois simplifié.
# L'image chinoise officielle des cartes brillantes porte de faux reflets : le scan compare aussi avec l'empreinte de la jumelle.
import json, re, sys, unicodedata
import numpy as np
V = 'data/vision/'; J = json.load(open(V + 'cards.json')); C = J['cards']; E = np.fromfile(V + 'emb.bin', np.int8).reshape(-1, 128).astype(np.float32) / J['scale']
DN = json.load(open('data/dex-names.json')); FR = [s[0] if s else None for s in json.load(open('data/dex.json'))['species']]
norm = lambda s: re.sub(r'[^a-z0-9]+', ' ', unicodedata.normalize('NFD', s.lower()).encode('ascii', 'ignore').decode()).strip()
lat = sorted({(norm(n), i) for L in (FR, DN['en']) for i, n in enumerate(L) if n and len(norm(n)) > 2}, key=lambda x: -len(x[0])); ja = sorted(((n, i) for i, n in enumerate(DN['ja']) if n), key=lambda x: -len(x[0]))
memo = {}
def dex(n):
    if n not in memo:
        m = f' {norm(str(n))} '; memo[n] = next((i for s, i in ja if s in str(n)), 0) or next((i for s, i in lat if f' {s} ' in m), 0)
    return memo[n]
cd = {}
import os
for f in os.listdir('history/cn'):
    d = json.load(open('history/cn/' + f))
    if 'o' in d:
        for l, c in d['cards'].items(): cd[f"c:{d['id']}-{l}"] = c
B = np.array([k[0] for k, _ in C]); D = np.array([cd[k][3] if k in cd else dex(n) for k, n in C]); ci = np.flatnonzero(B == 'c'); tw = []; st = {}
for b in 'fj':
    bi = np.flatnonzero(B == b); n = 0
    for a in range(0, len(ci), 1000):
        S = E[ci[a:a+1000]] @ E[bi].T
        for r, i in enumerate(ci[a:a+1000]):
            s = S[r]; t = int(s.argmax()); same = np.where(D[bi] == D[i], s, -1) if D[i] else s; u = int(same.argmax()); foil = cd[C[i][0]][2] in ('AR', 'SR', 'SAR', 'UR', 'CHR', 'CSR', 'SSR', 'HR', 'S', 'A', 'K', 'RRR')
            # sûr : ressemblance forte et même Pokémon ; image à faux reflets : seuil plus bas, mais nettement devant toute autre illustration du même Pokémon
            oth = same[E[bi] @ E[bi[u]] < .8].max(initial=-1)
            if D[bi[u]] == D[i] and (same[u] >= .78 or (same[u] >= (.42 if foil and D[i] else .6) and same[u] - oth > .08 and s[t] - same[u] < .06)): tw += [int(i), int(bi[u])]; n += 1
    st[b] = n
J['tw'] = tw; json.dump(J, open(V + 'cards.json', 'w'), ensure_ascii=False, separators=(',', ':')); print('JUMELLES', len(ci), st)
if len(sys.argv) > 1:
    M = {}; [M.setdefault(C[a][0], []).append(C[b][0]) for a, b in zip(tw[::2], tw[1::2])]
    for k in ('c:CSV4C-134', 'c:CSV4C-136', 'c:CSV4C-137', 'c:CSV5C-162', 'c:CSV7C-242', 'c:CS5DC-030'): print(k, M.get(k))
    ar = [k for k in cd if cd[k][2] in ('AR', 'SAR', 'SR', 'UR')]; print('illustrées', len(ar), sum(k in M for k in ar))
