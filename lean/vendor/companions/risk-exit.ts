/**
 * v8 exit transaction builder for Companions.RiskController (one LP + two receivers, DESIGN.md §3). Reads the Core market,
 * the holder's portfolio and the LP and returns the instructions of ONE transaction (≤ 3 program instructions) that takes the
 * holder's leg (or `qty` of it) out of this market. No step needs another party's signature or capital except the LP's
 * (a hand-off) or a receiver's (≤ 4 atoms, Split):
 *   - ACTIVE, fresh oracle, own side oi > 0, close cap q of the leg, the LP's opposite cap c (Lean `exitCase`):
 *       q = 0 (Core dust): Core ClearDeadLeg of the holder's own leg + RC SyncRec (route case 0);
 *       LP flat / same side: RC Trade reduce-only close-all, the whole cap handed into the LP (case 2);
 *       LP opposite leg Core dust (c = 0): Core ClearDeadLeg of the LP's leg, then the RC Trade (case 1);
 *       c = q or c ≥ q + 2: RC Trade (Core mode 1 of q; 3a/3b); c ≤ q − 2: RC Trade (mode 4 of c + q2; 3c);
 *       |q − c| = 1: RC Split (j ≤ 4 atoms into the same-side receiver) then, unless that emptied the leg, the RC Trade (3d/3e).
 *         If that receiver would be left short of one more exit (the RC's post-Split check, 1037), the RC itself deposits the
 *         shortfall (settle debt included) from the holder's token account inside the Split (`topUp` accounts; v8b, council
 *         r10c #3), and holds it in `rxHeld` out of lpAuth's reach (#4).
 *     A partial `qty` is one RC Trade reduce-only of `qty`.
 *   - ACTIVE with the oracle older than maxStaleness: Core StartWindDown (permissionless) first, then as WINDDOWN.
 *   - WINDDOWN (or ACTIVE with the holder's side oi 0): Core ClearDeadLeg of the holder's own leg (permissionless; RefreshLeg
 *     of her other markets first), then RC SyncRec so the coverage record follows the cleared leg.
 * The on-chain program decides; `ec` is what this client expects (client/risk-plan.ts closeAllPlan, ExitV8.solo_exit_v8).
 * Capital (v8b; owner decisions PROD-016 / PROD-018 / PROD-020 / PROD-022). `EXIT_WINDOW_TEXT` is the user-facing wording and is
 * deliberately weak (PROD-022): it promises a no-deposit close only "inside the pool's risk window". What that window is, which of
 * its conditions the runtime ensures, where it is anchored, and what happens past it: docs/risk-spec-2.11.md ("The risk window",
 * "The anchor", "Outside the risk window") only; nothing here restates it, and the text gives no numbers. Past the window a
 * hand-off can be refused 107 / 108.
 * This client builds the wind-down route only once the oracle is stale (ACTIVE past maxStaleness, or WINDDOWN; above), the Core
 * baseline.
 */
import { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { clearDeadLeg, refreshLeg, startWindDown, type VaultAccounts } from "../percolator-cli/lean/instructions.js";
import { parseMarket, parsePortfolio, type Portfolio } from "../percolator-cli/lean/parsers.js";
import * as rc from "./risk.js";
import { closeAllPlan, simFrom } from "./risk-plan.js";

export type ExitCtx = {
  program: PublicKey; cfg: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey; rxLong: PublicKey; rxShort: PublicKey; rcPda: PublicKey;
  holderPortfolio: PublicKey; holderOwner: PublicKey; slot?: bigint;
  /** the holder's token account (and the Core vault) the RC's Split draws a receiver top-up from; without it the Split carries no
   *  top-up accounts (and lands only if the receiver is already covered) */
  topUp?: { vault: VaultAccounts; sourceToken: PublicKey };
};
export type ExitStep = { op: "trade"; buys: boolean; qty: bigint; closeAll: boolean; ec: number } | { op: "windDown" } | { op: "clearOwn" } | { op: "clearLp" } | { op: "syncRec" }
  | { op: "split"; j: bigint; topUp: bigint };
const legIn = (p: Portfolio, mkt: PublicKey) => p.legs.find((l) => l.market.equals(mkt) && l.sideName !== "flat" && l.rawBasis > 0n);
export const MAXQ = (1n << 64n) - 1n;

/** The exit promise in user terms (PROD-022: minimal). "Risk window": docs/risk-spec-2.11.md. Two route facts outside it are stated
 *  so the text stays true: the holder's own solvency (Core settles her leg first), and the case-5 receiver top-up from her own
 *  wallet (|q − c| = 1 atom; sized on-chain, no bound proved). */
export const EXIT_WINDOW_TEXT =
  "While the pool is inside its risk window and your own position is solvent, you can close your whole position with no " +
  "deposit from anyone. One exception: if your position and the pool's differ by a single atom, the close may first move a " +
  "top-up, sized on-chain, from your own wallet. Outside the window, for example in extreme moves, you may have to wait, " +
  "trade peer-to-peer, or use wind-down.";

/** Build the exit of `qty` (default: the whole leg). `steps` empty = nothing to exit in this market. */
export async function buildExit(conn: Connection, a: ExitCtx, qty: bigint = MAXQ): Promise<{ steps: ExitStep[]; ixs: TransactionInstruction[]; desc: string[]; ec: number }> {
  const get = async (k: PublicKey) => { const i = await conn.getAccountInfo(k, "confirmed"); if (!i) throw new Error(`missing account ${k.toBase58()}`); return i.data as Buffer; };
  const m = parseMarket(await get(a.market)); const H = parsePortfolio(await get(a.holderPortfolio));
  const slot = a.slot ?? BigInt(await conn.getSlot("confirmed"));
  const hLeg = legIn(H, a.market); const steps: ExitStep[] = [], ixs: TransactionInstruction[] = [], desc: string[] = [];
  if (!hLeg) return { steps, ixs, desc, ec: 9 };
  const push = (st: ExitStep, ix: TransactionInstruction, d: string) => { steps.push(st); ixs.push(ix); desc.push(d); };
  const long = hLeg.sideName === "long"; const ownOi = long ? m.oiLong : m.oiShort;
  const stale = m.status === 0 && slot > m.lastOracleSlot && slot - m.lastOracleSlot > m.maxStaleness;
  const otherMarkets = H.legs.filter((l) => l.sideName !== "flat" && l.rawBasis > 0n && !l.market.equals(a.market)).map((l) => l.market);
  const hasRec = !!(await conn.getAccountInfo(rc.deriveTakerRec(a.program, a.cfg, a.holderPortfolio)[0], "confirmed"));
  const clearOwn = () => {
    for (const mk of otherMarkets) { const ix = refreshLeg(a.percolator, { dex: a.dex, market: mk, portfolio: a.holderPortfolio }); ixs.push(ix); desc.push(`Core RefreshLeg ${mk.toBase58().slice(0, 8)}`); }
    push({ op: "clearOwn" }, clearDeadLeg(a.percolator, { dex: a.dex, market: a.market, portfolio: a.holderPortfolio, otherMarkets }), "Core ClearDeadLeg (own leg)");
    if (hasRec) push({ op: "syncRec" }, rc.syncRec(a.program, { cfg: a.cfg, takerPortfolio: a.holderPortfolio, market: a.market }), "RC SyncRec (the record follows the cleared leg)");
  };
  if (m.status === 0 && !stale && ownOi > 0n) {
    const tBuys = !long; const LP = parsePortfolio(await get(a.lpPortfolio));
    const plan = closeAllPlan(simFrom(m, hLeg, legIn(LP, a.market)));
    const accts = { cfg: a.cfg, percolator: a.percolator, dex: a.dex, market: a.market, lpPortfolio: a.lpPortfolio, rxLong: a.rxLong, rxShort: a.rxShort, rcPda: a.rcPda };
    const tr = (ec: number) => push({ op: "trade", buys: tBuys, qty, closeAll: qty === MAXQ, ec }, rc.trade(a.program, { ...accts, takerPortfolio: a.holderPortfolio, takerOwner: a.holderOwner,
      takerBuys: tBuys, qty, reduceOnly: true, markets: otherMarkets }), `RC Trade reduce-only ${qty === MAXQ ? "close-all" : `${tBuys ? "buy" : "sell"} ${qty}`} (exit case ${ec})`);
    if (qty !== MAXQ && qty < plan.q) { tr(9); return { steps, ixs, desc, ec: 9 }; }
    if (plan.q === 0n) { clearOwn(); return { steps, ixs, desc, ec: 9 }; }
    if (plan.ec === 1) {
      push({ op: "clearLp" }, clearDeadLeg(a.percolator, { dex: a.dex, market: a.market, portfolio: a.lpPortfolio, otherMarkets: [] }), "Core ClearDeadLeg (the LP's Core-dust leg, F1)");
      tr(0); return { steps, ixs, desc, ec: 1 };
    }
    if (plan.ec === 5 && plan.qty === null) {
      await splitSteps(conn, a, m, long, plan.j, push);
      if (plan.j < plan.q) tr(3);
      return { steps, ixs, desc, ec: 5 };
    }
    tr(plan.ec); return { steps, ixs, desc, ec: plan.ec };
  }
  if (m.status === 2) throw new Error("market RESOLVED: exit via Core settlement, not a trade");
  if (stale) push({ op: "windDown" }, startWindDown(a.percolator, { market: a.market }), "Core StartWindDown (oracle older than maxStaleness)");
  clearOwn();
  return { steps, ixs, desc, ec: 9 };
}
type Push = (st: ExitStep, ix: TransactionInstruction, d: string) => void;
/** The Split step of an exit (case 5): the RC Split, with the holder's token accounts (`a.topUp`) so the RC deposits the
 *  receiver's shortfall to its Split need itself (`rxTopUp`: settle debt included; event 168). The split step's `topUp` is the
 *  amount this client expects the RC to deposit (0 = none); the chain decides. */
async function splitSteps(conn: Connection, a: ExitCtx, m: ReturnType<typeof parseMarket>, long: boolean, j: bigint, push: Push) {
  const rxK = long ? a.rxLong : a.rxShort; const i = await conn.getAccountInfo(rxK, "confirmed"); if (!i) throw new Error(`missing receiver ${rxK.toBase58()}`);
  const amt = rc.rxTopUp(m, parsePortfolio(i.data as Buffer), a.market, long, j);
  const t = a.topUp ? { holderTok: a.topUp.sourceToken, mint: a.topUp.vault.mint, vault: a.topUp.vault.vault, tokenProgram: a.topUp.vault.tokenProgram ?? TOKEN_PROGRAM_ID } : undefined;
  push({ op: "split", j, topUp: t ? amt : 0n }, rc.split(a.program, { cfg: a.cfg, percolator: a.percolator, dex: a.dex, market: a.market, lpPortfolio: a.lpPortfolio, rxLong: a.rxLong, rxShort: a.rxShort,
    rcPda: a.rcPda, holderPortfolio: a.holderPortfolio, holderOwner: a.holderOwner, topUp: t }),
    `RC Split ${j} into ${long ? "RX_L" : "RX_S"}${amt > 0n ? ` (the RC deposits ${amt} atoms of the holder's into it first)` : ""}`);
}
/** The Split step alone (top-up + RC Split) for a holder in exit case 5, whether or not Core would net the plain close-all. */
export async function buildSplit(conn: Connection, a: ExitCtx) {
  const get = async (k: PublicKey) => { const i = await conn.getAccountInfo(k, "confirmed"); if (!i) throw new Error(`missing account ${k.toBase58()}`); return i.data as Buffer; };
  const m = parseMarket(await get(a.market)); const hLeg = legIn(parsePortfolio(await get(a.holderPortfolio)), a.market); if (!hLeg) throw new Error("holder has no leg");
  const plan = closeAllPlan(simFrom(m, hLeg, legIn(parsePortfolio(await get(a.lpPortfolio)), a.market))); if (plan.ec !== 5) throw new Error(`exit case ${plan.ec}, not 5`);
  const steps: ExitStep[] = [], ixs: TransactionInstruction[] = [], desc: string[] = [];
  await splitSteps(conn, a, m, hLeg.sideName === "long", plan.j, (st, ix, d) => { steps.push(st); ixs.push(ix); desc.push(d); });
  return { steps, ixs, desc, j: plan.j };
}
/** The whole leg: `buildExit` with qty u64::MAX. */
export const buildFullExit = (conn: Connection, a: ExitCtx) => buildExit(conn, a, MAXQ);
