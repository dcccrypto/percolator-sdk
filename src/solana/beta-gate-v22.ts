/**
 * prog dev-gate / beta-gate (the `devnet,beta-gate` wrapper build): the per-market record `["beta_market", market]`.
 *
 * CloseSlab on a beta-gate wrapper pops the LAST account of the instruction (`beta_gate_pre`, CloseSlab class), checks it
 * is this market's record and that it no longer holds the creation bond (BetaGateRelease, tag 127 op 6, settles it), and
 * hands the handler the rest. A missing or misplaced record refuses with Custom(145) (`BetaGateInvalid`); an unsettled
 * bond with Custom(152). So the record goes after every other CloseSlab account, aux tail included, whether CloseSlab is
 * sent directly (tag 13) or through stake AdminCloseSlab (stake tag 30, which forwards `accounts[10..]` since stake #356).
 * A plain-devnet / mainnet wrapper does not pop it: do not append it there (it would be read as an aux account and ignored,
 * but the transaction gets bigger for nothing).
 *
 * @module beta-gate-v22
 */
import { PublicKey } from "@solana/web3.js";
import type { AccountMeta } from "@solana/web3.js";

/** Seed of the per-market beta-gate record (prog `beta_gate_v22::MARKET_SEED`). */
export const BETA_GATE_MARKET_SEED_V22 = "beta_market";

/**
 * Derive `["beta_market", market]` under the wrapper program.
 *
 * @param programId  Wrapper program id.
 * @param market     Market account.
 * @returns `[pda, bump]`.
 * @example
 * ```ts
 * const [rec] = deriveBetaGateMarketRecordV22(wrapperProgram, market);
 * ```
 */
export function deriveBetaGateMarketRecordV22(programId: PublicKey, market: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from(BETA_GATE_MARKET_SEED_V22), market.toBuffer()], programId);
}

/**
 * The read-only meta CloseSlab needs LAST on a beta-gate wrapper.
 *
 * @param programId  Wrapper program id.
 * @param market     Market account.
 * @returns `{ pubkey: ["beta_market", market], isSigner: false, isWritable: false }`.
 * @example
 * ```ts
 * keys.push(betaGateCloseSlabMetaV22(wrapperProgram, market));
 * ```
 */
export function betaGateCloseSlabMetaV22(programId: PublicKey, market: PublicKey): AccountMeta {
  return { pubkey: deriveBetaGateMarketRecordV22(programId, market)[0], isSigner: false, isWritable: false };
}
