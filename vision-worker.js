// Reconnaissance des cartes sur l'appareil (aucun serveur, aucune clé) : trouve la carte dans l'image, la redresse,
// calcule son empreinte et la compare à celles de toutes les cartes connues.
/* global importScripts, ort */
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const LW = 160, LH = 224, D = 128;
let EW = 128, EH = 176, GW = 288, GH = 400; // tailles d'entrée, données par cards.json
let loc, emb, lng, num, keys, off, txt, tw, sc, E, base, N, qs;
async function bytes(u, tick) {
  const r = await fetch(u); if (!r.ok) throw new Error(u);
  const rd = r.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; tick(value.length); }
  const o = new Uint8Array(n); let p = 0; for (const x of parts) { o.set(x, p); p += x.length; } return o;
}
async function init(m) {
  if (m.dim) { [EW, EH] = m.dim.emb; if (m.dim.lang) [GW, GH] = m.dim.lang; }
  let got = 0; const tick = n => { got += n; postMessage({ t: 'load', p: Math.min(.99, got / m.size) }); }, v = '?v=' + m.v;
  const [a, b, e, g, nb] = await Promise.all(['loc.onnx', 'emb.onnx', 'emb.bin', 'lang.onnx', 'num.onnx'].filter(f => m.files.includes(f)).map(f => bytes('data/vision/' + f + v, tick)));
  importScripts('lib/ort.wasm.min.js'); // onnxruntime-web 1.31.1 (Microsoft, licence MIT)
  ort.env.wasm.wasmPaths = { mjs: new URL('lib/ort-wasm-simd-threaded.mjs', self.location.href).href, wasm: ORT + 'ort-wasm-simd-threaded.wasm' }; ort.env.wasm.numThreads = 1;
  const o = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  loc = await ort.InferenceSession.create(a, o); emb = await ort.InferenceSession.create(b, o);
  if (g) lng = await ort.InferenceSession.create(g, o);
  if (nb) num = await ort.InferenceSession.create(nb, o);
  keys = m.keys; off = { f: {}, j: {}, c: {}, ...m.off }; txt = m.txt || {}; tw = Int32Array.from(m.tw || []);
  E = new Int8Array(e.buffer); N = E.length / D; base = Uint8Array.from(m.base); sc = new Float32Array(N); qs = m.scale;
  postMessage({ t: 'ready' });
}
// Homographie (carré unité → 4 coins)
function homo(q) {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = q, dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  const d = dx1 * dy2 - dx2 * dy1, g = (dx3 * dy2 - dx2 * dy3) / d, h = (dx1 * dy3 - dx3 * dy1) / d;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
}
// Redresse la zone q de l'image RGBA en w × h (moyenne de ss × ss points par pixel), en tenseur RVB [-1, 1]
function warp(px, W, H, q, w, h, ss) {
  const [a, b, c, d, e, f, g, k] = homo(q), o = new Float32Array(3 * w * h), n = w * h, inv = 1 / (ss * ss * 127.5);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r0 = 0, g0 = 0, b0 = 0;
    for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) {
      const u = (x + (i + .5) / ss) / w, v = (y + (j + .5) / ss) / h, z = 1 / (g * u + k * v + 1);
      const sx = Math.min(W - 1.001, Math.max(0, (a * u + b * v + c) * z - .5)), sy = Math.min(H - 1.001, Math.max(0, (d * u + e * v + f) * z - .5));
      const X = sx | 0, Y = sy | 0, fx = sx - X, fy = sy - Y, p = (Y * W + X) * 4, r = p + W * 4, A = (1 - fx) * (1 - fy), B = fx * (1 - fy), C = (1 - fx) * fy, G = fx * fy;
      r0 += px[p] * A + px[p + 4] * B + px[r] * C + px[r + 4] * G; g0 += px[p + 1] * A + px[p + 5] * B + px[r + 1] * C + px[r + 5] * G; b0 += px[p + 2] * A + px[p + 6] * B + px[r + 2] * C + px[r + 6] * G;
    }
    const t = y * w + x; o[t] = r0 * inv - 1; o[n + t] = g0 * inv - 1; o[2 * n + t] = b0 * inv - 1;
  }
  return o;
}
// --- Numéro imprimé (« 182/189 ») : départage les cartes à l'illustration identique ---
const CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ/-', NW = 320, NH = 96, NT = 160, NC = 39, CAP = .16;
const sideOf = (b, sid) => b === 'c' ? 0 : b === 'j' ? (/^(S|SV|M|MC|SM|CS|SC|AC|SN)/.test(sid) ? 0 : 1) : (/^(sv|swsh|sm|me|30th|cel25|det)/.test(sid) ? 0 : 1);
// Textes possibles pour une carte ; null : numéro inconnu ou réimprimé tel quel (Collections Classiques) → ne compte pas
function printed(key) {
  const b = key[0], id = key.slice(2), i = id.lastIndexOf('-'), sid = id.slice(0, i), lid = id.slice(i + 1).toUpperCase();
  if (b === 'c') { const x = txt[key] || (/^\d+$/.test(lid) && off.c[sid] ? `${lid}/${String(off.c[sid]).padStart(3, '0')}` : ''); return /^\d+\/./.test(x) ? [x.toUpperCase()] : ['~']; } // Chine continentale
  if (/^(30th-c|cel25cc|cel25c)$/.test(sid)) return null;
  const g = lid.match(/^(TG|GG)\d+$/); if (g) return [`${lid}/${g[1] === 'TG' ? 'TG30' : 'GG70'}`];
  if (!/^\d+$/.test(lid)) return /^[A-Z]{2,}\d+$/.test(lid) && /p$/.test(sid) ? [lid] : null;
  if (b === 'j' && /^(SV|S|SM|XY|BW|M)-P$/.test(sid)) return [`${lid}/${sid}`, `${lid.padStart(3, '0')}/${sid}`];
  const o = off[b][sid]; if (!o || /(^|\W|[a-z])p$|-P$|^mc|^tk|^2\d{3}|^fut|^pop/i.test(sid)) return ['~' + lid]; // promo : numéro sans total
  const n = String(parseInt(lid, 10)), z = n.padStart(3, '0'), oz = String(o).padStart(3, '0');
  return [...new Set([`${lid}/${o}`, `${lid}/${oz}`, `${n}/${o}`, `${z}/${oz}`])];
}
function ctc(P, t) { // log-probabilité du texte t
  const L = [0]; for (const c of t) { L.push(CH.indexOf(c) + 1, 0); }
  const S = L.length; let a = new Float64Array(S).fill(-1e9); a[0] = P[0]; a[1] = P[L[1]];
  const add = (x, y) => { const m = Math.max(x, y); return m < -1e8 ? -1e9 : m + Math.log1p(Math.exp(Math.min(x, y) - m)); };
  for (let k = 1; k < NT; k++) { const n = new Float64Array(S); for (let s = 0; s < S; s++) { let v = a[s]; if (s) v = add(v, a[s - 1]); if (s > 1 && L[s] && L[s] !== L[s - 2]) v = add(v, a[s - 2]); n[s] = v + P[k * NC + L[s]]; } a = n; }
  return add(a[S - 1], a[S - 2]);
}
async function readNum(px, W, H, q, side) {
  const [a, b, c, d, e, f, g, k] = homo(q), at = (u, v) => { const z = 1 / (g * u + k * v + 1); return [(a * u + b * v + c) * z, (d * u + e * v + f) * z]; };
  const x0 = side ? .55 : 0, x1 = side ? 1 : .45, r = warp(px, W, H, [...at(x0, .89), ...at(x1, .89), ...at(x1, .99), ...at(x0, .99)], NW, NH, 1), n = NW * NH, o = new Float32Array(n);
  let m = 0, v = 0; for (let i = 0; i < n; i++) { o[i] = ((r[i] * .299 + r[n + i] * .587 + r[2 * n + i] * .114) + 1) * 127.5; m += o[i]; } m /= n;
  for (let i = 0; i < n; i++) v += (o[i] - m) ** 2; v = Math.sqrt(v / n) + 12; for (let i = 0; i < n; i++) o[i] = (o[i] - m) / v;
  const P = (await num.run({ x: new ort.Tensor('float32', o, [1, 1, NH, NW]) })).y.data; let t = '', p = 0, lp = 0;
  for (let i = 0; i < NT; i++) { let bi = 0; for (let j = 1; j < NC; j++) if (P[i * NC + j] > P[i * NC + bi]) bi = j; lp += P[i * NC + bi]; if (bi && bi !== p) t += CH[bi - 1]; p = bi; }
  return { P, t, lp };
}
// Corrige les scores visuels avec le numéro lu : pénalité d'autant plus forte que le numéro de la carte est peu crédible
// Cartes japonaises et chinoises par numéro imprimé (« 43/187 ») : rattrape celles dont l'image de référence est mauvaise
let numIdx = null;
function byNumber(b, n, f) {
  if (!numIdx) { numIdx = new Map(); for (let i = 0; i < N; i++) if (base[i] > 1) { const m = printed(keys[i])?.[0].match(/^(\d+)\/(\d+)$/); if (m) { const k = `${base[i]}:${+m[1]}/${+m[2]}`; numIdx.has(k) ? numIdx.get(k).push(i) : numIdx.set(k, [i]); } } }
  const l = (numIdx.get(`${b}:${n}`) || []).map(i => { let d = 0; if (f >= 0) for (let k = 0; k < D; k++) d += E[i * D + k] * E[f * D + k]; return [i, Math.max(sc[i] / qs, d / qs / qs)]; }) // ressemblance à l'image, ou à la carte européenne reconnue
   .sort((x, y) => y[1] - x[1]);
  return l[0]?.[1] >= .33 && (l.length < 2 || l[0][1] - l[1][1] > .08) ? l[0] : null;
}
async function withNumber(px, W, H, q, t, local, asia) {
  if (!num || t.s < .5) return null;
  const cl = [t.f, t.j, t.c].map(l => l.length > 1 && (l[0][1] - l[1][1] < .12 || l[0][1] < .68)); // le numéro ne corrige que s'il y a un doute
  const all = [...t.f.map(x => ['f', x, t.s]), ...t.j.map(x => ['j', x, t.s]), ...t.c.map(x => ['c', x, t.c[0][1]])];
  const use = all.filter(([, x, s]) => x[1] > s - .16).map(([b, x]) => { const k = keys[x[0]]; return { x, b: 'fjc'.indexOf(b), side: sideOf(b, k.slice(2, k.lastIndexOf('-'))), txt: printed(k) }; });
  const R = [null, null]; for (const s of [0, 1]) if (use.some(u => u.side === s) || (asia && !s)) R[s] = await readNum(px, W, H, q, s);
  // Lecture fiable : du texte « 12/34 » (ou un numéro de promo), sans hésitation
  const ok = R.map(r => r && /^([A-Z]{0,4}\d{1,4}\/[A-Z]{0,2}\d{2,3}|\d{3}\/[A-Z]{1,2}-P|[A-Z]{2,4}\d{2,3})$/.test(r.t) && r.lp > -2.5);
  if (!ok[0] && !ok[1]) return R[0]?.t || R[1]?.t || '';
  let hit = false; const nd = t.nd = [99, 99, 99];
  for (const u of use) {
    if (!ok[u.side] || !u.txt) continue; const r = R[u.side];
    u.d = u.txt[0][0] === '~' ? 12 : Math.min(12, Math.max(0, r.lp - Math.max(...u.txt.map(s => ctc(r.P, s)))));
    if (u.d < 5) hit = true; if (r.t.includes('/')) nd[u.b] = Math.min(nd[u.b], u.d); // numéro connu en Europe, au Japon, en Chine ?
  }
  const full = asia && !hit && ok[0] && R[0].lp > -1.2 && R[0].t.match(/^(\d{1,3})\/(\d{2,3})$/);
  if (full) for (const [b, l, k] of [[2, t.j, 1], [3, t.c, 2]]) {
    const r = byNumber(b, `${+full[1]}/${+full[2]}`, t.f[0]?.[1] > .6 ? t.f[0][0] : -1); if (!r) continue;
    const p = l.findIndex(x => x[0] === r[0]); if (p >= 0) l.splice(p, 1); l.unshift([r[0], Math.max(r[1], t.s - .02)]); nd[k] = 0; hit = true;
  }
  // Coréen, thaï… : si aucune carte connue ne porte ce numéro, c'est une édition propre au pays → le visuel décide, l'appli cherche l'édition par le numéro
  if (hit || !local) for (const u of use) if (u.d && cl[u.b]) u.x[1] -= Math.min(CAP, u.d * .02);
  for (const l of [t.f, t.j, t.c]) l.sort((a, b) => b[1] - a[1]); return (ok[0] ? R[0].t : '') || R[1].t;
}
const run = async (s, d, w, h) => (await s.run({ x: new ort.Tensor('float32', d, [1, 3, h, w]) })).y.data;
// Meilleures cartes de chaque base : européenne (1), japonaise (2)
function search(z, k = 30) {
  const tops = [null, [], [], []]; let own = 0;
  for (let i = 0, o = 0; i < N; i++, o += D) {
    let s = 0; for (let j = 0; j < D; j += 4) s += E[o + j] * z[j] + E[o + j + 1] * z[j + 1] + E[o + j + 2] * z[j + 2] + E[o + j + 3] * z[j + 3];
    sc[i] = s; if (base[i] === 3 && s > own) own = s;
  }
  // Carte chinoise : comparée aussi à l'empreinte de sa jumelle européenne ou japonaise (même illustration)
  for (let k = 0; k < tw.length; k += 2) { const s = sc[tw[k + 1]] - .01 * qs; if (s > sc[tw[k]]) sc[tw[k]] = s; }
  for (let i = 0; i < N; i++) {
    const s = sc[i], top = tops[base[i]];
    if (top.length < k || s > top[top.length - 1][1]) { let p = top.length; while (p && top[p - 1][1] < s) p--; top.splice(p, 0, [i, s]); if (top.length > k) top.pop(); }
  }
  const [f, j, c] = [1, 2, 3].map(b => tops[b].map(([i, s]) => [i, s / qs])); return { f, j, c, own: own / qs, s: Math.max(f[0]?.[1] ?? 0, j[0]?.[1] ?? 0, c[0]?.[1] ?? 0) };
}
async function look(px, W, H) {
  const r = await run(loc, warp(px, W, H, [0, 0, W, 0, W, H, 0, H], LW, LH, Math.max(1, Math.round(W / LW))), LW, LH), p = 1 / (1 + Math.exp(-r[8]));
  let q = Array.from(r.slice(0, 8), (v, i) => v * (i % 2 ? H : W));
  if (p < .5) return { p, q, f: [], j: [], c: [] };
  const w = Math.hypot(q[2] - q[0], q[3] - q[1]), ss = Math.max(1, Math.min(5, Math.round(w / EW)));
  let t = search(await run(emb, warp(px, W, H, q, EW, EH, ss), EW, EH));
  if (t.s < .56) { // carte à l'envers ? seulement si c'est nettement mieux dans l'autre sens
    const q2 = [q[4], q[5], q[6], q[7], q[0], q[1], q[2], q[3]], t2 = search(await run(emb, warp(px, W, H, q2, EW, EH, ss), EW, EH)); if (t2.s > t.s + .1) { t = t2; q = q2; }
  }
  let lang = null;
  if (lng && t.s > .5) { const o = await run(lng, warp(px, W, H, q, GW, GH, Math.max(1, Math.round(w / GW))), GW, GH), m = Math.max(...o), e = Array.from(o, v => Math.exp(v - m)), z = e.reduce((a, b) => a + b, 0); lang = e.map(v => v / z); }
  // Ressemblance avant correction par le numéro : la mise en page aide à reconnaître une carte de Chine continentale
  const raw = [t.f[0]?.[1] ?? 0, t.j[0]?.[1] ?? 0, t.own], no = await withNumber(px, W, H, q, t, lang && lang[7] + lang[8] + lang[10] + lang[11] > .5, lang && lang.slice(6).reduce((a, b) => a + b, 0) > .5);
  return { p, q, f: t.f.slice(0, 6), j: t.j.slice(0, 6), c: t.c.slice(0, 6), raw, lang, no, nd: t.nd };
}
onmessage = async ({ data: m }) => {
  try {
    if (m.t === 'init') return await init(m);
    const t0 = performance.now(), res = await look(m.px, m.W, m.H);
    postMessage({ t: 'res', n: m.n, ms: performance.now() - t0, ...res });
  } catch (e) { postMessage({ t: 'err', n: m.n, m: String(e?.message || e) }); }
};
