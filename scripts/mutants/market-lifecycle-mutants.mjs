#!/usr/bin/env node
// Scratch mutation run for src/solana/market-lifecycle.ts (report job J-20261211-SDK-REPORT-MARKETLIFECYCLEMUTANTS).
// Applies one mutant at a time, runs every test that imports the module, restores the file after each mutant.
// Usage (repo root): node scripts/mutants/market-lifecycle-mutants.mjs [outDir] [id,id,...]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { spawnSync, execFileSync } from "node:child_process";

const SRC = "src/solana/market-lifecycle.ts";
const OUT = process.argv[2] ?? "/tmp/mlm";
const ONLY = process.argv[3] ? new Set(process.argv[3].split(",")) : null;
// Importers: `git grep -l` on the module name and its exports, under test/.
// MLM_TESTS="a.test.ts b.test.ts" overrides (used to prove the killing assertions for survivors).
const TESTS = process.env.MLM_TESTS ? process.env.MLM_TESTS.split(" ") : execFileSync("git", ["grep", "-lE",
  "market-lifecycle|buildRebalanceReduceIx|planReduceOnlyExit|planCloseSlabAttempt|planPayeeGraceCloseSequenceV22|isClosedMarketTombstone|ACCOUNTS_REBALANCE_REDUCE|V17_KIND_CLOSED_MARKET",
  "--", "test"], { encoding: "utf8" }).trim().split("\n").filter((f) => f.endsWith(".test.ts")).sort();

const M = [
  // --- tag 44 RebalanceReduce accounts / data ---
  ["RR-swap-market-portfolio", "swap market/portfolio metas",
    "{ owner: a.owner, market: a.market, portfolio: a.portfolio }", "{ owner: a.owner, market: a.portfolio, portfolio: a.market }"],
  ["RR-owner-writable", "owner writable true",
    `{ name: "owner", signer: true, writable: false }`, `{ name: "owner", signer: true, writable: true }`],
  ["RR-owner-not-signer", "owner signer false",
    `{ name: "owner", signer: true, writable: false }`, `{ name: "owner", signer: false, writable: false }`],
  ["RR-market-readonly", "market writable false",
    `{ name: "market", signer: false, writable: true }`, `{ name: "market", signer: false, writable: false }`],
  ["RR-portfolio-readonly", "portfolio writable false",
    `{ name: "portfolio", signer: false, writable: true }`, `{ name: "portfolio", signer: false, writable: false }`],
  ["RR-reduceQ-zero-ok", "reduceQ guard <= → <",
    "if (a.reduceQ <= 0n) throw", "if (a.reduceQ < 0n) throw"],
  ["RR-swap-id-epoch", "swap portfolioId/positionEpoch in data",
    "encodeRebalanceReduce({ portfolioId: a.portfolioId, positionEpoch: a.positionEpoch,", "encodeRebalanceReduce({ portfolioId: a.positionEpoch, positionEpoch: a.portfolioId,"],
  // --- planReduceOnlyExit ---
  ["PRE-ignore-active", "leg filter drops l.active",
    "(l) => l.active && l.assetIndex === assetIndex", "(l) => l.assetIndex === assetIndex"],
  ["PRE-ignore-asset", "leg filter drops assetIndex match",
    "l.active && l.assetIndex === assetIndex && l.basisPosQ", "l.active && l.basisPosQ"],
  ["PRE-no-abs", "reduceQ = signed basisPosQ",
    "const reduceQ = leg.basisPosQ < 0n ? -leg.basisPosQ : leg.basisPosQ;", "const reduceQ = leg.basisPosQ;"],
  ["PRE-side-flip", "side long/short flipped",
    `side: leg.basisPosQ > 0n ? "long" : "short"`, `side: leg.basisPosQ > 0n ? "short" : "long"`],
  ["PRE-epoch-from-id", "positionEpoch read from portfolioId",
    "positionEpoch: p.matcherPositionEpoch, assetIndex, reduceQ", "positionEpoch: p.portfolioId, assetIndex, reduceQ"],
  // --- closed-market tombstone ---
  ["TS-kind-8-to-7", "V17_KIND_CLOSED_MARKET 8 → 7",
    "export const V17_KIND_CLOSED_MARKET = 8;", "export const V17_KIND_CLOSED_MARKET = 7;"],
  ["TS-no-length", "length check removed",
    "return data.length === V17_HEADER_LEN && data[V17_KIND_OFF]", "return data[V17_KIND_OFF]"],
  ["TS-no-kind", "kind check removed",
    "data.length === V17_HEADER_LEN && data[V17_KIND_OFF] === V17_KIND_CLOSED_MARKET;", "data.length === V17_HEADER_LEN;"],
  ["TS-and-to-or", "&& → ||",
    "data.length === V17_HEADER_LEN && data[V17_KIND_OFF]", "data.length === V17_HEADER_LEN || data[V17_KIND_OFF]"],
  ["TS-null-false", "null data → false",
    "if (data === null) return true;", "if (data === null) return false;"],
  ["TS-length-ge", "length === → >=",
    "data.length === V17_HEADER_LEN &&", "data.length >= V17_HEADER_LEN &&"],
  // --- planCloseSlabAttempt guards ---
  ["CS-no-lpvault-throw", "hasLpVault throw removed",
    "if (a.hasLpVault) {", "if (false) {"],
  ["CS-no-tokenprog-check", "assertClassicTokenProgram skipped",
    "    assertClassicTokenProgram(tokenProgram);\n", "\n"],
  ["CS-no-neg-backing-throw", "negative feeBackingAtoms allowed",
    "a.feeBackingAtoms !== undefined && a.feeBackingAtoms < 0n", "false"],
  // --- protocol leg (tag 84) ---
  ["PF-owed-ge-zero", "protocol leg planned at owed 0",
    "a.protocolFee && a.protocolFee.owed > 0n && backing !== 0n", "a.protocolFee && a.protocolFee.owed >= 0n && backing !== 0n"],
  ["PF-ignore-zero-backing", "protocol leg planned at backing 0",
    "a.protocolFee && a.protocolFee.owed > 0n && backing !== 0n", "a.protocolFee && a.protocolFee.owed > 0n"],
  ["PF-no-backing-spend", "tag 84 does not spend backing",
    "    if (backing !== undefined) backing -= a.protocolFee.owed < backing ? a.protocolFee.owed : backing;\n", "\n"],
  ["PF-amount-owed", "tag 84 amount owed instead of 0 (all)",
    "encodeWithdrawProtocolFee({ amount: 0n,", "encodeWithdrawProtocolFee({ amount: a.protocolFee.owed,"],
  ["PF-swap-dest-vault", "tag 84 swap destToken/vaultToken",
    "market: a.market, destToken: a.protocolFee.destToken,\n        vaultToken: a.vaultToken,", "market: a.market, destToken: a.vaultToken,\n        vaultToken: a.protocolFee.destToken,"],
  // --- insurance leg (tag 41) ---
  ["IN-amount-ge-zero", "tag 41 planned at amount 0",
    "a.insuranceRecredit && a.insuranceRecredit.amount > 0n", "a.insuranceRecredit && a.insuranceRecredit.amount >= 0n"],
  ["IN-ledger-readonly", "insurance ledger writable false",
    "pubkey: a.insuranceRecredit.ledger, isSigner: false, isWritable: true", "pubkey: a.insuranceRecredit.ledger, isSigner: false, isWritable: false"],
  ["IN-drop-ledger", "insurance ledger meta dropped",
    "    if (a.insuranceRecredit.ledger) keys.push", "    if (false) keys.push"],
  ["IN-swap-dest-vault", "tag 41 swap destToken/vaultToken",
    "market: a.market, destToken: a.insuranceRecredit.destToken,\n      vaultToken: a.vaultToken,", "market: a.market, destToken: a.vaultToken,\n      vaultToken: a.insuranceRecredit.destToken,"],
  // --- creator-fee legs ---
  ["CF-drop-leg", "creator-fee claim ixs not pushed",
    "    ixs.push(...buildClaimCreatorFeeToPayeeIxsV22({", "    void (buildClaimCreatorFeeToPayeeIxsV22({"],
  ["CF-no-grace-skip", "payeeGraceOver skip removed",
    "    if (a.payeeGraceOver) continue;\n", "\n"],
  ["CF-plan-refused", "Refused route not skipped",
    `if (leg.owed <= 0n || leg.route === "Refused") continue;`, `if (leg.owed <= 0n) continue;`],
  ["CF-owed-zero-planned", "owed 0 leg not skipped",
    `if (leg.owed <= 0n || leg.route === "Refused") continue;`, `if (leg.route === "Refused") continue;`],
  ["CF-zero-backing-claims", "payee claim at backing 0",
    "    if (backing === 0n) continue;\n", "\n"],
  ["CF-no-admin-throw", "AdminSigned throw removed",
    "  if (adminOwed && backing !== 0n) {", "  if (false) {"],
  ["CF-admin-throw-at-zero", "AdminSigned throws even at backing 0",
    "  if (adminOwed && backing !== 0n) {", "  if (adminOwed) {"],
  ["CF-no-cap", "backing cap on payee amount removed",
    "      amount = leg.owed < backing ? leg.owed : backing;\n      backing -= amount;", "      backing -= leg.owed < backing ? leg.owed : backing;"],
  ["CF-no-range-check", "claim amount range check removed",
    "if (amount <= 0n || amount > leg.owed) {", "if (false) {"],
  ["CF-no-payee-check", "missing payee/vaultMint not thrown",
    "if (!leg.payee || !leg.vaultMint) {", "if (false) {"],
  ["CF-caller-market", "claim caller = market",
    "caller: a.closer, assetIndex: leg.assetIndex", "caller: a.market, assetIndex: leg.assetIndex"],
  // --- CloseSlab (tag 13) metas ---
  ["CL-swap-vault-destAta", "CloseSlab swap vault/destAta",
    "vault: a.vaultToken, vaultAuthority, destAta: a.closerDestToken", "vault: a.closerDestToken, vaultAuthority, destAta: a.vaultToken"],
  ["CL-swap-dest-slab", "CloseSlab swap dest/slab",
    "dest: a.closer, slab: a.market,", "dest: a.market, slab: a.closer,"],
  ["CL-secondary-readonly", "secondary vault writable false",
    "{ pubkey: a.secondaryCollateral.vault, isSigner: false, isWritable: true }", "{ pubkey: a.secondaryCollateral.vault, isSigner: false, isWritable: false }"],
  ["CL-secondary-swap", "secondary vault/destAta swapped",
    "{ pubkey: a.secondaryCollateral.vault, isSigner: false, isWritable: true },\n      { pubkey: a.secondaryCollateral.destAta,", "{ pubkey: a.secondaryCollateral.destAta, isSigner: false, isWritable: true },\n      { pubkey: a.secondaryCollateral.vault,"],
  ["CL-residue-readonly", "residueMint writable false",
    "closeKeys.push({ pubkey: a.residueMint, isSigner: false, isWritable: true })", "closeKeys.push({ pubkey: a.residueMint, isSigner: false, isWritable: false })"],
  ["CL-escheat-no-require", "escheat-without-mint throw removed",
    "if (a.residueEscheatDest && !a.residueMint) {", "if (false) {"],
  ["CL-escheat-readonly", "escheat dest writable false",
    "closeKeys.push({ pubkey: a.residueEscheatDest, isSigner: false, isWritable: true })", "closeKeys.push({ pubkey: a.residueEscheatDest, isSigner: false, isWritable: false })"],
  ["AUX-skip", "aux tail not appended (skip aux close)",
    "  for (const x of a.auxAccounts ?? []) {", "  for (const x of [] as (AccountMeta | PublicKey)[]) {"],
  ["AUX-readonly", "aux metas writable false",
    "x instanceof PublicKey ? x : x.pubkey, isSigner: false, isWritable: true", "x instanceof PublicKey ? x : x.pubkey, isSigner: false, isWritable: false"],
  ["AUX-keep-meta-flags", "aux AccountMeta passed through (flags kept)",
    "closeKeys.push({ pubkey: x instanceof PublicKey ? x : x.pubkey, isSigner: false, isWritable: true });", "closeKeys.push(x instanceof PublicKey ? { pubkey: x, isSigner: false, isWritable: true } : x);"],
  ["AUX-before-residue", "aux tail placed before residue accounts",
    "  if (a.residueMint) closeKeys.push(", "  for (const x of a.auxAccounts ?? []) closeKeys.push({ pubkey: x instanceof PublicKey ? x : x.pubkey, isSigner: false, isWritable: true });\n  if (a.auxAccounts) a = { ...a, auxAccounts: [] };\n  if (a.residueMint) closeKeys.push("],
  ["CL-epoch-plus1", "CloseSlab epoch + 1",
    "encodeCloseSlab(a.closeAuthorityEpoch)", "encodeCloseSlab(a.closeAuthorityEpoch + 1n)"],
  // --- planPayeeGraceCloseSequenceV22 ---
  ["GS-reorder-halves", "return [tx2, tx1]",
    "  return [tx1, tx2];", "  return [tx2, tx1];"],
  ["GS-no-protocolFee-throw", "missing protocolFee not thrown",
    "  if (!a.protocolFee) {\n    throw new Error(\"planPayeeGraceCloseSequenceV22: after", "  if (!a.protocolFee && false) {\n    throw new Error(\"planPayeeGraceCloseSequenceV22: after"],
  ["GS-no-rebook-throw", "zero rebooked not thrown",
    "  if (rebooked === 0n) {", "  if (false) {"],
  ["GS-rebook-all-routes", "rebooked sums every route",
    `(a.creatorFees ?? []).filter((l) => l.route === "Payee").reduce`, `(a.creatorFees ?? []).reduce`],
  ["GS-tx1-grace-false", "tx1 payeeGraceOver not forced",
    "  const tx1 = planCloseSlabAttempt({ ...a, payeeGraceOver: true });", "  const tx1 = planCloseSlabAttempt({ ...a });"],
  ["GS-tx2-keeps-creator", "tx2 keeps creatorFees",
    "    creatorFees: [],\n", "\n"],
  ["GS-tx2-keeps-insurance", "tx2 keeps insuranceRecredit",
    "    insuranceRecredit: undefined,\n", "\n"],
  ["GS-tx2-owed-original", "tx2 protocol owed = original owed",
    "protocolFee: { ...a.protocolFee, owed: rebooked },", "protocolFee: { ...a.protocolFee },"],
  ["GS-backing2-unspent", "tx2 backing not reduced by tx1 tag 84",
    "    feeBackingAtoms: backing2,\n", "\n"],
];

mkdirSync(OUT, { recursive: true });
const orig = readFileSync(SRC, "utf8");
const restore = () => writeFileSync(SRC, orig);
process.on("SIGINT", () => { restore(); process.exit(130); });
process.on("SIGTERM", () => { restore(); process.exit(143); });

const results = [];
console.log(`tests (${TESTS.length}): ${TESTS.join(" ")}`);
for (const [id, desc, find, repl] of M) {
  if (ONLY && !ONLY.has(id)) continue;
  const n = orig.split(find).length - 1;
  if (n !== 1) { console.log(`${id}: pattern matched ${n}x — SKIPPED`); results.push({ id, desc, status: `bad-pattern(${n})` }); continue; }
  const json = `${OUT}/${id}.json`;
  try {
    writeFileSync(SRC, orig.replace(find, repl));
    const t0 = Date.now();
    const r = spawnSync("npx", ["vitest", "run", "--maxWorkers=4", "--reporter=json", `--outputFile=${json}`, ...TESTS], { encoding: "utf8" });
    const secs = Math.round((Date.now() - t0) / 1000);
    let failed = [], numFailed = 0, numTotal = 0, fileErrors = [];
    if (existsSync(json)) {
      const j = JSON.parse(readFileSync(json, "utf8"));
      numFailed = j.numFailedTests; numTotal = j.numTotalTests;
      for (const f of j.testResults) {
        if (f.status === "failed" && f.assertionResults.every((a) => a.status !== "failed")) fileErrors.push(`${f.name.replace(/.*\/test\//, "test/")}: ${(f.message || "").split("\n")[0].slice(0, 200)}`);
        for (const a of f.assertionResults) if (a.status === "failed") {
          failed.push({ file: f.name.replace(/.*\/test\//, "test/"), test: a.fullName, msg: (a.failureMessages?.[0] ?? "").split("\n")[0].slice(0, 240) });
        }
      }
    }
    const status = failed.length || fileErrors.length || r.status !== 0 ? "KILLED" : "SURVIVED";
    results.push({ id, desc, status, secs, numFailed, numTotal, exit: r.status, failed, fileErrors });
    console.log(`${id}: ${status} (${numFailed}/${numTotal} failed, exit ${r.status}, ${secs}s)${failed[0] ? " — " + failed[0].file + " › " + failed[0].test : ""}`);
  } finally {
    restore();
  }
  writeFileSync(`${OUT}/results.json`, JSON.stringify({ tests: TESTS, results }, null, 2));
}
restore();
const k = results.filter((r) => r.status === "KILLED").length, s = results.filter((r) => r.status === "SURVIVED");
console.log(`\nKILLED ${k} / SURVIVED ${s.length} / total ${results.length}`);
for (const r of s) console.log(`  SURVIVED ${r.id}: ${r.desc}`);
