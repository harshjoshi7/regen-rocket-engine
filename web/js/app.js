// Loads the results, ties the page position to the scene and runs the frame loop.
import { Bench } from "./bench.js";
import { interp, loadEngine, loadFlow } from "./data.js";
import { GasFlow } from "./gas.js";
import * as inspect from "./inspect.js";
import { EngineModel } from "./model.js";
import { Site, finish } from "./scene.js";
import { Stand } from "./stand.js";

const $ = q => document.querySelector(q), $$ = q => [...document.querySelectorAll(q)], rad = d => d * Math.PI / 180, mix = (a, b, t) => a + (b - a) * t;
const ease = t => t * t * (3 - 2 * t), still = matchMedia("(prefers-reduced-motion: reduce)").matches;

// One camera position and one state of the engine for each part of the story. Positions are on the stand, in decimetres.
const BEATS = [
  { target: [2.5, -0.1, 0], dist: 9.4, az: 0.42, el: 0.05, cut: 0, burn: 1 },
  { target: [1.5, 0, 0], dist: 6.6, az: 0.12, el: 0.16, cut: 180, gas: "T" },
  { target: [1.55, 0.05, 0.2], dist: 3.6, az: -0.5, el: 0.42, cut: 0, bare: true },
  { target: [0.35, 0, 0], dist: 3.0, az: 0.72, el: 0.2, cut: 120, film: true },
  { target: [1.9, 0, 0], dist: 3.7, az: 0.2, el: 0.14, cut: 180, heat: true },
  { target: [3.1, 0, 0], dist: 7.6, az: 0.08, el: 0.1, cut: 180, gas: "mach" },
];
const VIEWS = {
  stand: { target: [2.3, 0, 0], dist: 5.6, az: 0.45, el: 0.07 },
  nozzle: { target: [2.3, 0, 0], dist: 4.0, az: 1.0, el: 0.1 },
  inside: { target: [1.5, 0, 0], dist: 3.6, az: 0.1, el: 0.2 },
};

async function main() {
  const [E, tables] = await Promise.all([loadEngine(), fetch("data/bench.json").then(r => { if (!r.ok) throw new Error(`data/bench.json: ${r.status}`); return r.json(); })]);
  const f0 = await loadFlow(E, "0"), wall = E.walls.expected.nominal, at = (q, x) => interp(E.stations.x, wall[q], x);
  const fmt = (v, d = 0) => v.toLocaleString("en", { minimumFractionDigits: d, maximumFractionDigits: d });
  // every number in the story comes from the results
  const facts = {
    gasT: fmt(E.performance.T0), n: E.inputs.n_channels, tin: fmt(E.inputs.fuel_in_K), tout: fmt(wall.Tb[0]), heat: fmt(wall.Q / 1e3), holes: E.film.n, share: fmt(E.inputs.film * 100), wet: fmt(wall.film.L * 1e3),
    q: fmt(Math.max(...wall.q), 1), tw: fmt(Math.max(...wall.Twg)), margin: fmt(wall.min_margin, 2), failed: fmt(E.walls.none.nominal.min_margin, 2), mach: fmt(E.flows[0].exit_mach_axis, 1), shock: fmt((E.flows[0].shock_x - E.geometry.length) * 1e3), wallmm: E.inputs.wall_mm,
  };
  for (const e of $$("[data-f]")) e.textContent = facts[e.dataset.f];

  const bench = new Bench(E, tables), stand = new Stand(bench, E), model = new EngineModel(E), gas = new GasFlow();
  let site = null;
  try { site = new Site($("#canvas")); } catch (e) { console.warn(e); }
  if (!site) document.documentElement.classList.add("flat");
  site?.rig.add(model, gas);
  gas.setFlow(f0);
  if (!site) { const { Group } = await import("three"); new Group().add(model, gas); }
  inspect.start(E, model, gas, f0, site?.camera ?? null);
  stand.site = site;
  $("#loading").hidden = true;

  // ---------------------------------------------------------------- state of the engine
  let mode = "", beat = -1, cut = -1, turn = { az: 0, el: 0, zoom: 1 }, cam = null, demo = 0, painted = 0;
  const setCut = deg => { if (deg === cut) return; cut = deg; model.build(rad(deg)); gas.place(rad(deg)); dress(); };
  const parts = o => { for (const n of ["head", "elements", "seal", "bolts", "fittings", "flange", "manifold", "liner", "channels", "jacket"]) model[n].visible = o[n] ?? o.all ?? true; };
  function dress() {
    if (mode === "inspect") return;
    const b = mode === "test" ? { inside: stand.view === "inside" } : BEATS[Math.max(beat, 0)];
    parts({ jacket: !b.bare && !b.heat && !b.inside, liner: !b.heat && !b.inside });
    model.surface.visible = !!(b.heat || b.inside);
    model.sensorParts.visible = false;
    model.film.visible = !!b.film;
    if (b.film) model.setFilm(wall.film);
    if (b.heat) model.setSurface(wall.q.map(v => v / 12), "heat");
    if (b.inside) { painted = 0; model.setSurface(wall.margin.map(() => 0.8), "stand"); }
    gas.visible = !!b.gas && cut > 0;
    gas.dots.visible = !still;
    if (b.gas && gas.mode !== b.gas) gas.setMode(b.gas);
    inspect.flowDots.visible = !!b.bare && !still;
  }
  function enter(next) {
    if (next === mode) return;
    if (mode === "inspect") inspect.leave();
    if (mode === "test" && stand.running) stand.stop("Shut down, because you left the stand.");
    mode = next;
    turn = { az: 0, el: 0, zoom: 1 };
    document.body.dataset.mode = mode;
    for (const a of $$("nav a")) a.toggleAttribute("aria-current", a.hash === `#${mode}`);
    if (site) {
      const inside = mode === "inspect";
      site.outdoor.visible = !inside;
      site.scene.background = inside ? INSPECT_SKY : null;
      site.scene.fog = inside ? null : FOG;
      site.rig.rotation.z = inside ? 0 : Math.PI / 2;
      site.scene.environmentIntensity = inside ? 0.12 : 0.8;
      finish(!inside);
      site.fill.intensity = inside ? 2.7 : 0.7;
      site.fill.color.setHex(inside ? 0xffffff : 0xc6efe2);
      site.fill.groundColor.setHex(inside ? 0x8b949a : 0x123638);
      site.setHole(null);
      cam = null;
    }
    cut = -1;
    if (mode === "inspect") inspect.enter();
    else setCut(mode === "test" ? (stand.view === "inside" ? 180 : 0) : BEATS[Math.max(beat, 0)].cut);
  }
  const { Color } = await import("three"), INSPECT_SKY = new Color(0xc3dcd2), FOG = site?.scene.fog;
  inspect.active.reset = () => { turn = { az: 0, el: 0, zoom: 1 }; };

  // ---------------------------------------------------------------- turning by drag, zoom by button, ctrl + wheel or pinch
  const touches = new Map();
  addEventListener("pointerdown", e => { if (e.target.closest("canvas#canvas, .see")) touches.set(e.pointerId, [e.clientX, e.clientY]); });
  addEventListener("pointermove", e => {
    const p = touches.get(e.pointerId);
    if (!p) return;
    if (touches.size === 2) {
      const [a, b] = [...touches.values()], before = Math.hypot(a[0] - b[0], a[1] - b[1]);
      p[0] = e.clientX; p[1] = e.clientY;
      turn.zoom = Math.min(Math.max(turn.zoom * before / Math.max(Math.hypot(a[0] - b[0], a[1] - b[1]), 1), 0.35), 2);
      return;
    }
    turn.az -= (e.clientX - p[0]) * 0.007;
    turn.el = Math.min(Math.max(turn.el + (e.clientY - p[1]) * 0.005, mode === "inspect" ? -1.4 : -0.3), 1.1);
    p[0] = e.clientX; p[1] = e.clientY;
  });
  for (const t of ["pointerup", "pointercancel"]) addEventListener(t, e => touches.delete(e.pointerId));
  addEventListener("wheel", e => { if (e.ctrlKey && mode !== "story") { e.preventDefault(); turn.zoom = Math.min(Math.max(turn.zoom * Math.exp(e.deltaY * 0.004), 0.35), 2); } }, { passive: false });
  $("#nearer").addEventListener("click", () => { turn.zoom = Math.max(turn.zoom * 0.8, 0.35); });
  $("#farther").addEventListener("click", () => { turn.zoom = Math.min(turn.zoom * 1.25, 2); });
  $("#cut").addEventListener("input", e => { inspect.setCut(+e.target.value); });
  $("#views").addEventListener("change", e => { stand.view = e.target.value; turn = { az: 0, el: 0, zoom: 1 }; setCut(stand.view === "inside" ? 180 : 0); dress(); });

  // ---------------------------------------------------------------- position on the page
  const beats = $$(".beat");
  let p = 0;
  function place() {
    const mid = innerHeight * 0.5, inView = id => { const b = $(id).getBoundingClientRect(); return b.top <= mid && b.bottom > mid; };
    enter(inView("#inspect") || $("#notes").getBoundingClientRect().top < mid ? "inspect" : inView("#test") ? "test" : "story");
    if (mode !== "story") return;
    // whole numbers while a text is in the middle, moving in between
    let k = 0;
    beats.forEach((b, n) => { if (b.getBoundingClientRect().top < innerHeight * 0.75) k = n; });
    const top = beats[k].getBoundingClientRect().top, come = Math.min(Math.max(1 - (top - innerHeight * 0.05) / (innerHeight * 0.7), 0), 1);
    p = Math.max(k - 1 + (k ? ease(come) : 1), 0);
  }
  function free() {
    const W = innerWidth, H = innerHeight, narrow = W < 900;
    if (mode === "test") return [0, 60, W, Math.max($("#desk").getBoundingClientRect().top, 200)];
    if (mode === "inspect") { const b = $("#panel").getBoundingClientRect(), t = $("#tabs").getBoundingClientRect(); return narrow ? [0, Math.min(t.bottom, 150), W, Math.max(b.top - 58, 260)] : [0, Math.max(Math.min(t.bottom + 6, 130), 60), b.left, H - 90]; }
    return narrow ? [0, 50, W, H * 0.6] : [W * 0.4, 40, W, H];
  }

  // ---------------------------------------------------------------- frame
  let last = performance.now(), born = last;
  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.05), t = now / 1000;
    last = now;
    place();
    tick(dt, t, now - born);
  }
  function tick(dt, t, age) {
    let view;
    if (mode === "story") {
      const i = Math.min(Math.floor(p), BEATS.length - 1), n = Math.min(i + 1, BEATS.length - 1), s = p - i, a = BEATS[i], b = BEATS[n], near = s < 0.5 ? i : n;
      if (near !== beat) { beat = near; dress(); }
      setCut(Math.round(mix(a.cut, b.cut, Math.min(Math.max((s - 0.15) / 0.7, 0), 1)) / 20) * 20);
      view = { target: a.target.map((v, k) => mix(v, b.target[k], s)), dist: mix(a.dist, b.dist, s), az: mix(a.az, b.az, s), el: mix(a.el, b.el, s) };
      // the engine lights shortly after the page opens and goes out when it is cut open
      demo += ((beat === 0 && age > 700 ? 1 : 0) - demo) * Math.min(dt * 3.5, 1);
      site?.burn(demo > 0.02 ? demo : 0, 1.1);
    } else if (mode === "test") {
      stand.step(dt);
      view = VIEWS[stand.view];
      site?.burn(stand.level, stand.now?.of);
      if (site) {
        site.setHole(stand.hole, stand.hole === null ? 0 : model.outer(stand.hole));
        if (stand.view === "inside") {
          if (t - painted > 0.2) { const m = stand.margins(); if (m) model.setSurface(m.map(v => v / 2), "stand"); painted = t; }
        }
        if (stand.level && !still) { const k = 0.006 * stand.level; view = { ...view, target: view.target.map(v => v + (Math.random() - 0.5) * k) }; }
      }
      stand.draw();
    } else { view = inspect.active.view; site?.burn(0); }
    if (!site || !view) return;
    if (gas.visible && !still) gas.move(dt);
    const room = free();
    inspect.frame(mode === "inspect" || inspect.flowDots.visible ? dt : 0, room, mode === "inspect");
    const want = { target: view.target, dist: view.dist * turn.zoom, az: view.az + turn.az, el: Math.min(Math.max(view.el + turn.el, -1.45), 1.45), wide: view.wide };
    // glide when the view changes inside a section
    if (!cam || mode !== "test" || still) cam = want;
    else { const k = 1 - Math.exp(-dt * 5); cam = { target: want.target.map((v, n) => mix(cam.target[n], v, k)), dist: mix(cam.dist, want.dist, k), az: mix(cam.az, want.az, k), el: mix(cam.el, want.el, k) }; }
    site.look(cam, room);
    site.move(dt, t, mode !== "inspect");
    site.renderer.render(site.scene, site.camera);
  }
  const size = () => site?.resize(innerWidth, innerHeight);
  addEventListener("resize", size);
  size();
  place();
  window.engine = { stand, bench, site };
  window.engine.tick = (dt, t) => { place(); tick(dt, t, 9e9); };
  window.engine.loop = on => { cancelAnimationFrame(loop); if (on) { last = performance.now(); loop = requestAnimationFrame(run); } };
  let loop = 0;
  const run = now => { loop = requestAnimationFrame(run); frame(now); };
  loop = requestAnimationFrame(run);
  document.fonts?.ready.then(() => document.documentElement.classList.add("ready"));

  // links from the former page, such as #cooling, still open that view
  const old = location.hash.slice(1);
  if (inspect.has(old)) { $("#inspect").scrollIntoView({ behavior: "instant" }); place(); if (mode !== "inspect") enter("inspect"); inspect.open(old); }
}

main().catch(e => {
  console.error(e);
  $("#loading").hidden = false;
  $("#loading").textContent = `The results could not be loaded (${e.message}). Open the page from a web server, as the README explains.`;
});
