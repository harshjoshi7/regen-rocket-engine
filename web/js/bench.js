// The cooling calculation of regen/offdesign.py, repeated in the browser. Same equations, with the
// combustion gas and the ethanol taken from tables. tests/test_bench.py compares the two.
import { bracket, interp } from "./data.js";

const PA = 101325, G0 = 9.80665, RU = 8314.462618, LBM_FT3 = 16.01846, FT = 0.3048, IN = 0.0254, BTU = 1055.056 / 0.0254 ** 2;
const MW_ETHANOL = 46.068, EXPECTED = { delta: 1.3, psi: 0.0425 };

// bilinear lookup of all columns of a table stored row by row
function grid(xs, ys, v, m, out) {
  const n = ys.length;
  return (x, y) => {
    const i = bracket(xs, x), j = bracket(ys, y), clamp = t => Math.min(Math.max(t, 0), 1);
    const s = clamp((x - xs[i]) / (xs[i + 1] - xs[i])), t = clamp((y - ys[j]) / (ys[j + 1] - ys[j])), k = (i * n + j) * m;
    for (let c = 0; c < m; c++) out[c] = (1 - s) * ((1 - t) * v[k + c] + t * v[k + m + c]) + s * ((1 - t) * v[k + n * m + c] + t * v[k + n * m + m + c]);
    return out;
  };
}

// root of an increasing function between a and b (Illinois method)
function root(f, a, b, tol) {
  let fa = f(a), fb = f(b), side = 0, x = b;
  if (fa * fb > 0) return Math.abs(fa) < Math.abs(fb) ? a : b;
  for (let n = 0; n < 60 && Math.abs(b - a) > tol; n++) {
    x = (fa * b - fb * a) / (fa - fb);
    const fx = f(x);
    if (Math.abs(fx) < 1e-9) break;
    if (fx * fb > 0) { b = x; fb = fx; if (side === -1) fa /= 2; side = -1; }
    else { a = x; fa = fx; if (side === 1) fb /= 2; side = 1; }
    if (Math.abs(fa) < 1e-9 || Math.abs(fb) < 1e-9) break;
  }
  return x;
}

export class Bench {
  constructor(engine, t) {
    this.t = t;
    this.b = t.base;
    const s = engine.stations, xt = engine.geometry.xt;
    this.set = { x: s.x, r: s.r };
    this.xt = s.x.reduce((a, v, k) => Math.abs(v - xt) < Math.abs(s.x[a] - xt) ? k : a, 0);
    this.gasAt = grid(t.gas.of, t.gas.pc, t.gas.v, 7, new Float64Array(7));
    this.liquid = grid(t.liquid.T, t.liquid.p, t.liquid.v, 4, new Float64Array(4));
    this.machs = new Map();
    this.stock = { film: t.base.film, n: t.base.n, height: t.base.height_mm[0], width: t.base.width_mm[0], wall: t.base.wall_mm };
  }

  sat(name, p) { return interp(this.t.sat.p, this.t.sat[name], p); }

  mach(set, g) {
    const key = g.toFixed(3), { rt, xt } = this.b;
    if (!this.machs.has(key)) this.machs.set(key, set.r.map((r, k) => {
      const A = (r / rt) ** 2, up = set.x[k] > xt, e = (g + 1) / 2 / (g - 1);
      if (A <= 1 + 1e-9) return 1;
      const f = M => (2 / (g + 1) * (1 + (g - 1) / 2 * M * M)) ** e / M - A;
      let a = up ? 1 : 1e-4, b = up ? 6 : 1;
      for (let n = 0; n < 40; n++) { const m = (a + b) / 2; (f(m) > 0) === up ? b = m : a = m; }
      return (a + b) / 2;
    }));
    return this.machs.get(key);
  }

  bartz(c, dt, ar, mach, Twg) {
    const { g, mw, cp, T0 } = c, pr = 4 * g / (9 * g - 5), f = 1 + (g - 1) / 2 * mach * mach;
    return 0.026 / dt ** 0.2 * (1.184e-7 * mw ** 0.5 * T0 ** 0.6) ** 0.2 * cp / pr ** 0.6 * (c.pc / c.cstar) ** 0.8 * (1 / 0.941 * 2) ** 0.1
      * ar ** -0.9 * (0.5 * Twg / T0 * f + 0.5) ** -0.68 * f ** -0.12;
  }

  adiabatic(c, M) {
    const k = (c.g - 1) / 2 * M * M;
    return c.T0 * (1 + (4 * c.g / (9 * c.g - 5)) ** (1 / 3) * k) / (1 + k);
  }

  // Liquid film length and the wall temperatures behind it, NASA SP-8124 Appendix B
  film(set, c, flow, total, Tin, { delta, psi } = EXPECTED) {
    const { rc, rt } = this.b, { x, r } = set, p = c.pc, cp = c.cp, G = p / c.cstar * (rt / rc) ** 2, rho = p * c.mw / (RU * c.T0);
    let B = 3, Tif, dh;
    for (let n = 0; n < 50; n++) {
      const pv = p / (1 + MW_ETHANOL / (B * c.mw));
      Tif = this.sat("T", pv);
      const Tl = Math.min(Tin, Tif - 0.1);
      dh = this.sat("hv", pv) - this.sat("hl", pv) + this.liquid((Tl + Tif) / 2, Math.max(p, 2e5))[1] * (Tif - Tl);
      const next = cp * (c.T0 - Tif) / dh, done = Math.abs(next - B) < 1e-6;
      B = next;
      if (done) break;
    }
    const Xr = delta * Math.sqrt(rho / LBM_FT3 / 32.174) * G / rho / FT * (c.T0 / Tif) ** 0.25;
    const Xe = Xr / interp(this.t.sat.T, this.t.sat.sigma, Tif) / 1e4, col = q => this.t.b1.map(v => v[q]);
    const A = interp(this.b1x ??= col(0), this.b1a ??= col(1), Xe) / IN, a = interp(this.b1x, this.b1b ??= col(2), Xe) * (1 + 3 * Xr ** -0.8);
    const V = Math.PI * 2 * rc * this.bartz(c, 2 * rt, (rc / rt) ** 2, 0, Tif) / cp * B * a;
    const L = Math.min(Math.log(1 + A * flow / V) / A, this.b.lcyl);
    const n = x.length, path = [0], s = [0];
    for (let k = 1; k < n; k++) {
      const ds = Math.hypot(x[k] - x[k - 1], r[k] - r[k - 1]);
      s.push(s[k - 1] + ds);
      path.push(path[k - 1] + 0.5 * (r[0] / r[k] + r[0] / r[k - 1]) * ds);
    }
    const start = 1 / (0.6 * B / (1 + B)) - 1, core = total / flow - 1, pL = interp(s, path, L), v = this.t.vapour, hf = interp(v.T, v.h, Tif);
    const eta = [], mixed = [], liquid = [], Taw = [];
    for (let k = 0; k < n; k++) {
      const wet = s[k] < L, y = psi * Math.max(path[k] - pL, 0) / r[0], we = core * (2 * y * Math.sqrt(Math.max(1 - start / core, 0)) - y * y) + start;
      const theta = we < start + 0.6 ? 0.6 + 0.263 * (we - start) : 0.758, e = wet ? 1 : 1 / (theta * (1 + we)), bare = this.adiabatic(c, c.mach[k]);
      eta.push(e); mixed.push(wet ? 0 : we); liquid.push(wet);
      const sum = (1 - e) * cp * c.T0 - cp * (c.T0 - bare) - e * dh;
      Taw.push(wet ? Tif : root(T => (e * (interp(v.T, v.h, T) - hf) + (1 - e) * cp * T - sum) / 1e6, 250, 3500, 0.01));
    }
    return { L, Tif, eta, mixed, liquid, Taw };
  }

  // One pass from the nozzle exit to the injector. Returns null where the coolant model does not apply.
  march(set, c, hw, fuel, pIn, scale, film) {
    const { x, r } = set, { rt, rc, width_mm, height_mm, rough_um, fuel_in_K } = this.b, N = x.length, wall = hw.wall / 1e3, rough = rough_um / 1e6;
    const o = {}; for (const q of ["q", "Twg", "Twc", "Tb", "p", "v", "Taw", "margin", "Tsat"]) o[q] = new Array(N);
    let Tb = fuel_in_K, p = pIn, Q = 0;
    for (let i = N - 1; i >= 0; i--) {
      const s = Math.min(Math.max((r[i] - rt) / (rc - rt), 0), 1), w = (hw.width + (width_mm[1] - width_mm[0]) * s) / 1e3, h = (hw.height + (height_mm[1] - height_mm[0]) * s) / 1e3;
      const rib = 2 * Math.PI * (r[i] + wall) / hw.n - w, dh = 2 * w * h / (w + h), [rho, cp, mu, k] = this.liquid(Tb, p), v = fuel / (hw.n * w * h * rho);
      const re = rho * v * dh / mu, pr = cp * mu / k;
      if (rib <= 0 || re < 3000) return null;
      const f = (-1.8 * Math.log10((rough / dh / 3.7) ** 1.11 + 6.9 / re)) ** -2;
      const hc = k / dh * (f / 8) * (re - 1000) * pr / (1 + 12.7 * Math.sqrt(f / 8) * (pr ** (2 / 3) - 1));
      const M = c.mach[i], Taw = film ? film.Taw[i] : this.adiabatic(c, M), wet = film?.liquid[i], strip = 2 * Math.PI * r[i] / hw.n;
      const cond = T => { const t = Math.min(Math.max(T, 298), 973) / 1000; return -39.86 * t ** 3 + 4.17 * t * t + 0.97 * t + 329.14; };
      const flux = T => (wet ? 1e7 : scale * this.bartz(c, 2 * rt, (r[i] / rt) ** 2, M, T)) * (Taw - T);
      const err = T => { const q = flux(T), Tc = T - q * wall / cond(T), m = Math.sqrt(2 * hc / (cond(Tc) * rib)); return hc * (Tc - Tb) * (w + 2 * Math.tanh(m * h) / m) / strip - q; };
      const Twg = root(T => err(T) / 1e6, Math.min(Tb, Taw), Math.max(Tb, Taw), 0.02), q = flux(Twg), Twc = Twg - q * wall / cond(Twg), Tsat = this.sat("T", p);
      const chf = (0.1003 + 0.05264 * Math.sqrt(v / FT * Math.max(Tsat - Tb, 0) * 1.8)) * (1.17 - 8.56e-4 * p / 6894.757) * BTU;
      o.q[i] = q / 1e6; o.Twg[i] = Twg; o.Twc[i] = Twc; o.Tb[i] = Tb; o.p[i] = p / 1e5; o.v[i] = v; o.Taw[i] = Taw; o.Tsat[i] = Tsat;
      o.margin[i] = chf / Math.max(hc * (Twc - Tb), chf / 10);
      if (i) {
        const ds = Math.hypot(x[i] - x[i - 1], r[i] - r[i - 1]);
        Tb += q * strip * ds * hw.n / (fuel * cp);
        p -= f * ds / dh * 0.5 * rho * v * v;
        Q += q * 2 * Math.PI * r[i] * ds;
        if (Tb >= Tsat) { Tb = Tsat - 0.01; o.boils = true; }
      }
    }
    o.Q = Q;
    return o;
  }

  // Steady state of the engine for the two flows [kg/s]. hw: film share, channel count, channel depth and
  // width at the throat [mm], hot wall [mm]. blocked: share of the film lost. scale: heat from the gas against Bartz.
  solve(fuel, lox, hw = this.stock, { blocked = 0, scale = 1 } = {}) {
    const b = this.b, set = this.set, mdot = fuel + lox, of = lox / fuel, core = of / (1 - hw.film), share = hw.film / (1 + of);
    let pc = b.pc * mdot / b.mdot, mixed = 8, c, cf;
    for (let n = 0; n < 5; n++) {
      const g = this.gasAt(core, pc);
      c = { pc, Tc: g[0], T0: g[0] * b.eta_cstar ** 2, mw: g[1], cp: g[2], g: g[3], cstar: g[4] * b.eta_cstar };
      c.mach = this.mach(set, g[6]);
      let area = g[4], thrust = g[4] * g[5];
      if (hw.film) {
        const y = share * (1 + mixed), layer = this.gasAt(mixed * core / (1 + core) / (1 + mixed / (1 + core)), pc);
        area = (1 - y) * area + y * layer[4];
        thrust = (1 - y) * thrust + y * layer[4] * layer[5];
        mixed = this.film(set, c, fuel * hw.film, mdot, 400).mixed[this.xt];
      }
      cf = thrust / area;
      pc = area * b.eta_cstar * mdot / b.at;
    }
    c.pc = pc;
    const thrust = (cf - PA / pc * b.expansion) * b.eta_cf * pc * b.at, out = { pc: pc / 1e5, thrust, isp: thrust / mdot / G0, of, core, Tc: c.Tc };
    const flow = fuel * hw.film * (1 - blocked), pOut = pc + b.drop * (fuel / b.fuel) ** 2;
    let dp = 3e5, Tf = 400, o, film = null;
    for (let n = 0; n < 4; n++) {
      if (flow > 1e-6) film = this.film(set, c, flow, mdot, Tf);
      o = this.march(set, c, hw, fuel, pOut + dp, scale, film);
      if (!o) return Object.assign(out, { outside: true, min: NaN });
      dp = pOut + dp - o.p[0] * 1e5;
      Tf = o.Tb[0];
    }
    const min = Math.min(...o.margin), at = o.margin.indexOf(min);
    return Object.assign(out, o, { min, at, x: set.x[at], dp: dp / 1e5, film: film && { L: film.L, eta: film.eta }, hot: Math.max(...o.Twg), supply: o.p.at(-1) });
  }
}
