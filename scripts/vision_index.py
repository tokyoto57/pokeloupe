# Robot PokéLoupe, reconnaissance visuelle, étape 3 : empreintes des cartes (data/vision/), complétées avec les nouvelles cartes
import hashlib, json, os, sys
import cv2, numpy as np, onnxruntime as ort
REF, V = sys.argv[1], 'data/vision'
meta = json.load(open(REF + '/meta.json')); SC = 256
old = json.load(open(V + '/cards.json')) if os.path.exists(V + '/cards.json') and '--all' not in sys.argv else {'cards': []}
E = [np.fromfile(V + '/emb.bin', np.int8).reshape(-1, 128)] if old['cards'] else []
have = {c[0] for c in old['cards']}; new = sorted(k for k in meta if k not in have)
s = ort.InferenceSession(V + '/emb.onnx'); keep = []; EH, EW = s.get_inputs()[0].shape[2:]
DIM = {m: ort.InferenceSession(f'{V}/{m}.onnx').get_inputs()[0].shape[:1:-1] for m in ('emb', 'lang') if os.path.exists(f'{V}/{m}.onnx')}  # largeur, hauteur
for i in range(0, len(new), 256):
    b, ks = [], []
    for k in new[i:i+256]:
        im = cv2.imread(f'{REF}/{meta[k][0]}')
        if im is None or im.std() < 6: continue  # image vide
        b.append(cv2.resize(im, (EW, EH), interpolation=cv2.INTER_AREA)[..., ::-1].transpose(2, 0, 1).astype(np.float32) / 127.5 - 1); ks.append(k)
    if b: E.append(np.clip(np.round(s.run(None, {'x': np.stack(b)})[0] * SC), -127, 127).astype(np.int8)); keep += ks
F = [f for f in ('loc.onnx', 'emb.onnx', 'emb.bin', 'lang.onnx', 'num.onnx') if f == 'emb.bin' or os.path.exists(f'{V}/{f}')]
if not keep and old.get('files') == F and old.get('v') == hashlib.sha1(b''.join(open(f'{V}/{f}', 'rb').read() for f in F)).hexdigest()[:10]: print('Aucune nouvelle carte'); sys.exit()
E = np.concatenate(E); E.tofile(V + '/emb.bin'); cards = old['cards'] + [[k, meta[k][1] or k] for k in keep]; assert len(E) == len(cards)
h = hashlib.sha1(b''.join(open(f'{V}/{f}', 'rb').read() for f in F)).hexdigest()[:10]
import urllib.request
def sets(l):
    r = urllib.request.Request(f'https://api.tcgdex.net/v2/{l}/sets', headers={'User-Agent': 'PokeLoupe-vision-robot (personal collection app; github.com/tokyoto57/pokeloupe)'})
    return {x['id']: (x.get('cardCount') or {}).get('official') for x in json.load(urllib.request.urlopen(r, timeout=60))}
# Total imprimé par extension (« /189 ») : sert à comparer le numéro lu à celui de chaque carte possible
OFF = {'f': {**sets('en'), **sets('fr')}, 'j': sets('ja')}
for f in json.load(open('history/asia/index.json'))['files']:
    o = json.load(open(f'history/asia/{f}.json')).get('o')
    if o and not OFF['j'].get(f): OFF['j'][f] = o
OFF = {b: {k: v for k, v in d.items() if v} for b, d in OFF.items()}
CN = [d for d in (json.load(open('history/cn/' + f)) for f in sorted(os.listdir('history/cn'))) if 'o' in d]; OFF['c'] = {d['id']: d['o'] for d in CN if d['o']}
TXT = {f"c:{d['id']}-{l}": c[5] for d in CN for l, c in d['cards'].items() if len(c) > 5}  # numéros imprimés particuliers
json.dump({'v': h, 'off': OFF, 'txt': TXT, 'size': sum(os.path.getsize(f'{V}/{f}') for f in F), 'files': F, 'dim': DIM, 'scale': SC, 'cards': cards}, open(V + '/cards.json', 'w'), ensure_ascii=False, separators=(',', ':'))
print('OK', len(keep), 'nouvelles cartes,', len(cards), 'au total')
