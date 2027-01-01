/**
 * Leaving until nothing is left, or until the chain says no. `buildExit` sends the part that the holder's record covers first (it is free);
 * the rest needs another order, and this sends it. And closing in pieces, for a holder whose full close is refused with 107 or 108 (Core)
 * or 1031 or 1035 (the pool: it would have to hold more than it may, or its LP is locked); percolator-lean, docs/risk-spec-2.11.md "Outside the risk window".
 * A full close is one order (client/risk-exit.ts `buildExit`). If the LP has to take contracts over for it, the LP needs initial margin
 * (else 107) and money for the fee (else 108). Past the risk window it can lack them. A smaller order needs less, and one that the LP
 * can close itself needs none, so a holder can often leave in pieces; not always: then the outcome is `stop: "refused"`, and the
 * holder waits for the other side, a price move or a deposit. 107 / 108 can also mean that the holder is broke (Core Liquidate).
 * This helper does nothing else: it stops at any other refusal, and it sends only what `build(qty)` returns, so it opens no position.
 * It never ends a market by itself: an order with a `windDown` step is sent only with `windDown: true`, else it stops with "needs-wind-down".
 *
 * Pure orchestration: the caller supplies `build(qty)` (client/risk-exit.ts `buildExit`, qty = MAXQ for the whole leg),
 * `send(ixs)` and `legQty()` (the holder's raw leg size now, 0 when flat). The chain decides every step.
 */
import type { TransactionInstruction } from "@solana/web3.js";

export const CORE_IM_REFUSED = 107, CORE_FEE_REFUSED = 108, POOL_SIZE_REFUSED = 1031, POOL_LOCK_REFUSED = 1035;
/** Fractions (bps of the leg still open) tried after a refused full close, largest first. */
export const SPLIT_LADDER_BPS = [9000n, 5000n, 2500n, 1000n] as const;
export const MAX_ROUNDS = 4;
const MAXQ = (1n << 64n) - 1n;

export type SendResult = { landed: boolean; code: number | null };
export interface ExitDeps {
  /** `rest`: contracts that these instructions leave open (`Exit.rest`). 0 = once they land the position is gone, whatever a node that lags says */
  build(qty: bigint): Promise<{ ixs: TransactionInstruction[]; steps: readonly { op: string }[]; rest?: bigint }>;
  /** true: the user agreed that this exit may end a market for everybody (its price is too old) */ windDown?: boolean;
  send(ixs: TransactionInstruction[]): Promise<SendResult>;
  legQty(): Promise<bigint>;
  /** the contracts that the leg is worth now (client/risk-exit.ts `worthOf`), from which the pieces are cut. Less than `legQty` on a side that a
   *  liquidation has cut: without it every piece could be as large as the refused order there */
  worthQty?(): Promise<bigint>;
  /** waits a little before the leg is read again (default 400 ms) */
  pause?(): Promise<void>;
}
export interface ExitStepLog { qty: "full" | bigint; landed: boolean; code: number | null }
export interface ExitOutcome {
  /** the holder's leg is gone */ flat: boolean;
  /** units left (0 when flat) */ remaining: bigint;
  /** why it stopped when not flat: "refused" (the ladder of pieces ran out, or MAX_ROUNDS ran out after earlier rounds landed part of the leg: wait for the opposite side, a mark move or a top-up; `steps` tells which) "other" (a refusal this helper does not handle), "unseen" (an order landed and the node still shows the position as before: nothing more is sent on
   *  such a read), "unbuilt" (a further order could not be built; `error` says why) or "needs-wind-down" (the price is too old, and what is left
   *  can now only leave by ending the market for everybody: wait for a price, or ask the user and call again with `windDown: true`) */
  stop: "flat" | "needs-wind-down" | "refused" | "other" | "nothing-to-exit" | "unseen" | "unbuilt";
  error?: string;
  steps: ExitStepLog[];
}
export const isHandOffRefusal = (code: number | null) => code !== null && [CORE_IM_REFUSED, CORE_FEE_REFUSED, POOL_SIZE_REFUSED, POOL_LOCK_REFUSED].includes(code);

/** The qty ladder for a leg of `leg` raw units: each rung at least 1 and strictly below the leg, no duplicates. */
export function splitLadder(leg: bigint): bigint[] {
  const out: bigint[] = [];
  for (const b of SPLIT_LADDER_BPS) { const q = (leg * b) / 10_000n; if (q >= 1n && q < leg && !out.includes(q)) out.push(q); }
  return out;
}

const LOOKS = 12;
/** Full close; on a hand-off refusal only, split closes down the ladder, each followed by a fresh full-close attempt of what is left. */
export async function exitWithSplitFallback(d: ExitDeps): Promise<ExitOutcome> {
  const steps: ExitStepLog[] = [], pause = d.pause ?? (() => new Promise<void>((done) => setTimeout(done, 400)));
  const attempt = async (qty: bigint | "full") => {
    const b = await d.build(qty === "full" ? MAXQ : qty);
    if (!b.ixs.length) return null; // nothing to exit
    if (!Array.isArray(b.steps)) throw new Error("build has to return the `steps` of buildExit too: they say whether the order ends a market");
    if (!d.windDown && b.steps.some((s) => s.op === "windDown")) return "needs-wind-down" as const;
    const r = await d.send(b.ixs); steps.push({ qty, landed: r.landed, code: r.code }); return { ...r, rest: b.rest };
  };
  const landed = () => steps.some((x) => x.landed);
  const done = async (stop: ExitOutcome["stop"], error?: string): Promise<ExitOutcome> => {
    const rem = await d.legQty(); return { flat: rem === 0n, remaining: rem, stop: rem === 0n ? "flat" : stop, steps, ...(error && rem !== 0n ? { error } : {}) };
  };
  /** true once the node shows that the order which landed changed the leg. A new order on an older read would sell twice, or at the wrong price */
  const seen = async (before: bigint) => {
    for (let i = 0; i < LOOKS; i++) { if (i > 0) await pause(); if ((await d.legQty()) !== before) return true; }
    return false;
  };
  for (let round = 0; round <= MAX_ROUNDS; round++) {
    const leg = await d.legQty(); if (leg === 0n) return done("flat");
    let full: Awaited<ReturnType<typeof attempt>>;
    try { full = await attempt("full"); } catch (e) { if (!landed()) throw e; return done("unbuilt", String((e as Error)?.message ?? e)); }
    if (full === null) return done("nothing-to-exit");
    if (full === "needs-wind-down") return done(full);
    if (full.landed) {
      if (full.rest === 0n) return { flat: true, remaining: 0n, stop: "flat", steps };
      if (!(await seen(leg))) return done("unseen");
      continue; // r6 #4: a landed close that left a rest goes round again (not "flat")
    }
    if (!isHandOffRefusal(full.code)) return done("other");
    let progressed = false;
    for (const q of splitLadder(d.worthQty ? await d.worthQty() : leg)) {
      let r: Awaited<ReturnType<typeof attempt>>;
      // a piece cannot be built any more, for example because the price has become too old meanwhile: the next full close knows the way for that
      try { r = await attempt(q); } catch { progressed = true; break; }
      if (r === null) return done("nothing-to-exit");
      if (r === "needs-wind-down") return done(r);
      if (r.landed) { if (!(await seen(leg))) return done("unseen"); progressed = true; break; }
      if (!isHandOffRefusal(r.code)) return done("other");
    }
    if (!progressed) return done("refused");
  }
  return done("refused");
}
