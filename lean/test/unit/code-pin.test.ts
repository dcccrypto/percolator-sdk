import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { DEFAULT_CODE_PIN, codePinFromJson, codeMatches, LEAN_CODE, LEAN_REV, LEAN_PROGRAMS } from "../../src/index.js";

const elf = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255);
const table = (seed: number) => Object.fromEntries(LEAN_PROGRAMS.map((p, i) => { const b = elf(100 + i, seed + i); return [p, { len: b.length, sha256: createHash("sha256").update(b).digest("hex") }]; }));

describe("code pin override (Core a653dcf runs different ELFs than the vendored d8dee78 table)", () => {
  it("the default is the vendored table, untouched", () => {
    expect(DEFAULT_CODE_PIN.rev).toBe(LEAN_REV); expect(DEFAULT_CODE_PIN.code).toBe(LEAN_CODE);
  });
  it("a configured pin replaces it entirely: matches its own ELFs, refuses the d8dee78 ones by length/hash", () => {
    const pin = codePinFromJson({ rev: "a653dcf", code: table(7) });
    expect(pin.rev).toBe("a653dcf");
    LEAN_PROGRAMS.forEach((p, i) => { expect(codeMatches(pin, p, elf(100 + i, 7 + i))).toBe(true); expect(codeMatches(pin, p, elf(100 + i, 8 + i))).toBe(false); expect(codeMatches(pin, p, elf(99 + i, 7 + i))).toBe(false); });
    expect(codeMatches(DEFAULT_CODE_PIN, "percolator", elf(113_544, 1))).toBe(false);
  });
  it("the sha256 in the pin is real sha256 (known vector: empty input)", () => {
    const empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    const pin = codePinFromJson({ rev: "a653dcf", code: Object.fromEntries(LEAN_PROGRAMS.map((p) => [p, { len: 0 + 1, sha256: empty }])) });
    expect(pin.code.percolator.sha256).toBe(empty);
    const one = new Uint8Array(1), h = createHash("sha256").update(one).digest("hex");
    const p2 = codePinFromJson({ rev: "a653dcf", code: Object.fromEntries(LEAN_PROGRAMS.map((p) => [p, { len: 1, sha256: h }])) });
    expect(codeMatches(p2, "oracle_adapter", one)).toBe(true);
  });
  it("rejects: a missing program, an unknown program or field, a bad rev, a bad hash, a bad length", () => {
    const ok = table(1);
    const without = { ...ok }; delete (without as Record<string, unknown>).reward_module;
    expect(() => codePinFromJson({ rev: "a653dcf", code: without })).toThrow(/"reward_module" is missing/);
    expect(() => codePinFromJson({ rev: "a653dcf", code: { ...ok, extra: { len: 1, sha256: "0".repeat(64) } } })).toThrow(/unknown program "extra"/);
    expect(() => codePinFromJson({ rev: "a653dcf", code: ok, more: 1 })).toThrow(/unknown field "more"/);
    expect(() => codePinFromJson({ rev: "HEAD", code: ok })).toThrow(/rev must be a git commit/);
    expect(() => codePinFromJson({ rev: "a653dcf", code: { ...ok, percolator: { len: 5, sha256: "xyz" } } })).toThrow(/percolator.sha256/);
    expect(() => codePinFromJson({ rev: "a653dcf", code: { ...ok, percolator: { len: 0, sha256: "0".repeat(64) } } })).toThrow(/percolator.len/);
    expect(() => codePinFromJson(null)).toThrow(/expected an object/);
  });
});
