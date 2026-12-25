// Engine noise made from filtered random numbers. Starts only after a tap on the sound button.
let ctx, out, low, high;
export function toggle() {
  if (!ctx) {
    ctx = new AudioContext();
    const n = ctx.sampleRate * 3, buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
    for (let k = 0, b = 0; k < n; k++) { const w = Math.random() * 2 - 1; b = (b + 0.03 * w) / 1.03; d[k] = 2.6 * b + 0.12 * w; }
    const src = new AudioBufferSourceNode(ctx, { buffer: buf, loop: true });
    low = new BiquadFilterNode(ctx, { type: "lowpass", frequency: 300 });
    high = new BiquadFilterNode(ctx, { type: "highshelf", frequency: 1800, gain: 6 });
    out = new GainNode(ctx, { gain: 0 });
    src.connect(low).connect(high).connect(out).connect(ctx.destination);
    src.start();
    return true;
  }
  ctx.state === "running" ? ctx.suspend() : ctx.resume();
  return ctx.state !== "running";
}
// level 0..1.4, the chamber pressure against its design value
export function roar(level) {
  if (!ctx) return;
  out.gain.setTargetAtTime(Math.min(level, 1.4) * 0.32, ctx.currentTime, 0.08);
  low.frequency.setTargetAtTime(200 + 1500 * level, ctx.currentTime, 0.12);
}
