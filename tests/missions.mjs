// Which tests can be won with the stock engine, and which with other cooling. Prints JSON for test_bench.py
import { readFileSync } from "node:fs";
const web = new URL("../web/", import.meta.url), read = f => JSON.parse(readFileSync(new URL(f, web)));
const { Bench } = await import(new URL("js/bench.js", web)), { MISSIONS, buildable, wins } = await import(new URL("js/missions.js", web));
const bench = new Bench(read("data/engine.json"), read("data/bench.json")), S = bench.stock;
const others = [{ ...S, film: 0.18 }, { ...S, n: 84, width: 0.9 }, { ...S, film: 0.2, n: 84, width: 0.95, height: 2.8 }, { ...S, film: 0.16, n: 84, width: 0.95, height: 2.8 }].filter(h => !buildable(h, bench.b.rt));
const count = (m, hw) => {
  let n = 0;
  for (let f = 0.45; f <= 0.9; f += 0.05) for (let l = 0.45; l <= 1.2; l += 0.05)
    if (wins(m, bench.solve(f, l, hw, { blocked: m.block?.[1] ?? 0, scale: m.scale ?? 1 }))) n++;
  return n;
};
console.log(JSON.stringify(MISSIONS.map(m => ({ id: m.id, stock: count(m, S), others: others.map(h => count(m, h)) }))));
