/**
 * v2.2 in-transaction OPEN/CLOSE gate: the trailing read-only "spot proof".
 *
 * Source of truth: wrapper branch `jobgate/open-gate-1209`: `src/depth_src_v22.rs` (`spot_proof_pool_accounts`, `SPOT_GATE_BPS`,
 * `PYTH_SOL_USD_PUSH_FEED`, `WSOL_MINT`) and `src/v16_program.rs` (`spot_proof_split`, `read_spot_proof_inner`, errors 162 / 163).
 *
 * On a market whose depth-source pin ({@link decodeDepthSourceV22}) is ACTIVE, every user-chosen open AND every user-chosen
 * close/reduce carries `[pool, baseVault, quoteVault, (Pyth SOL/USD push feed when the pin is WSOL-quoted), depthSource]`, all
 * read-only: TradeCpi (10), EvictAndTradeCpi (119), BatchTradeCpi (67), TradeNoCpi, BatchTradeNoCpi and RebalanceReduce (44).
 * For tags 10/119/67 and the NoCpi trades the tail goes AFTER any matcher tail and BEFORE an optional LevGuard (which stays the
 * last account). RebalanceReduce (44) has no LevGuard: the tail is appended after its 3 fixed accounts `[owner, market, portfolio]`
 * ({@link buildRebalanceReduceIxV22}; use `levGuardLast = false` with {@link withSpotProofTailV22}).
 * Without it a trade on a pinned market fails Custom(162) `SpotGateUnavailable` (opens and closes alike); an open with spot more
 * than {@link SPOT_GATE_BPS_V22} from the mark gets Custom(163) `SpotMarkDivergence`; a close that would book better than the
 * pinned spot by more than that (or while the target lags on the closer's favourable side) gets Custom(104) `PriceBandPinned`
 * until the mark catches up. Liquidation, ADL and other forced closes never need the tail.
 *
 * @module v22-spot-gate
 */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { AccountMeta } from "@solana/web3.js";
import { encodeRebalanceReduce } from "./instructions.js";
import type { RebalanceReduceArgs } from "./instructions.js";
import { deriveDepthSourceV22 } from "./v22-depth-source.js";
import type { DepthSourceV22 } from "./v22-depth-source.js";

/** `depth_src_v22::SPOT_GATE_BPS`: an open books only while `|spot - mark| <= 30 bps`. */
export const SPOT_GATE_BPS_V22 = 30;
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
 * The spot-proof accounts an open or user-chosen close (incl. RebalanceReduce tag 44) on `market` must carry.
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
 * Insert a spot-proof tail into a trade / close instruction (opens, user closes, RebalanceReduce tag 44).
 *
 * @param ix           The trade instruction (not mutated).
 * @param tail         From {@link spotProofTailV22}; `null` / empty returns `ix` itself.
 * @param levGuardLast `true` when the last account of `ix` is a LevGuard: the tail goes before it; otherwise it is appended.
 *                     RebalanceReduce (tag 44) never has a LevGuard: pass `false`.
 * @returns A new instruction with the tail inserted.
 * @example
 * ```ts
 * const out = withSpotProofTailV22(ix, tail, true); // [..., matcherTail, ...tail, levGuard]
 * // close on a pinned market, tag 44: [owner, market, portfolio, ...tail]
 * const reduce = withSpotProofTailV22(rebalanceReduceIx, tail, false);
 * ```
 */
export function withSpotProofTailV22(ix: TransactionInstruction, tail: readonly AccountMeta[] | null, levGuardLast: boolean): TransactionInstruction {
  if (!tail || tail.length === 0) return ix;
  const keys = ix.keys.slice();
  keys.splice(levGuardLast ? Math.max(keys.length - 1, 0) : keys.length, 0, ...tail);
  return new TransactionInstruction({ keys, programId: ix.programId, data: ix.data });
}

/** Inputs of {@link buildRebalanceReduceIxV22}. */
export interface RebalanceReduceIxParamsV22 {
  /** Wrapper program id. */
  programId: PublicKey;
  /** The portfolio owner (signer). */
  owner: PublicKey;
  /** Market (slab) account. */
  market: PublicKey;
  /** The owner's portfolio account. */
  portfolio: PublicKey;
  /** Tag 44 arguments. */
  args: RebalanceReduceArgs;
  /** From {@link spotProofTailV22}; required on a market with an ACTIVE depth-source pin, `null` / omitted otherwise. */
  spotProofTail?: readonly AccountMeta[] | null;
}

/**
 * Build a RebalanceReduce (tag 44) instruction with the optional close spot-proof tail.
 *
 * @param p  See {@link RebalanceReduceIxParamsV22}.
 * @returns `[owner (signer), market, portfolio, ...spotProofTail]`; the tail is read-only and appended at the end (no LevGuard on tag 44).
 * @example
 * ```ts
 * const tail = spotProofTailV22(programId, market, decodeDepthSourceV22(pinAccount.data));
 * const ix = buildRebalanceReduceIxV22({ programId, owner, market, portfolio, args, spotProofTail: tail });
 * ```
 */
export function buildRebalanceReduceIxV22(p: RebalanceReduceIxParamsV22): TransactionInstruction {
  const base = new TransactionInstruction({
    programId: p.programId,
    data: Buffer.from(encodeRebalanceReduce(p.args)),
    keys: [
      { pubkey: p.owner, isSigner: true, isWritable: false },
      { pubkey: p.market, isSigner: false, isWritable: true },
      { pubkey: p.portfolio, isSigner: false, isWritable: true },
    ],
  });
  return withSpotProofTailV22(base, p.spotProofTail ?? null, false);
}
