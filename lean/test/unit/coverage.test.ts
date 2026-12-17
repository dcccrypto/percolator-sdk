import { describe, it, expect } from "vitest";
import { CORE_OPS, IX, LeanClient, upstream } from "../../src/index.js";

describe("Core op coverage table", () => {
  it("has exactly one row per Core opcode of the deployed ABI (21)", () => {
    expect(CORE_OPS.map((r) => r.op).sort((a, b) => a - b)).toEqual(Object.values(IX).sort((a, b) => a - b));
    expect(CORE_OPS.map((r) => r.name).sort()).toEqual(Object.keys(IX).sort());
  });
  it("every row names an encoder that exists in the vendored upstream module", () => {
    for (const r of CORE_OPS) expect(typeof (upstream as Record<string, unknown>)[r.encoder], `${r.name} -> ${r.encoder}`).toBe("function");
  });
  it("every client method a row names exists on LeanClient", () => {
    for (const r of CORE_OPS) for (const m of r.client) expect(typeof (LeanClient.prototype as unknown as Record<string, unknown>)[m], `${r.name} -> ${m}`).toBe("function");
  });
  it("op 8/9/24/25 are reachable from the client only through the InsuranceModule pools (they are CPI targets of the module)", () => {
    const via = Object.fromEntries(CORE_OPS.map((r) => [r.name, r.via]));
    expect([via.DepositInsurance, via.WithdrawInsurance, via.DepositBuffer, via.WithdrawBuffer]).toEqual(["insurance_module CPI", "insurance_module CPI", "insurance_module CPI", "insurance_module CPI"]);
  });
});
