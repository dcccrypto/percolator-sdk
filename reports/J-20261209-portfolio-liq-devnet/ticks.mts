// Tick-by-tick look at the scan/SDK disagreements in rows-lag.json, plus which portfolios carry bandLiqPending.
import { readFileSync } from "node:fs";
const W = (process.env.SDK_DIR ?? "/Users/khubair/agent-work/wt/J-20261209-SDK-REPORT-PORTFOLIOLIQDEVNETCALLERS") + "/src";
const pl = await import(`${W}/math/portfolio-liq.ts`);
const big = (x: any) => (typeof x === "string" && /^-?\d+$/.test(x) ? BigInt(x) : x);
const revive = (o: any): any => (Array.isArray(o) ? o.map(revive) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, revive(v)])) : big(o));
const rows = JSON.parse(readFileSync("out/rows-lag.json", "utf8"));
for (const r of rows.filter((r: any) => r.input && !r.scanAgrees && r.result.liqPrice !== "0")) {
  const input = revive(r.input);
  const sdk = BigInt(r.result.liqPriceUp || r.result.liqPriceDown);
  const scan = BigInt(r.scanCrossings[r.scanCrossings.length - 1]);
  const lo = (scan < sdk ? scan : sdk) - 2n, hi = (scan < sdk ? sdk : scan) + 2n;
  let s = "";
  for (let p = lo; p <= hi; p++) { const h = pl.portfolioHealthAtPrice(input, p); s += `${p}:${h.liquidatable ? "L" : "s"}(${h.equity - h.maintenance}) `; }
  console.log(r.addr.slice(0, 4), "sdk", sdk, "scan", scan, "gapBps", Number(((sdk - scan) * 100_000_000n) / scan) / 10000, "\n ", s);
}
for (const tag of ["nolag", "lag"]) {
  const rr = JSON.parse(readFileSync(`out/rows-${tag}.json`, "utf8"));
  console.log(tag, "liquidatable at mark:", rr.filter((r: any) => r.healthAtMark?.liquidatable).map((r: any) => r.addr.slice(0, 4)).join(","));
}
