// The computed gas flow, drawn on the two cut faces, with particles carried by it.
import * as THREE from "three";
import { S } from "./model.js";
import { cellAt, colour } from "./data.js";

const COUNT = 900, SLOW = 1 / 2500;                        // particle time runs 2500 times slower
export const MODES = {
  T: { label: "Temperature", unit: "K", map: "heat", digits: 0 },
  mach: { label: "Mach number", unit: "", map: "mach", digits: 2 },
  speed: { label: "Speed", unit: "m/s", map: "blue", digits: 0 },
  p: { label: "Pressure (log scale)", unit: "bar", map: "heat", digits: 2 },
};

export class GasFlow extends THREE.Group {
  constructor() {
    super();
    this.mode = "T";
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3));
    this.dots = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 0.022, transparent: true, opacity: 0.85, depthWrite: false }));
    this.dots.frustumCulled = false;
    this.state = Array.from({ length: COUNT }, () => ({ x: 0, r: 0, s: 1 }));
  }

  setFlow(f) {
    this.f = f;
    for (const m of [...this.children]) if (m !== this.dots) { m.geometry.dispose(); m.material.map.dispose(); m.material.dispose(); }
    this.clear();
    const N = f.ni + 1, sheet = (j0, j1, i0) => {
      const w = f.ni - i0, h = j1 - j0, pos = [], uv = [], idx = [];
      for (let j = 0; j <= h; j++) for (let i = 0; i <= w; i++) {
        pos.push(f.R[(j0 + j) * N + i0 + i] * S, -f.X[i0 + i] * S, 0);
        uv.push(i / w, j / h);
        if (i < w && j < h) { const k = j * (w + 1) + i; idx.push(k, k + 1, k + w + 1, k + 1, k + w + 2, k + w + 1); }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      const data = new Uint8Array(4 * w * h), tex = new THREE.DataTexture(data, w, h);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = tex.magFilter = THREE.LinearFilter;
      const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, transparent: true, depthWrite: false });
      for (const side of [1, -1]) { const m = new THREE.Mesh(g, mat); m.userData.side = side; m.renderOrder = 1; this.add(m); }
      return { data, tex, j0, i0, w, h };
    };
    this.sheets = [sheet(0, f.nn, 0), sheet(f.nn, f.nj, f.ie)];
    this.add(this.dots);
    this.dots.renderOrder = 2;
    this.state.forEach(p => this.spawn(p, true));
    this.place(this.cut ?? Math.PI);
    this.paint();
  }

  // turn the sheets onto the cut faces
  place(cut) {
    this.cut = cut;
    for (const m of this.children) if (m !== this.dots) m.rotation.y = -(Math.PI / 2 - m.userData.side * cut / 2);
  }

  range(mode = this.mode) {
    const f = this.f, inside = f[mode];
    if (mode === "mach") return [0, 4];
    if (mode === "p") return [0.1, 15];
    let hi = 0;
    for (const v of inside) if (v > hi) hi = v;
    return mode === "T" ? [300, Math.ceil(hi / 100) * 100] : [0, Math.ceil(hi / 100) * 100];
  }

  level(v) {
    const [a, b] = this.range_ ??= this.range();
    if (this.mode === "mach") return v < 1 ? v / 2 : 0.5 + (v - 1) / 6;
    return this.mode === "p" ? Math.log(Math.max(v, a) / a) / Math.log(b / a) : (v - a) / (b - a);
  }

  setMode(m) { this.mode = m; this.paint(); }

  paint() {
    if (!this.f) return;
    this.range_ = null;
    const { f } = this, q = f[this.mode], c = [0, 0, 0];
    for (const { data, tex, j0, i0, w, h } of this.sheets) {
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const k = (j0 + j) * f.ni + i0 + i, d = 4 * (j * w + i);
        colour(this.mode === "mach" ? "mach" : MODES[this.mode].map, this.level(q[k]), c);
        data[d] = c[0]; data[d + 1] = c[1]; data[d + 2] = c[2];
        // outside the engine the picture fades out where the air is still
        data[d + 3] = i0 + i < f.ie ? 255 : 255 * Math.min(Math.max((f.speed[k] - 60) / 500, 0), 1) * (j0 ? Math.min((h - 1 - j) / (0.4 * h), 1) : 1);
      }
      tex.needsUpdate = true;
    }
  }

  spawn(p, anywhere) {
    const f = this.f, i = anywhere ? Math.floor(Math.random() * f.ni * 0.9) : 0;
    p.x = f.X[i] + Math.random() * (f.X[i + 1] - f.X[i]);
    p.r = f.R[f.nn * (f.ni + 1) + i] * Math.sqrt(Math.random()) * 0.98;
    p.s = Math.random() < 0.5 ? 1 : -1;
  }

  move(dt) {
    const { f } = this, a = this.dots.geometry.attributes.position;
    this.state.forEach((p, n) => {
      let k = cellAt(f, p.x, p.r);
      if (k < 0 || f.speed[k] < 40) { this.spawn(p, false); k = cellAt(f, p.x, p.r); }
      p.x += f.u[k] * dt * SLOW;
      p.r = Math.abs(p.r + f.v[k] * dt * SLOW);
      const t = Math.PI / 2 - p.s * this.cut / 2;
      a.setXYZ(n, p.r * Math.cos(t) * S, -p.x * S, p.r * Math.sin(t) * S + 0.004);
    });
    a.needsUpdate = true;
  }
}
