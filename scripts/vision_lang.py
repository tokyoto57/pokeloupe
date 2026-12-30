# Robot PokéLoupe, reconnaissance visuelle : langue de la carte, lue sur l'écriture (réseau exécuté ensuite sur le téléphone)
# Vraies images dans les 12 langues (coréen : pokemoncard.co.kr, chinois simplifié : PTCG-CHS-Datasets). En complément, on écrit du texte de ces langues
# sur de vraies cartes, et on fait la même chose avec toutes les autres langues pour que le réseau juge l'écriture, pas le montage.
import asyncio, hashlib, io, json, math, os, random, re, sys, time
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
L = ['fr', 'en', 'de', 'it', 'es', 'pt', 'ja', 'ko', 'zh-tw', 'zh-cn', 'th', 'id']; W, H = 352, 488; RW, RH = 400, 558
D = '/tmp/lang'; OUT = sys.argv[1]; MINUTES = float(sys.argv[2]); PER = int(sys.argv[3]); os.makedirs(D, exist_ok=True); os.makedirs(OUT, exist_ok=True)
UA = {'User-Agent': 'PokeLoupe-vision-robot (personal collection app; github.com/tokyoto57/pokeloupe)'}; T = 'https://api.tcgdex.net/v2'
async def fetch():
    import aiohttp
    sem = asyncio.Semaphore(12); txt = {l: [] for l in L}; items = []
    async with aiohttp.ClientSession(headers=UA, timeout=aiohttp.ClientTimeout(total=40)) as s:
        async def get(u, js=False):
            for i in range(3):
                try:
                    async with sem, s.get(u) as r:
                        if r.status == 200: return await (r.json() if js else r.read())
                        if r.status == 404: return None
                except Exception: pass
                await asyncio.sleep(1 + i)
        def grab(d, l):
            out = [d.get('name'), d.get('effect'), d.get('description')] + [x.get(k) for x in (d.get('attacks') or []) + (d.get('abilities') or []) for k in ('name', 'effect')]
            txt[l] += [re.sub(r'\s+', ' ', str(x)) for x in out if x]
        async def card(l, c):
            d = await get(f"{T}/{l}/cards/{c['id']}", True)
            if d: grab(d, l)
        async def img(l, c):
            b = await get(c['image'] if c['image'][-4:] in ('.png', '.jpg') else c['image'] + '/high.webp')
            if not b: return
            try: im = Image.open(io.BytesIO(b)).convert('RGBA'); g = Image.new('RGBA', im.size, (128, 128, 128, 255)); im = Image.alpha_composite(g, im).convert('RGB').resize((RW, RH), Image.LANCZOS)
            except Exception: return
            f = f"{D}/{l}_{re.sub(r'[^A-Za-z0-9.-]', '_', c['id'])}.jpg"; im.save(f, quality=92); items.append([f, l, c['id']])
        jobs = []; R = random.Random(3)
        for l in L:
            cs = await get(f'{T}/{l}/cards', True) or []
            if l == 'ko': cs += [{'id': 'KO' + p, 'image': 'https://cards.image.pokemonkorea.co.kr/data/' + p} for p in json.load(open('scripts/ko_img.json'))]
            if l == 'zh-cn': cs += [{'id': f"CN{x['id']}-{n}", 'image': 'https://raw.githubusercontent.com/duanxr/PTCG-CHS-Datasets/main/img/' + v[0] + '.png'} for x in (json.load(open('history/cn/' + f)) for f in sorted(os.listdir('history/cn')) if f not in ('index.json', 'market.json')) for n, v in x['cards'].items()]
            im = [c for c in cs if c.get('image') and '/tcgp/' not in c['image']]
            R.shuffle(im); R.shuffle(cs); jobs += [img(l, c) for c in im[:PER]] + [card(l, c) for c in [c for c in (im or cs) if c['id'][:2] not in ('KO', 'CN')][:350] + ([c for c in cs if c['id'][:2] != 'KO'][:350] if l == 'ko' else [])]
        await asyncio.gather(*jobs)
    dn = json.load(open('data/dex-names.json'))
    from opencc import OpenCC
    cc = OpenCC('t2s'); txt['zh-cn'] = [cc.convert(x) for x in txt['zh-tw']] + [x for x in dn['cn'] if x] + ['基础', '1阶进化', '2阶进化', '弱点', '抗性', '撤退', '全国图鉴', '训练家', '支援者', '物品', '宝可梦道具', '竞技场', '基本能量']
    txt['ko'] += [x for x in dn['ko'] if x] * 2 + ['이 포켓몬에게도 30데미지를 준다.', '상대의 배틀포켓몬을 마비로 만든다.', '자신의 덱을 위에서부터 2장 뽑는다. 그리고 덱을 섞는다.', '다음 상대의 차례에 이 포켓몬이 받는 기술의 데미지를 「-30」한다.', '약점', '저항력', '후퇴', '기본', '1진화', '2진화', '트레이너스', '서포트', '아이템', '스타디움', '동전을 3번 던져서 앞면이 나온 수×20데미지를 준다.', '이 포켓몬에게 붙어 있는 에너지를 2개 선택하여 트래쉬한다.', '자신의 차례에 1번 사용할 수 있다. 자신의 손패에서 기본 에너지를 1장 선택하여 자신의 포켓몬에게 붙인다.', '상대의 벤치포켓몬 1마리에게 50데미지를 준다.', '날카로운 발톱으로 먹이를 잡으면 절대로 놓지 않는다.', '몸통박치기', '물대포', '할퀴기', '전광석화', '화염방사', '깊은 숲속에 살며 밤이 되면 활동하기 시작한다.'] * 12
    print({l: (sum(1 for i in items if i[1] == l), len(txt[l])) for l in L}, flush=True); json.dump([items, txt], open(D + '/meta.json', 'w'))
if not os.path.exists(D + '/meta.json'): asyncio.run(fetch())
ITEMS, TXT = json.load(open(D + '/meta.json'))
import torch, torch.nn as nn, torch.nn.functional as F, timm
cv2.setNumThreads(1); U = random.uniform
hold = lambda i: int(hashlib.md5(i.encode()).hexdigest(), 16) % 12 == 0
TR = {l: [f for f, x, i in ITEMS if x == l and not hold(i)] for l in L}; TE = {l: [f for f, x, i in ITEMS if x == l and hold(i)] for l in L}
import glob
CJK = [p for p in glob.glob('/usr/share/fonts/opentype/noto/NotoSansCJK-*.ttc') if re.search('Regular|Medium|Bold', p)]; TH = glob.glob('/usr/share/fonts/truetype/**/NotoSansThai*-Bold.ttf', recursive=True) + glob.glob('/usr/share/fonts/truetype/**/NotoSansThai*-Regular.ttf', recursive=True) + glob.glob('/usr/share/fonts/truetype/tlwg/*.ttf'); LA = [p for p in glob.glob('/usr/share/fonts/truetype/**/*.ttf', recursive=True) if re.search(r'DejaVuSans(-Bold)?\.ttf|LiberationSans(-Bold|Narrow.*)?|Lato-(Regular|Bold)\.ttf', p)] or CJK
FI = {'ja': 0, 'ko': 1, 'zh-cn': 2, 'zh-tw': 3}; print('polices', len(CJK), len(TH), len(LA)); fc = {}
def font(l, sz):
    sz = round(sz * RW / 320)
    p = random.choice(CJK if l in FI else TH if l == 'th' and TH else LA); k = (p, FI.get(l, 0), sz)
    if k not in fc: fc[k] = ImageFont.truetype(p, sz, index=k[1])
    return fc[k]
ANY = [f for l in L for f in TR[l]]
def synth(l):  # efface les zones de texte d'une vraie carte et y écrit la langue l
    im = cv2.imread(random.choice(TR['ja'] + TR['zh-tw']) if random.random() < .6 and TR['ja'] else random.choice(ANY)); bl = cv2.blur(cv2.medianBlur(im, 31), (31, 9))
    boxes = [(int(RW*.12), int(RH*.035), int(RW*.62), int(RH*.095))]; y = int(RH * U(.5, .6))
    boxes += [(int(RW*.05), y, int(RW*.95), int(RH*.86)), (int(RW*.05), int(RH*.87), int(RW*.95), int(RH*.97))]
    for x0, y0, x1, y1 in boxes: im[y0:y1, x0:x1] = bl[y0:y1, x0:x1]
    p = Image.fromarray(im[..., ::-1].copy()); d = ImageDraw.Draw(p); t = TXT[l]; ink = lambda x, yy: (15, 15, 15) if bl[min(yy, RH-1), min(x, RW-1)].mean() > 95 else (245, 245, 245)
    short = [x for x in random.sample(t, min(60, len(t))) if len(x) < 22] or ['']; b = boxes[0]; d.text((b[0], b[1]), random.choice(short), font=font(l, random.randint(16, 21)), fill=ink(b[0]+40, b[1]+10))
    y = boxes[1][1] + 4; wide = l in ('ja', 'ko', 'zh-tw', 'zh-cn')
    while y < RH * .84:
        if random.random() < .35: sz = random.randint(12, 16); d.text((int(RW*U(.2, .35)), y), random.choice(short), font=font(l, sz), fill=ink(120, y)); y += int(sz * RW / 320) + 5; continue
        sz = random.randint(8, 11); f = font(l, sz); s = random.choice(t); mx = RW * .87; line = ''; n = 0
        for tok in (list(s) if wide or l == 'th' else re.findall(r'\S+\s*', s)):
            if d.textlength(line + tok, font=f) > mx: d.text((int(RW*.07), y), line, font=f, fill=ink(100, y)); y += int(sz * RW / 320) + 3; line = ''; n += 1
            line += tok
            if n > 4 or y > RH * .84: break
        d.text((int(RW*.07), y), line, font=f, fill=ink(100, min(y, RH-1))); y += int(sz * RW / 320) + random.randint(4, 10)
    y = int(RH * .88)
    for _ in range(3): d.text((int(RW*U(.05, .4)), y), random.choice(t)[:40], font=font(l, random.randint(6, 8)), fill=ink(100, y)); y += 12
    return np.asarray(p)[..., ::-1].copy()
exec(open('scripts/vision_train.py').read().split('def photo(im):')[1].join(['def photo(im):', '']).split('def bg(')[0].replace('U(.3, 1.8)', 'U(.2, .95)').replace('[3, 5, 7]', '[3]').replace("random.randint(30, 85)", "random.randint(55, 92)"))
def view(im):
    k = U(.5, 1) if random.random() < .7 else 1  # même netteté pour toutes les langues, quelle que soit la source
    im = cv2.resize(cv2.resize(im, None, fx=k, fy=k, interpolation=cv2.INTER_AREA), (RW, RH), interpolation=cv2.INTER_LINEAR)
    s, j = U(-.03, .03), .03; q = np.float32([[(cx + (cx-.5)*2*s + U(-j, j)) * W, (cy + (cy-.5)*2*s + U(-j, j)) * H] for cx, cy in ((0, 0), (1, 0), (1, 1), (0, 1))])
    return photo(cv2.warpPerspective(im, cv2.getPerspectiveTransform(np.float32([[0, 0], [RW, 0], [RW, RH], [0, RH]]), q), (W, H), flags=cv2.INTER_LINEAR, borderValue=[U(0, 255)]*3))
T_ = lambda a: torch.from_numpy(np.ascontiguousarray(a[..., ::-1])).permute(2, 0, 1).float() / 127.5 - 1
P = np.array([1.4, 1.4, 1, 1, 1, 1, 1.4, 1.3, 1.1, 1.3, .7, .8]); P /= P.sum()
class DS(torch.utils.data.IterableDataset):
    def __iter__(self):
        s = torch.initial_seed() % 2**31; random.seed(s); np.random.seed(s)
        while True:
            c = int(np.random.choice(len(L), p=P)); l = L[c]; real = TR[l] and random.random() > (.5 if l == 'zh-tw' else .22)
            yield T_(view(cv2.imread(random.choice(TR[l])) if real else synth(l))), c
ARCH = sys.argv[4] if len(sys.argv) > 4 else 'mobilenetv3_small_100'
class Net(nn.Module):
    def __init__(s):
        super().__init__(); s.b = timm.create_model(ARCH, pretrained='--test' not in sys.argv, num_classes=len(L), drop_rate=.1)
    def forward(s, x): return s.b(x)
if __name__ == '__main__':
    net = Net(); BS = 48
    if len(sys.argv) > 5 and os.path.exists(sys.argv[5]): net.load_state_dict(torch.load(sys.argv[5])); print('reprise', sys.argv[5])
    dl = iter(torch.utils.data.DataLoader(DS(), batch_size=BS, num_workers=4, prefetch_factor=4)); opt = torch.optim.AdamW(net.parameters(), lr=1e-3, weight_decay=.03); t0 = time.time(); step = 0; run = 2.5
    while (e := (time.time() - t0) / 60 / MINUTES) < 1:
        for g in opt.param_groups: g['lr'] = 1.2e-3 * min(1, step / 300) * (.5 + .5 * math.cos(math.pi * e)) + 1e-6
        x, y = next(dl); loss = F.cross_entropy(net(x), y, label_smoothing=.03); opt.zero_grad(); loss.backward(); nn.utils.clip_grad_norm_(net.parameters(), 2); opt.step(); step += 1; run = run * .98 + loss.item() * .02
        if step % 200 == 0: print(f'{step} {e:.2f} perte {run:.4f} {step*BS/(time.time()-t0):.0f} img/s', flush=True)
    net.eval(); random.seed(5); np.random.seed(5)
    with torch.no_grad():
        for l in L:
            for kind in ('vraies', 'écrites'):
                if kind == 'vraies' and not TE[l]: continue
                o = torch.cat([net(torch.stack([T_(view(cv2.imread(random.choice(TE[l])) if kind == 'vraies' else synth(l))) for _ in range(50)])) for _ in range(4)]).argmax(1).numpy(); c = np.bincount(o, minlength=len(L)); print(f'BILAN langue {l} {kind} : {c[L.index(l)]/2:.1f} % ; confusions', {L[i]: int(n) for i, n in enumerate(c) if n and L[i] != l})
    torch.save(net.state_dict(), OUT + '/lang.pt'); torch.onnx.export(net, torch.zeros(1, 3, H, W), OUT + '/lang.onnx', input_names=['x'], output_names=['y'], opset_version=17, dynamo=False)
