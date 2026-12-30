import json,urllib.request,collections,re,glob
UA={'User-Agent':'PokeLoupe-price-robot (personal collection app; github.com/tokyoto57/pokeloupe)'}
get=lambda u: json.loads(urllib.request.urlopen(urllib.request.Request(u,headers=UA),timeout=120).read())
P=get('https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_6.json')['products']
G={g['idProduct']:g for g in get('https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json')['priceGuides']}
M=get('https://raw.githubusercontent.com/tokyoto57/pokeloupe/prix/map.json'); known={v[0] for v in M.values() if v[0]}
X=collections.defaultdict(list)
for p in P: X[p['idExpansion']].append(p)
kn={e:sum(p['idProduct'] in known for p in v)/len(v) for e,v in X.items()}
DN=json.load(open('data/dex-names.json'))['en']; norm=lambda s:re.sub(r'[^a-z0-9]','',s.lower())
sp=sorted({norm(n) for n in DN if n},key=len,reverse=True)
def species(n):
    n=norm(n.split('[')[0])
    for s in sp:
        if s in n and len(s)>2: return s
XB={e:collections.Counter(filter(None,(species(p['name']) for p in v))) for e,v in X.items() if kn[e]<.5}
print('extensions sans lien',len(XB))
for f in sorted(glob.glob('history/cn/*.json')):
    d=json.load(open(f)); 
    if 'cards' not in d: continue
    B=collections.Counter(norm(DN[c[3]]) for c in d['cards'].values() if c[3] and c[3]<len(DN) and DN[c[3]]); n=sum(B.values())
    if n<15: continue
    r=sorted(((2*sum((B&b).values())/(n+sum(b.values()) or 1),e) for e,b in XB.items()),reverse=True)[:3]
    if r[0][0]>.6: print(d['id'],len(d['cards']),'→',[(round(a,2),e,len(X[e]),X[e][0]['dateAdded'][:10],sum(1 for p in X[e] if (G.get(p['idProduct']) or {}).get('avg30'))) for a,e in r])
    else: print(d['id'],len(d['cards']),'AUCUN',[(round(a,2),e,len(X[e])) for a,e in r[:1]])
