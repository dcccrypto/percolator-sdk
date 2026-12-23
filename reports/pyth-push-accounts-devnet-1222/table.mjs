// Build the markdown table from samples/sample-*.json. Usage: node table.mjs <dir>
import { readFileSync, readdirSync } from "node:fs";
const dir = process.argv[2] ?? ".";
const files = readdirSync(`${dir}/samples`).filter((f) => /^sample-\d+\.json$/.test(f)).sort((a, b) => parseInt(a.slice(7)) - parseInt(b.slice(7)));
const S = files.map((f) => JSON.parse(readFileSync(`${dir}/samples/${f}`, "utf8")));
const short = (k) => `${k.slice(0, 8)}…`;
const out = [];
out.push(`Samples: ${S.map((s) => `#${s.sample} ${s.wallIso.slice(11, 19)}Z slot ${s.slot}`).join(", ")}`);
out.push("");
out.push("| symbol | id src | feed id | SDK derivePythPriceUpdateAccount | exists | push-oracle PDA (pythWSns…) | exists / owner | feed id match | age s at samples 1..N | updated? | price | expo | conf bps | decode (parsePythPriceUpdateV2, no age/conf filter) |");
out.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
const n = S[0].rows.length;
for (let i = 0; i < n; i++) {
  const r0 = S[0].rows[i];
  const per = S.map((s) => s.rows[i]);
  const sd = per.map((r) => r.sdkDerived.exists);
  const pp = per.map((r) => r.pushPdaRead);
  const last = pp[pp.length - 1];
  const ages = pp.map((p) => (p.exists ? p.age : "—")).join(" / ");
  const pts = new Set(pp.filter((p) => p.exists).map((p) => p.publishTime));
  const upd = !last.exists ? "—" : pts.size > 1 ? `yes (${pts.size} distinct)` : "NO";
  out.push(`| ${r0.symbol} | ${r0.which} | \`${r0.feedId.slice(0, 8)}…${r0.feedId.slice(-6)}\` | \`${short(r0.acct)}\` | ${sd.every(Boolean) ? "yes" : sd.some(Boolean) ? "some" : "**no**"} | \`${short(r0.pushPda)}\` | ${last.exists ? `yes / ${last.owner.slice(0, 6)}…` : "**no**"} | ${last.exists ? last.feedIdMatch : "—"} | ${ages} | ${upd} | ${last.exists ? last.priceFloat.toPrecision(6) : "—"} | ${last.exists ? last.expo : "—"} | ${last.exists ? last.confRatioBps : "—"} | ${last.exists ? last.decode.slice(0, 40) : "account missing"} |`);
}
out.push("");
out.push("SOL/USD spot-gate constant PYTH_SOL_USD_PUSH_FEED_V22 (v22-spot-gate.ts:32):");
for (const s of S) {
  const c = s.solConst;
  out.push(`- #${s.sample}: ${c.key} exists=${c.exists} owner=${c.owner} feedIdMatch=${c.feedIdMatch} age=${c.age}s (limit ${s.maxAge}s: ${c.age <= s.maxAge ? "within" : "OVER"}) price=${c.priceFloat} conf=${c.confRatioBps} bps`);
}
const solRow = S[0].rows.find((r) => r.symbol === "SOL" && r.which === "sdk");
out.push(`- SDK derivePythPriceUpdateAccount(SOL) = ${solRow.acct} -> ${solRow.acct === S[0].solConst.key ? "EQUAL" : "NOT EQUAL"} to constant; derivePythPushOraclePDA(SOL) = ${solRow.pushPda} -> ${solRow.pushPda === S[0].solConst.key ? "EQUAL" : "NOT EQUAL"}`);
console.log(out.join("\n"));
