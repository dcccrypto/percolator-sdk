// Build scratch-dexo/pools.json from the two keeper registry files (feat/v22-keeper-growth d44263a).
import fs from "node:fs";
const walk = (o, acc) => {
  if (Array.isArray(o)) o.forEach((x) => walk(x, acc));
  else if (o && typeof o === "object") { if (o.dexType) acc.push(o); else Object.values(o).forEach((x) => walk(x, acc)); }
  return acc;
};
const rows = [];
const M = {
  "SOL/USDC": "So11111111111111111111111111111111111111112",
  LINK: "LinkhB3afbBKb2EQQu7s7umdZceV3wcvAUJhQAfQ23L",
  cbBTC: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
};
const seen = new Set();
for (const e of walk(JSON.parse(fs.readFileSync(process.argv[3])), [])) {
  if (e.dexType === "meteora-dlmm" && !seen.has(e.poolAddress)) {
    seen.add(e.poolAddress);
    rows.push({ symbol: e.symbol, poolAddress: e.poolAddress, mint: M[e.symbol], src: "v22-multiasset" });
  }
}
for (const e of walk(JSON.parse(fs.readFileSync(process.argv[2])), [])) {
  if (e.dexType === "meteora-dlmm") {
    rows.push({ symbol: e.symbol, poolAddress: e.poolAddress, marketAddress: e.marketAddress, mint: e.mainnetCa, src: "relaunch.seed" });
  }
}
fs.writeFileSync(process.argv[4], JSON.stringify(rows, null, 1));
console.log(rows.length);
