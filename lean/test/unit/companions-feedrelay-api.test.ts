import { describe, it, expect } from "vitest";
import * as sdk from "../../src/index.js";

const fr = sdk.companions.feedRelay as Record<string, unknown>;

describe("feedRelay client API after the r16 re-vendor", () => {
  it("fundingGapBound is intentionally absent (removed upstream in companions 934478cc); no alias carries the deleted claim", () => {
    expect("fundingGapBound" in fr).toBe(false);
  });
  it("fundingHeartbeatLandings is the related surviving function: floor(slots / holdSlots), 0 when holdSlots is 0", () => {
    const f = fr.fundingHeartbeatLandings as (slots: bigint, maxStaleness: bigint) => bigint;
    const hold = fr.holdSlots as (maxStaleness: bigint) => bigint;
    expect(typeof f).toBe("function");
    for (const ms of [150n, 400n, 1000n, 100_000n]) {
      const h = hold(ms);
      expect(h).toBeGreaterThan(0n);
      expect(f(10n * h + 3n, ms)).toBe(10n);
      expect(f(h - 1n, ms)).toBe(0n);
    }
    expect(hold(0n)).toBe(0n);
    expect(f(123_456n, 0n)).toBe(0n);
  });
});
