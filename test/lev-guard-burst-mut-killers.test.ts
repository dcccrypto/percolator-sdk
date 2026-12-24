/**
 * Mutant killers for levObservePriceV22 (src/abi/lev-guard-limits-v22.ts): 13 hand mutants of the band edges, trip
 * combination and freeze / m_oracle bookkeeping survived the branches / diff / perm-proof tests; the 600-vector parity
 * table in lev-guard-limits-v22.test.ts kills 10 of them, but the hour edge (`>` 3 000), the 4σ edge and the freeze
 * `max` survived every existing test. Each case pins
 * percolator-prog feat/v22-rc23-2026-10-22 `src/lev_guard_v22.rs` observe_price (lines at 37045813; the function is
 * unchanged since 02524b05). A missed breaker makes the app quote more leverage than the program allows; a spurious
 * one blocks trades it accepts.
 */
import { describe, expect, it } from "vitest";
import { levObservePriceV22 } from "../src/abi/lev-guard-limits-v22.js";
import type { LevPriceBandV22 } from "../src/abi/lev-guard-limits-v22.js";

const HOUR = 9_000n;
const DAY = 216_000n;

describe("observe_price (lev_guard_v22.rs:421-460)", () => {
  const band = (o: Partial<LevPriceBandV22> = {}): LevPriceBandV22 => ({ lastPx: 100n, lastSlot: 10n, refPx: 100n, refSlot: 10n, freezeUntil: 0n, oracleUntil: 0n, ...o });

  it("sample breaker is strict > 1 000 bps (:436), measured against the last price", () => {
    expect(levObservePriceV22(band(), 110n, 20n, null).trip).toBe("None"); // exactly 1 000 bps
    expect(levObservePriceV22(band(), 111n, 20n, null).trip).toBe("Breaker"); // 1 100 bps vs last 100
    expect(levObservePriceV22(band(), 90n, 20n, null).trip).toBe("None"); // |−10|/100 = 1 000
  });
  it("hour breaker is strict > 3 000 bps vs the 1-h reference, alone (:434, :436 `||`)", () => {
    // last 125 (sample 400-480 bps), ref 100: hour 3 000 = no trip, 3 100 = breaker.
    expect(levObservePriceV22(band({ lastPx: 125n }), 130n, 20n, null).trip).toBe("None");
    expect(levObservePriceV22(band({ lastPx: 125n }), 131n, 20n, null).trip).toBe("Breaker");
  });
  it("sigma freeze is strict > 4·σ (:439)", () => {
    expect(levObservePriceV22(band(), 103n, 20n, 75n).trip).toBe("None"); // 300 == 4·75
    expect(levObservePriceV22(band(), 103n, 20n, 74n).trip).toBe("Freeze"); // 300 > 296
  });
  it("a breaker sets freeze for 1 h and m_oracle for 1 d from now (:445-446)", () => {
    const r = levObservePriceV22(band(), 111n, 20n, null);
    expect(r.band.freezeUntil).toBe(20n + HOUR);
    expect(r.band.oracleUntil).toBe(20n + DAY);
  });
  it("a sigma freeze sets freeze only, never m_oracle (:448-450)", () => {
    const r = levObservePriceV22(band(), 103n, 20n, 50n);
    expect(r.trip).toBe("Freeze");
    expect(r.band.freezeUntil).toBe(20n + HOUR);
    expect(r.band.oracleUntil).toBe(0n);
  });
  it("a trip never shortens a longer freeze / m_oracle already in force (core::cmp::max, :445-449)", () => {
    const b = band({ freezeUntil: 50_000n, oracleUntil: 900_000n });
    const br = levObservePriceV22(b, 111n, 20n, null).band;
    expect(br.freezeUntil).toBe(50_000n);
    expect(br.oracleUntil).toBe(900_000n);
    expect(levObservePriceV22(b, 103n, 20n, 50n).band.freezeUntil).toBe(50_000n);
  });
  it("every sample (trip or not) moves last_px / last_slot (:453-454)", () => {
    expect(levObservePriceV22(band(), 105n, 20n, null).band).toMatchObject({ lastPx: 105n, lastSlot: 20n, refPx: 100n, refSlot: 10n });
    expect(levObservePriceV22(band(), 111n, 30n, null).band).toMatchObject({ lastPx: 111n, lastSlot: 30n });
  });
});
