// Robot « Actu » de PokéLoupe : titres d'actualité du JCC Pokémon (sites français et anglais), calendrier des
// prochaines sorties avec prix (page « prochaines sorties » de Pokekalos) et dates repérées dans les titres.
// Lancé par .github/workflows/news.yml toutes les 6 heures. Écrit history/news.json.
// On ne garde que le titre, la date et le lien de chaque article : l'appli renvoie vers le site d'origine.
import fs from 'node:fs/promises';

const OUT = 'history/news.json';
const now = new Date();
const today = now.toISOString().slice(0, 10);
const DEBUG = !!process.env.NEWS_DEBUG;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 PokeLoupeBot/1.0 (+https://tokyoto57.github.io/pokeloupe/)';
const log = (...a) => { if (DEBUG) console.log(...a); };

async function fetchText(url, ms = 20000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/html;q=0.8, */*;q=0.5', 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.7' },
      redirect: 'follow', signal: ac.signal
    });
    return { ok: r.ok, status: r.status, txt: await r.text(), url: r.url || url };
  } catch (e) { return { ok: false, status: 0, txt: '', url, err: e.name === 'AbortError' ? 'délai dépassé' : e.message }; }
  finally { clearTimeout(timer); }
}

// Relevé précédent : garde les dates déjà connues et les articles des sites en panne
let prev = { items: [], calendar: [] };
try { prev = JSON.parse(await fs.readFile(OUT, 'utf8')); } catch {}
const prevByUrl = new Map((prev.items || []).map(i => [i.u, i]));
const prevDates = new Map((prev.items || []).filter(i => i.dk).map(i => [i.u, i.d]));

// ---- Nettoyage du texte (CDATA, entités, balises) ----
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', agrave: 'à', acirc: 'â', ccedil: 'ç', ocirc: 'ô', ucirc: 'û', ugrave: 'ù', icirc: 'î', iuml: 'ï', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', hellip: '…', ndash: '–', mdash: '—', oelig: 'œ', Eacute: 'É', Egrave: 'È', Agrave: 'À', Ccedil: 'Ç', euro: '€', deg: '°', times: '×', eacute2: 'é' };
const decode = s => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
  .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(+d); } catch { return ''; } })
  .replace(/&([a-z0-9]+);/gi, (m, n) => NAMED[n] ?? m);
const clean = s => decode(decode(s).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const tagOf = (xml, name) => { const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i')); return m ? m[1] : ''; };
const absUrl = (u, base) => { try { return new URL(decode(u).trim(), base).href; } catch { return ''; } };

// ---- Lecture d'un flux RSS ou Atom ----
function parseFeed(xml, base) {
  const items = [];
  for (const b of xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || []) {
    items.push({
      t: clean(tagOf(b, 'title')),
      u: absUrl(clean(tagOf(b, 'link')) || clean(tagOf(b, 'guid')), base),
      d: clean(tagOf(b, 'pubDate') || tagOf(b, 'dc:date') || tagOf(b, 'published') || tagOf(b, 'updated')),
      desc: clean(tagOf(b, 'description') || tagOf(b, 'content:encoded')).slice(0, 700)
    });
  }
  for (const b of xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || []) {
    const links = [...b.matchAll(/<link\b([^>]*)>/gi)].map(m => m[1]);
    const alt = links.find(a => /rel=["']alternate["']/i.test(a)) || links.find(a => !/rel=/i.test(a)) || links[0] || '';
    items.push({
      t: clean(tagOf(b, 'title')),
      u: absUrl((alt.match(/href=["']([^"']+)["']/i) || [])[1] || '', base),
      d: clean(tagOf(b, 'published') || tagOf(b, 'updated')),
      desc: clean(tagOf(b, 'summary') || tagOf(b, 'content')).slice(0, 700)
    });
  }
  return items.filter(i => i.t && /^https?:\/\//.test(i.u));
}
// Liens de flux annoncés par une page (<link rel="alternate" type="application/rss+xml">)
function discover(html, base) {
  const out = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const a = m[0];
    if (/rel=["']?alternate/i.test(a) && /type=["']?application\/(rss|atom)\+xml/i.test(a)) {
      const h = (a.match(/href=["']([^"']+)["']/i) || [])[1];
      if (h) out.push(absUrl(h, base));
    }
  }
  return out.filter(Boolean);
}
// Liste d'articles lue directement dans une page, quand un site n'a pas de flux
function parseLinks(html, base, rx) {
  const out = [], seen = new Set();
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const u = absUrl(m[1], base);
    if (!u || !rx.test(u) || seen.has(u)) continue;
    let t = clean(m[2]);
    if (t.length < 20) { const ti = (m[0].match(/title=["']([^"']{20,220})["']/i) || [])[1]; if (ti) t = clean(ti); }
    if (t.length < 20 || t.length > 240) continue;
    seen.add(u); out.push({ t, u, d: '', desc: '' });
  }
  return out;
}

// Date de publication, titre et résumé d'une page d'article (balises meta, JSON-LD, <time>)
function pageMeta(html) {
  const meta = n => (html.match(new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${n}["'][^>]*content=["']([^"']+)["']`, 'i')) || html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name|itemprop)=["']${n}["']`, 'i')) || [])[1];
  const d = meta('article:published_time') || meta('datePublished') || meta('og:published_time') || meta('date') || meta('DC.date.issued') || (html.match(/"datePublished"\s*:\s*"([^"]+)"/) || [])[1] || (html.match(/<time[^>]+datetime=["']([^"']+)["']/i) || [])[1] || '';
  return { d: Number.isFinite(Date.parse(d)) ? new Date(Date.parse(d)).toISOString() : '', t: clean(meta('og:title') || ''), desc: clean(meta('og:description') || meta('description') || '') };
}

// ---- Sources ----
// tcg : site consacré aux cartes (pas de tri par mots-clés) ; deals : bons plans et précommandes (prix)
const SOURCES = [
  // kind : 'tcg' = site ou rubrique dédiés aux cartes ; 'poke' = site Pokémon (garder ce qui parle de cartes) ;
  // 'multi' = plusieurs jeux de cartes ou jeux vidéo (garder ce qui parle de Pokémon ET de cartes) ; 'deals' = bons plans (prix)
  { id: 'pokekalos', name: 'Pokekalos', lang: 'fr', kind: 'poke', feeds: [], list: { url: 'https://www.pokekalos.fr/news/jcc-pokemon-1.html', rx: /pokekalos\.fr\/news\/actualites-[^?#]+\.html$/i } },
  { id: 'pokebip', name: 'Pokébip', lang: 'fr', kind: 'poke', feeds: [], list: { url: 'https://www.pokebip.com/news', rx: /pokebip\.com\/news\/\d+\/[a-z0-9-]+$/i } },
  { id: 'lorenzone', name: 'LorenZone', lang: 'fr', kind: 'multi', feeds: ['https://lorenzone.fr/blogs/news.atom'] },
  { id: 'gamewave', name: 'Gamewave', lang: 'fr', kind: 'multi', feeds: [], list: { url: 'https://gamewave.fr/pokemon-tcg/', rx: /gamewave\.fr\/pokemon-tcg\/[a-z0-9-]{12,}\/?$/i } },
  { id: 'dexerto', name: 'Dexerto', lang: 'fr', kind: 'multi', feeds: ['https://www.dexerto.fr/feed/'], list: { url: 'https://www.dexerto.fr/pokemon/', rx: /dexerto\.fr\/pokemon\/[a-z0-9-]+-\d+\/?$/i } },
  { id: 'pokecardex', name: 'Pokécardex', lang: 'fr', kind: 'tcg', need: /^\s*\[(FR|JP|EN|US|CN|KR)\]|extension|coffret|booster|display|\betb\b|sortie|r[ée]v[ée]l|d[ée]voil|secret rare|illustration (sp[ée]ciale )?rare|pr[ée]commande/i, feeds: ['https://www.pokecardex.com/forums/app.php/feed/news', 'https://www.pokecardex.com/forums/feed.php?mode=news'] },
];

async function fromSource(src) {
  const tried = [];
  let items = [], via = '';
  const feeds = [...src.feeds];
  if (src.home) {
    const h = await fetchText(src.home);
    tried.push(`${src.home} → ${h.status || h.err}`);
    if (h.ok) feeds.unshift(...discover(h.txt, h.url));
  }
  for (const f of [...new Set(feeds)]) {
    const r = await fetchText(f);
    tried.push(`${f} → ${r.status || r.err}`);
    if (r.ok && /<(rss|feed|rdf:RDF)[\s>]/i.test(r.txt.slice(0, 3000))) {
      items = parseFeed(r.txt, r.url);
      if (items.length) { via = f; break; }
    }
  }
  // Sites WordPress sans flux exploitable : leur API publique donne titre, lien et date
  if (!items.length && src.wp) {
    const r = await fetchText(src.wp);
    tried.push(`${src.wp} → ${r.status || r.err}`);
    if (r.ok) {
      try {
        items = JSON.parse(r.txt).map(p => ({ t: clean(p.title?.rendered), u: p.link, d: p.date ? new Date(p.date + (/[zZ]|[+-]\d\d:?\d\d$/.test(p.date) ? '' : '+01:00')).toISOString() : '', desc: clean(p.excerpt?.rendered).slice(0, 700) })).filter(i => i.t && /^https?:/.test(i.u));
        if (items.length) via = 'api';
      } catch {}
    }
  }
  if (!items.length && src.list) {
    const r = await fetchText(src.list.url);
    tried.push(`${src.list.url} → ${r.status || r.err}`);
    if (r.ok) {
      items = parseLinks(r.txt, r.url, src.list.rx);
      if (items.length) via = 'page';
      else log(`[${src.id}] liens vus : ` + [...new Set([...r.txt.matchAll(/href=["']([^"'#]+)["']/gi)].map(m => absUrl(m[1], r.url)))].filter(u => u.includes(new URL(src.list.url).hostname)).slice(0, 40).join(' '));
    }
    // Date (et vrai titre) de chaque article, lus dans sa page
    const q = items.slice(0, 25).filter(i => !prevDates.has(i.u) || i.t.length > 100); // titre trop long = extrait de l'article mêlé au titre
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (q.length) {
        const it = q.shift();
        const a = await fetchText(it.u, 15000);
        if (!a.ok) continue;
        const m = pageMeta(a.txt);
        if (m.d) it.d = m.d;
        if (m.t && m.t.length >= 12) it.t = m.t;
        if (m.desc) it.desc = m.desc.slice(0, 700);
      }
    }));
    for (const i of items) if (!i.d && prevDates.has(i.u)) i.d = prevDates.get(i.u);
  }
  log(`[${src.id}] ${items.length} articles via ${via || 'rien'} | ${tried.join(' | ')}`);
  return { items, via };
}

// ---- Tri et classement des articles ----
const EXCLUDE = /moncolle|\bpeluches?\b|\bpocket\b|pok[eé]mon go\b|\bgo fest|pok[eé]mon unite|pok[eé]mon sleep|pok[eé]mon champions|pok[eé]mon presents|jcc pok[eé]mon live|tcg live|\banime\b|s[ée]rie anim[ée]e|\bfilm\b|\bswitch\b/i;
const TCG = /\bjcc\b|\btcg\b|\bcartes?\b|\bextensions?\b|\bboosters?\b|\bdisplays?\b|\bcoffrets?\b|\betb\b|\bbundles?\b|pok[eé]box|\btripacks?\b|\bblisters?\b|pr[ée]-?commandes?|pre-?orders?|\bcards?\b|\bexpansions?\b|elite trainer|premium collection|booster box|\bmini tins?\b|illustration (sp[ée]ciale )?rare|secret rare|[a-zé]-ex\b|m[ée]ga-[ée]volution/i;
const FOREIGN = /\[(JP|CN|KR|EN|US|TW|TH)\]|\bjapon(ais|aise|aises)?\b|\bjapan(ese)?\b|\bchin(e|ois|oise|oises)\b|\bchina\b|\bcor[ée]e(n|nne|ns|nnes)?\b|\bkorea|\bta[iï]wan|tha[iï]land|\basie\b|asiatique|version (anglaise|japonaise|chinoise|cor[ée]enne)|en anglais|\bimport(s|[ée]e?s?)?\b|\bgem pack/i;
let FR_SETS = []; // noms d'extensions françaises annoncées (remplis avec le calendrier)
const aboutFrSet = t => { const n = noAcc(t); return /\[FR\]/i.test(t) || FR_SETS.some(x => n.includes(x)); };
const POKE = /pok[eé]mon|\bjcc\b|pikachu|m[ée]ga-?[ée]volution|\bme0?\d{1,2}\b|\bev\d|dracaufeu|[ée]voli\b|lucario|rayquaza|amphinobi|mewtwo/i;
function tagFor(t, src) {
  if (src.kind === 'deals') return 'bonplan';
  if (/pr[ée]-?commande|pre-?order|coffret|\betb\b|elite trainer|dresseur d.[ée]lite|\bbundle|\bdisplay|pok[ée]box|tripack|blister|premium collection|collection box|\btins?\b|booster box|calendrier de l.avent|advent calendar|\bcollection\b|merch(andise)?\b|\bbinders?\b|classeur|sleeves|prot[eè]ge-cartes|playmat|product lineup|produits\b|mini-?bo[iî]tes?/i.test(t)) return 'produit';
  if (/officiellement|officially revealed|annonc[ée]e?s?|announc|arrive|d[ée]barque|sortie|sortira|release|launch|\bdate\b|est officielle|set starring/i.test(t)) return 'sortie';
  if (/r[ée]v[ée]l[ée]e?s?|d[ée]voil[ée]e?s?|reveal|nouvelles cartes|new cards|spoil|premi[eè]res cartes|card list|liste des cartes|toutes les cartes|secret rares?|illustration rare|visuels|\bhits\b/i.test(t)) return 'cartes';
  if (/championnat|tournoi|r[ée]gionaux|internationaux|\bworlds\b|championship|\bdecks?\b|m[ée]ta\b|\bk\.?o\.?\b|combo|strat[ée]gie|compete/i.test(t)) return 'jeu';
  if (/extension|expansion|\bset\b/i.test(t)) return 'sortie';
  return 'actu';
}
const priceIn = s => { const m = String(s).match(/(\d{1,4}(?:[.,]\d{1,2})?)\s?(?:€|eur\b)/i); return m ? Math.round(parseFloat(m[1].replace(',', '.')) * 100) / 100 : null; };

// ---- Dates de sortie repérées dans un texte ----
const MOIS = { janvier: 1, janv: 1, fevrier: 2, fevr: 2, fev: 2, mars: 3, avril: 4, avr: 4, mai: 5, juin: 6, juillet: 7, juil: 7, aout: 8, septembre: 9, sept: 9, octobre: 10, oct: 10, novembre: 11, nov: 11, decembre: 12, dec: 12 };
const MONTHS = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
const noAcc = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
function datesIn(text, refIso) {
  const s = noAcc(text), out = [];
  const refY = +String(refIso || today).slice(0, 4);
  const fix = (y, m, d) => {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return;
    let yy = y || refY;
    if (!y && new Date(iso(yy, m, d)) < new Date(Date.parse(String(refIso || today).slice(0, 10)) - 60 * 864e5)) yy++;
    out.push(iso(yy, m, d));
  };
  for (const m of s.matchAll(/\b(\d{1,2})(?:er)?\s+(janvier|janv|fevrier|fevr|fev|mars|avril|avr|mai|juin|juillet|juil|aout|septembre|sept|octobre|oct|novembre|nov|decembre|dec)\.?(?:\s+(20\d\d))?/g)) fix(m[3] && +m[3], MOIS[m[2]], +m[1]);
  for (const m of s.matchAll(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d\d))?/g)) fix(m[3] && +m[3], MONTHS[m[1]], +m[2]);
  return out;
}
const RELEASE_WORDS = /sort|sortie|arrive|disponible|d[ée]barque|lancement|pr[ée]vue?|attendue?|release|launch|available|coming|pr[ée]commande|pre-?order/i;

// ---- Calendrier « prochaines sorties » de Pokekalos (produits, dates, prix) ----
async function pokekalosCalendar() {
  const r = await fetchText('https://www.pokekalos.fr/tcgevents');
  if (!r.ok) { log(`[calendrier] Pokekalos ${r.status || r.err}`); return []; }
  // Texte de la page ligne par ligne (une ligne par bloc HTML)
  const text = decode(r.txt.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/section|\/article|\/a|\/span|\/dt|\/dd|\/td|\/tr|\/button|\/time|\/strong|\/b)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' '));
  const lines = text.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (DEBUG) log('[calendrier] extrait de la page :\n' + lines.slice(0, 160).join('\n'));
  const TYPES = /^(coffret|booster|boosters|display|extension|deck|decks|etb|coffret dresseur d.[ée]lite|collection|pok[ée]box|tripack|blister|bundle|kit|mini tin|tin|accessoire|accessoires|prochaine sortie|[ée]v[ée]nement)$/i;
  const SKIP = /^(sortie dans|prix indiqu|contenu du produit|voir|d[ée]j[àa] disponibles?|les dates [àa] confirmer|les prochaines sorties|\d+ produits?|\d+ [àa] venir|\d+ ce mois-ci|aucun produit)/i;
  const out = [], seen = new Set();
  for (let i = 0; i < lines.length; i++) {
    const m = noAcc(lines[i]).match(/^sortie le (\d{1,2})(?:er)?\s+([a-z]+)\.?\s+(20\d\d)/);
    if (!m || !MOIS[m[2]]) continue;
    const date = iso(+m[3], MOIS[m[2]], +m[1]);
    // Nom : la ligne significative juste au-dessus ; type : un mot comme « Coffret » encore au-dessus
    let j = i - 1;
    while (j >= 0 && (SKIP.test(lines[j]) || TYPES.test(lines[j]) || /^\d+[.,]\d{2} ?€/.test(lines[j]))) j--;
    const name = j >= 0 ? lines[j] : '';
    if (!name || name.length < 4 || name.length > 160) continue;
    let type = '';
    for (let k = j - 1; k >= Math.max(0, j - 3); k--) if (TYPES.test(lines[k])) { type = lines[k]; break; }
    let price = null, desc = '';
    for (let k = i + 1; k < Math.min(lines.length, i + 6); k++) {
      if (/^sortie le /i.test(noAcc(lines[k]))) break;
      if (price == null && /^\d{1,4}[.,]\d{2} ?€/.test(lines[k])) price = priceIn(lines[k]);
      if (/^contenu du produit/i.test(lines[k]) && lines[k + 1] && !/^sortie le /i.test(noAcc(lines[k + 1])) && !/fiche [àa] venir/i.test(lines[k + 1])) desc = lines[k + 1].slice(0, 260);
    }
    const key = date + '|' + name;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ date, t: name, type: /^prochaine sortie$/i.test(type) ? '' : type, price, desc, u: 'https://www.pokekalos.fr/tcgevents', src: 'pokekalos-cal' });
  }
  log(`[calendrier] ${out.length} produits lus sur Pokekalos`);
  return out;
}

// ---- Bons plans : flux RSS publics de Dealabs (groupe Pokémon), produits du JCC en français ----
const DEAL_FEEDS = ['https://www.dealabs.com/rss/groupe/pokemon', 'https://www.dealabs.com/rss/groupe/cartes-pokemon', 'https://www.dealabs.com/rss/groupe/cartes-a-collectionner', 'https://www.dealabs.com/rss/groupe/jeux-de-cartes-a-collectionner', 'https://www.dealabs.com/rss/search?q=pok%C3%A9mon'];
const DEAL_PRODUCT = /booster|display|coffret|\betb\b|dresseur d.?[ée]lite|tripack|bundle|pok[ée]box|collection|mini-?bo[iî]te|mini-?tin|\btin\b|\bjcc\b|cartes? pok[ée]mon|portfolio|classeur/i;
const DEAL_NO = /peluche|figurine(?!.*booster)|\bswitch\b|jeu vid[ée]o|nintendo|lego|t-?shirt|\bmug\b|pyjama|sweat|chaussettes?|sac [àa] dos|montre|veilleuse|puzzle|\bpocket\b/i;
const toNum = v => { const x = parseFloat(String(v || '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(x) ? Math.round(x * 100) / 100 : null; };
async function dealabsDeals() {
  const all = new Map(); let ok = false;
  for (const f of DEAL_FEEDS) {
    const r = await fetchText(f);
    log(`[bons plans] ${f} → ${r.status || r.err}`);
    if (!r.ok || !/<(rss|feed)[\s>]/i.test(r.txt.slice(0, 3000))) continue;
    const out = [];
    for (const b of r.txt.match(/<item[\s>][\s\S]*?<\/item>/gi) || []) {
      const t = clean(tagOf(b, 'title')), u = absUrl(clean(tagOf(b, 'link')), r.url), desc = clean(tagOf(b, 'description')).slice(0, 600);
      if (!t || !u) continue;
      const why = !POKE.test(t + ' ' + desc) ? 'pas Pokémon' : !DEAL_PRODUCT.test(t) ? 'pas un produit JCC' : DEAL_NO.test(t) ? 'autre produit' : (FOREIGN.test(t) && !/fran[çc]ais/i.test(t)) ? 'pas en français' : '';
      if (!why || why === 'pas en français') log(`[bons plans] ${why ? '✗ ' + why : '✓'} : ${t.slice(0, 110)}`);
      if (why) continue;
      // Les flux Pepper donnent le marchand et le prix dans une balise dédiée
      const pm = b.match(/<pepper:merchant\b([^>]*)\/?>/i)?.[1] || '';
      const merchant = decode((pm.match(/name=["']([^"']*)["']/i) || [])[1] || '');
      const price = toNum((pm.match(/price=["']([^"']*)["']/i) || [])[1]) ?? priceIn(t);
      const pd = Date.parse(clean(tagOf(b, 'pubDate')));
      out.push({ t, u, d: Number.isFinite(pd) ? new Date(pd).toISOString() : now.toISOString(), src: 'dealabs', price, merchant });
    }
    ok = true;
    for (const x of out) if (!all.has(x.u)) all.set(x.u, x);
  }
  log(`[bons plans] ${all.size} bons plans Pokémon retenus`);
  return { ok, deals: [...all.values()] };
}

// ---- Programme principal ----


const pkCal = await pokekalosCalendar().catch(e => { log('[calendrier] erreur', e.message); return []; });
let curated = [];
try { curated = JSON.parse(await fs.readFile('data/calendar.json', 'utf8')).items || []; } catch {}
FR_SETS = [...new Set([...pkCal.map(e => (e.t.match(/\s[—–-]\s([^—–-]{4,})$/) || [])[1]), ...curated.filter(e => /extension/i.test(e.type || '')).map(e => e.t.replace(/^m[ée]ga-[ée]volution\s*[—–-]\s*/i, '').replace(/\s*\(.*\)$/, ''))].filter(Boolean).map(x => noAcc(x.trim())))];
log('[france] extensions françaises à venir : ' + FR_SETS.join(', '));
const SRC = Object.fromEntries(SOURCES.map(s => [s.id, s]));
function keep(t, desc, src) {
  if (!src || src.lang !== 'fr' || EXCLUDE.test(t)) return false;
  if (FOREIGN.test(t) && !aboutFrSet(t)) return false;
  const txt = t + ' ' + (desc || '').slice(0, 200);
  if (src.need && !src.need.test(t)) return false;
  if (src.kind === 'poke' && !TCG.test(txt)) return false;
  if (src.kind === 'multi' && !(POKE.test(t) && TCG.test(txt))) return false;
  if (src.kind === 'deals' && !(POKE.test(t) && /booster|display|coffret|etb|tripack|bundle|pok[ée]box|collection|mini-?bo[iî]te|carte/i.test(t))) return false;
  return true;
}
const results = await Promise.all(SOURCES.map(async src => ({ src, ...(await fromSource(src)) })));
const fresh = [];
for (const { src, items } of results) {
  for (const it of items.slice(0, 40)) {
    const t = it.t.replace(/\s+[-|–]\s+(Pok[ée]kalos|Pok[ée]bip|Breakflip|Dexerto|Gamewave|PokeGuardian|LorenZone)\b.*$/i, '').replace(/\s*\|\s*PokeGuardian.*$/i, '').trim();
    if (!keep(t, it.desc, src)) continue;
    const pd = Date.parse(it.d);
    const old = prevByUrl.get(it.u);
    const d = Number.isFinite(pd) ? new Date(pd).toISOString() : old?.d || now.toISOString();
    const item = { t, u: it.u, d, src: src.id, lang: src.lang, tag: tagFor(t, src) };
    if (Number.isFinite(pd) || old?.dk) item.dk = 1; // date de publication connue (sinon : date où le robot l'a vue)
    const price = src.kind === 'deals' ? (priceIn(t) ?? priceIn(it.desc)) : null;
    if (price != null) item.price = price;
    item._desc = it.desc;
    fresh.push(item);
  }
}
// Fusion avec les relevés précédents : un site en panne un jour ne fait pas disparaître ses articles
const byUrl = new Map();
for (const i of [...fresh, ...(prev.items || []).filter(i => keep(i.t, '', SRC[i.src])).map(i => ({ ...i, tag: tagFor(i.t, SRC[i.src]) }))]) if (!byUrl.has(i.u)) byUrl.set(i.u, i);
const minDate = new Date(Date.now() - 120 * 864e5).toISOString();
const items = [...byUrl.values()].filter(i => i.d >= minDate).sort((a, b) => (a.d < b.d ? 1 : -1)).slice(0, 160);

// Dates de sortie repérées dans les titres (et dans le résumé quand il parle d'une sortie)
const maxDate = new Date(Date.now() + 420 * 864e5).toISOString().slice(0, 10);
const autoCal = [];
for (const i of fresh) {
  if (!['sortie', 'produit', 'bonplan', 'cartes'].includes(i.tag) || i.d < minDate || i.lang !== 'fr' || /merch|pok[eé]mon center|invitation/i.test(i.t)) continue;
  let dates = datesIn(i.t, i.d);
  if (!dates.length && ['sortie', 'produit'].includes(i.tag)) {
    const sentence = (i._desc || '').split(/(?<=[.!?])\s+/).find(x => RELEASE_WORDS.test(x) && datesIn(x, i.d).length);
    if (sentence) dates = datesIn(sentence, i.d);
  }
  if (FOREIGN.test(i.t)) continue;
  for (const date of dates.slice(0, 1)) if (date >= today && date <= maxDate) autoCal.push({ date, t: i.t, u: i.u, src: i.src, lang: i.lang, price: i.price ?? null, auto: true });
}
const keepPrevAuto = (prev.calendar || []).filter(e => e.auto && e.lang === 'fr' && e.date >= today && !autoCal.some(x => x.u === e.u));
const calendar = [...(pkCal.length ? pkCal : (prev.calendar || []).filter(e => e.src === 'pokekalos-cal' && e.date >= today)), ...autoCal, ...keepPrevAuto]
  .filter(e => e.date >= today).sort((a, b) => (a.date < b.date ? -1 : 1)).slice(0, 80);

for (const i of items) delete i._desc;
// Bons plans : on garde ceux des 30 derniers jours (l'appli n'affiche que les plus récents)
const dl = await dealabsDeals().catch(e => { log('[bons plans] erreur', e.message); return { ok: false, deals: [] }; });
const dealsByUrl = new Map();
for (const x of [...dl.deals, ...(prev.deals || [])]) if (!dealsByUrl.has(x.u)) dealsByUrl.set(x.u, x);
const deals = [...dealsByUrl.values()].filter(x => x.d >= new Date(Date.now() - 30 * 864e5).toISOString()).sort((a, b) => (a.d < b.d ? 1 : -1)).slice(0, 60);
const sources = [...results.map(({ src, items, via }) => ({ id: src.id, name: src.name, lang: src.lang, n: items.length, ok: !!via })), { id: 'dealabs', name: 'Dealabs', lang: 'fr', n: dl.deals.length, ok: dl.ok }];
const out = { format: 'pokeloupe-news', v: 1, updated: now.toISOString(), sources, items, calendar, deals };
const same = JSON.stringify({ items: prev.items, calendar: prev.calendar, deals: prev.deals }) === JSON.stringify({ items, calendar, deals });
if (same && prev.updated) { console.log('Rien de nouveau dans l\'actu.'); process.exit(0); }
await fs.mkdir('history', { recursive: true });
await fs.writeFile(OUT, JSON.stringify(out));
console.log(`Actu : ${items.length} articles (${fresh.length} lus maintenant), ${calendar.length} dates à venir, ${deals.length} bons plans. Sources OK : ${sources.filter(s => s.ok).map(s => s.name).join(', ') || 'aucune'}.`);
