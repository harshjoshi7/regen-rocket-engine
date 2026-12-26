// The test campaign and the limits of the stand. No drawing here, so that Node can check every test is winnable.
export const SAFE = 1.3, SUPPLY = 40;                      // burnout margin; highest ethanol supply pressure [bar]
export const AXES = { fuel: [0.4, 0.9], lox: [0.4, 1.2] }; // what the two valves can deliver [kg/s]

export const KNOBS = {
  film: { label: "Fuel sprayed on the wall", min: 0, max: 0.2, step: 0.01, show: v => `${Math.round(v * 100)}%` },
  n: { label: "Cooling channels", min: 48, max: 88, step: 2, show: v => `${v}` },
  width: { label: "Channel width at the throat", min: 0.7, max: 1.2, step: 0.05, show: v => `${v.toFixed(2)} mm` },
  height: { label: "Channel depth at the throat", min: 1.2, max: 3.6, step: 0.1, show: v => `${v.toFixed(1)} mm` },
};

// Room for the copper between two channels at the throat, and a depth from which powder can still be cleared
export function buildable(hw, rt) {
  const rib = 2 * Math.PI * (rt * 1e3 + hw.wall) / hw.n - hw.width;
  if (rib < 0.5) return `Only ${Math.max(rib, 0).toFixed(1)} mm of copper is left between the channels. Use fewer or narrower ones: this page asks for 0.5 mm.`;
  if (hw.height > 3 * hw.width + 1e-9) return "The channels are more than three times as deep as they are wide. Make them wider or shallower, or the metal powder may stay stuck inside after printing.";
  return "";
}

export const MISSIONS = [
  { id: "first", name: "First light", brief: "Bring the engine up to 2,000 N and keep it there.", thrust: [2000, Infinity], hold: 5, par: 12 },
  { id: "full", name: "Full thrust", brief: "Hold the design thrust of 2,447 N, within 4%. The oxygen flow creeps up as its pipe gets colder.", thrust: [2349, 2545], hold: 8, par: 16 },
  { id: "holes", name: "Blocked holes", brief: "Same thrust or more, but dirt will block most of the film holes during the burn. Watch the map and react.", thrust: [2349, Infinity], hold: 12, par: 20, block: [3.5, 0.7] },
  { id: "isp", name: "Go further", brief: "At least 2,447 N and a specific impulse of 215 seconds. The stock engine runs too hot for this, so change its cooling first.", thrust: [2447, Infinity], isp: 215, hold: 8, par: 16 },
  { id: "hot", name: "Hotter than planned", brief: "The last test measured 20% more heat than calculated. Reach 3,200 N anyway.", thrust: [3200, Infinity], hold: 8, par: 16, scale: 1.2 },
];

export const allowed = s => !s.outside && s.supply <= SUPPLY;
export const onTarget = (m, s) => s.thrust >= m.thrust[0] && s.thrust <= m.thrust[1] && (!m.isp || s.isp >= m.isp);
export const wins = (m, s) => allowed(s) && onTarget(m, s) && s.min >= SAFE;

// out of 100: the finish counts 60, speed 20, never going below the safe margin 20
export const score = (m, time, worst) => 60 + Math.round(20 * Math.min(Math.max((2 * m.par - time) / m.par, 0), 1)) + Math.round(20 * Math.min(Math.max((worst - 1) / (SAFE - 1), 0), 1));
