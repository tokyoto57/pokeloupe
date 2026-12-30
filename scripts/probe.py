import json,urllib.request,collections,re,io,random
UA={'User-Agent':'PokeLoupe-vision-robot (personal collection app; github.com/tokyoto57/pokeloupe)'}
def get(u,js=True,n=None):
    try:
        r=urllib.request.urlopen(urllib.request.Request(u,headers=UA),timeout=60); b=r.read(n) if n else r.read(); return json.loads(b) if js else b.decode('utf8','replace')
    except Exception as e: print('KO',u,e); return None
T='https://api.tcgdex.net/v2'
C={}
for l in ['ja','en','fr','ko','zh-tw','zh-cn','th','id','ru','nl','pl','de','it','es','pt','pt-br','pt-pt','es-mx']:
    c=get(f'{T}/{l}/cards') or []; C[l]=c; print('TCGDEX',l,len(c),'images',sum(1 for x in c if x.get('image')))
J={x['id'].lower() for x in C['ja']}
for l in ['ko','zh-tw','zh-cn','th','id']:
    o=[x for x in C[l] if x['id'].lower() not in J]; print('HORS JA',l,len(o),'img',sum(1 for x in o if x.get('image')),collections.Counter(x['id'].rsplit('-',1)[0] for x in o).most_common(25))
p=get('https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_6.json'); P=p['products']; print('CM',len(P),P[0])
S=(get(f'{T}/ja/cards/SV3-118') or {}); print(json.dumps(S.get('pricing'))[:600])
q=[x for x in P if x['name'].startswith('Pidgey')]; print([(x['idProduct'],x['name'],x['idExpansion'],x['dateAdded']) for x in q][-25:])
ex=collections.defaultdict(list)
for x in P: ex[x['idExpansion']].append(x)
print('expansions',len(ex)); print([(e,len(v),v[0]['name'],v[0]['dateAdded'][:10]) for e,v in sorted(ex.items())][-150:])
print([ (c['categoryId'],c['name']) for c in get('https://tcgcsv.com/tcgplayer/categories')['results'] if 'ok' in c['name']])
for u in ['https://pokemoncard.co.kr/robots.txt','https://cards.image.pokemonkorea.co.kr/robots.txt','https://asia.pokemon-card.com/robots.txt','https://www.pricecharting.com/robots.txt']: print('ROBOTS',u,(get(u,False,1500) or '')[:1500])
