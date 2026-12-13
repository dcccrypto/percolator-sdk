/**
 * LIQ-DIAG 2026-10-17: buildCatchUpAndRefreshIxsV22 on REAL devnet market bytes (test/fixtures/v22-q7-devnet-2026-10-12.json,
 * market 2xhsLP9N, 5 assets). Reference behaviour: percolator-prog test/v22-liq-catchup-repro-2026-10-17 `liq_diag_*` (LiteSVM:
 * a bankrupt, never-refreshed long is liquidated by N observation cranks + one refresh in one tx; every shorter shape is 22).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { resolveMarketGeometry } from "../src/abi/layout.js";
import {
  buildCatchUpAndRefreshIxsV22, decodeMarketFundingV22, PROGRAM_IDS_DEVNET_V22, crankStopSlotsV22, observeCrankCallsV22,
  MAX_OBSERVES_PER_TX_V22, MAX_OBSERVES_WITH_REFRESH_V22, CATCHUP_TX_COMPUTE_UNITS_V22,
} from "../src/index.js";

const FX = JSON.parse(readFileSync(new URL("./fixtures/v22-q7-devnet-2026-10-12.json", import.meta.url), "utf8")) as { market: string; portfolio: string; lp: string; owner: string; accounts: { market: string } };
const rawMarketData = new Uint8Array(Buffer.from(FX.accounts.market, "base64"));
/**
 * The captured devnet market carries a pending funding mark on asset 0 (AUTH_MARK, pending slot ahead of
 * slot_last), which the catch-up count now includes (percolator-prog#852). The ceil(gap / dt) tests below pin the
 * plain window arithmetic, so they run on the same bytes with the pending mark cleared; the pending-mark tests set it.
 */
const marketData = (() => {
  const d = new Uint8Array(rawMarketData);
  const g = resolveMarketGeometry(d, { parser: "test", strictLength: false });
  for (let i = 0; i < g.slotCount; i++) new DataView(d.buffer).setBigUint64(g.slotOff(i) + g.layout.wrapperSlot.oracleProfile + 440, 0n, true);
  return d;
})();
const W = new PublicKey(PROGRAM_IDS_DEVNET_V22.percolator), MKT = new PublicKey(FX.market), P = new PublicKey(FX.portfolio), LP = new PublicKey(FX.lp), OWNER = new PublicKey(FX.owner);
const f = decodeMarketFundingV22(marketData);
const DT = f.maxAccrualDtSlots;
const SL = f.assets[0]!.slotLast;
const plan = (gap: bigint, extra: Record<string, unknown> = {}) => buildCatchUpAndRefreshIxsV22({ programId: W, market: MKT, marketData, cranker: OWNER, portfolio: P, observePortfolio: LP, readSlot: SL + gap, ...extra });
const cranks = (ixs: { data: Uint8Array; keys: { pubkey: PublicKey }[]; programId: PublicKey }[]) => ixs.filter((i) => i.programId.equals(W));
/** tag(1) nowSlot(8) count(1) then (assetIndex u16, oracleAccounts u8) x count */
const decodePermissionlessCrank = (d: Uint8Array): { observations: { assetIndex: number }[] } => {
  expect(d[0]).toBe(5);
  const n = d[9]!;
  return { observations: Array.from({ length: n }, (_, i) => ({ assetIndex: d[10 + i * 3]! | (d[11 + i * 3]! << 8) })) };
};
const portfolioOf = (i: { keys: { pubkey: PublicKey }[] }) => i.keys[2]!.pubkey;

describe("buildCatchUpAndRefreshIxsV22 (real market bytes)", () => {
  it("fixture sanity: the market has a positive accrual window", () => {
    expect(DT).toBeGreaterThan(0n);
  });
  it("gap inside one window: ONE observe + the refresh (a lone refresh would be refused 22)", () => {
    const p = plan(DT - 1n);
    expect(p.totalObserveCranks).toBe(1);
    expect(p.txs).toHaveLength(1);
    const c = cranks(p.txs[0]!.instructions as never);
    expect(c).toHaveLength(2);
    expect(portfolioOf(c[0]!).equals(LP)).toBe(true);
    expect(portfolioOf(c[1]!).equals(P)).toBe(true);
    expect(p.txs[0]!.computeUnitLimit).toBe(CATCHUP_TX_COMPUTE_UNITS_V22);
  });
  it("gap of 3 windows + 1 slot: ceil = 4 observes then the refresh, in one tx", () => {
    const p = plan(DT * 3n + 1n);
    expect(p.totalObserveCranks).toBe(4);
    expect(p.txs).toHaveLength(1);
    expect(p.txs[0]).toMatchObject({ kind: "final", observeCranks: 4, refreshes: true });
    const c = cranks(p.txs[0]!.instructions as never);
    expect(c).toHaveLength(5);
    expect(c.slice(0, 4).every((i) => portfolioOf(i).equals(LP))).toBe(true);
    expect(portfolioOf(c[4]!).equals(P)).toBe(true);
  });
  it("exact multiple of the window: no extra observe (an observe after the asset caught up is refused 22)", () => {
    expect(plan(DT * 5n).totalObserveCranks).toBe(5);
  });
  it("gap 0 or a read slot behind slot_last: still ONE observe (a refresh needs the accrual in its own tx)", () => {
    expect(plan(0n).totalObserveCranks).toBe(1);
    expect(buildCatchUpAndRefreshIxsV22({ programId: W, market: MKT, marketData, cranker: OWNER, portfolio: P, readSlot: SL - 10n }).totalObserveCranks).toBe(1);
  });
  it("beyond one tx's compute: catch-up-only txs first, the final tx last, counts add up", () => {
    const gap = DT * 100n;
    const p = plan(gap);
    expect(p.totalObserveCranks).toBe(100);
    expect(p.txs.slice(0, -1).every((t) => t.kind === "catchup" && !t.refreshes && t.observeCranks <= MAX_OBSERVES_PER_TX_V22)).toBe(true);
    const last = p.txs[p.txs.length - 1]!;
    expect(last).toMatchObject({ kind: "final", refreshes: true });
    expect(last.observeCranks).toBeLessThanOrEqual(MAX_OBSERVES_WITH_REFRESH_V22);
    expect(p.txs.reduce((s, t) => s + t.observeCranks, 0)).toBe(100);
    expect(cranks(last.instructions as never).length).toBe(last.observeCranks + 1);
    for (const t of p.txs.slice(0, -1)) expect(cranks(t.instructions as never).every((i) => portfolioOf(i).equals(LP))).toBe(true);
  });
  it("the refresh is a tag-5 crank with NO observations; the observes carry the asset", () => {
    const p = plan(DT + 1n, { assets: [0] });
    const c = cranks(p.txs[0]!.instructions as never);
    const dec = c.map((i) => decodePermissionlessCrank(i.data));
    expect(dec[0]!.observations.map((o) => o.assetIndex)).toEqual([0]);
    expect(dec[dec.length - 1]!.observations).toEqual([]);
  });
  it("multi-asset: the OLDEST observed asset sets the gap and every observe carries every asset", () => {
    const sl = f.assets.map((a) => a.slotLast);
    const oldest = sl.reduce((a, b) => (a < b ? a : b));
    const p = buildCatchUpAndRefreshIxsV22({ programId: W, market: MKT, marketData, cranker: OWNER, portfolio: P, readSlot: oldest + DT * 2n, assets: [0, 1, 2, 3, 4] });
    expect(p.gapSlots).toBe(oldest + DT * 2n - oldest);
    expect(p.totalObserveCranks).toBe(2);
    const c = cranks(p.txs[0]!.instructions as never);
    expect(decodePermissionlessCrank(c[0]!.data).observations.map((o) => o.assetIndex)).toEqual([0, 1, 2, 3, 4]);
  });
  it("liquidationCrank adds a second no-observation crank on the target (>3-leg accounts)", () => {
    expect(cranks(plan(10n).txs[0]!.instructions as never)).toHaveLength(2);
    const c = cranks(plan(10n, { liquidationCrank: true }).txs[0]!.instructions as never);
    expect(c).toHaveLength(3);
    expect(portfolioOf(c[2]!).equals(P)).toBe(true);
  });
  it("rejects an asset index outside the market and a non-v2.2 market", () => {
    expect(() => plan(1n, { assets: [9] })).toThrow(/outside the market/);
    expect(() => buildCatchUpAndRefreshIxsV22({ programId: W, market: MKT, marketData: new Uint8Array(100), cranker: OWNER, portfolio: P, readSlot: 1n })).toThrow();
  });
});

describe("buildCatchUpAndRefreshIxsV22 (guard: max_accrual_dt_slots = 0)", () => {
  it("throws when the market's max_accrual_dt_slots is zero", async () => {
    const { resolveMarketGeometry } = await import("../src/abi/layout.js");
    const g = resolveMarketGeometry(marketData, { parser: "test", strictLength: false });
    const patched = new Uint8Array(marketData);
    // OFF_CFG_MAX_ACCRUAL_DT = 118 inside the market config (src/abi/v22-funding.ts)
    new DataView(patched.buffer).setBigUint64(g.groupOff + g.layout.group.config + 118, 0n, true);
    expect(decodeMarketFundingV22(patched).maxAccrualDtSlots).toBe(0n);
    expect(() => buildCatchUpAndRefreshIxsV22({ programId: W, market: MKT, marketData: patched, cranker: OWNER, portfolio: P, readSlot: SL + 10n }))
      .toThrow(/max_accrual_dt_slots is 0/);
  });
});

/**
 * percolator-prog#852: an observe-crank segment ends at a funding mark that activates strictly inside it, so
 * ceil(gap / dt) calls can fall short by up to 2. The expected counts below are the ones the program returns in
 * percolator-prog tests/fundfix_crank_pending_mark.rs (T1-T5: 2,2,2,2,1 calls; T7: 3 calls). Padding blindly is not
 * an option: a crank with nothing to accrue is refused 22 (T6).
 */
describe("observeCrankCallsV22 (pending funding mark stops)", () => {
  it("no stop: ceil(gap / dt); already current: 0", () => {
    expect(observeCrankCallsV22(1n, 31n, 50n, [])).toBe(1);
    expect(observeCrankCallsV22(1n, 501n, 500n, [])).toBe(1);
    expect(observeCrankCallsV22(1n, 502n, 500n, [])).toBe(2);
    expect(observeCrankCallsV22(31n, 31n, 50n, [])).toBe(0);
  });
  it("a mark pending strictly inside the segment costs one more call (program T1-T4)", () => {
    expect(observeCrankCallsV22(1n, 31n, 50n, [2n])).toBe(2);
    expect(observeCrankCallsV22(1n, 501n, 500n, [2n])).toBe(2);
    expect(observeCrankCallsV22(1n, 11n, 20n, [2n])).toBe(2);
  });
  it("a mark activating AT now (or past the window cap) is not strictly inside: no extra call (program T5)", () => {
    expect(observeCrankCallsV22(1n, 11n, 20n, [11n])).toBe(1);
    expect(observeCrankCallsV22(1n, 31n, 10n, [11n])).toBe(3); // 1->11 (stop == window end), 11->21, 21->31
  });
  it("two boundaries cost 2 extra calls (program T7)", () => {
    expect(observeCrankCallsV22(1n, 31n, 50n, [2n, 5n])).toBe(3);
  });
  it("rejects a non-positive window", () => {
    expect(() => observeCrankCallsV22(1n, 31n, 0n, [])).toThrow(RangeError);
  });
});

describe("buildCatchUpAndRefreshIxsV22 with a pending funding mark (AUTH_MARK)", () => {
  const geom = resolveMarketGeometry(marketData, { parser: "test", strictLength: false });
  const profile = geom.slotOff(0) + geom.layout.wrapperSlot.oracleProfile;
  /** The fixture market with asset 0's mark pending at `pendingSlot` (+ optionally a re-armed EWMA slot). */
  const withPending = (pendingSlot: bigint, ewmaSlot: bigint | null, mode = 3): Uint8Array => {
    const d = new Uint8Array(marketData);
    const dv = new DataView(d.buffer);
    d[profile] = mode;
    dv.setBigUint64(profile + 440, 1_200_000n, true);
    dv.setBigUint64(profile + 448, pendingSlot, true);
    dv.setBigUint64(profile + 176, ewmaSlot ?? 0n, true);
    return d;
  };
  const planWith = (d: Uint8Array, gap: bigint) => buildCatchUpAndRefreshIxsV22({ programId: W, market: MKT, marketData: d, cranker: OWNER, portfolio: P, observePortfolio: LP, readSlot: SL + gap });

  it("the captured fixture itself has a pending mark ahead of slot_last (one boundary)", () => {
    const stops = crankStopSlotsV22(decodeMarketFundingV22(rawMarketData).assets[0]!, f.maxAbsFundingE9PerSlot);
    expect(stops).toHaveLength(1);
    expect(stops[0]! > SL).toBe(true);
  });
  it("fixture sanity: funding is enabled and the window is wider than the test gaps", () => {
    expect(f.maxAbsFundingE9PerSlot).toBeGreaterThan(0n);
    expect(DT).toBeGreaterThan(10n);
  });
  it("pending mark inside the gap: one extra observe (exact, not padded); without it ceil(gap/dt)", () => {
    expect(planWith(marketData, 10n).totalObserveCranks).toBe(1);
    const d = withPending(SL + 2n, null);
    expect(crankStopSlotsV22(decodeMarketFundingV22(d).assets[0]!, f.maxAbsFundingE9PerSlot)).toEqual([SL + 2n]);
    const p = planWith(d, 10n);
    expect(p.totalObserveCranks).toBe(2);
    expect(p.txs[0]!.observeCranks).toBe(2);
    expect(cranks(p.txs[0]!.instructions as never)).toHaveLength(3);
  });
  it("a re-armed second boundary: +2 (the program's bound)", () => {
    expect(planWith(withPending(SL + 2n, SL + 5n), 10n).totalObserveCranks).toBe(3);
  });
  it("mark activating at the read slot, a non-managed mode or max_abs 0: no extra observe", () => {
    expect(planWith(withPending(SL + 10n, null), 10n).totalObserveCranks).toBe(1);
    const manual = withPending(SL + 2n, null, 0);
    expect(crankStopSlotsV22(decodeMarketFundingV22(manual).assets[0]!, f.maxAbsFundingE9PerSlot)).toEqual([]);
    expect(planWith(manual, 10n).totalObserveCranks).toBe(1);
    expect(crankStopSlotsV22(decodeMarketFundingV22(withPending(SL + 2n, null)).assets[0]!, 0n)).toEqual([]);
  });
});

describe("buildCatchUpAndRefreshIxsV22 over several assets with a pending funding mark: the maximum of the per-asset schedules", () => {
  // percolator-prog tests/fundfix_crank_pending_mark.rs fundfix_8: a call is accepted while ANY hinted asset still moves
  // (`market_accrual_performed |=` per hinted asset), so a faster asset's surplus calls do NOT revert; a call where none
  // moves is refused 22. The count is therefore the slowest asset's schedule, never more.
  const geom = resolveMarketGeometry(marketData, { parser: "test", strictLength: false });
  const withPendingOn = (asset: number, after: bigint): Uint8Array => {
    const d = new Uint8Array(marketData);
    const dv = new DataView(d.buffer);
    const prof = geom.slotOff(asset) + geom.layout.wrapperSlot.oracleProfile;
    d[prof] = 3;
    dv.setBigUint64(prof + 440, 1_200_000n, true);
    dv.setBigUint64(prof + 448, decodeMarketFundingV22(marketData).assets[asset]!.slotLast + after, true);
    dv.setBigUint64(prof + 176, 0n, true);
    return d;
  };
  const read = (d: Uint8Array, assets: number[], gap: bigint) => {
    const slots = assets.map((a) => decodeMarketFundingV22(d).assets[a]!.slotLast);
    const newest = slots.reduce((m, s) => (s > m ? s : m));
    return buildCatchUpAndRefreshIxsV22({ programId: W, market: MKT, marketData: d, cranker: OWNER, portfolio: P, observePortfolio: LP, readSlot: newest + gap, assets });
  };
  it("fixture sanity: the observed assets share one slot_last, so the schedules below differ only by their stops", () => {
    const s = decodeMarketFundingV22(marketData).assets.map((a) => a.slotLast);
    expect(new Set(s.slice(0, 5)).size).toBe(1);
  });
  it("a stop on ONE of the observed assets sets the count (2, not 1); no stop anywhere: 1", () => {
    expect(read(marketData, [0, 3], 10n).totalObserveCranks).toBe(1);
    expect(read(withPendingOn(3, 2n), [0, 3], 10n).totalObserveCranks).toBe(2);
    expect(read(withPendingOn(0, 2n), [0, 3], 10n).totalObserveCranks).toBe(2);
  });
  it("stops on two assets at different slots: the maximum (3 with a 2-boundary asset), not the sum", () => {
    const d = withPendingOn(3, 2n);
    const dv = new DataView(d.buffer);
    const prof0 = geom.slotOff(0) + geom.layout.wrapperSlot.oracleProfile;
    d[prof0] = 3;
    dv.setBigUint64(prof0 + 440, 1_200_000n, true);
    dv.setBigUint64(prof0 + 448, decodeMarketFundingV22(marketData).assets[0]!.slotLast + 2n, true);
    dv.setBigUint64(prof0 + 176, decodeMarketFundingV22(marketData).assets[0]!.slotLast + 5n, true); // asset 0: pending + re-armed EWMA = 2 stops
    expect(read(d, [0, 3], 10n).totalObserveCranks).toBe(3);
  });
});
