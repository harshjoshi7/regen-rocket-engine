// Three.js model of the engine, built from the computed contour. Scene units are decimetres; the
// engine axis is vertical with the nozzle pointing down. A sector facing +z can be cut away.
import * as THREE from "three";
import { colour, interp } from "./data.js";

export const S = 10;                                       // scene units per metre
const TAU = 2 * Math.PI;
export const at = (x, r, a) => new THREE.Vector3(r * Math.cos(a) * S, -x * S, r * Math.sin(a) * S);

const mat = (color, metalness = 0.22, roughness = 0.42, extra = {}) =>
  new THREE.MeshStandardMaterial({ color, metalness, roughness, side: THREE.DoubleSide, ...extra });
export const M = {
  copper: mat(0xd08a62), copperCut: mat(0xb8623f, 0.1, 0.8), steel: mat(0xa3abb1), steelCut: mat(0x76828a, 0.1, 0.8),
  bolt: mat(0x4a5157, 0.6, 0.4), fuel: mat(0x2a78d6, 0.3, 0.45), lox: mat(0x5fb3c9, 0.3, 0.45), sensor: mat(0xe0b02c, 0.3, 0.5),
  film: new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }),
  igniter: mat(0xc8442f, 0.3, 0.5), seal: mat(0x202427, 0, 0.9), element: mat(0x8d979c),
};

// Solid of revolution of a closed outline [[x, r], ...]. cut = angle removed, centred on +z.
function revolve(outline, cut, colorAt) {
  const n = outline.length, a0 = Math.PI / 2 + cut / 2, span = TAU - cut, seg = Math.max(24, Math.round(96 * span / TAU));
  const pos = [], nor = [], col = [], idx = [], side = [];
  for (let k = 0; k < n; k++) {
    const p = outline[k], q = outline[(k + 1) % n], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    side.push([-(q[1] - p[1]) / l, (q[0] - p[0]) / l]);
  }
  const smooth = (u, v) => u[0] * v[0] + u[1] * v[1] > 0.8 ? [u[0] + v[0], u[1] + v[1]] : null;
  for (let k = 0; k < n; k++) {
    const p = outline[k], q = outline[(k + 1) % n], s = side[k];
    if (p[1] < 1e-9 && q[1] < 1e-9) continue;
    const ends = [[p, smooth(side[(k + n - 1) % n], s) ?? s], [q, smooth(s, side[(k + 1) % n]) ?? s]], base = pos.length / 3;
    for (const [e, m] of ends) for (let i = 0; i <= seg; i++) {
      const a = a0 + span * i / seg, c = Math.cos(a), z = Math.sin(a);
      pos.push(e[1] * c * S, -e[0] * S, e[1] * z * S);
      nor.push(m[1] * c, -m[0], m[1] * z);
      if (colorAt) col.push(...colorAt(e[0]));
    }
    for (let i = 0; i < seg; i++) { const a = base + i, b = a + seg + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  if (colorAt) g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}

function solid(outline, cut, skin, face, colorAt) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(revolve(outline, cut, colorAt), skin));
  if (cut > 0) {
    const flat = new THREE.ShapeGeometry(new THREE.Shape(outline.map(([x, r]) => new THREE.Vector2(r * S, -x * S))));
    for (const a of [Math.PI / 2 + cut / 2, Math.PI / 2 - cut / 2]) {
      const m = new THREE.Mesh(flat, face);
      m.rotation.y = -a;
      g.add(m);
    }
  }
  return g;
}

// Cylinder of radius rad from point a to point b
function rod(a, b, rad, material, sides = 24) {
  const d = b.clone().sub(a), m = new THREE.Mesh(new THREE.CylinderGeometry(rad * S, rad * S, d.length(), sides), material);
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  return m;
}

const GAP = 0.02;                                          // keep separate parts clear of the cut
export const inCut = (a, cut) => cut > 0 && Math.abs(((a - Math.PI / 2 + Math.PI * 3) % TAU) - Math.PI) < cut / 2 + GAP;

export class EngineModel extends THREE.Group {
  constructor(engine) {
    super();
    const { stations: s, inputs: i, geometry: g } = this.engine = { ...engine };
    this.g = g;
    const n = s.x.length;
    // outward normals, to offset the wall, the channels and the outer shell
    this.nrm = s.x.map((_, k) => {
      const a = Math.max(k - 1, 0), b = Math.min(k + 1, n - 1), dx = s.x[b] - s.x[a], dr = s.r[b] - s.r[a], l = Math.hypot(dx, dr);
      return [-dr / l, dx / l];
    });
    this.wall = i.wall_mm / 1e3;
    this.shell = i.closeout_mm / 1e3;
    this.off = (k, d) => [s.x[k] + this.nrm[k][0] * d, s.r[k] + this.nrm[k][1] * d];
    this.outer = x => interp(s.x, s.r, x) + this.wall + interp(s.x, s.height, x) + this.shell;
    this.flangeR = this.outer(0) + 0.015;
    this.boltR = this.outer(0) + 0.0075;
    this.cut = -1;
    this.ports = this.makePorts();
    this.surfaceMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
    this.channelMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide });
  }

  // Everything that enters or leaves the engine, with the angle it sits at
  makePorts() {
    const { geometry: g, performance: p, inputs: i, walls } = this.engine, w = walls.expected.nominal, last = w.p.length - 1, inj = i.pc / 1e5 * (1 + i.injector_dp);
    const ro = this.outer(g.length - 0.008) + 0.006;
    const v = (m, rho, d) => m / rho / (Math.PI * d * d / 4);
    return [
      { id: "fuel", name: "Ethanol in", from: [g.length - 0.008, ro], dir: "radial", a: 3.55, bore: 0.012, len: 0.03, mat: "fuel", detail: `12 mm bore, ${v(p.fuel, 785, 0.012).toFixed(1)} m/s, ${w.p[last].toFixed(1)} bar` },
      { id: "lox", name: "Liquid oxygen in", from: [-0.044, 0], dir: "axial", a: 0, bore: 0.014, len: 0.034, mat: "lox", detail: `14 mm bore, ${v(p.lox, 1141, 0.014).toFixed(1)} m/s, ${inj.toFixed(1)} bar` },
      { id: "igniter", name: "Torch igniter", from: [0.024, interp([0, 1], [g.rc, g.rc], 0)], dir: "radial", a: 5.9, bore: 0.008, len: 0.045, mat: "igniter", detail: "8 mm bore into the chamber, 24 mm below the injector face" },
      { id: "purge", name: "Fuel purge and drain", from: [g.length - 0.008, ro], dir: "radial", a: 5.75, bore: 0.006, len: 0.022, mat: "fuel", detail: "6 mm bore, lowest point of the fuel side" },
    ];
  }

  // Sensors face the viewer; the cut hides those in the removed sector
  sensors() {
    const { geometry: g, performance: p, inputs: i, walls } = this.engine, w = walls.expected.nominal, x = this.engine.stations.x, last = x.length - 1;
    const inj = i.pc / 1e5 * (1 + i.injector_dp), o = q => this.outer(q), ring = g.length - 0.008;
    return [
      { id: "PT1", kind: "Pressure", name: "Chamber", pos: [0.012, g.rc], a: TAU - 3.9, len: 0.05, value: `${(i.pc / 1e5).toFixed(1)} bar` },
      { id: "PT2", kind: "Pressure", name: "Ethanol manifold", pos: [ring, o(ring) + 0.01], a: TAU - 4.3, len: 0.025, value: `${w.p[last].toFixed(1)} bar` },
      { id: "PT3", kind: "Pressure", name: "Fuel side of injector", pos: [-0.013, this.flangeR], a: TAU - 5.2, len: 0.025, value: `${inj.toFixed(1)} bar` },
      { id: "PT4", kind: "Pressure", name: "Oxygen dome", pos: [-0.034, this.flangeR - 0.012], a: TAU - 3.5, len: 0.03, value: `${inj.toFixed(1)} bar` },
      { id: "TC1", kind: "Temperature", name: "Ethanol in", pos: [ring, o(ring) + 0.01], a: TAU - 4.9, len: 0.02, value: `${w.Tb[last].toFixed(0)} K` },
      { id: "TC2", kind: "Temperature", name: "Ethanol out", pos: [-0.013, this.flangeR], a: TAU - 5.7, len: 0.02, value: `${w.Tb[0].toFixed(0)} K` },
      { id: "TC3", kind: "Temperature", name: "Shell at the throat", pos: [g.xt, o(g.xt) - 0.001], a: TAU - 5.4, len: 0.03, value: `about ${interp(x, w.Tb, g.xt).toFixed(0)} K` },
      { id: "TC4", kind: "Temperature", name: "Shell, mid-chamber", pos: [g.lcyl / 2, o(0.05) - 0.001], a: TAU - 5.0, len: 0.025, value: `about ${interp(x, w.Tb, g.lcyl / 2).toFixed(0)} K` },
      { id: "AC1", kind: "Vibration", name: "Accelerometer", pos: [0.005, this.flangeR], a: TAU - 4.4, len: 0.012, value: "watch for screech" },
    ];
  }

  // cut in radians, explode 0..1
  build(cut) {
    if (cut === this.cut) return;
    this.cut = cut;
    this.traverse(o => o.geometry?.dispose());
    this.clear();
    const { stations: s, inputs: inp, geometry: g } = this.engine, n = s.x.length, ro0 = this.outer(0);
    const line = (d0, d1) => [...s.x.map((_, k) => this.off(k, typeof d0 === "function" ? d0(k) : d0)),
      ...s.x.map((_, k) => this.off(k, typeof d1 === "function" ? d1(k) : d1)).reverse()];
    const add = (name, ...objs) => { const G = new THREE.Group(); G.name = name; objs.flat().forEach(o => o && G.add(o)); this[name] = G; this.add(G); return G; };

    // chamber: hot wall, channels, outer shell, flange, inlet manifold
    add("liner", solid(line(0, this.wall), cut, M.copper, M.copperCut));
    add("surface", new THREE.Mesh(revolve(line(0, this.wall), cut, () => [1, 1, 1]), this.surfaceMat));
    add("channels", this.makeChannels(cut));
    const top = k => this.wall + s.height[k];
    add("jacket", solid(line(top, k => top(k) + this.shell), cut, M.copper, M.copperCut));
    const ring = g.length - 0.008, rm = this.outer(ring) + 0.0045, circle = (r, m = 28) => Array.from({ length: m }, (_, k) => [ring + r * Math.sin(TAU * k / m), rm + r * Math.cos(TAU * k / m)]);
    const tube = solid(circle(0.0065), cut, M.copper, M.copperCut), wet = cut > 0 ? solid(circle(0.005), cut, M.fuel, M.fuel) : null;
    if (wet) wet.children.slice(1).forEach(m => { m.position.z += Math.sin(Math.PI / 2 + cut / 2) * 0.004 + 0.004; });
    add("manifold", tube, wet);
    add("flange", solid([[0, ro0 - 0.0005], [0, this.flangeR], [0.009, this.flangeR], [0.013, ro0 - 0.0005]], cut, M.copper, M.copperCut));

    // injector head: face plate, fuel gallery, middle plate, oxygen dome
    const R = this.flangeR, ri = g.rc + 0.004, rd = R - 0.012, box = (x0, x1, r0, r1) => solid([[x0, r0], [x0, r1], [x1, r1], [x1, r0]], cut, M.steel, M.steelCut);
    const gallery = cut > 0 ? solid([[-0.02, 0], [-0.02, ri], [-0.006, ri], [-0.006, 0]].map(([x, r]) => [x * 0.999, r * 0.998]), cut, M.fuel, M.fuel).children.slice(1) : [];
    const oxygen = cut > 0 ? solid([[-0.038, 0], [-0.038, rd - 0.006], [-0.026, rd - 0.006], [-0.026, 0]], cut, M.lox, M.lox).children.slice(1) : [];
    add("head", box(-0.006, 0, 0, g.rc - 0.0002), box(-0.02, 0, ri, R), box(-0.026, -0.02, 0, R),
      solid([[-0.026, rd - 0.006], [-0.026, rd], [-0.04, rd], [-0.044, rd - 0.006], [-0.044, 0], [-0.038, 0], [-0.038, rd - 0.006]], cut, M.steel, M.steelCut), gallery, oxygen);
    add("elements", this.makeElements(cut));
    const j = this.engine.film;
    for (let k = 0; k < j.n; k++) { const a = TAU * (k + 0.5) / j.n; if (!inCut(a, cut)) this.elements.add(rod(at(-0.0062, j.r, a), at(0.0006, j.r, a), j.d, M.fuel, 8)); }
    add("film", new THREE.Mesh(new THREE.BufferGeometry(), M.film));
    add("seal", solid([[-0.0002, g.rc + 0.0055], [-0.0002, g.rc + 0.0067], [0.0012, g.rc + 0.0067], [0.0012, g.rc + 0.0055]], cut, M.seal, M.seal));
    const bolts = [];
    for (let k = 0; k < 12; k++) {
      const a = TAU * (k + 0.5) / 12;
      if (inCut(a, cut)) continue;
      bolts.push(rod(at(-0.028, this.boltR + 0.002, a), at(0.012, this.boltR + 0.002, a), 0.003, M.bolt, 16), rod(at(-0.032, this.boltR + 0.002, a), at(-0.026, this.boltR + 0.002, a), 0.005, M.bolt, 6));
    }
    add("bolts", bolts);

    add("fittings", this.ports.filter(p => p.dir === "axial" || !inCut(p.a, cut)).flatMap(p => {
      const [x, r] = p.from, end = p.dir === "axial" ? [x - p.len, 0] : [x, r + p.len], mid = p.dir === "axial" ? [x - p.len * 0.45, 0] : [x, r + p.len * 0.45], mid2 = p.dir === "axial" ? [x - p.len * 0.7, 0] : [x, r + p.len * 0.7];
      p.tip = at(...end, p.a);
      return [rod(at(x, r, p.a), at(...end, p.a), p.bore / 2 + 0.0018, M[p.mat]), rod(at(...mid, p.a), at(...mid2, p.a), p.bore * 0.5 + 0.0055, M[p.mat], 6)];
    }));
    this.sensorList = this.sensors().filter(q => !inCut(q.a, cut));
    add("sensorParts", this.sensorList.flatMap(q => {
      const [x, r] = q.pos;
      q.tip = at(x, r + q.len, q.a);
      return [rod(at(x, r, q.a), q.tip, 0.0016, M.sensor, 12), rod(at(x, r + q.len * 0.55, q.a), q.tip, 0.0038, M.sensor, 12)];
    }));
    this.explode(this.spread ?? 0);
    if (this.paintSurface) this.paintSurface();
    if (this.filmState) this.setFilm(this.filmState);
  }

  // Film on the hot wall: solid blue where liquid, then fading with its effectiveness. Drawn 0.6 mm off the wall.
  setFilm(state) {
    this.filmState = state;
    const { stations: s, geometry: g } = this.engine, mesh = this.film.children[0], n = 160, seg = 96, a0 = Math.PI / 2 + this.cut / 2, span = TAU - this.cut, pos = [], col = [], idx = [];
    for (let k = 0; k <= n; k++) {
      const x = g.length * k / n, r = interp(s.x, s.r, x) - 0.0006, wet = x <= state.L, q = new THREE.Color(wet ? 0x1f6fd0 : 0x58a6e8), alpha = wet ? 0.95 : 0.85 * interp(s.x, state.eta, Math.max(x, state.L + 0.0022));
      for (let i = 0; i <= seg; i++) { pos.push(...at(x, r, a0 + span * i / seg).toArray()); col.push(q.r, q.g, q.b, alpha); }
      if (k < n) for (let i = 0; i < seg; i++) { const a = k * (seg + 1) + i, b = a + seg + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
    }
    mesh.geometry.dispose();
    mesh.geometry = new THREE.BufferGeometry();
    mesh.geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    mesh.geometry.setAttribute("color", new THREE.Float32BufferAttribute(col, 4));
    mesh.geometry.setIndex(idx);
  }

  // 72 channels as coloured strips with their real width and depth; ribs fill the rest
  makeChannels(cut) {
    const { stations: s, inputs: i, walls } = this.engine, n = s.x.length, pos = [], col = [], idx = [], rib = [], ribIdx = [], c = [0, 0, 0];
    const T = walls.expected.nominal.Tb;
    this.channelAngles = [];
    const strip = (out, ind, a, half, lo, hi, tint) => {
      const base = out.length / 3;
      for (let k = 0; k < n; k++) for (const [d, sgn] of [[lo, -1], [hi, -1], [hi, 1], [lo, 1]]) {
        const [x, r] = this.off(k, this.wall + d * s.height[k]), w = half(k, r) / r;
        out.push(...at(x, r, a + sgn * w).toArray());
        if (tint) { colour("heat", (T[k] - 290) / 180, c); const q = new THREE.Color().setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace); col.push(q.r, q.g, q.b); }
      }
      for (let k = 0; k < n - 1; k++) for (let e = 0; e < 4; e++) { const p = base + 4 * k + e, q = base + 4 * k + (e + 1) % 4; ind.push(p, p + 4, q, q, p + 4, q + 4); }
      for (const p of [base, base + 4 * (n - 1)]) ind.push(p, p + 1, p + 2, p, p + 2, p + 3);
    };
    const pitch = TAU / i.n_channels;
    for (let k = 0; k < i.n_channels; k++) {
      const a = pitch * (k + 0.5);
      if (!inCut(a, cut)) { strip(pos, idx, a, q => s.width[q] / 2, 0, 1, true); this.channelAngles.push(a); }
      const b = pitch * k;
      if (!inCut(b, cut)) strip(rib, ribIdx, b, (q, r) => (r * pitch - s.width[q]) / 2 * 0.98, 0, 0.97, false);
    }
    const mesh = (p, ind, m, cl) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
      if (cl) g.setAttribute("color", new THREE.Float32BufferAttribute(cl, 3));
      g.setIndex(ind);
      g.computeVertexNormals();
      return new THREE.Mesh(g, m);
    };
    return [mesh(pos, idx, this.channelMat, col), mesh(rib, ribIdx, M.copper)];
  }

  // coaxial swirl elements in rings of 1, 6 and 12
  makeElements(cut) {
    const { injector: j, geometry: g } = this.engine, out = [];
    this.elementSpots = [];
    j.rings.forEach((m, q) => {
      for (let k = 0; k < m; k++) {
        const r = q * g.rc * 0.38, a = TAU * k / m + (q === 2 ? TAU / 24 : 0) + 0.001;
        if (q && inCut(a, cut)) continue;
        this.elementSpots.push([r, a]);
        out.push(rod(at(-0.0255, r, a), at(-0.001, r, a), j.lox.r + j.post, M.lox, 16), rod(at(-0.0075, r, a), at(0.0004, r, a), j.fuel.swirl_R + 0.0006, M.element, 20),
          rod(at(0, r, a), at(0.0008, r, a), j.fuel.r, M.fuel, 20), rod(at(0, r, a), at(0.0011, r, a), j.lox.r, M.lox, 16));
      }
    });
    return out;
  }

  // colour the hot wall by station values in 0..1
  setSurface(values, map) {
    this.paintSurface = () => {
      const s = this.engine.stations, geo = this.surface.children[0].geometry, p = geo.attributes.position, c = geo.attributes.color, rgb = [0, 0, 0], q = new THREE.Color();
      for (let k = 0; k < p.count; k++) {
        colour(map, interp(s.x, values, -p.getY(k) / S), rgb);
        q.setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace);
        c.setXYZ(k, q.r, q.g, q.b);
      }
      c.needsUpdate = true;
    };
    if (this.surface) this.paintSurface();
  }

  explode(t) {
    this.spread = t;
    if (!this.head) return;
    this.head.position.y = this.elements.position.y = 0.75 * t;
    this.bolts.position.y = 1.35 * t;
    this.seal.position.y = 0.3 * t;
    for (const o of this.fittings.children) o.position.addScaledVector(o.userData.shift ?? new THREE.Vector3(), -1);
    let k = 0;
    for (const p of this.ports) {
      if (p.dir !== "axial" && inCut(p.a, this.cut)) continue;
      const v = p.dir === "axial" ? new THREE.Vector3(0, 1.5 * t, 0) : new THREE.Vector3(Math.cos(p.a), 0, Math.sin(p.a)).multiplyScalar(0.45 * t);
      for (let q = 0; q < 2; q++) { const o = this.fittings.children[k++]; o.userData.shift = v.clone(); o.position.add(v); }
    }
  }
}
