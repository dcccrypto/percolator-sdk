/**
 * Rescue / cure deposits on a HYBRID market: prepend the permissionless crank.
 *
 * Why (prog #832, round 8, lead call RC16-2): the beta gate sizes a never-refused margin rescue
 * (a trader Deposit, or a CureAndCancelClose deposit) from the STORED mark / target / push. A
 * fresh Pyth read that nobody has cranked yet is outside that span, so a rescue sized to the
 * bound could fall short. Cranking the asset first in the same transaction stores that read.
 *
 * Safety: the crank must never make the deposit fail. A crank can fail for reasons the client
 * cannot rule out (too soon, nothing to do, a stale feed account), and a failed instruction
 * fails the whole transaction. So the crank is kept only when a simulation of
 * `[crank, ...deposit]` succeeds; on any simulation error, throw, or `false`, the plan is the
 * plain deposit. Non-Hybrid markets are returned untouched and are never simulated. The
 * simulation result can go stale before the transaction lands (residual: the same as any
 * client-side simulation).
 *
 * The SDK has no Deposit / Cure instruction builder (only `encodeDepositCollateral` and
 * `encodeCureAndCancelClose`); the app builds the deposit instruction and passes it in.
 */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { encodePermissionlessCrank, type CrankObservationHint } from "../abi/instructions.js";
import { ORACLE_MODE_V22 } from "../abi/v22-wire.js";

/** Inputs for the prepended crank (a tag-5 refresh of the depositor's portfolio). */
export interface HybridRescueCrankV22 {
  programId: PublicKey;
  market: PublicKey;
  /** Signer: the depositor (already a signer of the deposit, so no extra signature). */
  cranker: PublicKey;
  /** The portfolio being rescued / cured. */
  portfolio: PublicKey;
  /** One hint per asset to read; `oracleAccounts` counts that asset's feed accounts below. */
  observations: readonly CrankObservationHint[];
  /** Read-only feed accounts, in the order the observations describe (the Hybrid legs' Pyth accounts). */
  oracleAccounts: readonly PublicKey[];
  /** Slot for the crank's freshness check (default 0n, as `buildRefreshCrankIxV22`). */
  nowSlot?: bigint;
}

/** Simulates a transaction made of these instructions. Resolve `true` only when it succeeds. */
export type SimulateIxsV22 = (ixs: readonly TransactionInstruction[]) => Promise<boolean | { err: unknown }>;

export interface RescueCrankPlanV22 {
  /** Instructions to send, in order. */
  instructions: TransactionInstruction[];
  crankPrepended: boolean;
  /** Why the crank is (not) there. */
  reason: "prepended" | "not-hybrid" | "simulation-failed";
}

/** Build the tag-5 crank instruction (portfolio writable, feed accounts read-only). */
export function buildHybridRescueCrankIxV22(c: HybridRescueCrankV22): TransactionInstruction {
  const want = c.observations.reduce((s, o) => s + o.oracleAccounts, 0);
  if (want !== c.oracleAccounts.length) throw new Error(`observations name ${want} oracle accounts, got ${c.oracleAccounts.length}`);
  return new TransactionInstruction({
    programId: c.programId,
    keys: [
      { pubkey: c.cranker, isSigner: true, isWritable: true },
      { pubkey: c.market, isSigner: false, isWritable: true },
      { pubkey: c.portfolio, isSigner: false, isWritable: true },
      ...c.oracleAccounts.map((pubkey) => ({ pubkey, isSigner: false, isWritable: false })),
    ],
    data: Buffer.from(encodePermissionlessCrank({ nowSlot: c.nowSlot ?? 0n, observations: [...c.observations] })),
  });
}

/**
 * Plan a rescue or cure deposit: on a Hybrid market, prepend the crank when a simulation of
 * crank + deposit succeeds; otherwise return the deposit alone. Never throws because of the
 * crank (a bad crank description or a failing simulator both fall back to the plain deposit).
 *
 * @param oracleMode  `ORACLE_MODE_V22` byte of the asset (1 = Hybrid).
 * @param depositIxs  The deposit (or cure) instruction(s), unchanged.
 * @param crank       The crank to prepend.
 * @param simulate    Simulation of an instruction list (e.g. `connection.simulateTransaction`).
 * @example
 * ```ts
 * const plan = await planRescueDepositV22(ORACLE_MODE_V22.Hybrid, [depositIx], crank, async (ixs) => (await sim(ixs)).value.err === null);
 * ```
 */
export async function planRescueDepositV22(
  oracleMode: number,
  depositIxs: readonly TransactionInstruction[],
  crank: HybridRescueCrankV22,
  simulate: SimulateIxsV22,
): Promise<RescueCrankPlanV22> {
  const plain = [...depositIxs];
  if (oracleMode !== ORACLE_MODE_V22.Hybrid) return { instructions: plain, crankPrepended: false, reason: "not-hybrid" };
  try {
    const withCrank = [buildHybridRescueCrankIxV22(crank), ...plain];
    const r = await simulate(withCrank);
    const ok = r === true || (typeof r === "object" && r !== null && (r.err === null || r.err === undefined));
    if (ok) return { instructions: withCrank, crankPrepended: true, reason: "prepended" };
  } catch {
    /* fall through to the plain deposit */
  }
  return { instructions: plain, crankPrepended: false, reason: "simulation-failed" };
}
