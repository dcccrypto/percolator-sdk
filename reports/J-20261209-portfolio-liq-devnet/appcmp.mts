// Compare the app's displayed price (percolator-launch feat/v22-app 6a077c4a app/lib/liquidation-risk.ts:39
// computeEngineLiqPrice, inlined verbatim below) with the SDK computePortfolioLiqPrice on the same devnet inputs.
// App inputs: entry = mark (settled pnl moved into capital), capital + pnl, effective size, mm bps. Single-asset books only.
import { readFileSync, writeFileSync } from "node:fs";
const BPS = 10_000n, E6 = 1_000_000n;
const abs = (x: bigint) => (x < 0n ? -x : x);
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
function computeEngineLiqPrice(entryPriceE6: bigint, capital: bigint, positionSize: bigint, maintenanceMarginBps: bigint): bigint {
  if (positionSize === 0n || entryPriceE6 <= 0n) return 0n;
  const mm = maintenanceMarginBps < 0n ? 0n : maintenanceMarginBps;
  const absQ = abs(positionSize);
  if (positionSize > 0n) {
    const mmL = mm >= BPS ? BPS - 1n : mm;
    const numerator = entryPriceE6 * absQ - capital * E6;
    if (numerator <= 0n) return 0n;
    return ceilDiv(numerator * BPS, absQ * (BPS - mmL));
  }
  const numerator = entryPriceE6 * absQ + capital * E6;
  return (numerator * BPS) / (absQ * (BPS + mm));
}
const out: any[] = [];
let worst = { bps: 0, addr: "" };
for (const tag of ["nolag", "lag"]) {
  const rows = JSON.parse(readFileSync(`out/rows-${tag}.json`, "utf8"));
  const single = rows.filter((r: any) => r.input && r.input.legs.length === 1);
  let same = 0, diff = 0, w = { bps: 0, addr: "", app: "", sdk: "" };
  for (const r of single) {
    const l = r.input.legs[0];
    const q = BigInt(l.positionSize), m = BigInt(l.markPrice);
    const cap = BigInt(r.input.capital) + BigInt(r.input.pendingKf) - abs(BigInt(r.input.feeCredits));
    const app = computeEngineLiqPrice(m, cap, q, BigInt(r.input.maintenanceMarginBps));
    // The app's side: long -> down-crossing, short -> up-crossing.
    const sdk = q > 0n ? BigInt(r.result.liqPriceDown) : BigInt(r.result.liqPriceUp);
    const sdkShown = BigInt(r.result.liqPrice);
    const ref = app > 0n ? app : sdk;
    const bps = ref === 0n ? 0 : Number((abs(app - sdk) * 100_000_000n) / ref) / 10000;
    if (app === sdk) same++; else diff++;
    if (bps > w.bps) w = { bps, addr: r.addr, app: String(app), sdk: String(sdk) };
    out.push({ tag, addr: r.addr, q: String(q), mark: String(m), app: String(app), sdkSameSide: String(sdk), sdkShown: String(sdkShown), bps });
  }
  console.log(tag, "single-asset", single.length, "app==sdk(same side)", same, "differ", diff, "worst", w.bps, "bps", w.addr.slice(0, 4) + "…" + w.addr.slice(-4), "app", w.app, "sdk", w.sdk);
  const shownDiffers = out.filter((o) => o.tag === tag && o.sdkShown !== o.sdkSameSide).length;
  console.log(tag, "sdk liqPrice (shown) on the other side than the app's:", shownDiffers);
}
writeFileSync("out/appcmp.json", JSON.stringify(out, null, 1));
const sorted = out.filter((o) => o.tag === "nolag").sort((a, b) => b.bps - a.bps).slice(0, 5);
for (const o of sorted) console.log(o.addr.slice(0, 4) + "…" + o.addr.slice(-4), "q", o.q, "mark", o.mark, "app", o.app, "sdk", o.sdkSameSide, "bps", o.bps);
