# Robot PokéLoupe, cartes en chinois simplifié (une fois par semaine) : liste des extensions et des cartes, sans copier d'image.
# Sources : PTCG-CHS-Datasets (github.com/duanxr/PTCG-CHS-Datasets, usage personnel non commercial ; images lues sur place par l'appli),
#           noms anglais des extensions : github.com/lisiyi9680/simplified-chinese-pokemon-tcg-set-codes (MIT).
#   history/cn/index.json   { sets: [[code, nom chinois, nom anglais, date, total imprimé, nombre de cartes]], vdex: { n° Pokédex: [codes] } }
#   history/cn/<code>.json  { id, o, cards: { "<numéro>": [image, nom chinois, rareté, n° Pokédex, nb de versions, numéro imprimé si particulier] } }
import collections, json, os, re, sys, urllib.request
UA = {'User-Agent': 'PokeLoupe-cn-robot (personal collection app; github.com/tokyoto57/pokeloupe)'}
R = 'https://raw.githubusercontent.com/'
get = lambda u: json.loads(urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=180).read())
D = json.load(open(sys.argv[1])) if len(sys.argv) > 1 else get(R + 'duanxr/PTCG-CHS-Datasets/main/ptcg_chs_infos.json')
try: EN = {s['set_code'].lower(): s['en_name'] for s in get(R + 'lisiyi9680/simplified-chinese-pokemon-tcg-set-codes/main/sets.json')['sets']}
except Exception as e: print('noms anglais indisponibles', e); EN = {}
CNN = sorted(((n, i) for i, n in enumerate(json.load(open('data/dex-names.json'))['cn']) if n), key=lambda x: -len(x[0]))
dexof = lambda n: next((i for s, i in CNN if s in n), 0)  # les cartes « ex » n'ont pas de n° Pokédex dans la source
own = {c['commodityCode'].strip(): c for c in D['collections']}; S = {}
safe = lambda s: re.sub(r'[^\w.+]+', '', s.replace('-', '_'))
for c in D['collections']:
    for x in c['cards']:
        d = x['details']; code = (d.get('commodityCode') or x['commodityCode'] or '').strip(); num = re.sub(r'\s+', '', d.get('collectionNumber') or '')
        if not code or not num: continue
        s = S.setdefault(safe(code), {'code': code, 'cards': {}, 'date': c['salesDate'], 'name': c['name']}); s['date'] = min(s['date'] or '9', c['salesDate'] or '9')
        a, _, t = num.partition('/'); lid = safe(a) + ('p' if t.upper().endswith('P') and not a.upper().endswith('P') and '-' in t else '')
        s['cards'].setdefault(lid, []).append((x['image'][4:-4], x['name'].strip(), d.get('rarityText') or '', int(d.get('pokedexCode') or 0) if str(d.get('pokedexCode') or '0').isdigit() else 0, num, t, d.get('cardType'), sum(len(d.get(k) or []) for k in ('abilityItemList', 'cardFeatureItemList'))))
if sum(len(s['cards']) for s in S.values()) < 13000: sys.exit('Liste incomplète')
O = 'history/cn'; os.makedirs(O, exist_ok=True); L = []; V = collections.defaultdict(set); ATT = {}
for sid, s in S.items():
    o = own.get(s['code']); tot = collections.Counter(v[0][5] for v in s['cards'].values() if v[0][5].isdigit()).most_common(1); off = int(tot[0][0]) if tot else 0; cards = {}
    for lid, v in sorted(s['cards'].items()):
        m = v[0]; dx = m[3] or (dexof(m[1]) if m[6] == '1' else 0); ATT[f'{sid}-{lid}'] = m[7] if m[6] == '1' else -1; r = '' if m[2] == '无标记' else m[2]; imgs = list(dict.fromkeys(z[0] for z in v))
        cards[lid] = [m[0], m[1], r, dx, len(imgs)] + ([m[4]] if m[4] != f'{lid}/{off}' and m[4] != f'{lid}/{str(off).zfill(3)}' else [])
        if dx: V[dx].add(sid)
    en = EN.get(s['code'].lower(), ''); L.append([sid, (o['name'] if o else s['name']).strip(), en, (o['salesDate'] if o else s['date']) or '', off, len(cards)])
    json.dump({'id': sid, 'o': off, 'cards': cards}, open(f'{O}/{sid}.json', 'w'), ensure_ascii=False, separators=(',', ':'))
L.sort(key=lambda x: x[3], reverse=True)
json.dump({'sets': L, 'vdex': {k: sorted(v) for k, v in sorted(V.items())}}, open(O + '/index.json', 'w'), ensure_ascii=False, separators=(',', ':'))
json.dump(ATT, open('/tmp/cn_att.json', 'w'))  # nombre d'attaques et talents, pour cn_market.py
print(len(L), 'extensions,', sum(x[5] for x in L), 'cartes,', sum(1 for x in L if x[2]), 'noms anglais')
