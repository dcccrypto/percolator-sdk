/**
 * Closing in pieces, for a holder whose full close Core refuses with 107 or 108 (docs/risk-spec-2.11.md "Outside the risk window").
 * A full close is one order (client/risk-exit.ts `buildExit`). If the LP has to take contracts over for it, the LP needs initial margin
 * (else 107) and money for the fee (else 108). Past the risk window it can lack them. A smaller order needs less, and one that the LP
 * can close itself needs none, so a holder can often leave in pieces; not always: then the outcome is `stop: "refused"`, and the
 * holder waits for the other side, a price move or a deposit. 107 / 108 can also mean that the holder is broke (Core Liquidate).
 * This helper does nothing else: it stops at any other refusal, and it sends only what `build(qty)` returns, so it opens no position.
 *
 * Pure orchestration: the caller supplies `build(qty)` (client/risk-exit.ts `buildExit`, qty = MAXQ for the whole leg),
 * `send(ixs)` and `legQty()` (the holder's raw leg size now, 0 when flat). The chain decides every step.
 */
import type { TransactionInstruction } from "@solana/web3.js";

export const CORE_IM_REFUSED = 107, CORE_FEE_REFUSED = 108;
/** Fractions (bps of the leg still open) tried after a refused full close, largest first. */
export const SPLIT_LADDER_BPS = [9000n, 5000n, 2500n, 1000n] as const;
export const MAX_ROUNDS = 4;
const MAXQ = (1n << 64n) - 1n;

export type SendResult = { landed: boolean; code: number | null };
export interface ExitDeps {
  build(qty: bigint): Promise<{ ixs: TransactionInstruction[] }>;
  send(ixs: TransactionInstruction[]): Promise<SendResult>;
  legQty(): Promise<bigint>;
  /** the contracts that the leg is worth now (client/risk-exit.ts `worthOf`), from which the pieces are cut. Less than `legQty` on a side that a
   *  liquidation has cut: without it every piece could be as large as the refused order there */
  worthQty?(): Promise<bigint>;
}
export interface ExitStepLog { qty: "full" | bigint; landed: boolean; code: number | null }
export interface ExitOutcome {
  /** the holder's leg is gone */ flat: boolean;
  /** units left (0 when flat) */ remaining: bigint;
  /** why it stopped when not flat: "refused" (a 107 / 108 ladder ran out, or MAX_ROUNDS ran out after earlier rounds landed part of the leg: wait for the opposite side, a mark move or a top-up; `steps` tells which) or "other" (a refusal this helper does not handle) */
  stop: "flat" | "refused" | "other" | "nothing-to-exit";
  steps: ExitStepLog[];
}
export const isHandOffRefusal = (code: number | null) => code === CORE_IM_REFUSED || code === CORE_FEE_REFUSED;

/** The qty ladder for a leg of `leg` raw units: each rung at least 1 and strictly below the leg, no duplicates. */
export function splitLadder(leg: bigint): bigint[] {
  const out: bigint[] = [];
  for (const b of SPLIT_LADDER_BPS) { const q = (leg * b) / 10_000n; if (q >= 1n && q < leg && !out.includes(q)) out.push(q); }
  return out;
}

/** Full close; on Core 107 / 108 only, split closes down the ladder, each followed by a fresh full-close attempt of what is left. */
export async function exitWithSplitFallback(d: ExitDeps): Promise<ExitOutcome> {
  const steps: ExitStepLog[] = [];
  const attempt = async (qty: bigint | "full") => {
    const b = await d.build(qty === "full" ? MAXQ : qty);
    if (!b.ixs.length) return null; // nothing to exit
    const r = await d.send(b.ixs); steps.push({ qty, landed: r.landed, code: r.code }); return r;
  };
  const done = async (stop: ExitOutcome["stop"]): Promise<ExitOutcome> => { const rem = await d.legQty(); return { flat: rem === 0n, remaining: rem, stop: rem === 0n ? "flat" : stop, steps }; };
  for (let round = 0; round <= MAX_ROUNDS; round++) {
    const leg = await d.legQty(); if (leg === 0n) return done("flat");
    const full = await attempt("full");
    if (full === null) return done("nothing-to-exit");
    if (full.landed) { if ((await d.legQty()) === 0n) return done("flat"); continue; } // r6 #4: a landed close that left a rest goes round again (not "flat")
    if (!isHandOffRefusal(full.code)) return done("other");
    let progressed = false;
    for (const q of splitLadder(d.worthQty ? await d.worthQty() : leg)) {
      const r = await attempt(q); if (r === null) return done("nothing-to-exit");
      if (r.landed) { progressed = true; break; }
      if (!isHandOffRefusal(r.code)) return done("other");
    }
    if (!progressed) return done("refused");
  }
  return done("refused");
}
