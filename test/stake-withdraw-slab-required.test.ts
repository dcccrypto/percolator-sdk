/**
 * GH#425: `withdrawAccounts` must not build a Withdraw without the pool's wrapper market (`slab`).
 *
 * percolator-stake fix/v22-stake-310-313-combined (#319, GH#315) refuses a mode-0 (legacy / FEE_ONLY) Withdraw
 * that omits the slab at [10] with NotEnoughAccountKeys (`book_terminal_surplus_before_pricing`), whether the market
 * is live, resolved or a CloseSlab tombstone (the tombstone is accepted there via `slab_is_closed_tombstone`,
 * GH#309). FIRST_LOSS already requires it. So a 10-account list is never valid; the builder throws instead of
 * emitting one.
 */
import { describe, it, expect } from "vitest";
import { Keypair } from "@solana/web3.js";
import { withdrawAccounts } from "../src/solana/stake.js";

const pk = () => Keypair.generate().publicKey;

describe("GH#425: withdrawAccounts requires slab", () => {
  const base = { user: pk(), pool: pk(), userLpAta: pk(), lpMint: pk(), vault: pk(), userCollateralAta: pk(), vaultAuth: pk(), depositPda: pk() };

  for (const riskMode of [undefined, 0, 2] as const) {
    it(`riskMode ${String(riskMode)}: omitting slab throws a clear error (stake refuses NotEnoughAccountKeys)`, () => {
      const a = { ...base, riskMode } as unknown as Parameters<typeof withdrawAccounts>[0];
      expect(() => withdrawAccounts(a)).toThrow(/withdrawAccounts: slab \(pool\.slab/);
    });
    it(`riskMode ${String(riskMode)}: with slab it is the 11-account list, slab read-only at [10]`, () => {
      const slab = pk();
      const keys = withdrawAccounts({ ...base, riskMode, slab });
      expect(keys).toHaveLength(11);
      expect(keys[10]).toEqual({ pubkey: slab, isSigner: false, isWritable: false });
    });
  }

  it("FIRST_LOSS without slab still throws", () => {
    const a = { ...base, riskMode: 1, wrapperProgram: pk() } as unknown as Parameters<typeof withdrawAccounts>[0];
    expect(() => withdrawAccounts(a)).toThrow(/slab/);
  });

});
