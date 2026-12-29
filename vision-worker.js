// Reconnaissance des cartes sur l'appareil (aucun serveur, aucune clé) : trouve la carte dans l'image, la redresse,
// calcule son empreinte et la compare à celles de toutes les cartes connues.
/* global importScripts, ort */
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const LW = 160, LH = 224, D = 128;
let EW = 128, EH = 176, GW = 288, GH = 400; // tailles d'entrée, données par cards.json
let loc, emb, lng, E, base, N, qs;
async function bytes(u, tick) {
  const r = await fetch(u); if (!r.ok) throw new Error(u);
  const rd = r.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; tick(value.length); }
  const o = new Uint8Array(n); let p = 0; for (const x of parts) { o.set(x, p); p += x.length; } return o;
}
async function init(m) {
  if (m.dim) { [EW, EH] = m.dim.emb; if (m.dim.lang) [GW, GH] = m.dim.lang; }
  let got = 0; const tick = n => { got += n; postMessage({ t: 'load', p: Math.min(.99, got / m.size) }); }, v = '?v=' + m.v;
  const [a, b, e, g] = await Promise.all(['loc.onnx', 'emb.onnx', 'emb.bin', 'lang.onnx'].filter(f => m.files.includes(f)).map(f => bytes('data/vision/' + f + v, tick)));
  importScripts('lib/ort.wasm.min.js'); // onnxruntime-web 1.31.1 (Microsoft, licence MIT)
  ort.env.wasm.wasmPaths = { mjs: new URL('lib/ort-wasm-simd-threaded.mjs', self.location.href).href, wasm: ORT + 'ort-wasm-simd-threaded.wasm' }; ort.env.wasm.numThreads = 1;
  const o = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  loc = await ort.InferenceSession.create(a, o); emb = await ort.InferenceSession.create(b, o);
  if (g) lng = await ort.InferenceSession.create(g, o);
  E = new Int8Array(e.buffer); N = E.length / D; base = Uint8Array.from(m.base); qs = m.scale;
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
const run = async (s, d, w, h) => (await s.run({ x: new ort.Tensor('float32', d, [1, 3, h, w]) })).y.data;
// Meilleures cartes de chaque base : européenne (1), japonaise (2)
function search(z, k = 6) {
  const tops = [null, [], []];
  for (let i = 0, o = 0; i < N; i++, o += D) {
    let s = 0; for (let j = 0; j < D; j += 4) s += E[o + j] * z[j] + E[o + j + 1] * z[j + 1] + E[o + j + 2] * z[j + 2] + E[o + j + 3] * z[j + 3];
    const top = tops[base[i]];
    if (top.length < k || s > top[top.length - 1][1]) { let p = top.length; while (p && top[p - 1][1] < s) p--; top.splice(p, 0, [i, s]); if (top.length > k) top.pop(); }
  }
  const f = tops[1].map(([i, s]) => [i, s / qs]), j = tops[2].map(([i, s]) => [i, s / qs]); return { f, j, s: Math.max(f[0]?.[1] ?? 0, j[0]?.[1] ?? 0) };
}
async function look(px, W, H) {
  const r = await run(loc, warp(px, W, H, [0, 0, W, 0, W, H, 0, H], LW, LH, Math.max(1, Math.round(W / LW))), LW, LH), p = 1 / (1 + Math.exp(-r[8]));
  let q = Array.from(r.slice(0, 8), (v, i) => v * (i % 2 ? H : W));
  if (p < .5) return { p, q, f: [], j: [] };
  const w = Math.hypot(q[2] - q[0], q[3] - q[1]), ss = Math.max(1, Math.min(5, Math.round(w / EW)));
  let t = search(await run(emb, warp(px, W, H, q, EW, EH, ss), EW, EH));
  if (t.s < .56) { // carte à l'envers ? seulement si c'est nettement mieux dans l'autre sens
    const q2 = [q[4], q[5], q[6], q[7], q[0], q[1], q[2], q[3]], t2 = search(await run(emb, warp(px, W, H, q2, EW, EH, ss), EW, EH)); if (t2.s > t.s + .1) { t = t2; q = q2; }
  }
  let lang = null;
  if (lng && t.s > .5) { const o = await run(lng, warp(px, W, H, q, GW, GH, Math.max(1, Math.round(w / GW))), GW, GH), m = Math.max(...o), e = Array.from(o, v => Math.exp(v - m)), z = e.reduce((a, b) => a + b, 0); lang = e.map(v => v / z); }
  return { p, q, f: t.f, j: t.j, lang };
}
onmessage = async ({ data: m }) => {
  try {
    if (m.t === 'init') return await init(m);
    const t0 = performance.now(), res = await look(m.px, m.W, m.H);
    postMessage({ t: 'res', n: m.n, ms: performance.now() - t0, ...res });
  } catch (e) { postMessage({ t: 'err', n: m.n, m: String(e?.message || e) }); }
};
