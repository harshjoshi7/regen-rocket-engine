// The test stand: two valves, a map of safe settings, a wall that can burn through, and five tests to pass.
// The steady state comes from bench.js. Valve speed, start-up, pipe cooling and the time to a burn-through are game values.
import { AXES, KNOBS, MISSIONS, SAFE, SUPPLY, allowed, buildable, onTarget, score, wins } from "./missions.js";
import { roar, toggle } from "./sound.js";

const $ = q => document.querySelector(q), fmt = (v, d = 0) => v.toLocaleString("en", { minimumFractionDigits: d, maximumFractionDigits: d });
const clamp = (v, a, b) => Math.min(Math.max(v, a), b), NX = 19, NY = 17, SLEW = 0.22;
const store = { get() { try { return JSON.parse(localStorage.getItem("regen-stand")) ?? {}; } catch { return {}; } }, set(v) { try { localStorage.setItem("regen-stand", JSON.stringify(v)); } catch { /* private window */ } } };
const COLOURS = { hot: [214, 78, 44], risk: [236, 168, 92], safe: [58, 128, 122], best: [190, 240, 214], none: [9, 48, 51] };

export class Stand {
  constructor(bench, engine) {
    this.bench = bench; this.engine = engine;
    this.saved = store.get();
    this.hw = { ...bench.stock };
    this.cmd = { fuel: 0.6, lox: 0.5 };
    this.act = { fuel: 0, lox: 0 };
    this.phase = "off"; this.damage = 0; this.view = "stand"; this.now = null; this.demo = false; this.grid = null;
    this.map = $("#map"); this.ctx = this.map.getContext("2d");
    this.controls();
    this.pick(MISSIONS.find(m => !this.saved[m.id]) ?? MISSIONS[0]);
  }

  get running() { return this.phase === "start" || this.phase === "run"; }
  get level() { return this.phase === "off" || !this.now ? 0 : clamp(this.now.pc / 15, 0, 1.6) * this.lit; }

  // ---------------------------------------------------------------- controls
  controls() {
    $("#tests").innerHTML = MISSIONS.map(m => `<button type="button" data-id="${m.id}"><span>${m.name}</span><b></b></button>`).join("");
    $("#tests").addEventListener("click", e => { const b = e.target.closest("button"); if (b && !this.running) this.pick(MISSIONS.find(m => m.id === b.dataset.id)); });
    $("#knobs").innerHTML = Object.entries(KNOBS).map(([k, q]) => `<label for="k-${k}">${q.label}<output id="o-${k}"></output></label><input type="range" id="k-${k}" data-k="${k}" min="${q.min}" max="${q.max}" step="${q.step}">`).join("");
    $("#knobs").addEventListener("input", e => { if (this.running) return; this.hw[e.target.dataset.k] = +e.target.value; this.hardware(); });
    $("#stock").addEventListener("click", () => { if (!this.running) { this.hw = { ...this.bench.stock }; this.hardware(); } });
    for (const [b, v] of [["#t-read", "read"], ["#t-cool", "cool"]]) $(b).addEventListener("click", () => this.side(v));
    $("#go").addEventListener("click", () => this.running ? this.stop("Shut down. The clock starts again on the next firing.") : this.ignite(false));
    $("#show").addEventListener("click", () => this.ignite(true));
    $("#sound").addEventListener("click", e => { const on = toggle(); e.currentTarget.textContent = on ? "Mute" : "Sound"; e.currentTarget.setAttribute("aria-pressed", on); });
    for (const k of ["fuel", "lox"]) {
      const q = $(`#v-${k}`);
      [q.min, q.max, q.step] = [...AXES[k], 0.005];
      q.addEventListener("input", () => { this.demo = false; this.cmd[k] = +q.value; });
    }
    const drag = e => {
      const b = this.map.getBoundingClientRect(), { l, r, t, d } = this.pad;
      this.demo = false;
      this.cmd.fuel = clamp(AXES.fuel[0] + (e.clientX - b.left - l) / (b.width - l - r) * (AXES.fuel[1] - AXES.fuel[0]), ...AXES.fuel);
      this.cmd.lox = clamp(AXES.lox[1] - (e.clientY - b.top - t) / (b.height - t - d) * (AXES.lox[1] - AXES.lox[0]), ...AXES.lox);
    };
    this.map.addEventListener("pointerdown", e => { this.map.setPointerCapture(e.pointerId); drag(e); });
    this.map.addEventListener("pointermove", e => { if (this.map.hasPointerCapture(e.pointerId)) drag(e); });
    this.map.addEventListener("keydown", e => {
      const d = { ArrowRight: ["fuel", 1], ArrowLeft: ["fuel", -1], ArrowUp: ["lox", 1], ArrowDown: ["lox", -1] }[e.key];
      if (!d) return;
      e.preventDefault();
      this.demo = false;
      this.cmd[d[0]] = clamp(this.cmd[d[0]] + d[1] * 0.01, ...AXES[d[0]]);
    });
    this.side("read");
  }

  side(v) {
    $("#t-read").setAttribute("aria-pressed", v === "read"); $("#t-cool").setAttribute("aria-pressed", v === "cool");
    $("#readings").hidden = v !== "read"; $("#cooling").hidden = v !== "cool";
  }

  pick(m) {
    this.m = m;
    this.phase = "off"; this.damage = 0; this.held = 0; this.now = null; this.hole = null; this.act = { fuel: 0, lox: 0 };
    this.blocked = 0; this.cmd = { fuel: 0.6, lox: 0.5 };
    $("#brief").textContent = m.brief;
    this.list();
    this.say("");
    this.hardware();
  }

  list() {
    for (const b of $("#tests").children) {
      const best = this.saved[b.dataset.id];
      b.setAttribute("aria-pressed", b.dataset.id === this.m.id);
      b.lastChild.textContent = best ? best : "";
      b.setAttribute("aria-label", b.firstChild.textContent + (best ? `, best score ${best}` : ""));
    }
  }

  hardware() {
    for (const [k, q] of Object.entries(KNOBS)) { $(`#k-${k}`).value = this.hw[k]; $(`#o-${k}`).textContent = q.show(this.hw[k]); }
    this.fault = buildable(this.hw, this.bench.b.rt);
    $("#fault").textContent = this.fault;
    if (this.damage) { this.damage = 0; this.hole = null; this.say("A new wall is on the stand."); }
    if (this.phase === "off") { this.now = null; this.worst = null; }
    this.plot();
    this.changed = true;
  }

  say(t, kind = "") { const q = $("#say"); q.textContent = t; q.dataset.kind = kind; }

  // ---------------------------------------------------------------- firing
  ignite(demo) {
    if (this.fault) { this.side("cool"); return this.say("This engine cannot be made as it is. Change the cooling first.", "bad"); }
    if (this.running) this.stop("");
    this.damage = 0; this.hole = null; this.held = 0; this.time = 0; this.clock = 0; this.worst = 9; this.lit = 0; this.demo = this.helped = demo; this.drift = 0;
    if (this.blocked) { this.blocked = 0; this.plot(); }
    this.act = { fuel: 0, lox: 0 };
    this.cmd = { fuel: 0.6, lox: 0.5 };
    this.phase = "start";
    this.side("read");
    this.say("Igniter on.");
  }

  stop(text, kind) {
    this.phase = this.now ? "stop" : "off";
    this.demo = false;
    this.say(text, kind);
  }

  finish() {
    const s = score(this.m, this.time, this.worst), old = this.saved[this.m.id] ?? 0, demo = this.helped;
    if (!demo && s > old) { this.saved[this.m.id] = s; store.set(this.saved); }
    const next = MISSIONS[MISSIONS.indexOf(this.m) + 1];
    this.stop(demo ? "That is one way to do it. Now try it yourself." : `Passed in ${fmt(this.time, 1)} s with ${s} points out of 100.${s > old && old ? " A new best." : ""}${next && !this.saved[next.id] ? ` Next: ${next.name}.` : ""}`, "good");
    this.list();
  }

  step(dt) {
    this.fill();
    if (this.phase === "off") { roar(0); return; }
    if (this.phase === "stop") {
      this.lit = Math.max(this.lit - dt * (this.hole === null ? 2.2 : 0.6), 0);
      roar(this.level);
      if (!this.lit) { this.phase = "off"; this.act = { fuel: 0, lox: 0 }; }
      return;
    }
    this.clock += dt;
    const m = this.m, wasRun = this.phase === "run";
    if (this.demo && this.best) this.cmd = { fuel: this.best.fuel, lox: this.best.lox / (1 + this.drift) };
    // ethanol first, so that the wall is wet before the flame is there
    const goal = { fuel: this.clock > 0.5 ? this.cmd.fuel : 0, lox: this.clock > 0.9 ? this.cmd.lox : 0 }, rate = wasRun ? SLEW : 1.4;
    for (const k of ["fuel", "lox"]) this.act[k] += clamp(goal[k] - this.act[k], -rate * dt, rate * dt);
    if (!wasRun) {
      if (this.clock > 0.5 && this.clock < 0.9) this.say("Ethanol flows through the wall.");
      if (this.clock > 0.9) { this.say("Oxygen flows. The chamber is lit."); this.lit = Math.min(this.lit + dt * 3, 1); }
      if (this.clock > 1.6 && Math.abs(goal.fuel - this.act.fuel) + Math.abs(goal.lox - this.act.lox) < 0.02) { this.phase = "run"; this.say(this.demo ? "The computer steers to the best point." : "Drag the point on the map into the bright area."); }
    } else {
      this.time += dt;
      this.drift = 0.12 * (1 - Math.exp(-this.time / 7));
      if (m.block && this.blocked < m.block[1] && this.time > m.block[0] + (this.blocked ? 2 : 0)) {
        this.blocked = this.blocked ? m.block[1] : m.block[1] / 2;
        this.say("Film holes are blocking. The safe area is shrinking.", "bad");
        this.plot();
      }
    }
    const s = this.now = this.bench.solve(Math.max(this.act.fuel, 0.02), Math.max(this.act.lox * (1 + this.drift), 0.02), this.hw, { blocked: this.blocked, scale: m.scale ?? 1 });
    roar(this.level);
    if (this.phase !== "run") return;
    const danger = s.outside ? 0.6 : s.min < 1 ? 0.18 + 1.6 * (1 - s.min) : 0;
    this.damage = clamp(this.damage + danger * dt, 0, 1);
    this.worst = Math.min(this.worst, s.outside ? 0 : s.min);
    if (this.damage >= 1) {
      this.hole = s.outside ? this.engine.geometry.xt : s.x;
      return this.stop(`The wall burned through ${fmt(this.hole * 1e3)} mm from the injector. ${s.outside ? "There was too little ethanol to cool it." : "The ethanol boiled off it there."} Start again for a new wall.`, "bad");
    }
    const ok = wins(m, s);
    this.held = ok ? this.held + dt : Math.max(this.held - dt * 0.5, 0);
    if (this.held >= m.hold) this.finish();
  }

  // ---------------------------------------------------------------- map of all valve settings, filled in small slices
  plot() {
    this.next = { v: new Array(NX * NY), k: 0, hw: { ...this.hw }, o: { blocked: this.blocked, scale: this.m.scale ?? 1 } };
  }

  at(k) { return { fuel: AXES.fuel[0] + (k % NX) / (NX - 1) * (AXES.fuel[1] - AXES.fuel[0]), lox: AXES.lox[0] + Math.floor(k / NX) / (NY - 1) * (AXES.lox[1] - AXES.lox[0]) }; }

  fill() {
    const q = this.next;
    if (!q) return;
    const end = performance.now() + 9;
    while (q.k < NX * NY && performance.now() < end) {
      const { fuel, lox } = this.at(q.k), s = this.bench.solve(fuel, lox, q.hw, q.o);
      q.v[q.k++] = s.outside ? { min: NaN, thrust: s.thrust, isp: s.isp, supply: 0, outside: true } : { min: s.min, thrust: s.thrust, isp: s.isp, supply: s.supply };
    }
    if (q.k < NX * NY) return;
    this.grid = q.v; this.next = null;
    this.paint();
  }

  sample(fx, fy) {
    const i = Math.min(Math.floor(fx), NX - 2), j = Math.min(Math.floor(fy), NY - 2), s = fx - i, t = fy - j, g = this.grid, c = [g[j * NX + i], g[j * NX + i + 1], g[(j + 1) * NX + i], g[(j + 1) * NX + i + 1]], w = [(1 - s) * (1 - t), s * (1 - t), (1 - s) * t, s * t], out = { outside: false };
    for (const k of ["min", "thrust", "isp", "supply"]) out[k] = c.reduce((a, q, n) => a + (w[n] ? w[n] * q[k] : 0), 0);
    out.outside = Number.isNaN(out.min);
    return out;
  }

  // The picture of the map, and the best winning point for this test
  paint() {
    const W = 180, H = 150, c = this.pic ??= Object.assign(document.createElement("canvas"), { width: W, height: H }), x = c.getContext("2d"), im = x.createImageData(W, H);
    this.best = null;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const s = this.sample(i / (W - 1) * (NX - 1), (1 - j / (H - 1)) * (NY - 1)), d = 4 * (j * W + i), ok = allowed(s);
      const win = wins(this.m, s), aim = ok && onTarget(this.m, s), q = !ok ? COLOURS.none : win ? COLOURS.best : s.min < 1 ? COLOURS.hot : s.min < SAFE ? COLOURS.risk : COLOURS.safe;
      const k = !ok && (i + j) % 8 < 2 ? 1.9 : aim && !win && (i - j + 600) % 6 < 2 ? 1.22 : 1;
      for (let n = 0; n < 3; n++) im.data[d + n] = Math.min(q[n] * k, 255);
      im.data[d + 3] = 255;
      if (win) {
        // stay away from the edges: thrust, impulse, margin
        const e = Math.min((s.min - SAFE) / 0.12, (s.thrust - this.m.thrust[0]) / 60, (this.m.thrust[1] - s.thrust) / 60, this.m.isp ? (s.isp - this.m.isp) / 1.2 : 9, (SUPPLY - s.supply) / 1.5);
        if (!this.best || e > this.best.e) this.best = { e, fuel: AXES.fuel[0] + i / (W - 1) * (AXES.fuel[1] - AXES.fuel[0]), lox: AXES.lox[0] + (1 - j / (H - 1)) * (AXES.lox[1] - AXES.lox[0]) };
      }
    }
    x.putImageData(im, 0, 0);
    this.ready = true;
    if (this.phase === "off" && !this.damage) this.say(this.best ? "" : "No setting passes this test with this engine. Open Cooling and change it until a bright area appears.", "bad");
  }

  // ---------------------------------------------------------------- drawing, once per frame
  draw() {
    const cv = this.map, x = this.ctx, W = cv.clientWidth, H = cv.clientHeight, k = Math.min(devicePixelRatio, 2), P = this.pad = { l: 40, r: 10, t: 10, d: 34 };
    if (!W) return;
    if (cv.width !== Math.round(W * k)) { cv.width = Math.round(W * k); cv.height = Math.round(H * k); }
    x.setTransform(k, 0, 0, k, 0, 0);
    x.clearRect(0, 0, W, H);
    const w = W - P.l - P.r, h = H - P.t - P.d, X = f => P.l + (f - AXES.fuel[0]) / (AXES.fuel[1] - AXES.fuel[0]) * w, Y = o => P.t + h - (o - AXES.lox[0]) / (AXES.lox[1] - AXES.lox[0]) * h;
    x.save();
    x.beginPath(); x.roundRect(P.l, P.t, w, h, 6); x.clip();
    if (this.pic && this.ready) { x.globalAlpha = this.next && this.phase === "off" ? 0.55 : 1; x.drawImage(this.pic, P.l, P.t, w, h); x.globalAlpha = 1; } else { x.fillStyle = "#0d4144"; x.fillRect(P.l, P.t, w, h); }
    x.restore();
    x.font = '500 13px "Instrument Sans", sans-serif'; x.fillStyle = "#a9cfc3";
    x.textAlign = "center";
    for (const f of [0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) x.fillText(f.toFixed(1), clamp(X(f), P.l + 8, W - 14), H - 18);
    x.fillText("Ethanol, kg/s", P.l + w / 2, H - 3);
    x.textAlign = "right";
    for (const o of [0.4, 0.6, 0.8, 1.0, 1.2]) x.fillText(o.toFixed(1), P.l - 6, clamp(Y(o) + 4, P.t + 10, H - 30));
    x.save(); x.translate(11, P.t + h / 2); x.rotate(-Math.PI / 2); x.textAlign = "center"; x.fillText("Oxygen, kg/s", 0, 0); x.restore();
    // where the valves are set, and where the engine is
    const cx = X(this.cmd.fuel), cy = Y(this.cmd.lox), lox = this.act.lox * (1 + (this.drift ?? 0)), ax = X(clamp(this.act.fuel, ...AXES.fuel)), ay = Y(clamp(lox, ...AXES.lox));
    x.lineWidth = 2.5; x.strokeStyle = "#fff";
    x.beginPath(); x.arc(cx, cy, 11, 0, 7); x.stroke();
    if (this.running) {
      x.lineWidth = 2; x.beginPath(); x.moveTo(cx, cy); x.lineTo(ax, ay); x.stroke();
      x.fillStyle = "#fff"; x.strokeStyle = "#06282b"; x.lineWidth = 3; x.beginPath(); x.arc(ax, ay, 6.5, 0, 7); x.fill(); x.stroke();
    }
    this.readouts();
  }

  readouts() {
    const s = this.phase === "off" ? null : this.now, m = this.m, set = (q, t, kind = "") => { const e = $(q); if (e.textContent !== t) e.textContent = t; if (e.dataset.kind !== kind) e.dataset.kind = kind; }, lit = s && this.lit > 0.5;
    set("#r-thrust", lit ? fmt(Math.round(s.thrust / 10) * 10) + " N" : "0 N");
    set("#r-pc", lit ? `${fmt(s.pc, 1)} bar` : "0 bar");
    set("#r-isp", lit ? `${fmt(s.isp)} s` : "0 s");
    set("#r-of", lit ? fmt(s.of, 2) : "0");
    set("#r-hot", lit && !s.outside ? `${fmt(s.hot)} K` : lit ? "unknown" : "298 K");
    set("#r-tb", lit && !s.outside ? `${fmt(s.Tb[0])} K` : lit ? "unknown" : "298 K");
    set("#r-supply", lit && !s.outside ? `${fmt(s.supply, 1)} bar` : "0 bar", lit && s.supply > SUPPLY ? "bad" : "");
    set("#r-margin", lit && !s.outside ? fmt(s.min, 2) : lit ? "unknown" : "not lit", !lit ? "" : s.outside || s.min < 1 ? "bad" : s.min < SAFE ? "risk" : "good");
    const lim = m.thrust[1] < 1e5 ? `${fmt(m.thrust[0])} to ${fmt(m.thrust[1])} N` : `${fmt(m.thrust[0])} N or more`;
    const goals = [[`Thrust ${lim}`, lit && s.thrust >= m.thrust[0] && s.thrust <= m.thrust[1]], ...(m.isp ? [[`Specific impulse ${m.isp} s or more`, lit && s.isp >= m.isp]] : []), [`Burnout margin ${SAFE} or more`, lit && !s.outside && s.min >= SAFE && s.supply <= SUPPLY]];
    const html = goals.map(([t, ok]) => `<li data-ok="${ok}">${t}</li>`).join("");
    if (html !== this.goalHtml) $("#goals").innerHTML = this.goalHtml = html;
    set("#held", `${fmt(Math.min(this.held, m.hold), 1)} of ${m.hold} s`);
    $("#held-bar").style.width = `${100 * Math.min(this.held / m.hold, 1)}%`;
    $("#wall-bar").style.width = `${100 * (1 - this.damage)}%`;
    $("#wall-bar").dataset.kind = this.damage > 0.5 ? "bad" : this.damage > 0 ? "risk" : "";
    set("#wall", this.damage >= 1 ? "burned through" : this.damage > 0 ? `${fmt(100 * (1 - this.damage))}% left` : "intact");
    set("#go", this.running ? "Shut down" : this.damage >= 1 ? "Try again" : "Start the engine");
    $("#go").dataset.on = this.running;
    $("#show").disabled = this.running || !this.best;
    for (const q of document.querySelectorAll("#knobs input, #stock")) q.disabled = this.running;
    for (const k of ["fuel", "lox"]) { const q = $(`#v-${k}`); if (document.activeElement !== q || this.demo) q.value = this.cmd[k]; set(`#vo-${k}`, `${fmt(this.cmd[k], 2)} kg/s`); }
  }

  // burnout margin along the wall for the see-through view
  margins() { return this.now && !this.now.outside && this.phase !== "off" ? this.now.margin : null; }
}
