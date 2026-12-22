/**
 * Mutation killers for the funding rate shown to traders (`decodeMarketFundingV22`, `premiumFundingRateE9V22`,
 * `combineFundingRateE9V22` in src/abi/v22-funding.ts). `test/v22-funding-mark-zero.test.ts` uses the real PENGU
 * snapshot, where mark == mark_ewma == index and the rate is skew only, so no premium path is exercised there.
 * These cases patch the same snapshot to give a known premium and check exact values.
 *
 * Expected values:
 *   - Premium = |mark - index| * FUNDING_DEN / index, floored, capped at max_abs, positive when mark > index; 0 when
 *     the mark, the index or max_abs is 0: wrapper `policy_v16::premium_funding_rate_e9`
 *     (percolator-prog feat/v22-rc23-2026-10-22 b7d02011 `src/v16_program.rs:14047-14065`).
 *   - mark == 0: use mark_ewma when mark_ewma_last_slot <= slot_last, else rate 0
 *     (same branch, `src/v16_program.rs:54893-54901`, `funding_rate_from_checkpoint_view`).
 *   - premium + skew clamped to +-max_abs (`src/vault_lp_v18.rs:330-340`) because the ENGINE refuses any
 *     |rate| > max_abs_funding_e9_per_slot: percolator feat/v22-engine-rc23-2026-10-22 e474de3d `src/v16.rs:19615`
 *     (InvalidConfig). The engine also caps max_abs at 10_000 (`src/v16.rs:6821`).
 *   - Sign: rate > 0 means longs pay shorts (engine `kernel_funding_index_deltas`, `src/v16.rs:3145-3167`, comments :3155 and :3162: rate > 0
 *     moves f_long down and f_short up).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { decodeMarketFundingV22, premiumFundingRateE9V22, combineFundingRateE9V22 } from "../src/index.js";
import { resolveMarketGeometry } from "../src/abi/layout.js";

const FX = JSON.parse(readFileSync(new URL("./fixtures/v22-qa-overnight-2026-10-14.json", import.meta.url), "utf8")) as {
  penguPair: { snaps: { dataBase64: string }[] };
};

// Offsets as in src/abi/v22-funding.ts (wrapper profile, engine asset, vault LP, config).
const P_MARK_EWMA = 168;
const P_MARK_EWMA_LAST_SLOT = 176;
const P_FUNDING_MARK = 432;
const A_EFFECTIVE_PRICE = 25;
const A_SLOT_LAST = 41;
const V_LP_NET_Q = 32;
const V_SKEW_SLOPE = 72;
const CFG_MAX_ABS = 126;

interface Patch {
  index: bigint;
  mark: bigint;
  ewma?: bigint;
  /** mark_ewma_last_slot - slot_last; default 0 (caught up). */
  ewmaDelta?: bigint;
  maxAbs?: bigint;
  /** skew_slope_e9; 0 turns the skew part off. Default keeps the snapshot (55, cap 111). */
  skewSlope?: bigint;
  /** lp_net_q; the snapshot is -5,979,430 (crowd net long, skew +55). */
  lpNetQ?: bigint;
}

function patched(p: Patch) {
  const d = new Uint8Array(Buffer.from(FX.penguPair.snaps[0]!.dataBase64, "base64"));
  const g = resolveMarketGeometry(d, { parser: "t", strictLength: false });
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const prof = g.slotOff(0) + g.layout.wrapperSlot.oracleProfile;
  const vlp = g.slotOff(0) + g.layout.wrapperSlot.vaultLp;
  const es = g.engineOff(0);
  const slotLast = dv.getBigUint64(es + A_SLOT_LAST, true);
  dv.setBigUint64(es + A_EFFECTIVE_PRICE, p.index, true);
  dv.setBigUint64(prof + P_FUNDING_MARK, p.mark, true);
  if (p.ewma !== undefined) dv.setBigUint64(prof + P_MARK_EWMA, p.ewma, true);
  dv.setBigUint64(prof + P_MARK_EWMA_LAST_SLOT, slotLast + (p.ewmaDelta ?? 0n), true);
  if (p.maxAbs !== undefined) dv.setBigUint64(g.groupOff + g.layout.group.config + CFG_MAX_ABS, p.maxAbs, true);
  if (p.skewSlope !== undefined) dv.setBigUint64(vlp + V_SKEW_SLOPE, p.skewSlope, true);
  if (p.lpNetQ !== undefined) {
    dv.setBigUint64(vlp + V_LP_NET_Q, BigInt.asUintN(64, p.lpNetQ), true);
    dv.setBigInt64(vlp + V_LP_NET_Q + 8, p.lpNetQ < 0n ? -1n : 0n, true);
  }
  return decodeMarketFundingV22(d).assets[0]!;
}

// index 1000.000000 so diff * 1e9 / index is exact; diff * 1e9 / mark is not.
const IDX = 1_000_000_000n;

describe("v22 funding premium on a patched real snapshot (killers)", () => {
  it("control: snapshot skew is +55 with cap 111", () => {
    const a = patched({ index: IDX, mark: IDX });
    expect(a.premiumRateE9PerSlot).toBe(0n);
    expect(a.skewRateE9PerSlot).toBe(55n);
    expect(a.rateE9PerSlot).toBe(55n);
  });

  it("mark above index: premium is +diff*1e9/index exactly, divided by the INDEX, under the cap", () => {
    // 9000 * 1e9 / 1e9 = 9000 (prog :14055-14057). Dividing by the mark gives 8999; swapping gives -8999.
    const a = patched({ index: IDX, mark: IDX + 9_000n, maxAbs: 10_000n, skewSlope: 0n });
    expect(a.premiumRateE9PerSlot).toBe(9_000n);
    expect(a.rateE9PerSlot).toBe(9_000n);
    expect(a.payer).toBe("longs");
  });

  it("mark below index: premium is negative, shorts pay", () => {
    const a = patched({ index: IDX, mark: IDX - 4_000n, maxAbs: 10_000n, skewSlope: 0n });
    expect(a.premiumRateE9PerSlot).toBe(-4_000n);
    expect(a.rateE9PerSlot).toBe(-4_000n);
    expect(a.payer).toBe("shorts");
  });

  it("premium over the cap is bounded at +max_abs, and premium + skew is clamped to +max_abs (engine v16.rs:19615)", () => {
    const a = patched({ index: IDX, mark: IDX + 1_000_000n, maxAbs: 111n });
    expect(a.premiumRateE9PerSlot).toBe(111n);
    expect(a.skewRateE9PerSlot).toBe(55n);
    expect(a.rateE9PerSlot).toBe(111n);
  });

  it("negative premium + negative skew is clamped to -max_abs", () => {
    // lp_net_q > 0 (vault LP long, crowd net short) gives skew -55.
    const a = patched({ index: IDX, mark: IDX - 1_000_000n, maxAbs: 111n, lpNetQ: 5_979_430n });
    expect(a.premiumRateE9PerSlot).toBe(-111n);
    expect(a.skewRateE9PerSlot).toBe(-55n);
    expect(a.rateE9PerSlot).toBe(-111n);
    expect(a.payer).toBe("shorts");
  });

  it("mark == 0 with the EWMA caught up: the premium uses mark_ewma (prog :54895-54896)", () => {
    const a = patched({ index: IDX, mark: 0n, ewma: IDX + 30n, maxAbs: 111n });
    expect(a.fundingMarkE6).toBe(IDX + 30n);
    expect(a.premiumRateE9PerSlot).toBe(30n);
    expect(a.rateE9PerSlot).toBe(85n);
  });

  it("mark == 0 and mark_ewma == 0 (caught up): premium 0, not the full cap; rate is the skew alone", () => {
    const a = patched({ index: IDX, mark: 0n, ewma: 0n, maxAbs: 111n });
    expect(a.premiumRateE9PerSlot).toBe(0n);
    expect(a.rateE9PerSlot).toBe(55n);
    expect(a.payer).toBe("longs");
  });

  it("premiumFundingRateE9V22 and combineFundingRateE9V22 edges (prog :14052, vault_lp_v18.rs:330)", () => {
    expect(premiumFundingRateE9V22(0n, IDX, 10_000n)).toBe(0n);
    expect(premiumFundingRateE9V22(IDX, 0n, 10_000n)).toBe(0n);
    expect(premiumFundingRateE9V22(IDX + 9_000n, IDX, 0n)).toBe(0n);
    expect(combineFundingRateE9V22(100n, 50n, 111n)).toBe(111n);
    expect(combineFundingRateE9V22(-100n, -50n, 111n)).toBe(-111n);
    expect(combineFundingRateE9V22(-100n, 50n, 111n)).toBe(-50n);
  });
});
