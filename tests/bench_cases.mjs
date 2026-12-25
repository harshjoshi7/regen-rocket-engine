// Solves the cases given as JSON on the command line with web/js/bench.js; used by test_bench.py
import { readFileSync } from "node:fs";
const web = new URL("../web/", import.meta.url), read = f => JSON.parse(readFileSync(new URL(f, web)));
const { Bench } = await import(new URL("js/bench.js", web));
const bench = new Bench(read("data/engine.json"), read("data/bench.json"));
const out = JSON.parse(process.argv[2]).map(({ fuel, lox, film, n, height, width, wall, blocked, scale }) => {
  const s = bench.solve(fuel, lox, { film, n, height, width, wall }, { blocked, scale });
  return { pc: s.pc, thrust: s.thrust, isp: s.isp, min: s.min, hot: s.hot, Tb: s.Tb?.[0], dp: s.dp, Q: s.Q, L: s.film?.L ?? 0 };
});
console.log(JSON.stringify(out));
