// The four v12 resolve/close/finalize probes hand-built wire that percolator-prog
// rc23 (a901ab01, src/v16_program.rs) cannot decode or rejects in the handler:
//   probe-resolve-live.ts  tag 19, 1 B data      (ResolveMarket needs 17 B, :10833)
//   probe-resolve2.ts      encodeResolveMarket() with no args → TypeError before any ix
//   probe-close-account.ts encodeCloseAccount({userIdx}) → encU64 throws; [2] = vault, not a
//                          portfolio (:23169); tags 21/22/23 have no decode arm (:11591)
//   finalize-market.ts     tag 41 (=WithdrawInsurance, labelled TopUpInsurance) 9 B vs 17 B
//                          (:11059); tag 57 9 B vs 35 B (:11062); tag 16 no decode arm
// They hardcode the retired v12 program ESa89… and exit 0 on failure. v2.2 resolve and close
// go through encodeResolveMarket / ACCOUNTS_RESOLVE_MARKET and planCloseSlabAttempt.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "..");
const V12_PROBES = [
  "scripts/probe-resolve-live.ts",
  "scripts/probe-resolve2.ts",
  "scripts/probe-close-account.ts",
  "scripts/finalize-market.ts",
];

describe("v12 resolve/close probes are gone (rc23 rejects every instruction they build)", () => {
  for (const f of V12_PROBES) {
    it(`${f} is not shipped`, () => {
      expect(existsSync(resolve(root, f))).toBe(false);
    });
  }

  it("scripts/pda.mjs stays for its live importers", () => {
    expect(existsSync(resolve(root, "scripts/pda.mjs"))).toBe(true);
    expect(readFileSync(resolve(root, "scripts/inspect-slab.ts"), "utf8")).toContain("./pda.mjs");
  });
});
