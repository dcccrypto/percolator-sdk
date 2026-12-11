// The three hyperp InitMarket sims targeted the v12 program ESa89…, which has no account on
// devnet (simulate: ProgramAccountNotFound). Pointed at the live v2.2 wrapper they still fail in
// the rc23 (a901ab01, src/v16_program.rs) handler:
//   init-sim-hyperp.mjs       slab not a signer → ExpectedSigner (6), expect_signer :18578
//   init-sim-hyperp-v2.mjs    maxAccounts 256 > WRAPPER_MAX_PORTFOLIO_ASSETS 4 (:1051) → 14 (:18584, return :18592);
//                             96,760 B slab is no v2.2 market size (v17MarketAccountLen(1..4) ≤ 10,650)
//   init-sim-hyperp-real.mjs  same 14; slab size SLAB_TIERS_V12_19.small (96,784 B)
// On any cluster they send the 203 B v17 body (the v12 shim drops their v12 fields), not the
// 304 / 370 B v12 payload they print as expected, so no v12 program decodes them either.
// v2.2 markets are created with encodeInitMarket(InitMarketV17Args) and v17MarketAccountLen.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "..");
const V12_INIT_SIMS = [
  "scripts/init-sim-hyperp.mjs",
  "scripts/init-sim-hyperp-v2.mjs",
  "scripts/init-sim-hyperp-real.mjs",
];

describe("v12 hyperp InitMarket sims are gone (dead program id, rc23 rejects their InitMarket)", () => {
  for (const f of V12_INIT_SIMS) {
    it(`${f} is not shipped`, () => {
      expect(existsSync(resolve(root, f))).toBe(false);
    });
  }

  it("scripts/config.mjs stays (other scripts import it)", () => {
    expect(existsSync(resolve(root, "scripts/config.mjs"))).toBe(true);
  });
});
