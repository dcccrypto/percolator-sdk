/**
 * v2.2 in-transaction OPEN gate: the trailing read-only "spot proof".
 *
 * Source of truth: wrapper branch `jobgate/open-gate-1209`: `src/depth_src_v22.rs` (`spot_proof_pool_accounts`, `SPOT_GATE_BPS`,
 * `PYTH_SOL_USD_PUSH_FEED`, `WSOL_MINT`) and `src/v16_program.rs` (`spot_proof_split`, `read_spot_proof_inner`, errors 162 / 163).
 *
 * On a market whose depth-source pin ({@link decodeDepthSourceV22}) is ACTIVE, every opening TradeCpi (10), EvictAndTradeCpi (119),
 * BatchTradeCpi (67), TradeNoCpi and BatchTradeNoCpi carries `[pool, baseVault, quoteVault, (Pyth SOL/USD push feed when the pin is
 * WSOL-quoted), depthSource]`, all read-only, AFTER any matcher tail and BEFORE an optional LevGuard (which stays the last account).
 * Without it an opening fill fails Custom(162) `SpotGateUnavailable`; with spot more than {@link SPOT_GATE_BPS_V22} from the mark,
 * Custom(163) `SpotMarkDivergence`. Exits never need it.
 *
 * @module v22-spot-gate
 */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { AccountMeta } from "@solana/web3.js";
import { deriveDepthSourceV22 } from "./v22-depth-source.js";
import type { DepthSourceV22 } from "./v22-depth-source.js";

/** `depth_src_v22::SPOT_GATE_BPS`: an open books only while `|spot - mark| <= 50 bps`. */
export const SPOT_GATE_BPS_V22 = 50;
/** `depth_src_v22::SPOT_PYTH_MAX_AGE_SECS`: the Pyth SOL/USD push feed of a WSOL-quoted pin may be at most this old. */
export const SPOT_PYTH_MAX_AGE_SECS_V22 = 60;
/** `depth_src_v22::PYTH_SOL_USD_PUSH_FEED`: the only accepted SOL/USD conversion account (Pyth shard-0 push feed). */
export const PYTH_SOL_USD_PUSH_FEED_V22 = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
/** `depth_src_v22::PYTH_SOL_USD_FEED_ID`: Pyth SOL/USD feed id (32 bytes). */
export const PYTH_SOL_USD_FEED_ID_V22: Uint8Array = Uint8Array.from(
  Buffer.from("ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d", "hex"),
);
/** `depth_src_v22::WSOL_MINT`: wrapped SOL. */
export const WSOL_MINT_V22 = new PublicKey("So11111111111111111111111111111111111111112");

function ro(pubkey: PublicKey): AccountMeta {
  return { pubkey, isSigner: false, isWritable: false };
}

/**
 * The spot-proof accounts a trade on `market` must carry.
 *
 * @param programId  Wrapper program id.
 * @param market     Market (slab) account.
 * @param pin        The decoded depth-source pin of `market`.
 * @returns `[pool, baseVault, quoteVault, (Pyth feed if pin.quoteMint is WSOL), depthSourcePda]`, all read-only; `null` when the pin is not active.
 * @example
 * ```ts
 * const tail = spotProofTailV22(programId, market, decodeDepthSourceV22(pinAccount.data));
 * const ix2 = withSpotProofTailV22(ix, tail, levGuardLast);
 * ```
 */
export function spotProofTailV22(programId: PublicKey, market: PublicKey, pin: DepthSourceV22): AccountMeta[] | null {
  if (!pin.active) return null;
  const metas = [ro(pin.pool), ro(pin.baseVault), ro(pin.quoteVault)];
  if (pin.quoteMint.equals(WSOL_MINT_V22)) metas.push(ro(PYTH_SOL_USD_PUSH_FEED_V22));
  metas.push(ro(deriveDepthSourceV22(programId, market)[0]));
  return metas;
}

/**
 * Insert a spot-proof tail into a trade instruction.
 *
 * @param ix           The trade instruction (not mutated).
 * @param tail         From {@link spotProofTailV22}; `null` / empty returns `ix` itself.
 * @param levGuardLast `true` when the last account of `ix` is a LevGuard: the tail goes before it; otherwise it is appended.
 * @returns A new instruction with the tail inserted.
 * @example
 * ```ts
 * const out = withSpotProofTailV22(ix, tail, true); // [..., matcherTail, ...tail, levGuard]
 * ```
 */
export function withSpotProofTailV22(ix: TransactionInstruction, tail: readonly AccountMeta[] | null, levGuardLast: boolean): TransactionInstruction {
  if (!tail || tail.length === 0) return ix;
  const keys = ix.keys.slice();
  keys.splice(levGuardLast ? Math.max(keys.length - 1, 0) : keys.length, 0, ...tail);
  return new TransactionInstruction({ keys, programId: ix.programId, data: ix.data });
}
