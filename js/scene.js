// The test site at dusk: sky, hills, tanks, thrust frame, plume, light and camera.
// Scene units are decimetres. The engine axis lies along x on the stand and is upright in the Inspect views.
import * as THREE from "three";
import { M, S } from "./model.js";

const rnd = (s => () => (s = (s * 16807) % 2147483647) / 2147483647)(7);
const std = (color, metalness = 0, roughness = 0.8) => new THREE.MeshStandardMaterial({ color, metalness, roughness });
const NOISE = `float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
  float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}`;

const SKY = { top: 0x021a1f, mid: 0x17595b, low: 0xa9dcc4 };

function sky() {
  return new THREE.Mesh(new THREE.SphereGeometry(900, 32, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { a: { value: new THREE.Color(SKY.top) }, b: { value: new THREE.Color(SKY.mid) }, c: { value: new THREE.Color(SKY.low) } },
    vertexShader: "varying vec3 d;void main(){d=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}",
    fragmentShader: `varying vec3 d;uniform vec3 a,b,c;${NOISE}
      void main(){float y=max(d.y,0.),e=ns(vec2(atan(d.x,d.z)*3.,d.y*26.))*.6+ns(vec2(atan(d.x,d.z)*9.,d.y*60.))*.4;
      vec3 q=mix(c,b,smoothstep(.0,.15,y));q=mix(q,a,smoothstep(.08,.5,y));
      q=mix(q,c,.26*smoothstep(.5,.85,e)*smoothstep(.02,.07,y)*smoothstep(.34,.12,y));
      gl_FragColor=vec4(q+(h(gl_FragCoord.xy)-.5)/200.,1.);
      #include <colorspace_fragment>
      }`,
  }));
}

function hills(z, height, color, seed) {
  const pts = [new THREE.Vector2(-900, -40)], f = x => Math.sin(x * 0.011 + seed) * 0.5 + Math.sin(x * 0.027 + seed * 2.3) * 0.28 + Math.sin(x * 0.071 + seed * 5) * 0.1;
  for (let x = -900; x <= 900; x += 9) pts.push(new THREE.Vector2(x, height * (0.62 + 0.5 * f(x)) - 12));
  pts.push(new THREE.Vector2(900, -40));
  const m = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(pts)), new THREE.MeshBasicMaterial({ color, fog: false }));
  m.position.z = z;
  return m;
}

const box = (w, h, d, x, y, z, m) => { const q = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); q.position.set(x, y, z); return q; };
function pipe(points, r, m) {
  const c = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)), false, "catmullrom", 0.12);
  return new THREE.Mesh(new THREE.TubeGeometry(c, 90, r, 14), m);
}
function tank(x, z, r, h, m, band) {
  const g = new THREE.Group(), body = new THREE.Mesh(new THREE.CapsuleGeometry(r, h, 12, 40), m);
  body.position.y = h / 2 + r + 1.5;
  g.add(body);
  for (const y of [0.25, 0.75]) { const t = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.015, r * 1.015, 0.7, 40), band); t.position.y = 1.5 + r + h * y; g.add(t); }
  for (let k = 0; k < 4; k++) { const a = Math.PI / 4 + k * Math.PI / 2; g.add(box(0.7, 7, 0.7, r * 0.8 * Math.cos(a), 3.5, r * 0.8 * Math.sin(a), band)); }
  g.position.set(x, -11, z);
  return g;
}

export class Site {
  constructor(canvas) {
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(28, 1, 0.1, 2000);
    this.rig = new THREE.Group();
    this.scene.add(this.rig);
    this.outdoor = new THREE.Group();
    this.scene.add(this.outdoor, this.lights());
    this.reflections();
    this.build();
    this.plume = this.makePlume();
    this.leak = this.makeLeak();
    this.level = 0;
  }

  lights() {
    const g = new THREE.Group();
    this.fill = new THREE.HemisphereLight(0xc6efe2, 0x123638, 0.7);
    g.add(this.fill);
    const key = new THREE.DirectionalLight(0xffe9d0, 1.9), rim = new THREE.DirectionalLight(0x9fe8e0, 2.2);
    key.position.set(-6, 9, 10);
    rim.position.set(5, 4, -9);
    this.fire = new THREE.PointLight(0xffa45c, 0, 0, 1.6);
    this.fire.position.set(5, 0.4, 1.4);
    g.add(key, rim, this.fire);
    return g;
  }

  // What the bare metal reflects: a gradient sky, a dark ground and two long bright strips
  reflections() {
    const s = new THREE.Scene(), dome = sky(), flat = (w, h, x, y, z, c, k) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); return m; };
    dome.scale.setScalar(0.05);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(40, 32), new THREE.MeshBasicMaterial({ color: 0x123c3e }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -4;
    s.add(dome, ground, flat(26, 3, -4, 11, 8, 0xfff1de, 5), flat(20, 2.2, 6, 5, -12, 0xc9fff4, 4), flat(4, 12, -16, 2, 2, 0xffe2c4, 2.4));
    const p = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = p.fromScene(s, 0.03).texture;
    this.scene.environmentIntensity = 0.8;
    p.dispose();
  }

  build() {
    const o = this.outdoor, steel = std(0x3b5a5c, 0.5, 0.5), dark = std(0x17393c, 0.4, 0.6), frost = std(0xb9d3d0, 0.05, 0.75), mint = std(0x6fa596, 0.2, 0.5), oxide = std(0xb4583a, 0.15, 0.6);
    this.scene.fog = new THREE.Fog(0x2f7371, 60, 480);
    this.dome = sky();
    o.add(this.dome, hills(-560, 92, 0x4f9a90, 1.3), hills(-430, 60, 0x256467, 4.1), hills(-330, 36, 0x0e3f44, 2.2));
    // concrete pad with joints
    const c = document.createElement("canvas"), x = c.getContext("2d");
    c.width = c.height = 512;
    x.fillStyle = "#5c8580"; x.fillRect(0, 0, 512, 512);
    for (let k = 0; k < 5200; k++) { x.fillStyle = `rgba(${rnd() < 0.5 ? "20,60,62" : "190,225,212"},${0.05 * rnd()})`; const w = 1 + 9 * rnd(); x.fillRect(512 * rnd(), 512 * rnd(), w, w); }
    x.fillStyle = "#26484a"; x.fillRect(0, 0, 512, 4); x.fillRect(0, 0, 4, 512);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(60, 60); t.anisotropy = 8; t.colorSpace = THREE.SRGBColorSpace;
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(1500, 1500), new THREE.MeshStandardMaterial({ map: t, color: 0x5f7f7b, roughness: 0.9 }));
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = -11;
    o.add(pad);

    // bench and thrust frame; the engine pushes to the left against the plate
    const st = this.stand = new THREE.Group();
    st.add(box(11, 0.5, 4.4, -2.2, -2.1, 0, steel), box(11, 0.12, 4.7, -2.2, -1.8, 0, dark));
    for (const [px, pz] of [[-7, -1.7], [-7, 1.7], [2.6, -1.7], [2.6, 1.7]]) st.add(box(0.5, 8.8, 0.5, px, -6.6, pz, steel), box(1.4, 0.25, 1.4, px, -10.9, pz, dark));
    st.add(box(0.28, 0.28, 3.4, -7, -7, 0, dark), box(9.6, 0.28, 0.28, -2.2, -8.6, 1.7, dark), box(9.6, 0.28, 0.28, -2.2, -8.6, -1.7, dark));
    st.add(box(0.45, 3.9, 3.6, -4.9, -0.1, 0, steel));
    for (const z of [-1.5, 1.5]) { const b = box(0.35, 4.3, 0.35, -6.2, -0.2, z, steel); b.rotation.z = -0.72; st.add(b); }
    // four rods carry the thrust from the injector flange to the load cell
    const cell = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.5, 32), oxide);
    cell.rotation.z = Math.PI / 2;
    cell.position.set(-4.4, 0, 0);
    st.add(cell, box(0.22, 1.9, 1.9, -4.05, 0, 0, dark));
    for (const [y, z] of [[0.72, 0.72], [0.72, -0.72], [-0.72, 0.72], [-0.72, -0.72]]) { const r = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 2.5, 12), steel); r.rotation.z = Math.PI / 2; r.position.set(-2.85, y, z); st.add(r); }
    st.add(box(0.14, 1.75, 1.75, -1.62, 0, 0, dark));
    for (const [y, z] of [[0.4, 0.4], [0.4, -0.4], [-0.4, 0.4], [-0.4, -0.4]]) { const r = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.4, 12), steel); r.rotation.z = Math.PI / 2; r.position.set(-0.95, y, z); st.add(r); }
    // supply lines: oxygen is white with frost, ethanol is mint
    st.add(pipe([[-0.72, 0, 0], [-1.0, 0, 0], [-1.12, 0.05, -0.35], [-1.15, 0.3, -1.6], [-2, 0.5, -4], [-6, 0.2, -10], [-19, -6, -29]], 0.12, frost));
    st.add(pipe([[2.49, -0.74, -0.32], [2.49, -0.95, -0.42], [2.44, -1.15, -0.8], [2.2, -1.2, -2.2], [1.5, -2.5, -5], [2, -6, -14], [6, -8, -33]], 0.09, mint));
    o.add(st);
    o.add(tank(-23, -34, 5, 17, frost, dark), tank(6, -38, 4, 11, mint, dark));
    // blast wall and light masts
    o.add(box(30, 10, 1.6, 66, -6, -30, std(0x4d7a76, 0, 0.95)));
    this.lamps = [];
    for (const [px, pz, h] of [[-52, -58, 46], [44, -74, 52]]) {
      o.add(box(0.7, h, 0.7, px, h / 2 - 11, pz, dark), box(5, 2.2, 0.8, px, h - 10.5, pz, dark));
      for (const dx of [-1.5, 0, 1.5]) { const l = new THREE.Mesh(new THREE.CircleGeometry(0.62, 20), new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false })); l.position.set(px + dx, h - 10.5, pz + 0.45); o.add(l); }
    }
    // cold vapour falling off the oxygen line
    const v = document.createElement("canvas"), q = v.getContext("2d");
    v.width = v.height = 64;
    const gr = q.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, "rgba(255,255,255,.55)"); gr.addColorStop(1, "rgba(255,255,255,0)");
    q.fillStyle = gr; q.fillRect(0, 0, 64, 64);
    const puff = new THREE.CanvasTexture(v);
    this.puffs = Array.from({ length: 16 }, () => { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: puff, transparent: true, depthWrite: false, color: 0xdff5f0 })); s.userData.t = rnd(); s.userData.p = rnd(); o.add(s); return s; });
    this.puff = puff;
  }

  // Axisymmetric jet drawn on a strip that always faces the camera
  makePlume() {
    const len = 24, wide = 2.6, g = new THREE.PlaneGeometry(1, 2, 1, 1), re = 0.38;
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
      uniforms: { t: { value: 0 }, power: { value: 0 }, of: { value: 1.1 }, shock: { value: 0.93 }, from: { value: new THREE.Vector3(2.574, 0, 0) }, len: { value: len }, wide: { value: wide }, re: { value: re } },
      vertexShader: `uniform vec3 from;uniform float len,wide;varying vec2 q;
        void main(){float x=(position.x+.5)*len;vec3 p=from+vec3(x,0,0),s=normalize(cross(vec3(1,0,0),cameraPosition-p));q=vec2(x,position.y*wide);gl_Position=projectionMatrix*viewMatrix*vec4(p+s*q.y,1.);}`,
      fragmentShader: `uniform float t,power,of,shock,re,len;varying vec2 q;${NOISE}
        void main(){
          float x=q.x,r=abs(q.y),n=ns(vec2(x*2.2-t*26.,q.y*5.))*.6+ns(vec2(x*6.-t*48.,q.y*13.+7.))*.4;
          float ph=fract(x/shock),k=floor(x/shock),die=exp(-x/(shock*5.5));
          float wav=.5-.5*cos(6.2832*ph),R=re*(1.-.17*(1.-wav)*die)+.035*x*(.6+.8*n)*smoothstep(.5,6.,x);
          float core=smoothstep(R,R*.15,r)*die;
          // bright diamonds: gas reheated behind each shock
          float w=re*.6*pow(1.-ph,.8)*smoothstep(0.,.1,ph)+.02,d=exp(-pow(r/w,2.)*1.8)*step(1.,k+ph)*exp(-(k-1.)*.4)*smoothstep(0.,.07,ph)*exp(-ph*2.6);
          float sheath=exp(-pow((r-R*.92)/(.07+.045*x),2.))*(.35+.65*n)*exp(-x/9.)*smoothstep(0.,.5,x);
          float tail=exp(-pow(r/(R*1.05+.02*x),2.))*smoothstep(1.,6.,x)*exp(-x/8.5)*(.3+.9*n);
          float lean=smoothstep(.7,1.7,of);
          vec3 cool=mix(vec3(1.,.62,.3),vec3(.52,.6,1.),lean),hot=mix(vec3(1.,.82,.52),vec3(.86,.88,1.),lean);
          vec3 col=cool*core*.5+hot*d*1.7+vec3(1.,.47,.16)*(sheath*.75+tail*1.05)*mix(1.25,.55,lean);
          float edge=1.-smoothstep(len*.6,len,x);
          gl_FragColor=vec4(col*power*edge*(.93+.07*sin(t*90.)),1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const p = new THREE.Mesh(g, m);
    p.frustumCulled = false;
    p.renderOrder = 5;
    this.scene.add(p);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.puff, blending: THREE.AdditiveBlending, color: 0xff9a52, transparent: true, depthWrite: false, fog: false }));
    glow.position.set(4.6, 0, 0);
    glow.scale.set(11, 6, 1);
    glow.renderOrder = 4;
    this.scene.add(glow);
    this.glow = glow;
    // light inside the nozzle
    const mouth = new THREE.Mesh(new THREE.CircleGeometry(0.35, 40), new THREE.MeshBasicMaterial({ color: 0xffc98a, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    mouth.rotation.y = Math.PI / 2;
    mouth.position.x = 2.52;
    this.scene.add(mouth);
    this.mouth = mouth;
    return p;
  }

  // Flame through a hole in the wall
  makeLeak() {
    const g = new THREE.Group();
    for (let k = 0; k < 14; k++) { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.puff, blending: THREE.AdditiveBlending, color: 0xffb060, transparent: true, depthWrite: false, fog: false })); s.userData.t = k / 14; g.add(s); }
    g.visible = false;
    this.scene.add(g);
    // what is left afterwards: a dark hole with a glowing rim
    this.scar = new THREE.Group();
    this.rim = new THREE.MeshBasicMaterial({ color: 0xff7a35 });
    this.scar.add(new THREE.Mesh(new THREE.CircleGeometry(0.17, 24), this.rim), new THREE.Mesh(new THREE.CircleGeometry(0.125, 24), new THREE.MeshBasicMaterial({ color: 0x0a0504 })));
    this.scar.children[0].scale.set(1.25, 0.9, 1);
    this.scar.children[1].position.z = 0.012;
    this.scar.rotation.x = -Math.PI / 4;
    this.scar.visible = false;
    this.scene.add(this.scar);
    return g;
  }

  // engine: 0 off, 1 design pressure. of: mixture ratio, only for the colour of the flame
  burn(level, of = 1.1) { this.level = level; this.of = of; }

  move(dt, now, outside) {
    const p = this.level, u = this.plume.material.uniforms, on = p > 0.02 && outside;
    this.plume.visible = this.glow.visible = this.mouth.visible = on;
    u.t.value = now; u.power.value = 0.58 * Math.min(p, 1.05) ** 0.7; u.of.value = this.of ?? 1.1; u.shock.value = 0.93 * Math.sqrt(Math.max(p, 0.1));
    const f = 0.92 + 0.08 * Math.sin(now * 47) * Math.sin(now * 31);
    this.fire.intensity = on ? 30 * Math.min(p, 1.1) * f : 0;
    this.glow.material.opacity = 0.28 * Math.min(p, 1) * f;
    this.mouth.material.opacity = 0.7 * Math.min(p, 1);
    for (const s of this.puffs) {
      const k = s.userData.t = (s.userData.t + dt * 0.16) % 1, q = s.userData.p;
      s.position.set(-1.1 - 2.6 * q - 0.6 * k, 0.3 * q - 1.8 * k, -0.5 - 6 * q + 0.8 * k);
      s.scale.setScalar(0.35 + 1.6 * k);
      s.material.opacity = 0.28 * Math.sin(Math.PI * k);
    }
    if (this.leak.visible) for (const s of this.leak.children) {
      const k = s.userData.t = (s.userData.t + dt * 2.6) % 1;
      s.position.set(0.5 * k, 0.1 + 1.7 * k, 0.9 * k);
      s.scale.setScalar(0.25 + 0.9 * k);
      s.material.opacity = (1 - k) * Math.min(p * 2, 1);
    }
  }

  // x and outer radius of a burn-through in metres, or null for a whole wall
  setHole(x, r) {
    this.scar.visible = x !== null;
    this.leak.visible = x !== null && this.level > 0;
    if (x === null) return;
    const h = r * S * Math.SQRT1_2 + 0.02;
    this.leak.position.set(x * S, h, h);
    this.scar.position.set(x * S, h, h);
    this.rim.color.setHex(0xff7a35).multiplyScalar(0.25 + 1.6 * Math.min(this.level, 1));
  }

  resize(W, H) {
    this.W = W; this.H = H;
    this.renderer.setSize(W, H, false);
    this.camera.aspect = W / H;
    this.camera.updateProjectionMatrix();
  }

  // view: target, dist, az, el; free: the part of the window [left, top, right, bottom] in px that is not covered
  look(v, free) {
    const c = this.camera, ce = Math.cos(v.el), { W, H } = this, w = free[2] - free[0], h = free[3] - free[1];
    // dist is meant for a 1.6:1 area; a narrower one steps back so that the same width stays in view
    const need = Math.max((v.wide ?? 1.6) * h / w, 1) * H / h, d = v.dist * need;
    c.position.set(v.target[0] + d * Math.sin(v.az) * ce, v.target[1] + d * Math.sin(v.el), v.target[2] + d * Math.cos(v.az) * ce);
    if (this.outdoor.visible) c.position.y = Math.max(c.position.y, -10);
    c.lookAt(...v.target);
    c.setViewOffset(W, H, W / 2 - (free[0] + free[2]) / 2, H / 2 - (free[1] + free[3]) / 2, W, H);
    c.updateMatrixWorld();
  }
}

// Metal look for the outdoor scenes; plain and matt in the Inspect views, where colour carries data
export function finish(metal) {
  for (const [k, metalness, roughness, color] of [["copper", 1, 0.34, 0xe08a5e], ["copperCut", 0.75, 0.5, 0xc9663d], ["steel", 0.95, 0.36, 0xb9c4c4], ["steelCut", 0.6, 0.5, 0x7f9193]]) {
    const m = M[k];
    m.userData.plain ??= [m.metalness, m.roughness, m.color.getHex()];
    const p = metal ? [metalness, roughness, color] : m.userData.plain;
    m.metalness = p[0]; m.roughness = p[1]; m.color.setHex(p[2]);
  }
}
