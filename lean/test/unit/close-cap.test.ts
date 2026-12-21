import { describe, it, expect } from "vitest";
import { legCloseCapU64 } from "../../src/index.js";

// mirrors Kernels.lean legCloseCapU64 (a653dcf)
describe("legCloseCapU64", () => {
  it("0 for an empty leg or a side with no oi / raw", () => {
    expect(legCloseCapU64(0n, 5n, 5n)).toBe(0n);
    expect(legCloseCapU64(5n, 0n, 5n)).toBe(0n);
    expect(legCloseCapU64(5n, 5n, 0n)).toBe(0n);
  });
  it("oi == raw: min(rawBasis, oi)", () => {
    expect(legCloseCapU64(40n, 100n, 100n)).toBe(40n);
    expect(legCloseCapU64(100n, 100n, 100n)).toBe(100n);
  });
  it("ADL-reduced side: floor(raw * oi / rawSide)", () => {
    expect(legCloseCapU64(100_000_000n, 60_000_000n, 100_000_000n)).toBe(60_000_000n);
    expect(legCloseCapU64(2n, 3n, 5n)).toBe(1n);
    expect(legCloseCapU64(1n, 3n, 5n)).toBe(0n);
  });
  it("never above oi", () => { expect(legCloseCapU64(100n, 10n, 5n)).toBe(10n); });
});
