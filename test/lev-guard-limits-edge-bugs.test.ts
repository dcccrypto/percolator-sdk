/**
 * Edge cases of src/abi/lev-guard-limits-v22.ts against percolator-prog feat/v22-rc23-2026-10-22 @ b7d02011 `src/lev_guard_v22.rs`.
 * Expected values are the Rust output: `scripts/lev-guard-limits-diff` (functions copied verbatim from that commit), `lgdiff edge`.
 *
 * Lead 1, burst memory (`burst_decay` :347-357, `burst_update` :362-369, `burst_var_eff` :372-375): elapsed above 2^53 and up to
 *   u64::MAX, and `now < peak_slot` (a slot behind the peak reads elapsed 0 via `saturating_sub`). The SDK keeps elapsed in bigint
 *   and only goes to Number after the shift (< 2^32), so the floor order matches. Agrees with the Rust; no bug.
 * Lead 2, short cap (`short_users_cap_notional` :332-335, called at `src/v16_program.rs:50173`): prog #853 (6dc0c019) made it
 *   GROSS `β·C_m/m`. The SDK still added `long_users · min(1, MMR/m)`, so with users' longs open it quoted short room the program
 *   refuses with 133 `short_dump_cap`. BUG, fixed here. Zero MMR or zero longs already agreed (no credit); C_m 0 with longs
 *   open did not (the program's cap is 0 and refuses every short open; the old SDK cap was the long credit).
 * Lead 3, `l_overlay_x100` :257-274: `t·3/4` in u32 then `as u16`. t <= 65535 so `t·3` < 2^18 is exact in Number; exhaustive over
 *   every t agrees. No bug.
 */
import { describe, expect, it } from "vitest";
import {
  levBurstDecayV22,
  levBurstUpdateV22,
  levBurstVarEffV22,
  levGuardOpenLimitsV22,
  levGuardShortCapOkV22,
  levLOverlayX100V22,
  levShortUsersCapNotionalV22,
} from "../src/abi/lev-guard-limits-v22.js";
import type { LevGuardOpenInputV22 } from "../src/abi/lev-guard-limits-v22.js";
import type { LevAgeBandV22, LevGuardV22 } from "../src/abi/lev-guard-v22.js";
import { PublicKey } from "@solana/web3.js";

// `lgdiff edge` output, scripts/lev-guard-limits-diff (src/ref_.rs = lev_guard_v22.rs @ b7d02011).
const RUST_EDGE = `
decay 4294967295 9007199254740991 0
decay 4294967295 9007199254740992 0
decay 4294967295 9007199254740993 0
decay 4294967295 18446744073709551615 0
decay 4294967295 1511999 2147485068
decay 4294967295 48383999 1
decay 4294967295 48384000 0
decay 4294967295 46872000 1
decay 7 1511999 4
decay 1 0 1
vareff 4294967295 0 0 9007199254740995 0
update 4294967295 0 0 9007199254740995 0 9007199254740995
vareff 4294967295 0 0 18446744073709551615 0
update 4294967295 0 0 18446744073709551615 0 18446744073709551615
vareff 4294967295 18446744073709551615 0 0 1073741823
update 4294967295 18446744073709551615 0 0 4294967295 18446744073709551615
vareff 4000 100 0 50 1000
update 4000 100 0 50 4000 100
vareff 4294967295 9007199254740999 3 9007199254740992 1073741823
update 4294967295 9007199254740999 3 9007199254740992 4294967295 9007199254740999
vareff 4294967295 10 1000 1512009 536871267
update 4294967295 10 1000 1512009 4294967295 10
vareff 5 0 1 0 1
update 5 0 1 0 5 0
vareff 3 0 0 0 0
update 3 0 0 0 3 0
shortcap 0 4 0 0
shortcap 0 0 0 0
shortcap 1000000000 4 0 1000000000
shortcap 1000000000 1 0 100000000
shortcap 1000000000 3 65535 500000000
shortcap 340282366920938463463374607431768211455 4 0 340282366920938463463374607431768211455
shortcap 99 4 0 99
loverlay 65535 65535 65535 1 -1 65535 49151
loverlay 65535 1 65535 1 -1 0 0
loverlay 65535 3 65535 1 -1 0 2
loverlay 65535 65533 65535 1 65535 1 49149
loverlay 1000 800 65535 1 -1 2000 600
loverlay 65535 799 801 1 599 0 599
`;
const BANDS: LevAgeBandV22[] = ["NoOpen", "Day", "Week", "Month", "Mature"];
const rows = (k: string): string[][] =>
  RUST_EDGE.trim()
    .split("\n")
    .map((l) => l.split(" "))
    .filter((r) => r[0] === k)
    .map((r) => r.slice(1));

const USD = 1_000_000n;
const DAY = 216_000n;

function input(over: Partial<LevGuardOpenInputV22> = {}): LevGuardOpenInputV22 {
  const guard = {
    market: new PublicKey(new Uint8Array(32).fill(9)), riskKey: PublicKey.default, t0Slot: 1_000_000n, assetIndex: 0, version: 1, bump: 255, flags: 0,
    mintAuthLive: false, freezeAuthLive: false, roundActive: false, roundLpLong: false, repJDumpBps: 0, repMIndBps: 0, repLCapX100: 0, repNMultBps: 0,
    repSlot: 0n, holderDumpBps: 0, roundKeepBps: 0, touchedN: 0, holderDumpSlot: 0n, pbLastPx: 0n, pbLastSlot: 0n, pbRefPx: 0n, pbRefSlot: 0n,
    pbFreezeUntil: 0n, pbOracleUntil: 0n, frozenLX100: 0, frozenNQ: 0n, navps: 0n, navLastEquity: 0n, navLastIn: 0n, navLastOut: 0n, navPeakCur: 0n,
    navPeakPrev: 0n, navRef: 0n, navBucketStart: 0n, navLastSlot: 0n, roundId: 0n, roundTargetQ: 0n, roundOpenSlot: 0n, burstVarPeakX100: 0,
    burstPeakSlot: 0n, touchedTags: [],
  } as LevGuardV22;
  return {
    guard, guardRequired: true, nowSlot: 1_000_000n + DAY / 2n, lNowX100: 500, nCapQ: 100_000n * USD, priceE6: 1_000_000n, targetPriceE6: 1_000_000n,
    volHasData: false, volVarX100: 0, mmrBps: 500n, engineImrBps: 1_000n, lTierX100: 2_000, collateralDecimals: 6, cM: 100n * USD,
    oiEffLongQ: 0n, oiEffShortQ: 0n, lpEffQ: 0n, ...over,
  };
}

describe("lead 1: burst memory at elapsed > 2^53, u64::MAX and now < peak_slot (lev_guard_v22.rs:347-375 @ b7d02011)", () => {
  it("burst_decay", () => {
    const r = rows("decay");
    expect(r.length).toBe(10);
    for (const [p, e, want] of r) expect(`${p} ${e} ${levBurstDecayV22(Number(p), BigInt(e))}`).toBe(`${p} ${e} ${want}`);
  });
  it("burst_var_eff (a slot behind the peak reads elapsed 0)", () => {
    for (const [p, ps, v, now, want] of rows("vareff"))
      expect(`${p} ${ps} ${v} ${now} ${levBurstVarEffV22(Number(p), BigInt(ps), Number(v), BigInt(now))}`).toBe(`${p} ${ps} ${v} ${now} ${want}`);
  });
  it("burst_update", () => {
    for (const [p, ps, v, now, a, b] of rows("update"))
      expect(levBurstUpdateV22(Number(p), BigInt(ps), Number(v), BigInt(now)).join(" ")).toBe(`${a} ${b}`);
  });
});

describe("lead 2: short cap is gross β·C_m/m (lev_guard_v22.rs:332-335, v16_program.rs:50173 @ b7d02011)", () => {
  it("short_users_cap_notional rows (C_m 0, every band, m_ind clamp, u128::MAX saturation)", () => {
    for (const [cm, b, m, want] of rows("shortcap")) expect(levShortUsersCapNotionalV22(BigInt(cm), BANDS[Number(b)], Number(m))).toBe(BigInt(want));
  });
  it("users' longs give no extra short room: a short above β·C_m/m is refused (133 short_dump_cap) with longs open", () => {
    // Day band: m = 100 %, β = 10 %, C_m = 100 USD -> cap 10 USD. MMR 5 %, users' longs 1 000 USD: the pre-#853 credit was 50 USD.
    const i = input({ oiEffLongQ: 1_000n * USD });
    const lim = levGuardOpenLimitsV22(i);
    expect(lim.band).toBe("Day");
    expect(levGuardShortCapOkV22(lim, i, 0n, -10n * USD)).toBe(true);
    expect(levGuardShortCapOkV22(lim, i, 0n, -10n * USD - 1n)).toBe(false);
    expect(levGuardShortCapOkV22(lim, i, 0n, -20n * USD)).toBe(false);
  });
  it("MMR 0 / longs 0 / C_m 0: the cap is β·C_m/m, and C_m 0 blocks every short as the program does", () => {
    for (const over of [{ mmrBps: 0n, oiEffLongQ: 1_000n * USD }, { oiEffLongQ: 0n }]) {
      const i = input(over);
      const lim = levGuardOpenLimitsV22(i);
      expect(levGuardShortCapOkV22(lim, i, 0n, -10n * USD)).toBe(true);
      expect(levGuardShortCapOkV22(lim, i, 0n, -10n * USD - 1n)).toBe(false);
    }
    const i = input({ cM: 0n, oiEffLongQ: 1_000n * USD });
    expect(levGuardShortCapOkV22(levGuardOpenLimitsV22(i), i, 0n, -1n)).toBe(false);
  });
});

describe("lead 3: l_overlay_x100 m_oracle 3/4 in Number (lev_guard_v22.rs:257-274 @ b7d02011)", () => {
  it("Rust rows", () => {
    for (const [ex, lt, lc, mo, fz, le, want] of rows("loverlay"))
      expect(levLOverlayX100V22(Number(ex), Number(lt), Number(lc), mo === "1", fz === "-1" ? null : Number(fz), Number(le))).toBe(Number(want));
  });
  it("every u16 t: floor(t·3/4) in Number == (t as u32 · 3 / 4) as u16", () => {
    let bad = 0;
    for (let t = 0; t <= 0xffff; t++) {
      const rust = Number((BigInt(t) * 3n) / 4n);
      if (levLOverlayX100V22(0xffff, t, 0xffff, true, null, 0) !== rust) bad++;
    }
    expect(bad).toBe(0);
  });
});
