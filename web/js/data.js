// Loads the results written by build.py and looks values up in them.
const load = async (url, kind) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r[kind]();
};
export const loadEngine = () => load("data/engine.json", "json");

// Flow file: X nodes, R nodes, then Mach, T [K], p [bar], speed, u, v [m/s] per cell, row by row from the axis.
export async function loadFlow(engine, alt) {
  const info = engine.flows[alt], a = new Float32Array(await load(`data/flow_${alt}km.bin`, "arrayBuffer"));
  const { ni, nj } = info, n = ni * nj;
  let k = 0;
  const take = m => a.subarray(k, k += m);
  const f = { ...info, X: take(ni + 1), R: take((ni + 1) * (nj + 1)) };
  for (const q of ["mach", "T", "p", "speed", "u", "v"]) f[q] = take(n);
  return f;
}

export function bracket(a, v, n = a.length) {        // largest i with a[i] <= v, within 0..n-2
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (a[m] <= v) lo = m; else hi = m; }
  return lo;
}
export function interp(xs, ys, x) {
  const i = bracket(xs, x), t = Math.min(Math.max((x - xs[i]) / (xs[i + 1] - xs[i]), 0), 1);
  return ys[i] + t * (ys[i + 1] - ys[i]);
}

// Cell index at axial position x and radius r, or -1 outside the solved region
export function cellAt(f, x, r) {
  const N = f.ni + 1;
  if (x < f.X[0] || x >= f.X[f.ni] || r < 0) return -1;
  const i = bracket(f.X, x), t = (x - f.X[i]) / (f.X[i + 1] - f.X[i]);
  const R = j => f.R[j * N + i] * (1 - t) + f.R[j * N + i + 1] * t;
  let lo = 0, hi = i < f.ie ? f.nn : f.nj;
  if (r >= R(hi)) return -1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (R(m) <= r) lo = m; else hi = m; }
  return lo * f.ni + i;
}

// Colour scales. Mach turns at 1 (pale); the others run from dark to light.
const MAPS = {
  mach: [[0, 24, 62, 128], [0.25, 92, 148, 208], [0.5, 240, 238, 232], [0.75, 226, 124, 74], [1, 134, 24, 36]],
  heat: [[0, 26, 12, 58], [0.25, 98, 24, 110], [0.5, 186, 54, 85], [0.75, 243, 122, 30], [1, 252, 226, 120]],
  blue: [[0, 14, 38, 84], [0.5, 42, 120, 214], [1, 205, 226, 251]],
  // steps at a burnout margin of 1 and 1.3, in the colours of the map on the test stand
  stand: [[0, 150, 34, 20], [0.499, 226, 84, 46], [0.5, 240, 160, 80], [0.649, 244, 190, 120], [0.65, 40, 112, 108], [1, 150, 226, 196]],
  margin: [[0, 176, 32, 40], [0.5, 240, 238, 232], [1, 28, 110, 176]],
};
export function colour(map, s, out = [0, 0, 0]) {
  const m = MAPS[map];
  s = Math.min(Math.max(s, 0), 1);
  let k = 1;
  while (m[k][0] < s) k++;
  const a = m[k - 1], b = m[k], f = (s - a[0]) / (b[0] - a[0]);
  for (let c = 0; c < 3; c++) out[c] = a[c + 1] + f * (b[c + 1] - a[c + 1]);
  return out;
}
export const gradient = map => `linear-gradient(90deg, ${MAPS[map].map(q => `rgb(${q.slice(1)}) ${q[0] * 100}%`).join(", ")})`;
