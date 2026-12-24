import * as THREE from "three";
import { OrbitControls } from "../vendor/three/OrbitControls.js";
import { cellAt, gradient, interp, loadEngine, loadFlow } from "./data.js";
import { GasFlow, MODES } from "./gas.js";
import { EngineModel, S, at } from "./model.js";

const $ = q => document.querySelector(q), rad = d => d * Math.PI / 180, fmt = (v, d = 0) => v.toLocaleString("en", { minimumFractionDigits: d, maximumFractionDigits: d });
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const canvas = $("#canvas"), panel = $("#panel"), stage = $("#stage");

let E, model, gas, tab = "engine", station, heat = "nominal", film = "expected", surface = "Twg", alt = "0", tags = [];
const flows = {};

let renderer = null;                                        // stays null without WebGL: the panel still works
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
} catch {}
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xe9ecee);
const camera = new THREE.PerspectiveCamera(28, 1, 0.05, 60), controls = new OrbitControls(camera, canvas);
controls.enableDamping = !still;
controls.minDistance = 0.8;
controls.maxDistance = 22;
scene.add(new THREE.HemisphereLight(0xffffff, 0x8b949a, 2.6));
for (const [x, y, z, p] of [[4, 6, 7, 2.6], [-6, 2, 3, 1.3], [0, -3, -6, 0.8]]) { const l = new THREE.DirectionalLight(0xffffff, p); l.position.set(x, y, z); scene.add(l); }
const ringMark = new THREE.Mesh(new THREE.TorusGeometry(1, 0.006, 8, 96), new THREE.MeshBasicMaterial({ color: 0x1b2226 }));
ringMark.rotation.x = Math.PI / 2;
scene.add(ringMark);
const flowDots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0xffffff, size: 0.024, depthWrite: false, transparent: true }));
flowDots.frustumCulled = false;
scene.add(flowDots);

// ---------------------------------------------------------------- small pieces of the panel
const rows = r => `<table>${r.map(([a, b]) => `<tr><th scope="row">${a}</th><td>${b}</td></tr>`).join("")}</table>`;
const seg = (name, label, opts, now) => `<div class="seg" role="radiogroup" aria-label="${label}">${opts.map(([v, t]) => `<label><input type="radio" name="${name}" value="${v}"${v === now ? " checked" : ""}><span>${t}</span></label>`).join("")}</div>`;
const legend = (map, ticks) => `<div class="bar" style="background:${gradient(map)}"></div><div class="ticks">${ticks.map(t => `<span>${t}</span>`).join("")}</div>`;
const stationControl = () => `<h3><label for="station">Position along the engine</label></h3><input class="full" id="station" type="range" min="0" max="${E.geometry.length}" step="0.0005" value="${station}"><div id="here"></div>`;
const w = () => E.walls[film][heat];

// Temperature chart along the engine; moving over it moves the station
function chart() {
  const x = E.stations.x, W = 338, H = 190, l = 34, b = 22, t = 8, r = 8, L = E.geometry.length;
  const px = v => l + v / L * (W - l - r), py = v => H - b - (v - 250) / 550 * (H - b - t);
  const line = (y, c) => `<path fill="none" stroke="var(--${c})" stroke-width="2" d="M${y.map((v, k) => `${px(x[k]).toFixed(1)} ${py(v).toFixed(1)}`).join("L")}"/>`;
  const grid = [300, 400, 500, 600, 700, 800].map(v => `<line x1="${l}" x2="${W - r}" y1="${py(v)}" y2="${py(v)}" stroke="#dde1e3"/><text x="${l - 5}" y="${py(v) + 4}" text-anchor="end">${v}</text>`).join("");
  const key = [["gas", "Hot side of wall"], ["wall", "Coolant side of wall"], ["coolant", "Ethanol"]];
  return `<svg class="chart" id="chart" viewBox="0 0 ${W} ${H + 20}" role="img" aria-label="Wall and ethanol temperature in kelvin along the engine">
    ${grid}${line(w().Twg, "gas")}${line(w().Twc, "wall")}${line(w().Tb, "coolant")}
    <line id="cross" y1="${t}" y2="${H - b}" stroke="#1b2226"/>
    <text x="${px(0)}" y="${H - 6}">injector</text><text x="${px(E.geometry.xt)}" y="${H - 6}" text-anchor="middle">throat</text><text x="${W - r}" y="${H - 6}" text-anchor="end">exit</text>
    ${key.map(([c, n], k) => `<rect x="${l + [0, 104, 226][k]}" y="${H + 8}" width="10" height="3" fill="var(--${c})"/><text class="name" x="${l + 14 + [0, 104, 226][k]}" y="${H + 14}">${n}</text>`).join("")}</svg>`;
}

const surfaces = {
  Twg: { name: "Temperature", map: "heat", scale: v => (v - 300) / 500, ticks: ["300 K", "550 K", "800 K"] },
  q: { name: "Heat flux", map: "heat", scale: v => v / 12, ticks: ["0", "6", "12 MW/m²"] },
  margin: { name: "Burnout margin", map: "margin", scale: v => v / 2, ticks: ["0", "1 (limit)", "2 or more"] },
};

const verdict = () => {
  const m = w().min_margin;
  return m >= 1.3 ? `<p class="verdict good">Lowest burnout margin ${fmt(m, 2)}. The ethanol should keep wetting the wall.</p>`
    : m >= 1 ? `<p class="verdict bad">Lowest burnout margin ${fmt(m, 2)}. Too close: NASA's tests scatter by up to 30%.</p>`
    : `<p class="verdict bad">Lowest burnout margin ${fmt(m, 2)}. Below 1, vapour can blanket the wall and it may burn through.</p>`;
};
const heatPicker = () => `<div class="dim">Fuel film</div>${seg("film", "Fuel film", [["expected", "Expected"], ["weak", "Weak"], ["none", "Failed"]], film)}<div class="dim">Heat from the gas</div>` + seg("heat", "Heat from the gas", [["low", "20% less"], ["nominal", "Predicted"], ["high", "20% more"]], heat);

const TABS = {
  engine: { name: "Engine", cut: 90, html() {
    const p = E.performance, i = E.inputs, g = E.geometry, mm = v => `${fmt(v * 1e3, 1)} mm`;
    return `<h2>Engine</h2><p>Liquid oxygen and ethanol burn in a copper chamber. The ethanol first runs through ${i.n_channels} channels inside the wall, which keeps the copper from melting. At the injector, ${fmt(i.film * 100)}% of it is sprayed on the wall as a cooling film.</p>
      ${rows([["Thrust at sea level", `${fmt(i.thrust_lbf)} lbf (${fmt(p.thrust)} N)`], ["Chamber pressure", `${fmt(i.pc / 1e5, 1)} bar`], ["Oxygen to fuel ratio", fmt(i.of, 2)], ["In the core, without the film", fmt(E.film.of_core, 2)], ["Specific impulse, sea level", `${fmt(p.isp)} s`], ["Specific impulse, vacuum", `${fmt(p.isp_vac)} s`], ["Oxygen flow", `${fmt(p.lox, 3)} kg/s`], ["Ethanol flow", `${fmt(p.fuel, 3)} kg/s`], ["Ideal flame temperature", `${fmt(p.Tc)} K`], ["Throat diameter", mm(2 * g.rt)], ["Chamber diameter", mm(2 * g.rc)], ["Exit diameter", mm(2 * g.re)], ["Chamber and nozzle length", mm(g.length)]])}
      <p class="note">Assumes ${fmt(i.eta_cstar * 100)}% combustion efficiency and ${fmt(i.eta_cf * 100)}% nozzle efficiency. The film costs ${fmt(E.film.isp_without - p.isp, 1)} s of specific impulse in this model. A preliminary design study: nothing here has been built or fired.</p>`;
  } },
  cooling: { name: "Cooling", cut: 70, html: () => `<h2>Cooling</h2><p>Ethanol enters at the nozzle exit and flows up through the wall to the injector. There ${E.film.n} small holes spray ${fmt(E.inputs.film * 100)}% of it on the hot wall. The outer shell is hidden so the channels show.</p>
      ${heatPicker()}${verdict()}${chart()}${stationControl()}
      <h3>Ethanol temperature in the channels</h3>${legend("heat", ["290 K", "380 K", "470 K"])}
      ${rows([["Heat absorbed", `${fmt(w().Q / 1e3)} kW`], ["Ethanol leaves at", `${fmt(w().Tb[0])} K`], ["It would boil at", `${fmt(w().Tsat[0])} K`], ["Pressure lost in channels", `${fmt(w().dp / 1e5, 2)} bar`], ["Film flow", `${fmt(E.film.flow * 1e3)} g/s`], ["Film stays liquid for", w().film ? `${fmt(w().film.L * 1e3)} mm` : "no film"]])}
      <p class="note">Channel colours show the expected case. Blue on the wall is the film, drawn thicker than real: solid where liquid, then fading as its vapour mixes with the gas. Film model from NASA SP-8124; the weak case uses the unfavourable end of its ranges. Bartz heat transfer; burnout limit from NASA TM-1998-206612. Channel friction only: manifolds and turns add more pressure loss.</p>` },
  sensors: { name: "Sensors", cut: 0, html: () => `<h2>Sensors</h2><p>What to measure on a test stand, and what this design should read at full thrust.</p>
      <table><thead><tr><th scope="col">Sensor</th><th scope="col">Expected</th></tr></thead>${model.sensors().map(q => `<tr><th scope="row"><b>${q.id}</b> ${q.name}<br><span class="dim">${q.kind}</span></th><td>${q.value}</td></tr>`).join("")}<tr><th scope="row"><b>LC1</b> Thrust<br><span class="dim">Load cell on the stand, not shown</span></th><td>${fmt(E.performance.thrust)} N</td></tr></table>
      <p class="note">Shell temperatures assume the outside of the copper sits close to the ethanol temperature.</p>` },
  gas: { name: "Hot gas", cut: 180, html() {
    const f = flows[alt], m = MODES[gas.mode], [a, b] = gas.range(), mid = gas.mode === "mach" ? 1 : gas.mode === "p" ? Math.sqrt(a * b) : (a + b) / 2;
    return `<h2>Hot gas</h2><p>Computed flow from the injector to the plume. Move the pointer over it to read values.</p>
      ${seg("mode", "Colour by", Object.entries({ T: "Temperature", mach: "Mach", speed: "Speed", p: "Pressure" }), gas.mode)}
      <div class="dim">${m.label}</div>${legend(m.map, [a, mid, b].map((v, k) => fmt(v, gas.mode === "p" ? 1 : 0) + (k === 2 && m.unit ? ` ${m.unit}` : "")))}
      <h3>Altitude</h3>${seg("alt", "Altitude", [["0", "Sea level"], ["5", "5 km"], ["10", "10 km"]], alt)}
      ${rows([["Mach at the exit, centre", fmt(f.exit_mach_axis, 2)], ["Mach at the exit, wall", fmt(f.exit_mach_wall, 2)], ["First shock, behind the exit", `${fmt((f.shock_x - E.geometry.length) * 1e3)} mm`], ["Mass flow against ideal", `${fmt(f.cd * 100, 1)}%`]])}
      <p class="note">Axisymmetric Euler solver, one gas with constant properties, no combustion, wall friction or fuel film. The plume uses a simple mixing term, and the shock position moves with its strength. Dots run 2,500 times slower than the real flow.</p>`;
  } },
  ports: { name: "Ports", cut: 0, html: () => `<h2>Ports</h2><p>Everything that enters or leaves the engine.</p>
      <table>${model.ports.map(q => `<tr><th scope="row"><b>${q.name}</b><br><span class="dim">${q.detail}</span></th></tr>`).join("")}</table>
      <h3>Injector</h3><p>${E.injector.n} swirl elements in rings of ${E.injector.rings.join(", ")}. Each spins a thin cone of oxygen inside a cone of ethanol so the two sheets collide and mix.</p>
      ${rows([["Pressure drop", `${fmt(E.injector.dp / 1e5, 2)} bar`], ["Oxygen orifice", `${fmt(E.injector.lox.r * 2e3, 2)} mm`], ["Oxygen swirl holes", `${E.injector.lox.slots} × ${fmt(E.injector.lox.hole_r * 2e3, 2)} mm`], ["Ethanol orifice", `${fmt(E.injector.fuel.r * 2e3, 2)} mm`], ["Ethanol swirl holes", `${E.injector.fuel.slots} × ${fmt(E.injector.fuel.hole_r * 2e3, 2)} mm`], ["Film holes at the wall", `${E.film.n} × ${fmt(E.film.d * 1e3, 2)} mm`]])}
      <p class="note">Orifices from ideal swirl theory. Real parts need water-flow tests. Connection threads are not chosen.</p>` },
  surface: { name: "Surface", cut: 180, html: () => `<h2>Hot wall surface</h2><p>The inner copper wall alone, coloured along its length.</p>
      ${seg("surface", "Colour by", Object.entries(surfaces).map(([k, s]) => [k, s.name]), surface)}${legend(surfaces[surface].map, surfaces[surface].ticks)}
      ${heatPicker()}${verdict()}${stationControl()}
      <p class="note">NASA lists 750 °C (1,023 K) as the maximum use temperature of GRCop-42. Burnout margin is NASA's measured limit for ethanol divided by the heat flux into it.</p>` },
  build: { name: "Build it", cut: 0, html() {
    const i = E.inputs, load = 1.5 * i.pc * Math.PI * (E.geometry.rc + 0.0061) ** 2, a = 20.1e-6;
    return `<h2>Build it</h2><h3><label for="explode">Pull apart</label></h3><input class="full" id="explode" type="range" min="0" max="1" step="0.01" value="${model.spread ?? 0}">
      <h3>Parts</h3><table class="parts">${[["1", "Chamber and nozzle", `GRCop-42, laser powder-bed print in one piece with ${i.n_channels} channels and the inlet ring`], ["1", "Injector head", `Printed metal, ${E.injector.n} elements and ${E.film.n} film holes, angled about 30° at the wall. Alloy must suit liquid oxygen`], ["12", "M6 studs or bolts", `${fmt(load / 12)} N each at 1.5 × chamber pressure, ${fmt(load / 12 / a / 1e6)} MPa, before preload`], ["1", "Face seal", "Rated for hot ethanol and the flange temperature"], ["4", "Fittings", "Oxygen, ethanol, purge and igniter"]].map(([n, p, d]) => `<tr><td>${n}</td><th scope="row"><b>${p}</b><br><span class="dim">${d}</span></th></tr>`).join("")}</table>
      <h3>Order of work</h3><p>Print the chamber, clear all powder from the channels, hot-press (HIP) it, then machine the flange, seal groove and ports. Pressure-test the channels with water and check that all ${i.n_channels} flow equally. Water-flow the injector and check that no film hole is blocked before any firing.</p>
      ${rows([["Hot wall thickness", `${i.wall_mm} mm`], ["Channel width", `${i.width_mm[0]} to ${i.width_mm[1]} mm`], ["Channel depth", `${i.height_mm[0]} to ${i.height_mm[1]} mm`], ["Pressure stress in hot wall", `${fmt(E.wall_bending_stress / 1e6, 1)} MPa`]])}
      <p class="note">Not a manufacturing release. Thermal stress, fatigue life, combustion stability, start-up and oxygen compatibility are not analysed. Rocket testing needs qualified supervision and local approval.</p>`;
  } },
};

// ---------------------------------------------------------------- state changes
function updateHere() {
  const s = E.stations, v = q => interp(s.x, w()[q], station), r = interp(s.x, s.r, station), box = $("#here");
  ringMark.position.y = -station * S;
  ringMark.scale.set((r - 0.0004) * S, (r - 0.0004) * S, 1);
  if (box) box.innerHTML = rows([["Distance from injector", `${fmt(station * 1e3)} mm`], ["Gas Mach number", fmt(interp(s.x, s.mach, station), 2)], ["Gas felt by the wall", `${fmt(v("Taw"))} K`], ["Heat flux", `${fmt(v("q"), 1)} MW/m²`], ["Wall, hot side", `${fmt(v("Twg"))} K`], ["Wall, coolant side", `${fmt(v("Twc"))} K`], ["Ethanol", `${fmt(v("Tb"))} K at ${fmt(v("v"), 1)} m/s`], ["Burnout margin", fmt(v("margin"), 2)]]);
  const c = $("#cross");
  if (c) { const px = 34 + station / E.geometry.length * 296; c.setAttribute("x1", px); c.setAttribute("x2", px); }
}

function paintSurface() {
  const s = surfaces[surface];
  model.setSurface(w()[surface].map(s.scale), s.map);
}

function setCut(deg) {
  $("#cut").value = deg;
  $("#cut_o").textContent = `${deg}°`;
  model.build(rad(deg));
  gas.place(rad(deg));
  show();
}

function show() {
  const on = (o, v) => { o.visible = v; }, cool = tab === "cooling", surf = tab === "surface", cut = +$("#cut").value > 0;
  for (const n of ["head", "elements", "seal", "bolts", "fittings", "flange", "manifold"]) on(model[n], !surf);
  on(model.liner, !surf);
  on(model.surface, surf);
  on(model.channels, !surf);
  on(model.jacket, !surf && !cool);
  on(model.sensorParts, tab === "sensors");
  on(gas, tab === "gas" && cut);
  const shown = tab === "engine" ? E.walls.expected.nominal.film : w().film;
  if (shown) model.setFilm(shown);
  on(model.film, !!shown && (cool || tab === "engine"));
  on(ringMark, cool || surf);
  on(flowDots, cool && !still);
  on(gas.dots, !still);
  makeTags();
}

function makeTags() {
  const g = E.geometry, f = flows[alt], a0 = Math.PI / 2 - rad(+$("#cut").value) / 2, face = (x, r, s = 1) => at(x, r, s > 0 ? a0 : Math.PI - a0);
  tags = {
    engine: () => [["Oxygen in", model.ports[1].tip], ["Ethanol in", model.ports[0].tip], ["Injector", face(-0.013, model.flangeR)], ["Ethanol film", face(E.walls.expected.nominal.film.L * 0.6, g.rc - 0.001)], ["Cooling channels", face(g.lcyl * 0.6, g.rc + 0.002)], ["Throat", face(g.xt, g.rt)]],
    cooling: () => [["Ethanol in", model.ports[0].tip], ["To the injector", face(-0.004, g.rc + 0.002)], ...(w().film ? [["Ethanol film", face(w().film.L * 0.6, g.rc - 0.001)]] : []), ["Hottest wall", face(E.stations.x[w().Twg.indexOf(Math.max(...w().Twg))], interp(E.stations.x, E.stations.r, E.stations.x[w().Twg.indexOf(Math.max(...w().Twg))]))]],
    sensors: () => model.sensorList.map(q => [`<b>${q.id}</b> ${q.value}`, q.tip]),
    gas: () => gas.visible ? [["Mach 1", face(...f.sonic[0])], ["First shock", face(f.shock_x, 0)], ["Chamber", face(0.03, g.rc * 0.6)]] : [["Cut the engine open to see the gas", at(g.lcyl / 2, g.rc, Math.PI / 2)]],
    ports: () => model.ports.filter(q => q.tip).map(q => [q.name, q.tip]),
    surface: () => [["Throat", face(g.xt, g.rt)], ["Injector end", face(0, g.rc)]],
    build: () => [],
  }[tab]();
  $("#labels").innerHTML = `<svg>${tags.map(() => "<line/><circle r='3'/>").join("")}</svg>` + tags.map(([t]) => `<div class="tag">${t}</div>`).join("");
}

function placeTags() {
  const W = stage.clientWidth, H = stage.clientHeight, box = $("#labels"), lines = box.querySelectorAll("line"), dots = box.querySelectorAll("circle"), divs = box.querySelectorAll(".tag"), v = new THREE.Vector3();
  const mid = v.set(0, 0, 0).project(camera).x, items = tags.map(([, p], k) => { v.copy(p).project(camera); return { k, x: (v.x + 1) / 2 * W, y: (1 - v.y) / 2 * H, right: v.x >= mid }; });
  for (const side of [true, false]) {
    let last = -1e9;
    for (const t of items.filter(q => q.right === side).sort((a, b) => a.y - b.y)) {
      t.ty = last = Math.min(Math.max(t.y - 14, last + 27, 16), H - (side ? 16 : 78));
      const d = divs[t.k], wide = d.offsetWidth, tx = side ? Math.min(t.x + 46, W - wide - 6) : Math.max(t.x - 46 - wide, 6);
      d.style.left = `${tx}px`;
      d.style.top = `${t.ty}px`;
      const l = lines[t.k];
      l.setAttribute("x1", t.x); l.setAttribute("y1", t.y); l.setAttribute("x2", side ? tx : tx + wide); l.setAttribute("y2", t.ty);
      dots[t.k].setAttribute("cx", t.x); dots[t.k].setAttribute("cy", t.y);
    }
  }
}

function home() {
  const L = E.geometry.length, plume = tab === "gas", top = tab === "build" ? 0.235 : 0.085, room = stage.clientWidth < 700 ? 0.05 : 0, y1 = (plume ? -(L + 0.27) : tab === "build" ? -L : -L - 0.005) - room, cut = rad(+$("#cut").value);
  const c = (top + y1) / 2 * S, h = (top - y1) * S * 1.16, half = Math.tan(rad(camera.fov / 2));
  const d = Math.max(h / 2 / half, 2.2 / 2 / half / camera.aspect), az = cut > 2 ? 0.28 : 0.45, el = plume ? 0.08 : 0.22;
  controls.target.set(0, c, 0);
  camera.position.set(d * Math.sin(az) * Math.cos(el), c + d * Math.sin(el), d * Math.cos(az) * Math.cos(el));
  controls.update();
}

function render() {
  panel.innerHTML = TABS[tab].html();
  panel.setAttribute("aria-labelledby", `tab-${tab}`);
  if (tab === "surface") paintSurface();
  updateHere();
}

function open(name) {
  if (tab === "build" && name !== "build") model.explode(0);
  tab = name;
  for (const b of $("#tabs").children) { const on = b.dataset.tab === name; b.setAttribute("aria-selected", on); b.tabIndex = on ? 0 : -1; }
  $("#probe").hidden = true;
  setCut(TABS[name].cut);
  render();
  panel.scrollTop = 0;
  home();
}

// ---------------------------------------------------------------- events
panel.addEventListener("input", async e => {
  const { name, id, value } = e.target;
  if (id === "station") { station = +value; return updateHere(); }
  if (id === "explode") return model.explode(+value);
  if (name === "heat") heat = value;
  else if (name === "film") film = value;
  else if (name === "surface") surface = value;
  else if (name === "mode") gas.setMode(value);
  else if (name === "alt") {
    alt = value;
    try { gas.setFlow(flows[alt] ??= await loadFlow(E, alt)); } catch (err) { $("#message").hidden = false; $("#message").textContent = `The flow for this altitude could not be loaded (${err.message}).`; return; }
  }
  const top = panel.scrollTop;
  render();
  panel.scrollTop = top;
  panel.querySelector(`input[name="${name}"]:checked`)?.focus({ preventScroll: true });
  show();
});
panel.addEventListener("pointermove", e => {
  const c = e.target.closest("#chart");
  if (!c) return;
  const b = c.getBoundingClientRect(), x = (e.clientX - b.left) / b.width * 338;
  station = Math.min(Math.max((x - 34) / 296, 0), 1) * E.geometry.length;
  $("#station").value = station;
  updateHere();
});
$("#cut").addEventListener("input", e => setCut(+e.target.value));
$("#home").addEventListener("click", home);
$("#tabs").addEventListener("click", e => e.target.dataset.tab && open(e.target.dataset.tab));
$("#tabs").addEventListener("keydown", e => {
  const k = Object.keys(TABS), d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!d) return;
  open(k[(k.indexOf(tab) + d + k.length) % k.length]);
  $(`#tab-${tab}`).focus();
});

const ray = new THREE.Raycaster();
canvas.addEventListener("pointermove", e => {
  const box = $("#probe");
  box.hidden = true;
  if (!gas?.visible || e.buttons) return;
  const b = canvas.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2((e.clientX - b.left) / b.width * 2 - 1, 1 - (e.clientY - b.top) / b.height * 2), camera);
  const hit = ray.intersectObjects(gas.children.filter(o => o.isMesh))[0];
  if (!hit) return;
  const f = flows[alt], k = cellAt(f, -hit.point.y / S, Math.hypot(hit.point.x, hit.point.z) / S);
  if (k < 0 || f.speed[k] < 60) return;
  box.textContent = `Mach ${fmt(f.mach[k], 2)}\n${fmt(f.T[k])} K\n${fmt(f.p[k], 2)} bar\n${fmt(f.speed[k])} m/s`;
  box.hidden = false;
  box.style.left = `${Math.min(e.clientX - b.left + 16, b.width - 110)}px`;
  box.style.top = `${Math.min(e.clientY - b.top + 16, b.height - 100)}px`;
});
canvas.addEventListener("pointerleave", () => { $("#probe").hidden = true; });

// ---------------------------------------------------------------- ethanol dots, 20 times slower than real
const PER = 7;
let phase = Array.from({ length: PER }, (_, k) => k / PER), travel;
function moveCoolant(dt) {
  const s = E.stations, L = E.geometry.length;
  if (!travel) {                                            // position against time, from exit to injector
    const n = s.x.length, t = [0], x = [L];
    for (let k = n - 1; k > 0; k--) { t.push(t.at(-1) + Math.hypot(s.x[k] - s.x[k - 1], s.r[k] - s.r[k - 1]) / E.walls.expected.nominal.v[k]); x.push(s.x[k - 1]); }
    travel = { t, x };
  }
  const T = travel.t.at(-1), angles = model.channelAngles, pos = [];
  phase = phase.map(p => (p + dt / 20 / T) % 1);
  angles.forEach((a, c) => phase.forEach(p => {
    const x = interp(travel.t, travel.x, ((p + c * 0.382) % 1) * T);
    pos.push(...at(x, model.outer(x) - model.shell + 0.0004, a).toArray());
  }));
  flowDots.geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
}

function resize() {
  const W = stage.clientWidth, H = stage.clientHeight;
  if (!W || !H || !renderer) return;
  renderer.setSize(W, H, false);
  camera.aspect = W / H;
  camera.updateProjectionMatrix();
}

let clock = performance.now();
function frame(now) {
  const dt = Math.min((now - clock) / 1000, 0.05);
  clock = now;
  if (gas.visible && !still) gas.move(dt);
  if (flowDots.visible) moveCoolant(dt);
  controls.update();
  camera.updateMatrixWorld();
  placeTags();
  renderer.render(scene, camera);
}

try {
  E = await loadEngine();
  flows[alt] = await loadFlow(E, alt);
  station = E.geometry.xt;
  model = new EngineModel(E);
  gas = new GasFlow();
  scene.add(model, gas);
  $("#tabs").innerHTML = Object.entries(TABS).map(([k, t]) => `<button type="button" role="tab" id="tab-${k}" data-tab="${k}" aria-controls="panel">${t.name}</button>`).join("");
  resize();
  gas.setFlow(flows[alt]);
  const first = location.hash.slice(1);
  open(TABS[first] ? first : "engine");
  if (renderer) {
    $("#message").hidden = true;
    new ResizeObserver(() => { resize(); home(); }).observe(stage);
    renderer.setAnimationLoop(frame);
  } else {
    $("#message").textContent = "This browser cannot show the 3D view (WebGL is off). The figures in every tab still work.";
    $("#labels").hidden = $("#tools").hidden = true;
  }
} catch (e) {
  console.error(e);
  $("#message").textContent = `The results could not be loaded (${e.message}). Start the page from a web server, as the README explains.`;
}
