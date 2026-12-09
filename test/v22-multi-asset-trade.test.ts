/**
 * Q-7 (2026-10-12): buildMultiAssetTradeIxsV22 / refineMultiAssetTradePlanV22 on real devnet state. Fixture
 * test/fixtures/v22-q7-devnet-2026-10-12.json: market 2xhsLP9N (5 assets), QA portfolio B1xCpgJ3 (3 legs), LP (3 legs),
 * the reference script's instructions for the same state, and the read-only simulation results (nothing sent).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { PublicKey, TransactionInstruction, TransactionMessage } from "@solana/web3.js";
import {
  buildMultiAssetTradeIxsV22, refineMultiAssetTradePlanV22, buildRefreshCrankIxV22, parseErrorFromLogs, getContextualErrorHint, PERCOLATOR_ERRORS,
  WRAPPER_PRE_CRANK_MIN_LEGS_V22, MULTI_ASSET_TRADE_COMPUTE_UNITS_V22, MULTI_ASSET_TRADE_MAX_EXTRA_CRANKS_V22, PROGRAM_IDS_DEVNET_V22,
} from "../src/index.js";
import { toEngineDisc20Portfolio } from "./helpers/portfolio-disc20.js";

interface Ser { programId: string; keys: string[]; data: string }
const FX = JSON.parse(readFileSync(new URL("./fixtures/v22-q7-devnet-2026-10-12.json", import.meta.url), "utf8")) as {
  market: string; portfolio: string; lp: string; owner: string;
  accounts: { market: string; taker: string; lp: string; flatPortfolio: string };
  cases: { label: string; scriptIxs: Ser[]; plain: { err: unknown; logs: string[] }; result: { ok: boolean; cranks: string[]; cu: number } }[];
};
const QA = JSON.parse(readFileSync(new URL("./fixtures/v22-qa-devnet-2026-10-11.json", import.meta.url), "utf8")) as { accounts: { accounts: Record<string, { dataBase64: string }> } };
const b64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "base64"));
// Recorded before engine #299: lift the portfolios to the rc23 layout (disc 20, 10,607 B); see helpers/portfolio-disc20.ts.
const pf = (s: string): Uint8Array => toEngineDisc20Portfolio(b64(s));
const W = new PublicKey(PROGRAM_IDS_DEVNET_V22.percolator), MKT = new PublicKey(FX.market), P = new PublicKey(FX.portfolio), LP = new PublicKey(FX.lp), OWNER = new PublicKey(FX.owner);
const ser = (ix: TransactionInstruction): Ser => ({ programId: ix.programId.toBase58(), keys: ix.keys.map((k) => `${k.pubkey.toBase58()}:${k.isSigner ? "s" : "-"}${k.isWritable ? "w" : "-"}`), data: Buffer.from(ix.data).toString("hex") });
const unser = (s: Ser): TransactionInstruction => new TransactionInstruction({ programId: new PublicKey(s.programId), keys: s.keys.map((k) => { const [pk, f] = k.split(":"); return { pubkey: new PublicKey(pk!), isSigner: f![0] === "s", isWritable: f![1] === "w" }; }), data: Buffer.from(s.data, "hex") });
const input = (tradeIx: TransactionInstruction) => ({ programId: W, market: MKT, marketData: b64(FX.accounts.market), cranker: OWNER, takerPortfolio: P, takerData: pf(FX.accounts.taker), lpPortfolio: LP, lpData: pf(FX.accounts.lp), tradeIx });
const tradeOf = (c: (typeof FX.cases)[number]): TransactionInstruction => unser(c.scriptIxs[c.scriptIxs.length - 1]!);

describe("Q-7 buildMultiAssetTradeIxsV22 (real devnet state)", () => {
  it("constants: pre-crank threshold 3 legs, 1.4M CU", () => {
    expect(WRAPPER_PRE_CRANK_MIN_LEGS_V22).toBe(3);
    expect(MULTI_ASSET_TRADE_COMPUTE_UNITS_V22).toBe(1_400_000);
  });
  it("covers 3 closes and a 4th-leg open, every one simulated clean on devnet with the builder's shape", () => {
    expect(FX.cases.map((c) => c.label.split(" asset")[0])).toEqual(["close", "close", "close", "open 4th leg"]);
    for (const c of FX.cases) {
      expect(c.result.ok).toBe(true);
      expect(c.result.cranks).toEqual(["lpObserve", "taker", "lp"]);
      expect(c.result.cu).toBeLessThan(MULTI_ASSET_TRADE_COMPUTE_UNITS_V22);
    }
  });
  for (const c of FX.cases) {
    it(`${c.label}: byte-for-byte the reference script's instructions`, () => {
      const plan = buildMultiAssetTradeIxsV22(input(tradeOf(c)));
      expect(plan).toMatchObject({ path: "multiAsset", marketSlots: 5, takerActiveLegs: 3, lpActiveLegs: 3, computeUnitLimit: 1_400_000, extraCranks: 0 });
      expect(plan.instructions.map(ser)).toEqual(c.scriptIxs);
      expect(plan.cranks.map((k) => [k.role, k.observations])).toEqual([["lpObserve", [0, 1, 2, 3, 4]], ["taker", []], ["lp", []]]);
    });
    it(`negative control, ${c.label}: the plain trade was refused 19 on devnet`, () => {
      expect(c.plain.err).toEqual({ InstructionError: [2, { Custom: 19 }] });
      const p = parseErrorFromLogs(c.plain.logs, { context: { action: "trade", healthCheckStale: true } })!;
      expect(p).toMatchObject({ program: "wrapper", code: 19, name: "EngineStale" });
      expect(p.hint).toMatch(/^This account's health check is out of date for this market — the trade needs to refresh both sides first\./);
    });
  }
  it("negative control: without the context flag 19 keeps its generic hint", () => {
    expect(getContextualErrorHint(19, { action: "trade" })).toBe(PERCOLATOR_ERRORS[19]!.hint);
    expect(parseErrorFromLogs(FX.cases[0]!.plain.logs)!.hint).toBe(PERCOLATOR_ERRORS[19]!.hint);
  });
  it("simple path: a single-asset market returns the trade alone", () => {
    const t = tradeOf(FX.cases[0]!);
    const plan = buildMultiAssetTradeIxsV22({ ...input(t), marketData: b64(QA.accounts.accounts["jupMarket"]!.dataBase64) });
    expect(plan).toMatchObject({ path: "simple", marketSlots: 1, cranks: [], budgetIxs: [] });
    expect(plan.instructions).toEqual([t]);
    expect(plan.computeUnitLimit).toBeUndefined();
  });
  it("simple path: a multi-asset market with both portfolios below 3 legs", () => {
    const flat = pf(FX.accounts.flatPortfolio);
    const plan = buildMultiAssetTradeIxsV22({ ...input(tradeOf(FX.cases[0]!)), takerData: flat, lpData: flat });
    expect(plan).toMatchObject({ path: "simple", marketSlots: 5, takerActiveLegs: 0, lpActiveLegs: 0 });
    expect(plan.instructions).toHaveLength(1);
  });
  it("the LP alone at 3 legs is enough to need the multi-asset shape (the check is on both trade portfolios)", () => {
    const plan = buildMultiAssetTradeIxsV22({ ...input(tradeOf(FX.cases[0]!)), takerData: pf(FX.accounts.flatPortfolio) });
    expect(plan).toMatchObject({ path: "multiAsset", takerActiveLegs: 0, lpActiveLegs: 3 });
  });
  it("an open's stale peers are refreshed between the LP observe crank and the taker; taker/LP are not duplicated", () => {
    const peer = new PublicKey(PROGRAM_IDS_DEVNET_V22.nft);
    const plan = buildMultiAssetTradeIxsV22({ ...input(tradeOf(FX.cases[3]!)), stalePeers: [peer, P, LP] });
    expect(plan.cranks.map((k) => k.role)).toEqual(["lpObserve", "peer", "taker", "lp"]);
    expect(ser(plan.instructions[3]!)).toEqual(ser(buildRefreshCrankIxV22(W, MKT, OWNER, peer, [])));
  });
});

describe("Q-7 refineMultiAssetTradePlanV22 (client rules)", () => {
  const plan = buildMultiAssetTradeIxsV22(input(tradeOf(FX.cases[0]!)));
  const at = (k: number, code: number) => ({ InstructionError: [plan.budgetIxs.length + k, { Custom: code }] });
  it("a refresh refused 22 is dropped", () => {
    const r = refineMultiAssetTradePlanV22(plan, at(1, 22));
    expect(r.action).toBe("retry");
    expect(r.plan.cranks.map((k) => k.role)).toEqual(["lpObserve", "lp"]);
    expect(r.plan.instructions).toHaveLength(plan.instructions.length - 1);
  });
  it("the observing crank refused 22: wait a slot, same plan", () => {
    const r = refineMultiAssetTradePlanV22(plan, at(0, 22));
    expect(r.action).toBe("wait");
    expect(r.plan).toBe(plan);
  });
  it("trade still 19: append taker, then LP, alternating, at most 4, then fail", () => {
    let p = plan; const roles: string[] = [];
    for (let n = 0; n < MULTI_ASSET_TRADE_MAX_EXTRA_CRANKS_V22; n++) {
      const r = refineMultiAssetTradePlanV22(p, { InstructionError: [p.budgetIxs.length + p.cranks.length, { Custom: 19 }] });
      expect(r.action).toBe("retry"); p = r.plan; roles.push(p.cranks[p.cranks.length - 1]!.role);
    }
    expect(roles).toEqual(["taker", "lp", "taker", "lp"]);
    expect(p.instructions[p.instructions.length - 1]).toBe(plan.tradeIx);
    expect(refineMultiAssetTradePlanV22(p, { InstructionError: [p.budgetIxs.length + p.cranks.length, { Custom: 19 }] })).toMatchObject({ action: "fail", code: 19 });
  });
  it("negative controls: any other refusal fails (9 at the trade, 19 at a crank, 22 at the trade, non-instruction error)", () => {
    expect(refineMultiAssetTradePlanV22(plan, at(3, 9))).toMatchObject({ action: "fail", code: 9 });
    expect(refineMultiAssetTradePlanV22(plan, at(1, 19))).toMatchObject({ action: "fail", code: 19 });
    expect(refineMultiAssetTradePlanV22(plan, at(3, 22))).toMatchObject({ action: "fail", code: 22 });
    expect(refineMultiAssetTradePlanV22(plan, "BlockhashNotFound")).toMatchObject({ action: "fail", code: null });
  });
});

describe("Q-7 multi-asset builder: remaining branches", () => {
  it("observeAssets overrides the default of every market slot", () => {
    const p = buildMultiAssetTradeIxsV22({ ...input(tradeOf(FX.cases[0]!)), observeAssets: [2] });
    const lpObserve = p.cranks.find((k) => k.role === "lpObserve")!;
    expect(lpObserve.observations).toEqual([2]);
    const dflt = buildMultiAssetTradeIxsV22(input(tradeOf(FX.cases[0]!)));
    expect(dflt.cranks.find((k) => k.role === "lpObserve")!.observations).toHaveLength(dflt.marketSlots);
  });
  it("refine: an InstructionError that is not Custom reports code null and the generic reason", () => {
    const plan = buildMultiAssetTradeIxsV22(input(tradeOf(FX.cases[0]!)));
    const r = refineMultiAssetTradePlanV22(plan, { InstructionError: [plan.budgetIxs.length, "InvalidArgument"] });
    expect(r).toMatchObject({ action: "fail", code: null, reason: "refused" });
    expect(r.plan).toBe(plan);
  });
});

describe("refineMultiAssetTradePlanV22: which program raised the code (J-20261118-SDK-BUG-MULTIASSETREFINE)", () => {
  const plan = buildMultiAssetTradeIxsV22(input(tradeOf(FX.cases[0]!)));
  const tradeErr = { InstructionError: [plan.budgetIxs.length + plan.cranks.length, { Custom: 19 }] };
  const MATCHER = PROGRAM_IDS_DEVNET_V22.nft; // any program id other than the wrapper
  // prog feat/v22-rc23-2026-10-22 src/v16_program.rs:21463-21469 (`invoke_matcher_batch(...)?`) and :20265-20285
  // (`invoke_matcher(...)?`): the wrapper `?`-propagates the matcher CPI's ProgramError, so a matcher's Custom(19)
  // surfaces as the trade instruction's own Custom(19). EngineStale is Custom 19 only for the wrapper (:1477).
  const matcherLogs = [
    `Program ${W.toBase58()} invoke [1]`, `Program ${MATCHER} invoke [2]`,
    `Program ${MATCHER} failed: custom program error: 0x13`, `Program ${W.toBase58()} failed: custom program error: 0x13`,
  ];
  const wrapperLogs = [`Program ${W.toBase58()} invoke [1]`, `Program ${W.toBase58()} failed: custom program error: 0x13`];
  it("a Custom 19 raised by a matcher CPI inside the trade is a refusal, not a stale health check", () => {
    const r = refineMultiAssetTradePlanV22(plan, tradeErr, matcherLogs);
    expect(r).toMatchObject({ action: "fail", code: 19 });
    expect(r.plan).toBe(plan);
  });
  it("negative control: the wrapper's own Custom 19 (logs given) still grows the plan", () => {
    expect(refineMultiAssetTradePlanV22(plan, tradeErr, wrapperLogs).action).toBe("retry");
  });
  it("negative control: a `Program log: failed: x` line before the wrapper's failure is not an origin", () => {
    expect(refineMultiAssetTradePlanV22(plan, tradeErr, [`Program ${W.toBase58()} invoke [1]`, "Program log: failed: x", ...wrapperLogs.slice(1)]).action).toBe("retry");
  });
  it("negative control: without logs the behaviour is unchanged", () => {
    expect(refineMultiAssetTradePlanV22(plan, tradeErr).action).toBe("retry");
  });
  it("a Custom 22 from a matcher at the trade is not a crank refusal either (stays a failure)", () => {
    expect(refineMultiAssetTradePlanV22(plan, { InstructionError: [plan.budgetIxs.length + plan.cranks.length, { Custom: 22 }] }, matcherLogs)).toMatchObject({ action: "fail", code: 22 });
  });
});

describe("stalePeers duplicates (lead 3 measurement)", () => {
  it("duplicate peers add no account keys; the packet cost is one instruction each", () => {
    const peer = new PublicKey(PROGRAM_IDS_DEVNET_V22.nft);
    const one = buildMultiAssetTradeIxsV22({ ...input(tradeOf(FX.cases[3]!)), stalePeers: [peer] });
    const two = buildMultiAssetTradeIxsV22({ ...input(tradeOf(FX.cases[3]!)), stalePeers: [peer, peer] });
    const size = (p: typeof one) => { const m = new TransactionMessage({ payerKey: OWNER, recentBlockhash: "11111111111111111111111111111111", instructions: p.instructions }).compileToLegacyMessage(); return m.serialize().length + 65; };
    // measured 2026-11-18: 612 B -> 628 B (+16 B per duplicate), so ~38 duplicates are needed to pass 1232 B. Not a bug;
    // the second crank is refused 22 and refine drops it.
    expect(size(two) - size(one)).toBeLessThanOrEqual(16);
    expect(size(two)).toBeLessThan(1232);
    expect(two.cranks.filter((k) => k.role === "peer")).toHaveLength(2);
  });
});

describe("refineMultiAssetTradePlanV22: out of compute (J-20261209-SDK-REPORT-MULTIASSETCULIMIT)", () => {
  // LiteSVM replay of devnet 2xhsLP9N (deployed wrapper ELF, programdata C6yjMeto, deploy slot 511,471,118): taker and LP at
  // 4 legs, reduce asset 1 -1000. Cranks 392,363 + 363,017 + 281,156 CU, then the trade runs out of the 1.4M limit.
  // Those logs are paired with the 3-leg fixture plan below, so the reason reports 3 legs.
  const plan = buildMultiAssetTradeIxsV22(input(tradeOf(FX.cases[0]!)));
  const at = plan.budgetIxs.length + plan.cranks.length;
  const w = W.toBase58(), m = "AsHvEJ8zNctKmdeS57H5E4w6nkTLi3bPVpd6ZCLc2ayN";
  const logs = [
    `Program ${w} invoke [1]`, `Program ${w} consumed 281156 of 644272 compute units`, `Program ${w} success`,
    `Program ${w} invoke [1]`, `Program ${m} invoke [2]`, `Program ${m} consumed 2467 of 319972 compute units`, `Program ${m} success`,
    `Program ${w} consumed 363068 of 363092 compute units`, `Program ${w} failed: exceeded CUs meter at BPF instruction`,
  ];
  it("the RPC's ComputationalBudgetExceeded is reported as out of compute, not a bare refusal", () => {
    const r = refineMultiAssetTradePlanV22(plan, { InstructionError: [at, "ComputationalBudgetExceeded"] }, logs);
    expect(r.action).toBe("fail");
    expect(r.code).toBeNull();
    expect(r.reason).toMatch(/^out of compute: the plan needs more than the 1,400,000 CU transaction limit/);
    expect(r.reason).toMatch(/3 legs/);
  });
  it("the meter message in the logs is enough (error form from another client)", () => {
    const r = refineMultiAssetTradePlanV22(plan, { InstructionError: [at, "ProgramFailedToComplete"] }, logs);
    expect(r).toMatchObject({ action: "fail", code: null });
    expect(r.reason).toMatch(/^out of compute/);
  });
  it("negative control: a program's own log line with the meter text is not the runtime's (the 19 still grows the plan)", () => {
    const r = refineMultiAssetTradePlanV22(plan, { InstructionError: [at, { Custom: 19 }] }, [`Program log: exceeded CUs meter`, `Program ${w} failed: custom program error: 0x13`]);
    expect(r.action).toBe("retry");
  });
  it("negative control: another non-Custom error without the meter message stays the generic refusal", () => {
    const r = refineMultiAssetTradePlanV22(plan, { InstructionError: [at, "InvalidArgument"] }, logs.slice(0, 3));
    expect(r).toMatchObject({ action: "fail", code: null, reason: "refused" });
  });
});
