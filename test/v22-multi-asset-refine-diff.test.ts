/**
 * Differential: refineMultiAssetTradePlanV22 (src/solana/v22-multi-asset-trade.ts) against what the program says
 * each failure means. Program: percolator-prog origin/feat/v22-rc23-2026-10-22 (c7442467), src/v16_program.rs.
 * The live devnet wrapper 5NGgnU2j runs 30081c90, an ancestor of that head with the same gate and log lines.
 *
 * What the codes mean (enum `PercolatorError`, :1505; ordinals asserted at :53717-53719):
 *   19 EngineStale (:1525). Trade gate `ensure_trade_portfolio_current_for_requests_view` (:46738): a portfolio with
 *      >= WRAPPER_PRE_CRANK_MIN_LEGS (:999) active legs whose `stale_state` is set or whose health certificate is not
 *      at the market's current oracle/funding/risk/asset-set epochs (:46764-46775). It runs in
 *      `p1_cpi_preflight_before_matcher` (:49683), which TradeCpi calls (:20796) BEFORE `invoke_matcher(...)?` (:20878).
 *      Fix: crank the portfolio again.
 *   20 EngineBStale (:1526). The SAME gate, one check earlier (:46761-46762): `b_stale_state != 0`. The crank is
 *      "chunk-tolerant of B-staleness and keeps making progress on subsequent calls" (:32032-32036); "the caller can
 *      crank the account current and retry" (:18415-18416). Fix: crank the portfolio again, as for 19.
 *   22 EngineNonProgress (:1528). On tag 5 PermissionlessCrank three causes:
 *      (a) the engine plan is NoAction / NonProgress and this call accrued nothing (:32193-32215): already current.
 *          `log_portfolio_lagging_assets` (:15304) logs a lag line only when a held asset is behind the clock;
 *          "Nothing is logged when no held asset lags (the 22 then has another cause)" (:15300-15302).
 *      (b) `cause=unobserved_pending_progress` (:15250-15251): a held asset has a pending price/funding segment the
 *          crank did not observe (the market lags the clock; accrual is capped at max_accrual_dt per instruction).
 *      (c) `cause=hybrid_no_report_this_slot` (:15210-15211): a Hybrid asset has no authenticated report this slot.
 *      All three log `percolator: refresh_refused_asset_lags asset=.. cause=..` (:15278-15296) right before the 22.
 *      (b) and (c) are checked only for a stale or liquidatable portfolio (:32111): no crank in the plan can fix them
 *      (a simulation commits nothing, the plan's cranks carry no oracle accounts); the catch-up path
 *      (buildCatchUpAndRefreshIxsV22, doc :15265-15276) can. `plan_no_progress` (a) can come from a portfolio whose
 *      certificate is current while an asset lags, so it keeps the "already current" drop.
 *   Engine 64cd8f24 v16.rs:14372-14408: each refresh settles one B chunk of the portfolio and clears b_stale_state when
 *      none is left, so 20 needs the same appended refresh as 19.
 *   121 EngineLossStale (:1899): a risk-increasing trade on a loss-stale asset; other positioned portfolios need a
 *      refresh (the plan's stalePeers, which needs fresh account data). Not a retry of the same plan.
 *
 * Log order. A matcher refusal: `W invoke [1]`, `M invoke [2]`, `M failed: <code>`, `W failed: <code>` (the wrapper
 * `?`-propagates, :20878-20896). The wrapper failing after a successful CPI: `M invoke [2]`, `M consumed`,
 * `M success`, `W consumed`, `W failed` (real: 4CBmU4YV below). The first `Program X failed:` names the raiser.
 *
 * Each row's `want` is written by hand from the citations above. The 7 real devnet failures carry no 20 and no lag
 * line (codes 121, 19 and five 22s), so they show the existing rules on real logs; the changed rules are covered by the
 * program-log rows. R7 is a tag-63 failure used for the log shape of a wrapper-raised 19 with no CPI.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  buildMultiAssetTradeIxsV22, refineMultiAssetTradePlanV22, PROGRAM_IDS_DEVNET_V22,
  type MultiAssetTradePlanV22,
} from "../src/index.js";
import { toEngineDisc20Portfolio } from "./helpers/portfolio-disc20.js";

interface Ser { programId: string; keys: string[]; data: string }
const Q7 = JSON.parse(readFileSync(new URL("./fixtures/v22-q7-devnet-2026-10-12.json", import.meta.url), "utf8")) as {
  market: string; portfolio: string; lp: string; owner: string;
  accounts: { market: string; taker: string; lp: string; flatPortfolio: string };
  cases: { scriptIxs: Ser[] }[];
};
const DEV = JSON.parse(readFileSync(new URL("./fixtures/v22-refine-devnet-failed-2026-12-09.json", import.meta.url), "utf8")) as {
  wrapper: string; txs: { signature: string; err: { InstructionError: [number, unknown] }; ixs: { programId: string; tag: number | null }[]; logs: string[] }[];
};
const b64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "base64"));
const unser = (s: Ser): TransactionInstruction => new TransactionInstruction({ programId: new PublicKey(s.programId), keys: s.keys.map((k) => { const [pk, f] = k.split(":"); return { pubkey: new PublicKey(pk!), isSigner: f![0] === "s", isWritable: f![1] === "w" }; }), data: Buffer.from(s.data, "hex") });

// The plan is built for the wrapper the real logs came from, so "which program failed" compares like with like.
const W = new PublicKey(DEV.wrapper);
const MATCHER = PROGRAM_IDS_DEVNET_V22.matcher;
/** A stale peer for an OPEN (any portfolio other than the taker and LP; the devnet SOL vault LP). */
const PEER = new PublicKey("7w7ZxPLsYa4nsBycMMDZxJcmm2v11eZdCfjvWmHWN4jT");
const base = {
  programId: W, market: new PublicKey(Q7.market), marketData: b64(Q7.accounts.market), cranker: new PublicKey(Q7.owner),
  takerPortfolio: new PublicKey(Q7.portfolio), takerData: toEngineDisc20Portfolio(b64(Q7.accounts.taker)),
  lpPortfolio: new PublicKey(Q7.lp), lpData: toEngineDisc20Portfolio(b64(Q7.accounts.lp)),
  tradeIx: unser(Q7.cases[0]!.scriptIxs[Q7.cases[0]!.scriptIxs.length - 1]!),
};
const multi = buildMultiAssetTradeIxsV22({ ...base, stalePeers: [PEER] });
const simple = buildMultiAssetTradeIxsV22({ ...base, forcePath: "simple" });
/** The multi-asset plan after `n` trade refusals of 19 (n extra refreshes appended). */
const grown = (n: number): MultiAssetTradePlanV22 => {
  let p = multi;
  for (let k = 0; k < n; k++) {
    const r = refineMultiAssetTradePlanV22(p, { InstructionError: [p.budgetIxs.length + p.cranks.length, { Custom: 19 }] });
    if (r.action !== "retry") throw new Error("could not grow the plan");
    p = r.plan;
  }
  return p;
};

type Role = "lpObserve" | "peer" | "taker" | "lp" | "trade";
type Action = "retry" | "wait" | "fail";
const indexOf = (p: MultiAssetTradePlanV22, role: Role): number => {
  const k = role === "trade" ? p.cranks.length : p.cranks.findIndex((c) => c.role === role);
  if (k < 0) throw new Error(`no ${role} in plan`);
  return p.budgetIxs.length + k;
};


const dev = (prefix: string) => {
  const t = DEV.txs.find((x) => x.signature.startsWith(prefix));
  if (!t) throw new Error(prefix);
  return t;
};
const w = W.toBase58();
const wOk = [`Program ${w} invoke [1]`, `Program ${w} consumed 60707 of 1399700 compute units`, `Program ${w} success`];
const wFail = (hex: string, pre: string[] = []) => [`Program ${w} invoke [1]`, ...pre, `Program ${w} consumed 20000 of 1400000 compute units`, `Program ${w} failed: custom program error: 0x${hex}`];
const matcherFail = (hex: string) => [`Program ${w} invoke [1]`, `Program ${MATCHER} invoke [2]`, `Program ${MATCHER} consumed 9153 of 771277 compute units`, `Program ${MATCHER} failed: custom program error: 0x${hex}`, `Program ${w} consumed 30000 of 1400000 compute units`, `Program ${w} failed: custom program error: 0x${hex}`];
const matcherOkThenW = (hex: string) => [`Program ${w} invoke [1]`, `Program ${MATCHER} invoke [2]`, `Program ${MATCHER} consumed 9153 of 771277 compute units`, `Program ${MATCHER} success`, `Program ${w} consumed 274309 of 1400000 compute units`, `Program ${w} failed: custom program error: 0x${hex}`];
const lag = (cause: string) => `Program log: percolator: refresh_refused_asset_lags asset=1 cause=${cause} slot_last=531270000 now=531270230 max_accrual_dt=110`;

interface Row { id: string; source: string; plan: MultiAssetTradePlanV22; role: Role; err: unknown; logs: string[]; want: Action }
const custom = (p: MultiAssetTradePlanV22, role: Role, code: number) => ({ InstructionError: [indexOf(p, role), { Custom: code }] });
const real = (id: string, prefix: string, plan: MultiAssetTradePlanV22, role: Role, what: string, want: Action): Row => {
  const t = dev(prefix);
  const code = (t.err.InstructionError[1] as { Custom: number }).Custom;
  return { id, source: `devnet ${t.signature.slice(0, 8)}: ${what}`, plan, role, err: custom(plan, role, code), logs: t.logs, want };
};

const ROWS: Row[] = [
  // Real landed failed txs (test/fixtures/v22-refine-devnet-failed-2026-12-09.json); the failing instruction's role is
  // mapped onto the same role in the plan, its logs are used verbatim.
  real("R1", "4CBmU4", multi, "trade", "TradeCpi 121 raised by the wrapper AFTER the matcher CPI succeeded", "fail"),
  real("R2", "2jLUtP", multi, "taker", "observe crank ok, then a refresh crank 22 with no lag line", "retry"),
  real("R3", "4ScQGd", multi, "lp", "observe crank ok, then a refresh crank 22 with no lag line", "retry"),
  real("R4", "7QhETR", multi, "lpObserve", "lone observing crank 22, no lag line", "wait"),
  real("R5", "3Z8DQv", multi, "peer", "lone crank 22, no lag line", "retry"),
  real("R6", "bXQEAw", multi, "lp", "6th crank 22 after five cranks succeed, no lag line", "retry"),
  real("R7", "4zFXZD", multi, "trade", "a wrapper-raised 19 with no CPI (tag 63 on devnet; same log shape as the gate's 19)", "retry"),
  // Program log lines (rc23 v16_program.rs, see header).
  { id: "P1", source: "gate 19 :46764, before the CPI", plan: multi, role: "trade", err: custom(multi, "trade", 19), logs: wFail("13") , want: "retry" },
  { id: "P2", source: "gate 20 b_stale :46761, before the CPI", plan: multi, role: "trade", err: custom(multi, "trade", 20), logs: wFail("14") , want: "retry" },
  { id: "P3", source: "engine 19 after a successful matcher CPI (map_v16_error :2193)", plan: multi, role: "trade", err: custom(multi, "trade", 19), logs: matcherOkThenW("13") , want: "retry" },
  { id: "P4", source: "engine 20 after a successful matcher CPI (map_v16_error :2194)", plan: multi, role: "trade", err: custom(multi, "trade", 20), logs: matcherOkThenW("14") , want: "retry" },
  { id: "P5", source: "matcher CPI raises 19 (:20878 `?`)", plan: multi, role: "trade", err: custom(multi, "trade", 19), logs: matcherFail("13") , want: "fail" },
  { id: "P6", source: "matcher CPI raises 20", plan: multi, role: "trade", err: custom(multi, "trade", 20), logs: matcherFail("14") , want: "fail" },
  { id: "P7", source: "matcher CPI raises 22", plan: multi, role: "trade", err: custom(multi, "trade", 22), logs: matcherFail("16") , want: "fail" },
  { id: "P8", source: "crank 22 plan_no_progress with a lagging asset (:15304): may be already current, drop", plan: multi, role: "taker", err: custom(multi, "taker", 22), logs: [...wOk, ...wFail("16", [lag("plan_no_progress")])] , want: "retry" },
  { id: "P9", source: "crank 22 unobserved_pending_progress (:15250)", plan: multi, role: "lp", err: custom(multi, "lp", 22), logs: [...wOk, ...wFail("16", [lag("unobserved_pending_progress")])] , want: "fail" },
  { id: "P10", source: "observing crank 22 hybrid_no_report_this_slot (:15210)", plan: multi, role: "lpObserve", err: custom(multi, "lpObserve", 22), logs: wFail("16", [lag("hybrid_no_report_this_slot")]) , want: "fail" },
  { id: "P11", source: "peer crank 22 unobserved_pending_progress (:15250)", plan: multi, role: "peer", err: custom(multi, "peer", 22), logs: [...wOk, ...wFail("16", [lag("unobserved_pending_progress")])] , want: "fail" },
  { id: "P12", source: "crank 22, plan_no_progress, no held asset lags (no line, :15300)", plan: multi, role: "taker", err: custom(multi, "taker", 22), logs: [...wOk, ...wFail("16")] , want: "retry" },
  { id: "P13", source: "gate 19, 4 extra refreshes already", plan: grown(4), role: "trade", err: custom(grown(4), "trade", 19), logs: wFail("13") , want: "fail" },
  { id: "P14", source: "gate 20, 4 extra refreshes already", plan: grown(4), role: "trade", err: custom(grown(4), "trade", 20), logs: wFail("14") , want: "fail" },
  { id: "P15", source: "gate 20 after 3 extra refreshes (one more allowed)", plan: grown(3), role: "trade", err: custom(grown(3), "trade", 20), logs: wFail("14") , want: "retry" },
  { id: "P16", source: "19 on the simple path (rebuild from fresh data)", plan: simple, role: "trade", err: custom(simple, "trade", 19), logs: wFail("13") , want: "fail" },
  { id: "P17", source: "20 on the simple path (rebuild from fresh data)", plan: simple, role: "trade", err: custom(simple, "trade", 20), logs: wFail("14") , want: "fail" },
  { id: "P18", source: "121 loss-stale at the trade, no CPI", plan: multi, role: "trade", err: custom(multi, "trade", 121), logs: wFail("79") , want: "fail" },
  { id: "P19", source: "19 at a crank", plan: multi, role: "taker", err: custom(multi, "taker", 19), logs: [...wOk, ...wFail("13")] , want: "fail" },
  { id: "P20", source: "the wrapper's own 22 at the trade", plan: multi, role: "trade", err: custom(multi, "trade", 22), logs: wFail("16") , want: "fail" },
  { id: "P22", source: "not an instruction error", plan: multi, role: "trade", err: "BlockhashNotFound", logs: [] , want: "fail" },
  { id: "P23", source: "gate 20, no logs passed", plan: multi, role: "trade", err: custom(multi, "trade", 20), logs: [] , want: "retry" },
];

describe("refineMultiAssetTradePlanV22 vs the program (rc23) on real devnet and program log lines", () => {
  it("inputs: 7 real landed devnet failures, each failing on the wrapper with the recorded code", () => {
    expect(DEV.txs).toHaveLength(7);
    for (const t of DEV.txs) {
      const failed = t.logs.filter((l) => / failed: /.test(l));
      expect(failed[0]).toBe(`Program ${w} failed: custom program error: 0x${(t.err.InstructionError[1] as { Custom: number }).Custom.toString(16)}`);
      expect(t.ixs[t.err.InstructionError[0]]!.programId).toBe(w);
    }
    // 4CBmU4: the matcher CPI succeeded before the wrapper failed (log order of the post-CPI case).
    const r1 = dev("4CBmU4").logs;
    const cpi = /^Program (\S+) invoke \[2\]$/.exec(r1.find((l) => l.endsWith(" invoke [2]"))!)![1]!;
    expect(cpi).not.toBe(w);
    expect(r1.indexOf(`Program ${cpi} success`)).toBeGreaterThan(-1);
    expect(r1.indexOf(`Program ${cpi} success`)).toBeLessThan(r1.findIndex((l) => l.startsWith(`Program ${w} failed`)));
  });

  it.each(ROWS.map((r) => [r.id, r] as const))("%s: refine's action matches the program", (_id, r) => {
    const got = refineMultiAssetTradePlanV22(r.plan, r.err, r.logs.length ? r.logs : undefined);
    expect({ id: r.id, source: r.source, action: got.action }).toEqual({ id: r.id, source: r.source, action: r.want });
  });

  it("mismatch count over the table is 0", () => {
    const mism = ROWS.filter((r) => refineMultiAssetTradePlanV22(r.plan, r.err, r.logs.length ? r.logs : undefined).action !== r.want).map((r) => r.id);
    expect(mism).toEqual([]);
  });

  it("20 at the trade appends the same alternating refresh as 19 and shares the 4-refresh budget", () => {
    const r = refineMultiAssetTradePlanV22(multi, custom(multi, "trade", 20), wFail("14"));
    expect(r.action).toBe("retry");
    expect(r.plan.cranks.map((c) => c.role)).toEqual([...multi.cranks.map((c) => c.role), "taker"]);
    expect(r.plan.extraCranks).toBe(1);
    const r2 = refineMultiAssetTradePlanV22(r.plan, custom(r.plan, "trade", 19), wFail("13"));
    expect(r2.plan.cranks.at(-1)!.role).toBe("lp");
    expect(refineMultiAssetTradePlanV22(grown(4), custom(grown(4), "trade", 20), wFail("14"))).toMatchObject({ action: "fail", code: 20 });
  });

  it("a crank 22 with a lag line fails with the asset and cause in the reason, plan unchanged", () => {
    const r = refineMultiAssetTradePlanV22(multi, custom(multi, "lp", 22), [...wOk, ...wFail("16", [lag("unobserved_pending_progress")])]);
    expect(r).toMatchObject({ action: "fail", code: 22 });
    expect(r.plan).toBe(multi);
    expect(r.reason).toContain("asset=1 cause=unobserved_pending_progress");
  });
});
