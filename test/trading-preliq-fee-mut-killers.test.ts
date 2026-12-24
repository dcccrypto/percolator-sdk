// Killers for mutants of src/math/trading.ts that survived
// `vitest run test/trading-*.test.ts` + `tsx test/trading.test.ts` at 34ee809.
// Each case names the mutant it kills; all values are the base (34ee809) outputs.
import { describe, it, expect } from "vitest";
import {
  computePreTradeLiqPrice,
  computeFeeSplit,
  computeRequiredMargin,
} from "../src/math/trading";

describe("computePreTradeLiqPrice", () => {
  it("zero oracle is 0 for a short too, not the clamped-entry liq price (kills: drop oracle==0 guard)", () => {
    // Without the guard the short entry clamps to 1 and the UI would show 952_381.
    expect(computePreTradeLiqPrice(0n, 1_000_000n, 1_000_000n, 500n, 30n, "short")).toBe(0n);
    expect(computePreTradeLiqPrice(0n, 1_000_000n, 1_000_000n, 500n, 30n, "long")).toBe(0n);
  });

  it("fee adjustment floors oracle*feeBps/10000 (kills: fee adjust rounds up)", () => {
    // 1_000_001 * 30 / 10000 = 3000.003 -> 3000 (ceil would give 3001)
    // long:  entry 1_003_001; (1_003_001 - 100_000) * 10000 / 9500  = 950_527
    expect(computePreTradeLiqPrice(1_000_001n, 100_000n, 1_000_000n, 500n, 30n, "long")).toBe(950_527n);
    // short: entry   997_001; (997_001 + 100_000) * 10000 / 10500 = 1_044_762
    expect(computePreTradeLiqPrice(1_000_001n, 100_000n, 1_000_000n, 500n, 30n, "short")).toBe(1_044_762n);
  });
});

describe("computeFeeSplit", () => {
  it("lpBps 0 alone is not the legacy all-zero case (kills: legacy && -> ||)", () => {
    expect(computeFeeSplit(100n, { lpBps: 0n, protocolBps: 5000n, creatorBps: 5000n })).toEqual([0n, 50n, 50n]);
  });

  it("rejects a negative protocol or creator share even when the sum is 10000 (kills: drop protocolBps < 0)", () => {
    expect(() => computeFeeSplit(100n, { lpBps: 11000n, protocolBps: -1000n, creatorBps: 0n })).toThrow(/non-negative/);
    expect(() => computeFeeSplit(100n, { lpBps: 11000n, protocolBps: 0n, creatorBps: -1000n })).toThrow(/non-negative/);
  });
});

describe("computeRequiredMargin", () => {
  it("multiplies before dividing (kills: (notional / 10000) * bps)", () => {
    // 15_000 * 1000 / 10000 = 1500; divide-first gives 1 * 1000 = 1000
    expect(computeRequiredMargin(15_000n, 1000n)).toBe(1500n);
  });

  it("1x leverage (10000 bps) requires the full notional (kills: (notional / 10000) * bps)", () => {
    expect(computeRequiredMargin(12_345n, 10000n)).toBe(12_345n);
  });
});
