/**
 * EarnTranche (cfg layout v6; program v11 on `portfolio-v1`, the program before v8 on `leg-v1`) at the level an app needs: find the tranches of a deployment and check them against the pins, price the two share classes
 * from ONE batched read, see a wallet's shares and exit tickets, and build the user's transactions (deposit, request an exit, cancel it, launch the
 * batch, collect, close the batch).
 *
 * The program and its encodings are the vendored client's (`vendor/companions/earn-tranche.ts`); the PV-facing part of Deposit / LaunchBatch /
 * CompleteExit is Toly's own builders (`pvDeposit`, `pvRequestWithdraw`, `pvWithdraw`) with the tranche PDA as depositor / owner.
 * The class price is the program's own model (`model.ancNav`, `model.bump6`: Companions/EarnTranche.lean pure functions, mirrored in the client),
 * not a guess: senior value = min(NAV, C), junior value = NAV - senior value, NAV = the PV shares not owned by open tickets valued at PV's live price.
 *
 * Two kinds of tranche, told apart by the PV vault's withdraw delay:
 *   - delay > 0 (made before program v7): a launched batch waits in PV's queue and pays min(live, snapshot). Program v8+ takes no deposit (1116).
 *   - delay = 0: nothing is ever queued in PV; the wait is the tranche's own `withdrawDelay`, and only the owner can collect, at the live value.
 *     On `portfolio-v1` (v10) such a tranche is DIRECT (`TrancheView.direct`): there is no batch (1117), every ticket is collected by itself
 *     (`planCompleteExit`, `maxShares` in TRANCHE shares), and deposits are taken only in the first `launchWindow` slots of every `launchEvery` (1100).
 *
 * Limits of this layer, stated where they bite:
 *   - a tranche whose PV vault holds OPEN LEGS needs live oracle updates + leg refreshes before every move (Percolator `LeanClient.vault*`
 *     prelude); this layer does not build them: `TrancheView.deposit` / `.exits` / `TicketRow.blocked` say so for such a vault instead of sending a doomed transaction.
 *   - the first PV deposit of a tranche needs the receipt account's own key (it signs its birth): the tranche creator does it; until the receipt
 *     exists `deposit.open` is false.
 */
import { Connection, Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createInitializeAccount3Instruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as earn from "../../vendor/companions/earn-tranche.js";
import { PV_RECEIPT_SIZE, parsePvReceipt, pvDeposit, pvRequestWithdraw, pvWithdraw, type PvReceipt } from "../../vendor/percolator-cli/lean/percolator-vault.js";
import { parsePvVault, pvSettleMaturedWithdraw, type PvVault } from "../dual.js";
import type { CoreRules } from "../core-rules.js";
import { deriveDexVault } from "../../vendor/percolator-cli/lean/instructions.js";

const { Class, model, TRANCHE_CFG_SIZE, TICKET_SIZE, PINS_SIZE } = earn;
export { Class as EarnClass };
const CFG_MAGIC = 0x4e525445, PVREC_MAGIC = 0x524c5650;
const mn = (a: bigint, b: bigint) => (a < b ? a : b);

export interface EarnPins { percolator: PublicKey; pvProgram: PublicKey; dex: PublicKey; /** the deployment's rule set (manifest `coreRules`); missing = `leg-v1` */ coreRules?: CoreRules }
export interface TrancheEntry { address: PublicKey; cfg: earn.TrancheCfg; /** empty = the cfg matches this deployment's pins */ problems: string[] }

/** Every tranche cfg of the earn program, checked with `verifyTranche` (Core + PV pinned by InitPins, exit / launch windows sane) and against this deployment's Dex.
 *  A cfg that fails stays in the list with its problems: a client lists it as "not verified" and never offers a deposit to it. */
export async function listTranches(conn: Connection, program: PublicKey, expect: EarnPins): Promise<TrancheEntry[]> {
  const [pinsKey] = earn.derivePins(program);
  const [rows, pinsInfo] = await Promise.all([
    conn.getProgramAccounts(program, { commitment: "confirmed", filters: [{ dataSize: TRANCHE_CFG_SIZE }] }),
    conn.getAccountInfo(pinsKey, "confirmed"),
  ]);
  const pins = pinsInfo && pinsInfo.owner.equals(program) && pinsInfo.data.length === PINS_SIZE ? earn.parsePins(Buffer.from(pinsInfo.data)) : null;
  const out: TrancheEntry[] = [];
  for (const r of rows) {
    const d = Buffer.from(r.account.data);
    if (d.readUInt32LE(0) !== CFG_MAGIC) continue;
    let cfg: earn.TrancheCfg;
    try { cfg = earn.parseCfg(d); } catch { continue; }
    const problems = earn.verifyTranche(cfg, pins, expect);
    if (!cfg.dex.equals(expect.dex)) problems.push(`cfg Dex ${cfg.dex.toBase58()} is not this deployment's Dex`);
    out.push({ address: r.pubkey, cfg, problems });
  }
  return out.sort((a, b) => a.problems.length - b.problems.length || a.address.toBase58().localeCompare(b.address.toBase58()));
}

// ------------------------------------------------------------------------------------------------------------------ pricing

export interface ClassPricing {
  cls: number; mint: PublicKey;
  /** SPL supply of the share mint */ supply: bigint;
  /** the class share count the program prices with: supply + dead + pending (the escrowed requests are still class shares until launch) */ shares: bigint;
  /** the class's value, quote atoms */ value: bigint;
  /** quote atoms per share x 1e6 (1e6 = 1.000000 quote units per share) */ priceE6: bigint;
}
export interface Pricing { nav: bigint; claim: bigint; senior: ClassPricing; junior: ClassPricing }
/** The class prices from the raw numbers (pure). `v`/`pf`/`rc` are the PV vault, the vault's Core portfolio totals and the tranche's PV receipt. */
export function priceClasses(a: {
  cfg: earn.TrancheCfg; totalShares: bigint; withdrawDelay: bigint; vaultCapital: bigint; receipt: { shares: bigint; pendingWithdrawShares: bigint; exitCapPayout: bigint } | null;
  seniorSupply: bigint; juniorSupply: bigint;
}): Pricing {
  const { cfg } = a, snap = a.withdrawDelay > 0n;
  const R = a.receipt?.shares ?? 0n, pend = a.receipt?.pendingWithdrawShares ?? 0n, exitCap = a.receipt?.exitCapPayout ?? 0n;
  const nav = a.receipt && a.totalShares > 0n ? model.ancNav(snap, R, cfg.tktPv, a.vaultCapital, a.totalShares, pend, exitCap) : 0n;
  const claim = cfg.seniorClaim + model.bump6(nav, cfg.hwNav, cfg.seniorClaim, cfg.seniorTargetBps, cfg.seniorShares, cfg.seniorDead);
  const S = a.seniorSupply + cfg.seniorDead + cfg.pendS, Sj = a.juniorSupply + cfg.juniorDead + cfg.pendJ + cfg.jBack;
  const sv = model.seniorVal(nav, claim), jv = model.juniorVal(nav, claim);
  const price = (v: bigint, s: bigint) => (s === 0n ? 1_000_000n : (v * 1_000_000n) / s);
  return {
    nav, claim,
    senior: { cls: Class.senior, mint: cfg.seniorMint, supply: a.seniorSupply, shares: S, value: sv, priceE6: price(sv, S) },
    junior: { cls: Class.junior, mint: cfg.juniorMint, supply: a.juniorSupply, shares: Sj, value: jv, priceE6: price(jv, Sj) },
  };
}

export interface DepositState { open: boolean; reason: string | null }
export const DEPOSIT_CLOSED_IMPAIRED = "This vault is worth less than its lower-risk shares should be worth. It takes no deposits until it has recovered.";
export const EXITS_OPEN_TRADES = "The vault behind this Earn vault holds open trades. Withdrawals cannot be requested, started or collected here until those trades are closed. What you hold stays yours.";
export const DEPOSIT_CLOSED_QUEUED_VAULT = "This vault no longer takes deposits. You can still withdraw what you hold.";
/** v10: a tranche on `portfolio-v1` whose vault has no withdraw delay pays every ticket by itself, without batches */
export const isDirect = (coreRules: CoreRules | undefined, withdrawDelay: bigint): boolean => coreRules === "portfolio-v1" && withdrawDelay === 0n;
/** v10 (1100): deposits are taken at the start of every round only; `slots` = until the next one starts */
export const depositsReopenText = (slots: bigint): string => `Deposits are taken for a short time at the start of each round. They open again in about ${slotsToText(slots)}.`;
export const COLLECT_HELD_FOR_COVER = "These higher-risk shares cannot be collected now: they have to stay to protect the lower-risk shares. They stay set aside, and you can cancel.";
export const COLLECT_NOTHING_NOW = "This cannot be collected now. It stays set aside, and you can cancel.";
export const STARTED_BEFORE_UPDATE = "This withdrawal was started before the program was updated and cannot be collected here. It is still recorded.";
export function depositState(a: { problems: string[]; receiptReady: boolean; vaultLegs: number; cfg: earn.TrancheCfg; lockup: bigint; slot: bigint; withdrawDelay?: bigint; coreRules?: CoreRules; nav?: bigint; claim?: bigint }): DepositState {
  if (a.problems.length) return { open: false, reason: `This tranche does not match this deployment: ${a.problems[0]}` };
  // the upgraded stack (`portfolio-v1`) ships EarnTranche v8, which refuses (1116) a deposit on a PV vault with a withdraw delay; today's program takes it
  if (a.coreRules === "portfolio-v1" && (a.withdrawDelay ?? 0n) > 0n) return { open: false, reason: DEPOSIT_CLOSED_QUEUED_VAULT };
  if (!a.receiptReady) return { open: false, reason: "The tranche has not been opened yet: its first deposit is made by its creator." };
  if (a.vaultLegs > 0) return { open: false, reason: "The vault behind this tranche holds open trades, which need live price updates before every deposit: not supported here yet." };
  if (a.nav !== undefined && a.claim !== undefined && a.nav < a.claim) return { open: false, reason: DEPOSIT_CLOSED_IMPAIRED }; // 1006, both classes
  if (a.coreRules === "portfolio-v1") {
    // v10 (`depositWindow`, 1100): a deposit restarts the vault's lockup for every withdrawal, so it is taken early in the round only
    const every = a.cfg.launchEvery || 1n, m = a.slot % every;
    if (m >= a.cfg.launchWindow) return { open: false, reason: depositsReopenText(every - m) };
  } else if (a.cfg.batchActive === 1n && a.slot + a.lockup >= a.cfg.batchUnlock) {
    // the program before v8: "Deposits are refused while a batch is open and slot + lockup >= U" (U = the batch's unlock slot)
    return { open: false, reason: "A withdrawal batch is being paid out; deposits reopen once it is closed." };
  }
  return { open: true, reason: null };
}
const MIN_DEPOSIT = 10_000n;
/** Why the program would refuse this withdrawal request now, in plain words; null = it takes it. */
export function exitRefusal(v: Pick<TrancheView, "exits" | "cfg" | "nav" | "junior" | "senior" | "vaultCapital" | "vaultTotalShares"> & Partial<Pick<TrancheView, "direct">>, cls: number, shares: bigint): string | null {
  if (!v.exits.open) return v.exits.reason ?? "Withdrawals are closed.";
  // a batch takes whole shares of the vault behind it, rounded down. Not a program rule: it would close the withdrawal for that much less, down to nothing
  const p = cls === Class.senior ? v.senior : v.junior, worth = p.shares === 0n ? 0n : (shares * p.value) / p.shares, T = v.vaultTotalShares, lost = v.vaultCapital === 0n || T === 0n ? 0n : worth - (((worth * T) / v.vaultCapital) * v.vaultCapital) / T;
  if (lost >= 10_000n && lost * 100n > worth) return `The vault behind this one pays in steps of about $${(Number(v.vaultCapital / T) / 1e6).toFixed(2)}, and this withdrawal would lose about $${(Number(lost) / 1e6).toFixed(2)} to that. Choose another amount.`;
  // v10, direct: the cover is checked when a ticket is paid (`directCollect`), not when it is asked for
  if (cls === Class.senior || v.direct) return null;
  // `juniorRequestCover` (1007): if every higher-risk share already asked for, and these, left at today's price, the rest still has to be worth `juniorMinBps` of the lower-risk claim
  // the share count is the live one (`resyncSupply` runs first): any holder can burn shares at the token program, the cfg's number is then too high
  const c = v.cfg, all = v.junior.shares, out = c.pendJ + shares, vj = v.nav - mn(v.nav, c.seniorClaim);
  const post = all === 0n ? 0n : v.nav - (out * vj) / all, left = post - mn(post, c.seniorClaim), need = (c.seniorClaim * c.juniorMinBps + 9_999n) / 10_000n;
  return out >= all || left < need ? (left === vj || vj <= need ? "Higher-risk shares cannot be withdrawn now: they are worth too little and still have to protect the lower-risk shares." : "This many higher-risk shares cannot be withdrawn now: the rest has to stay worth enough to protect the lower-risk shares. Ask for fewer.") : null;
}
/** What the program makes of a deposit now (EarnTranche `handleDeposit` / `applyDeposit`): the shares it mints, what they are worth right after, and the vault value and lower-risk claim it leaves. */
export interface DepositOutcome { shares: bigint; worth: bigint; navPost: bigint; claimPost: bigint }
type DepositInput = Pick<TrancheView, "cfg" | "nav" | "claim" | "senior" | "junior" | "vaultCapital" | "vaultTotalShares" | "withdrawDelay" | "receipt">;
export function depositOutcome(v: DepositInput, cls: number, amount: bigint): DepositOutcome {
  const T = v.vaultTotalShares, cap = v.vaultCapital, R = v.receipt?.shares ?? 0n, pend = v.receipt?.pendingWithdrawShares ?? 0n, E = v.receipt?.exitCapPayout ?? 0n, none = { shares: 0n, worth: 0n, navPost: v.nav, claimPost: v.claim };
  const m = cap > 0n && T > 0n ? (amount * T) / cap : amount; if (m === 0n) return none;
  // the value the deposit adds is not the amount: the vault mints whole shares, and while a batch is queued at a fixed price (`exitCap`) the classes' value moves with the live price of what is left
  const nav = (dm: bigint, da: bigint) => model.ancNav(v.withdrawDelay > 0n, R + dm, v.cfg.tktPv, cap + da, T + dm, pend, E), added = nav(m, amount) - nav(0n, 0n); if (added <= 0n) return none;
  const paid = mn(added, amount), p = cls === Class.senior ? v.senior : v.junior, base = p.value;
  const shares = p.shares === 0n ? (paid > earn.DEAD ? paid - earn.DEAD : 0n) : base === 0n ? 0n : (paid * p.shares) / base;
  // the first deposit of a class leaves its 1,000 dead shares behind; that is not counted as rounding
  return { shares, worth: p.shares === 0n ? added : (shares * (base + added)) / (p.shares + shares), navPost: v.nav + added, claimPost: cls === Class.senior ? v.claim + added : v.claim };
}
/** The floor for `minSharesOut`: what the program would mint now, less `slippageBps`. */
export function minSharesNow(v: DepositInput, cls: number, amount: bigint, slippageBps = 100n): bigint {
  if (slippageBps < 0n || slippageBps > 10_000n) throw new RangeError("slippageBps must be 0..10000");
  const n = depositOutcome(v, cls, amount).shares; return n - (n * slippageBps) / 10_000n;
}
/** Why the program would refuse this deposit now, in plain words; null = it takes it. `TrancheView.deposit` is about the vault, this is about the class and the amount too. */
export function depositRefusal(v: DepositInput & Pick<TrancheView, "deposit" | "depositRoom">, cls: number, amount: bigint): string | null {
  if (!v.deposit.open) return v.deposit.reason ?? "Deposits are closed.";
  // a few atoms buy no share of the vault or of the class (103, 1008, 1015)
  if (amount < MIN_DEPOSIT || (v.vaultCapital > 0n && (amount * v.vaultTotalShares) / v.vaultCapital === 0n)) return "This is too little. Deposit at least $0.01.";
  if (v.depositRoom !== null && amount > v.depositRoom) return "The vault behind this Earn vault has room for less than this."; // PV depositCap (502)
  const p = cls === Class.senior ? v.senior : v.junior, o = depositOutcome(v, cls, amount);
  if (p.shares > 0n && p.value === 0n) return "These shares are worth nothing now, so none can be bought.";
  if (o.shares === 0n) return "This is too little to buy a share.";
  // both steps round down to whole shares: the vault's, then the class's. After most shares of either were burned, one share can be worth so much that the rounding takes a real part of the deposit
  if (o.worth * 100n < amount * 99n) return "One share is worth so much now that rounding would cost you more than 1 % of this deposit. Deposit more.";
  if (cls !== Class.senior) return null;
  // coverViolated (1007): what the higher-risk shares are worth after the withdrawals they already asked for, against `juniorMinBps` of the new lower-risk claim. The two programs round
  // the waiting part differently; this is the smaller of the two
  const c = v.cfg, vj = o.navPost - o.claimPost, left = c.pendJ > 0n && c.pendJ < c.juniorShares ? ((c.juniorShares - c.pendJ) * vj) / c.juniorShares : vj;
  return left * 10_000n < o.claimPost * c.juniorMinBps ? "The higher-risk shares are not worth enough to protect this deposit. Deposit less, or choose higher-risk shares." : null;
}
/** ~400 ms slots */
export const slotsToText = (slots: bigint): string => {
  const s = Number(slots > 0n ? slots : 0n) * 0.4;
  return s < 90 ? `${Math.ceil(s)} s` : s < 5400 ? `${Math.ceil(s / 60)} min` : s < 172_800 ? `${(s / 3600).toFixed(1)} h` : `${(s / 86_400).toFixed(1)} days`;
};

export interface TrancheView extends Pricing {
  address: PublicKey; cfg: earn.TrancheCfg; pda: PublicKey; problems: string[]; slot: bigint;
  vaultTotalShares: bigint; vaultCapital: bigint; vaultLegs: number; withdrawDelay: bigint; lockup: bigint;
  receipt: PvReceipt | null; deposit: DepositState;
  /** can a withdrawal be requested, launched and collected at the vault (a settled batch and CancelExit do not need it) */
  exits: DepositState;
  /** what the PV vault still takes under its deposit cap, quote atoms; null = no cap */
  depositRoom: bigint | null;
  /** a batch that someone else settled at the PV vault (its Op 9, on a vault with a delay): what its tickets can be paid from; null without one */
  settled: SettledCash | null;
  coreRules: CoreRules;
  /** v10 (`isDirect`): no batches; every withdrawal is collected by itself */
  direct: boolean;
  /** LaunchBatch (a direct tranche has none: nothing waits, nothing to close; `windowOpen` / `opensInSlots` are then the deposit window): is the scheduled window open, and is there a batch to start (tickets waiting, incl. uncollected ones of a closed batch, and no other batch open) / CloseBatch is allowed */
  launch: { windowOpen: boolean; ticketsWaiting: boolean; opensInSlots: bigint;
    /** the withdrawals of the last batch, which somebody else settled, have to be paid to their owners first (`readOpenTickets`, `planPayOwners`): anybody can do that now */ payFirst: boolean;
    /** withdrawals wait, but no batch can be started now, or it would take none of them: why, in plain words */ reason: string | null };
  closable: boolean;
  /** the batch is over and cannot be closed as it is, but anybody can have what is left of it paid out: "settle" = all of it at the vault, into the tranche (`planSettleQueue`), "pay" = one withdrawal after another
   *  (`planPayOwners`); null = closable, not over yet, or nothing can be done */
  overdue: "settle" | "pay" | null;
  /** a batch is open but cannot be closed now: why, in plain words; null when it can, or when there is none */
  closeReason: string | null;
}

/** The PV vault burned the batch's whole queue and paid quote to some token account of the tranche PDA. Its tickets are claims on that money. */
export interface SettledCash {
  /** the tranche has recorded the settle; if not, the next instruction that reads the receipt does (EarnTranche `checkPvState`) */
  recorded: boolean;
  /** what the open tickets of the batch are owed together */
  owed: bigint;
  /** what is there for them once the strays are swept in, never more than `owed` */
  cash: bigint;
  /** the PDA's other quote accounts with money, largest first (`Sweep` moves it to cashTok); crumbs of together under 1/10,000 of `owed` are left out */
  strays: { key: PublicKey; amount: bigint }[];
  /** with `cash` in cashTok anybody can claim (before that 1112, except on `portfolio-v1` for the owner with a minimum) */
  final: boolean;
  /** after this slot it is final whatever has come in */
  finalAfter: bigint;
}
/** EarnTranche `EXT_LONG_SLOTS` (v10): a week */
const EXT_LONG_SLOTS = 1_512_000n;
/** The cfg as the program will have it after its next look at the receipt, when the PV vault's queue was settled by someone else and that is not recorded yet; null when there is nothing to record. */
export function recordSettle(c: earn.TrancheCfg, rec: PvReceipt | null, slot: bigint): earn.TrancheCfg | null {
  if (!rec || c.extActive !== 0n || c.pvQueued === 0n || rec.pendingWithdrawShares !== 0n) return null;
  if (c.recExp < c.pvQueued || rec.shares !== c.recExp - c.pvQueued || c.tktPv !== c.pvQueued) return null; // the program refuses such a state (1109)
  return { ...c, extActive: 1n, extOpen: c.launchedOpen, extSharesRem: c.pvQueued, extCash: 0n, extCashRem: 0n, extCap: c.exitCapExp, extSlot: slot, tktPv: 0n, recExp: rec.shares, pvQueued: 0n, exitCapExp: 0n,
    batchActive: 0n, batchEligible: 0n, batchPv: 0n, launchedOpen: 0n };
}
/** `c` = the cfg with the settle recorded, `accounts` = every quote account of the tranche PDA (pure). The rules differ by program: `portfolio-v1` = v10 (`extFinal`), `leg-v1` = the program before it (`creditCash`). */
export function settledCash(c: earn.TrancheCfg, recorded: boolean, accounts: readonly { key: PublicKey; amount: bigint }[], slot: bigint, coreRules: CoreRules = "portfolio-v1"): SettledCash {
  const owed = c.extCap, strays = accounts.filter((a) => !a.key.equals(c.cashTok) && a.amount > 0n).sort((a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0));
  if (coreRules === "leg-v1") {
    // final once the whole amount is in, or after delay + window; from then on a sweep is refused (1113) and everything in cashTok is shared out, also above `extCap`. No claim, by anybody, before.
    const inTok = accounts.find((a) => a.key.equals(c.cashTok))?.amount ?? 0n, own = inTok > c.extCashRem ? inTok : c.extCashRem, finalAfter = c.extSlot + c.withdrawDelay + c.exitWindow;
    const got = c.extCash + (own - c.extCashRem);
    if (c.extActive === 2n || got >= owed) return { recorded, owed: own, cash: own, strays: [], final: true, finalAfter };
    const take: { key: PublicKey; amount: bigint }[] = []; let sum = got;
    for (const x of strays) { if (sum >= owed || (slot > finalAfter && take.length === 1)) break; take.push(x); sum += x.amount; }
    const cash = own + (sum - got);
    return { recorded, owed: cash > owed ? cash : owed, cash, strays: take, final: sum >= owed || slot > finalAfter, finalAfter };
  }
  let crumbs = 0n; const inTok = accounts.find((a) => a.key.equals(c.cashTok))?.amount ?? 0n;
  // crumbs: at most 1/10,000 of what is owed, or of what is there when that is less (after a near-total loss the payout itself is that small)
  const there = strays.reduce((x, a) => x + a.amount, inTok), base = mn(there, owed);
  while (strays.length && (crumbs + strays[strays.length - 1].amount) * 10_000n < base) crumbs += strays.pop()!.amount;
  // no more accounts than it takes to reach what is owed, the largest first: money on top would not be paid out, and small accounts somebody added would only cost extra transactions
  let n = 0, all = inTok; while (n < strays.length && all < owed) all += strays[n++].amount;
  strays.length = n;
  const top = mn(all, owed), cash = top > c.extCashRem ? top : c.extCashRem;
  const short = c.extSlot + c.withdrawDelay + c.exitWindow, week = c.extSlot + EXT_LONG_SLOTS, finalAfter = short > week ? short : week;
  return { recorded, owed, cash, strays, final: c.extActive === 2n || cash >= owed - owed / 10_000n || slot > finalAfter, finalAfter };
}

/** One batched read (cfg, pins, vault, receipt, vault portfolio, both share mints) and the whole tranche priced; one more read when a batch was settled by someone else. */
export async function readTrancheView(conn: Connection, program: PublicKey, address: PublicKey, expect: EarnPins): Promise<TrancheView> {
  const first = await conn.getAccountInfo(address, "confirmed");
  if (!first || !first.owner.equals(program)) throw new Error("not a tranche of this deployment");
  const cfg = earn.parseCfg(Buffer.from(first.data));
  const [pinsKey] = earn.derivePins(program);
  const keys = [address, pinsKey, cfg.pvVault, cfg.pvReceipt, cfg.pvPortfolio, cfg.seniorMint, cfg.juniorMint];
  const res = await conn.getMultipleAccountsInfoAndContext(keys, "confirmed");
  const [cI, pinsI, vI, rI, pI, sI, jI] = res.value, slot = BigInt(res.context.slot);
  if (!cI || !vI || !pI || !sI || !jI) throw new Error("tranche accounts missing");
  const cfgRead = earn.parseCfg(Buffer.from(cI.data));
  const pins = pinsI && pinsI.owner.equals(program) && pinsI.data.length === PINS_SIZE ? earn.parsePins(Buffer.from(pinsI.data)) : null;
  const problems = earn.verifyTranche(cfgRead, pins, expect);
  if (!cfgRead.dex.equals(expect.dex)) problems.push(`cfg Dex ${cfgRead.dex.toBase58()} is not this deployment's Dex`);
  const vault: PvVault = parsePvVault(Buffer.from(vI.data));
  const rdata = rI ? Buffer.from(rI.data) : null;
  const receipt = rdata && rdata.length === PV_RECEIPT_SIZE && rdata.readUInt32LE(0) === PVREC_MAGIC ? parsePvReceipt(rdata) : null;
  const late = recordSettle(cfgRead, receipt, slot), cfgNow = late ?? cfgRead, pda = earn.deriveTranchePda(program, address)[0];
  const settled = cfgNow.extActive === 0n ? null : settledCash(cfgNow, late === null, (await conn.getTokenAccountsByOwner(pda, { mint: cfgNow.quoteMint }, "confirmed")).value
    .flatMap((a) => (a.account.data.length === 165 ? [{ key: a.pubkey, amount: readU64(a.account.data, 64) }] : [])), slot, expect.coreRules ?? "leg-v1");
  const pf = Buffer.from(pI.data);
  const capital = readU64(pf, 88) + readU64(pf, 16);
  let legs = 0;
  // a closed trade whose gain is not paid yet counts too: until then the vault's value is not settled, and the program refuses to deposit or start a batch (1114)
  for (let i = 0; i < 8; i++) { const o = 144 + 104 * i; if (pf.length >= o + 104 && (pf[o] !== 0 || readU64(pf, o + LEG_POS_PNL) !== 0n)) legs++; }
  const supply = (b: Buffer) => readU64(b, 36);
  const p = priceClasses({
    cfg: cfgNow, totalShares: vault.totalShares, withdrawDelay: vault.withdrawDelaySlots, vaultCapital: capital, receipt,
    seniorSupply: supply(Buffer.from(sI.data)), juniorSupply: supply(Buffer.from(jI.data)),
  });
  const every = cfgNow.launchEvery || 1n, m = slot % every, direct = isDirect(expect.coreRules, vault.withdrawDelaySlots);
  const windowOpen = m < cfgNow.launchWindow;
  // `launchSenior`: a lower-risk group worth less than one vault share is not launched, and a batch with nothing in it is refused (1105); a higher-risk group alone is at least noted (`jSkipSeq`: its owners may cancel)
  const sGroup = p.senior.shares > 0n && capital > 0n ? ((cfgNow.pendS * p.senior.value) / p.senior.shares) * vault.totalShares / capital : 0n;
  // a ticket not collected before its batch was closed keeps its PV shares (tktPv) and rides in the next one
  const riding = cfgNow.batchActive === 0n && cfgNow.extActive === 0n && cfgNow.tktPv > 0n;
  // CloseBatch also refuses (1115) while PV's queue would pay less than live: only possible on a vault with a delay
  const pend = receipt?.pendingWithdrawShares ?? 0n;
  const forfeits = vault.withdrawDelaySlots > 0n && pend > 0n && vault.totalShares > 0n && (receipt?.exitCapPayout ?? 0n) < (pend * capital) / vault.totalShares;
  // The vault keeps a request that was queued before its AMM exit was armed while other such requests wait (515, `pvCancelHeld`); closing a batch cancels its request there
  const held = pend > 0n && pend < vault.armedPendingShares && BigInt(rdata ? new DataView(rdata.buffer, rdata.byteOffset, rdata.byteLength).getUint32(4, true) : 0) < vault.ammExitEpoch;
  const closeAt = cfgNow.batchUnlock + cfgNow.exitWindow, early = cfgNow.batchEligible !== 0n && slot <= closeAt;
  const closeReason = cfgNow.batchActive !== 1n ? null : early ? `The batch can be closed once all of it is collected, or in about ${slotsToText(closeAt + 1n - slot)}.`
    : forfeits ? "The batch cannot be closed now: its price was fixed when it started and is below today's value. It stays open until it is collected."
    : held ? "The batch cannot be closed now: another withdrawal from the vault behind it has to be paid first." : null;
  const enough = capital > 0n && (sGroup > 0n || cfgNow.pendJ > 0n), waiting = cfgNow.batchActive === 0n && capital > 0n && (enough || riding), payFirst = settled !== null && settled.final && enough && legs === 0;
  // `launchJunior`: how much of the waiting higher-risk group may leave while the rest still covers the lower-risk claim. When that is nothing, and nothing else goes, a start only notes it, and once is enough
  const vj = p.nav - mn(p.nav, cfgNow.seniorClaim), needJ = (cfgNow.seniorClaim * cfgNow.juniorMinBps + 9_999n) / 10_000n, roomJ = vj > needJ ? mn(((vj - needJ) * p.junior.shares) / vj, cfgNow.pendJ) : 0n;
  const noRoom = waiting && sGroup === 0n && cfgNow.pendJ > 0n && (capital === 0n || p.junior.shares === 0n || (((roomJ * vj) / p.junior.shares) * vault.totalShares) / capital === 0n), noted = cfgNow.jSkipSeq >= cfgNow.ticketSeq;
  const overdue = cfgNow.batchActive !== 1n || early || closeReason === null || legs > 0 ? null : expect.coreRules === "portfolio-v1" ? "settle" : forfeits ? "pay" : null;
  return {
    ...p, address, cfg: cfgNow, pda, problems, slot, settled, coreRules: expect.coreRules ?? "leg-v1", direct,
    vaultTotalShares: vault.totalShares, vaultCapital: capital, vaultLegs: legs, withdrawDelay: vault.withdrawDelaySlots, lockup: vault.lockupSlots, receipt,
    deposit: depositState({ problems, receiptReady: !!receipt, vaultLegs: legs, cfg: cfgNow, lockup: vault.lockupSlots, slot, withdrawDelay: vault.withdrawDelaySlots, coreRules: expect.coreRules, nav: p.nav, claim: p.claim }),
    depositRoom: vault.depositCap === 0n ? null : vault.depositCap > capital ? vault.depositCap - capital : 0n,
    exits: legs > 0 ? { open: false, reason: EXITS_OPEN_TRADES } : { open: true, reason: null },
    launch: direct ? { windowOpen, ticketsWaiting: false, opensInSlots: windowOpen ? 0n : every - m, payFirst: false, reason: null } : { windowOpen, ticketsWaiting: (settled === null && waiting && !(noRoom && noted && !riding)) || payFirst, opensInSlots: windowOpen ? 0n : every - m, payFirst,
      reason: settled && !settled.final && enough ? `Somebody else had the last batch paid out, and part of its money is missing. The next batch can start when it has arrived, or in about ${slotsToText(settled.finalAfter + 1n - slot)}.`
        : settled === null && noRoom ? (noted ? "The higher-risk shares that wait cannot leave now: what stays has to protect the lower-risk shares. A batch can take them when the value has risen. Until then they can be cancelled." : "A batch started now would take none of the higher-risk shares that wait: what stays has to protect the lower-risk shares. After it they can be cancelled.") : null },
    // a batch that the vault has paid out, which the tranche has not taken note of yet: the day after which it is final starts only then (CloseBatch does it, at any time)
    closable: !direct && ((cfgNow.batchActive === 1n && closeReason === null) || (settled !== null && !settled.recorded)), overdue: direct ? null : overdue, closeReason: direct ? null : closeReason,
  };
}
/** `posPnl` in a leg of a Core portfolio (104 B): a gain or loss that is booked but not paid */
const LEG_POS_PNL = 64;
const readU64 = (b: Uint8Array, o: number): bigint => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(o, true);

// ------------------------------------------------------------------------------------------------------------------ the wallet's side

export type TicketStatus =
  /** escrowed, not launched yet: can be cancelled; ridden into the next batch by LaunchBatch */
  | { kind: "waiting" }
  /** direct tranche: the owner can collect from `readySlot` on (the tranche's delay, and the vault's lockup after a deposit) */
  | { kind: "set-aside"; readySlot: bigint; slotsLeft: bigint }
  /** launched: PV pays it after the batch unlock slot */
  | { kind: "queued"; unlockSlot: bigint; slotsLeft: bigint }
  /** launched, but its batch was closed before it was collected: it rides in the next LaunchBatch */
  | { kind: "next-batch" }
  /** it can be collected now (CompleteExit); on a direct tranche see `TicketRow.direct` for how much of it */
  | { kind: "ready" }
  /** the batch was settled by someone else (PV Op 9): the ticket is a claim on the settled cash (ClaimSettled). `owed` = its part of what the batch is owed, `estimate` = its part of what is there.
   *  `full` = all of it (but 1/10,000) is there. Not full: collecting now gives up the rest for good. `payable` = the program lets the owner collect now: always once `final`, before that only on `portfolio-v1` */
  | { kind: "settled"; owed: bigint; full: boolean; final: boolean; finalAfter: bigint; payable: boolean };
export interface TicketRow {
  address: PublicKey; ticket: earn.Ticket; launched: boolean; status: TicketStatus; /** best estimate of what it pays, quote atoms */ estimate: bigint;
  /** PV shares the ticket holds (0 while waiting, and on a direct tranche): what a partial collect (`maxShares`) is measured in, except on a direct tranche */
  pvShares: bigint;
  /** the program accepts a whole collect that pays 0 and closes the ticket (status "ready", or "settled" and final) */
  closableEmpty: boolean;
  /** why this ticket cannot be collected (or cancelled) here now: the vault holds open trades; null = nothing in the way */
  blocked: string | null;
  /** the program accepts CancelExit: not launched, and a junior ticket only after a batch has passed it over, or asked for on a direct tranche (1108 before) */
  cancelable: boolean;
  /** a junior ticket whose group was launched only in part: this many of its shares come back to the owner when it is collected */
  returning: bigint;
  /** the open batch can be closed after this slot (unlock + exit window), and an uncollected ticket then rides the next one; null without an open batch */
  collectBySlot: bigint | null;
  /** an unlaunched ticket of a direct tranche, else null */
  direct: DirectCollect | null;
}
/** What of a direct ticket can be collected at today's price. `maxShares` of `planCompleteExit` counts TRANCHE shares here; `ticket.shares - collectShares` stays set aside. */
export interface DirectCollect {
  /** tranche shares that can be collected: all of the ticket's, the part that keeps the cover (higher-risk tickets), or 0 */
  collectShares: bigint;
  /** quote atoms they pay */
  collectEstimate: bigint;
  /** why nothing can be collected; null when something can */
  held: string | null;
}

type DirectView = Pick<TrancheView, "cfg" | "claim" | "senior" | "junior" | "vaultCapital" | "vaultTotalShares" | "receipt">;
/** `directExit` for `x` of a ticket's tranche shares at the price of this read: the PV shares it burns and what they pay. v11 pays the class value on the vault's paid capital, like a direct holder of the vault; profit the vault was not paid yet changes nothing (v10 paid less while there was some).
 *  null = the program refuses it
 *  (nothing in the vault, 1017; a part that pays nothing, 1016; a higher-risk part that would break the cover, 1007, with `margin` kept on top of it). */
export function directPayout(v: DirectView, cls: number, x: bigint, whole: boolean, margin = true): { pvShares: bigint; paid: bigint } | null {
  const p = cls === Class.senior ? v.senior : v.junior, T = v.vaultTotalShares, cap = v.vaultCapital, R = v.receipt?.shares ?? 0n;
  if (x <= 0n || x >= p.shares || T === 0n || cap === 0n) return null;
  const q = (((x * p.value) / p.shares) * T) / cap, paid = (q * cap) / T;
  if (q >= R || (paid === 0n && !whole)) return null;
  if (cls !== Class.senior) {
    const navPost = model.ancNav(false, R - q, v.cfg.tktPv, cap - paid, T - q, 0n, 0n), need = model.ceilBps(v.claim, v.cfg.juniorMinBps);
    // the margin: the program rounds the vault's value down again after the payment, and the price moves until the transaction lands
    const slack = margin && need > 0n ? need / 10_000n + 2n : 0n;
    if (navPost - mn(navPost, v.claim) < need + slack) return null;
  }
  return { pvShares: q, paid };
}
/** The most of a direct ticket of `shares` that can be collected now. */
export function directCollect(v: DirectView, cls: number, shares: bigint): DirectCollect {
  const all = directPayout(v, cls, shares, true);
  if (all) return { collectShares: shares, collectEstimate: all.paid, held: null };
  let lo = 0n;
  if (cls !== Class.senior) {
    // the cover only gets weaker with more shares: the largest part that keeps it (`lo` is only ever a part that was checked)
    for (let l = 1n, h = shares - 1n; l <= h; ) {
      const mid = (l + h) / 2n, r = directPayout(v, cls, mid, true);
      if (r) { lo = mid; l = mid + 1n; } else h = mid - 1n;
    }
  }
  const part = lo > 0n ? directPayout(v, cls, lo, false) : null;
  if (part) return { collectShares: lo, collectEstimate: part.paid, held: null };
  return { collectShares: 0n, collectEstimate: 0n, held: cls === Class.senior ? COLLECT_NOTHING_NOW : COLLECT_HELD_FOR_COVER };
}

/** Status + estimate of one ticket from the cfg, the pricing and the PV totals (pure). */
export function ticketRow(address: PublicKey, t: earn.Ticket, v: Pick<TrancheView, "cfg" | "slot" | "senior" | "junior" | "vaultCapital" | "vaultTotalShares" | "withdrawDelay" | "receipt"> & Partial<Pick<TrancheView, "settled" | "coreRules" | "exits" | "claim" | "lockup">>): TicketRow {
  const c = v.cfg, launched = earn.isLaunched(c, t);
  const cls = t.cls === Class.senior ? v.senior : v.junior;
  const cancelable = !launched && v.slot > t.requestSlot && (t.cls === Class.senior || t.ticketNo <= c.jSkipSeq);
  const returning = !launched || t.cls === Class.senior ? 0n : t.state === 1 ? t.back : c.grpJ.sh === 0n ? 0n : t.shares - model.mat(t.shares, c.grpJ.sh, c.grpJFill);
  const base = { address, ticket: t, launched, pvShares: 0n, closableEmpty: false, blocked: null, cancelable, returning, collectBySlot: null, direct: null };
  const direct = isDirect(v.coreRules, v.withdrawDelay);
  if (direct && !launched) {
    const d = directCollect({ ...v, claim: v.claim ?? c.seniorClaim }, t.cls, t.shares);
    // the whole ticket's value now, whether or not all of it may leave
    const T = v.vaultTotalShares, value = cls.shares === 0n ? 0n : (t.shares * cls.value) / cls.shares, estimate = v.vaultCapital === 0n || T === 0n ? 0n : (((value * T) / v.vaultCapital) * v.vaultCapital) / T;
    // the vault pays nothing within its lockup after a deposit (501); a ticket worth 0 is closed without a payment
    const own = t.requestSlot + c.withdrawDelay, lock = estimate === 0n ? 0n : (v.receipt?.lastDepositSlot ?? 0n) + (v.lockup ?? 0n), readySlot = own > lock ? own : lock;
    const status: TicketStatus = v.slot >= readySlot ? { kind: "ready" } : { kind: "set-aside", readySlot, slotsLeft: readySlot - v.slot };
    const blocked = v.exits && !v.exits.open ? v.exits.reason : null;
    return { ...base, status, estimate, direct: d, blocked, closableEmpty: status.kind === "ready" && blocked === null && estimate === 0n && d.collectShares === t.shares };
  }
  if (!launched) return { ...base, status: { kind: "waiting" }, estimate: cls.shares === 0n ? 0n : (t.shares * cls.value) / cls.shares };
  const g = t.cls === Class.senior ? c.grpS : c.grpJ;
  const pvShares = t.state === 1 ? t.pvShares : model.mat(t.shares, g.sh, g.pv);
  const live = v.vaultTotalShares === 0n ? 0n : (pvShares * v.vaultCapital) / v.vaultTotalShares;
  // v10 pays a direct ticket from its tranche shares only: one that a batch of v8/v9 had already converted is refused (1101)
  if (direct) return { ...base, pvShares, estimate: live, cancelable: false, status: { kind: "ready" }, blocked: STARTED_BEFORE_UPDATE };
  if (c.extActive !== 0n) {
    const st = v.settled ?? settledCash(c, true, [], v.slot, v.coreRules), part = (x: bigint) => (c.extSharesRem === 0n ? x : (pvShares * x) / c.extSharesRem);
    const estimate = part(st.cash), owed = part(st.owed);
    return { ...base, pvShares, estimate, closableEmpty: st.final && estimate === 0n, status: { kind: "settled", owed, full: st.cash >= st.owed - st.owed / 10_000n, final: st.final, finalAfter: st.finalAfter, payable: st.final || v.coreRules !== "leg-v1" } };
  }
  // PV pays min(live, snapshot cap) for a queued request (`pvPay`, PV:894-905); with no delay, or no queue, the live price
  const pend = v.receipt?.pendingWithdrawShares ?? 0n, exitCap = v.receipt?.exitCapPayout ?? 0n;
  const snapCap = v.withdrawDelay > 0n && pend > 0n ? (pvShares * exitCap) / pend : null;
  const estimate = snapCap === null ? live : mn(live, snapCap);
  // the program's `completeGate`: a whole burn may pay 0 only when its cap is 0 (with no delay the cap is the live value; the program before v8 refuses it there), and never from a vault with no capital at all
  const emptyOk = estimate === 0n && v.vaultCapital > 0n && (v.withdrawDelay === 0n ? v.coreRules !== "leg-v1" : snapCap === 0n);
  const open = c.batchActive === 1n;
  // no PV shares at all (dust): CompleteExit closes it without any batch
  const status: TicketStatus = pvShares === 0n || (open && v.slot >= c.batchUnlock) ? { kind: "ready" }
    : open ? { kind: "queued", unlockSlot: c.batchUnlock, slotsLeft: c.batchUnlock - v.slot } : { kind: "next-batch" };
  const blocked = status.kind === "ready" && pvShares > 0n && v.exits && !v.exits.open ? v.exits.reason : null;
  return {
    ...base, pvShares, estimate, status, blocked,
    closableEmpty: status.kind === "ready" && blocked === null && (pvShares === 0n || emptyOk),
    collectBySlot: open && pvShares > 0n ? c.batchUnlock + c.exitWindow : null,
  };
}

export interface UserEarn {
  /** in all token accounts of the wallet */
  seniorShares: bigint; juniorShares: bigint; seniorValue: bigint; juniorValue: bigint; quoteBalance: bigint;
  /** the token accounts these are in */
  accounts: OwnAccounts;
  tickets: TicketRow[];
  /** the wallet's own token account for that mint has been given to another wallet (SPL SetAuthority): what is in it is not the user's (counted as 0), and nothing can be paid into it for them. They are paid into `into` */
  given: GivenAccounts;
  /** where a collect or a cancel pays the wallet */
  into: PayInto;
}
export interface GivenAccounts { quote: boolean; senior: boolean; junior: boolean }
/** Where the wallet is paid, per mint. Its associated account ("ata": made when it is gone). When that one belongs to somebody else now or is frozen: another account of the wallet (null), or a new one ("fresh", which needs `shareRent`). */
export interface PayInto { senior: OwnerAccount; junior: OwnerAccount; quote: OwnerAccount }
const givenText = (what: string) => `Your ${what} account belongs to another wallet now, so this is not possible here. What you have in this vault is still yours. If you did not change that yourself, somebody else may have access to your wallet.`;
export const USDC_ACCOUNT_GIVEN = givenText("USDC"), SHARE_ACCOUNT_GIVEN = givenText("share");
/** why a deposit into `cls` cannot work for this wallet; null = its accounts are its own */
export const depositAccountRefusal = (g: GivenAccounts, cls: number): string | null => (g.quote ? USDC_ACCOUNT_GIVEN : (cls === Class.senior ? g.senior : g.junior) ? SHARE_ACCOUNT_GIVEN : null);
/** One token account that belongs to the wallet and can be used (not frozen). */
export interface OwnAccount { key: PublicKey; amount: bigint; /** the associated account, where wallets look */ main: boolean }
/** per mint, largest first */
export interface OwnAccounts { senior: OwnAccount[]; junior: OwnAccount[]; quote: OwnAccount[] }
/** every SPL token account of a wallet, by mint: one request, to be shared by all tranches on a screen */
export type WalletTokens = ReadonlyMap<string, readonly { key: PublicKey; amount: bigint }[]>;
export async function readWalletTokens(conn: Connection, user: PublicKey): Promise<WalletTokens> {
  const out = new Map<string, { key: PublicKey; amount: bigint }[]>();
  for (const { pubkey: key, account: { data: d } } of (await conn.getTokenAccountsByOwner(user, { programId: TOKEN_PROGRAM_ID }, "confirmed")).value) {
    if (d.length !== 165 || d[108] !== 1 || !user.equals(new PublicKey(d.subarray(32, 64)))) continue;
    const mint = new PublicKey(d.subarray(0, 32)).toBase58(), row = { key, amount: readU64(d, 64) }, L = out.get(mint); if (L) L.push(row); else out.set(mint, [row]);
  }
  return out;
}
/** how many accounts besides the one it uses a deposit or a withdrawal request empties in one transaction */
const GATHER_MAX = 6;
/** the most one transaction can use of what is in these accounts */
export const reachOf = (a: readonly OwnAccount[]): bigint => a.slice(0, GATHER_MAX + 1).reduce((x, y) => x + y.amount, 0n);
export const TOO_SPREAD = "This is spread over too many accounts of your wallet for one transaction. Choose a smaller amount and repeat.";
/** The account to take `need` from, and the transfers that bring it together there: anybody can open an account in the wallet's name and send shares or USDC to it. */
export function planGather(owner: PublicKey, accounts: readonly OwnAccount[], need: bigint): { from: PublicKey; instructions: TransactionInstruction[] } {
  const one = accounts.find((a) => a.main && a.amount >= need) ?? accounts[0]; if (!one || need > reachOf(accounts)) throw new Error(one ? TOO_SPREAD : "There is nothing to take this from.");
  const instructions: TransactionInstruction[] = []; let left = need - one.amount;
  for (const a of accounts) { if (left <= 0n) break; if (a === one) continue; const n = mn(left, a.amount); instructions.push(createTransferInstruction(a.key, one.key, owner, n)); left -= n; }
  return { from: one.key, instructions };
}
/** What the wallet holds of the tranche's three tokens, in all its accounts, and which of its associated accounts were given to another wallet (what is in those is not counted). */
export async function readOwnAccounts(conn: Connection, v: Pick<TrancheView, "cfg">, user: PublicKey, quoteMint: PublicKey, tokens?: WalletTokens): Promise<{ senior: bigint; junior: bigint; quote: bigint; given: GivenAccounts; accounts: OwnAccounts; into: PayInto }> {
  const mints = [v.cfg.seniorMint, v.cfg.juniorMint, quoteMint], main = mints.map((m) => getAssociatedTokenAddressSync(m, user));
  const [infos, all] = await Promise.all([conn.getMultipleAccountsInfo(main, "confirmed"), tokens ?? readWalletTokens(conn, user)]);
  const given = infos.map((i) => !!i && i.owner.equals(TOKEN_PROGRAM_ID) && i.data.length === 165 && !user.equals(new PublicKey(i.data.subarray(32, 64))));
  const [senior, junior, quote] = mints.map((m, n) => (all.get(m.toBase58()) ?? []).map((a) => ({ ...a, main: a.key.equals(main[n]!) })).sort((a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0)));
  const sum = (L: readonly OwnAccount[]) => L.reduce((x, a) => x + a.amount, 0n), lists = [senior!, junior!, quote!];
  // a token account at the associated address that is not among the wallet's usable ones takes no payment for it
  const into = infos.map((i, n): OwnerAccount => { const L = lists[n]!; return !i || !i.owner.equals(TOKEN_PROGRAM_ID) || (!given[n] && i.data[108] === 1) ? { ata: main[n]!, make: "ata" } : L[0] ? { ata: L[0].key, make: null } : { ata: main[n]!, make: "fresh" }; });
  return { senior: sum(senior!), junior: sum(junior!), quote: sum(quote!), given: { senior: given[0]!, junior: given[1]!, quote: given[2]! }, accounts: { senior: senior!, junior: junior!, quote: quote! }, into: { senior: into[0]!, junior: into[1]!, quote: into[2]! } };
}
/** What `user` holds in this tranche: share balances (all accounts of the wallet), value at the class price, open tickets (gPA: cfg @8, owner @40). `tokens` = `readWalletTokens`, when the caller has it already. */
export async function readUserEarn(conn: Connection, program: PublicKey, v: TrancheView, user: PublicKey, quoteMint: PublicKey, tokens?: WalletTokens): Promise<UserEarn> {
  const [own, rows] = await Promise.all([
    readOwnAccounts(conn, v, user, quoteMint, tokens),
    conn.getProgramAccounts(program, { commitment: "confirmed", filters: [{ dataSize: TICKET_SIZE }, { memcmp: { offset: 8, bytes: v.address.toBase58() } }, { memcmp: { offset: 40, bytes: user.toBase58() } }] }),
  ]);
  const ss = own.senior, js = own.junior;
  const tickets: TicketRow[] = [];
  for (const r of rows) { const t = earn.parseTicket(Buffer.from(r.account.data)); if (t) tickets.push(ticketRow(r.pubkey, t, v)); }
  tickets.sort((a, b) => Number(a.ticket.ticketNo - b.ticket.ticketNo));
  return {
    seniorShares: ss, juniorShares: js, quoteBalance: own.quote, accounts: own.accounts, tickets, given: own.given, into: own.into,
    seniorValue: v.senior.shares === 0n ? 0n : (ss * v.senior.value) / v.senior.shares,
    juniorValue: v.junior.shares === 0n ? 0n : (js * v.junior.value) / v.junior.shares,
  };
}

// ------------------------------------------------------------------------------------------------------------------ plans

export interface EarnPlan { instructions: TransactionInstruction[]; signers: Keypair[] }
export interface EarnCtx {
  program: PublicKey; percolator: PublicKey; dex: PublicKey; quoteMint: PublicKey; address: PublicKey; cfg: earn.TrancheCfg; pda: PublicKey;
  /** the two class prices of the read this ctx came from; `planEarnDeposit` quotes its default `minSharesOut` from them. Absent = no quote. */
  prices?: { senior: ClassPricing; junior: ClassPricing };
}
/** `v` is a `TrancheView` (its class prices become the deposit quote) or the bare {address, cfg, pda} (no quote: `planEarnDeposit` then needs an explicit `minSharesOut`). */
export const earnCtxOf = (program: PublicKey, v: Pick<TrancheView, "address" | "cfg" | "pda"> & Partial<Pick<TrancheView, "senior" | "junior">>, quoteMint: PublicKey): EarnCtx =>
  ({ program, percolator: v.cfg.percolator, dex: v.cfg.dex, quoteMint, address: v.address, cfg: v.cfg, pda: v.pda, ...(v.senior && v.junior ? { prices: { senior: v.senior, junior: v.junior } } : {}) });
const vaultAccounts = (c: EarnCtx) => ({ dex: c.dex, mint: c.quoteMint, vault: deriveDexVault(c.percolator, c.dex)[0] });
const pvArgs = (c: EarnCtx) => ({ vault: c.cfg.pvVault, receipt: c.cfg.pvReceipt, owner: c.pda, vaultPortfolio: c.cfg.pvPortfolio, percolatorProgram: c.percolator, openLegMarkets: [] as PublicKey[] });
const mintOf = (c: EarnCtx, cls: number) => (cls === Class.senior ? c.cfg.seniorMint : c.cfg.juniorMint);

/** [create the user's share ATA if missing, Approve(quote ATA -> tranche PDA, amount), Deposit]. One signature (the user).
 *  `minSharesOut` = a floor on the shares minted. Left out, it is quoted from the class price the ctx was built from (`minSharesFor`, `slippageBps` default 100 = 1 %),
 *  so if the share price rises after the read (a donation or a burn moves it) so that the deposit would mint more than about `slippageBps` fewer shares than quoted, the deposit reverts instead of minting them.
 *  The floor guards against moves after the read, not before it.
 *  A ctx with no prices and no `minSharesOut` throws: pass a floor, or `0n` to say "no floor" on purpose. (A class with no shares yet is quoted from the program's first-deposit mint, about `amount - DEAD`: see `minSharesFor`.) */
export function planEarnDeposit(c: EarnCtx, a: { user: PublicKey; cls: number; amount: bigint; minSharesOut?: bigint; slippageBps?: bigint; /** `UserEarn.accounts.quote`: take the money from these; absent = the associated account */ from?: readonly OwnAccount[] }): EarnPlan {
  if (a.amount <= 0n) throw new RangeError("amount must be > 0");
  if (a.slippageBps !== undefined && (a.slippageBps < 0n || a.slippageBps > 10_000n)) throw new RangeError("slippageBps must be 0..10000");
  let minSharesOut = a.minSharesOut;
  if (minSharesOut === undefined) {
    if (!c.prices) throw new Error("planEarnDeposit: no minSharesOut and no class prices in the ctx; build the ctx from readTrancheView(), or pass minSharesOut (0n = no floor)");
    minSharesOut = minSharesFor(a.cls === Class.senior ? c.prices.senior : c.prices.junior, a.amount, a.slippageBps);
  }
  const g = a.from ? planGather(a.user, a.from, a.amount) : null, userTok = g?.from ?? getAssociatedTokenAddressSync(c.quoteMint, a.user), shareTok = getAssociatedTokenAddressSync(mintOf(c, a.cls), a.user);
  const pvIx = pvDeposit(c.cfg.pvProgram, vaultAccounts(c), { ...pvArgs(c), sourceToken: userTok, amount: a.amount, receiptSigner: false });
  return {
    signers: [],
    instructions: [
      ...(g?.instructions ?? []),
      createAssociatedTokenAccountIdempotentInstruction(a.user, shareTok, a.user, mintOf(c, a.cls)),
      ...earn.deposit(c.program, { cfg: c.address, user: a.user, userTok, shareMint: mintOf(c, a.cls), userShareTok: shareTok, pvProgram: c.cfg.pvProgram, pvIx, pda: c.pda, cls: a.cls, amount: a.amount, minSharesOut }),
    ],
  };
}

/** [create the ticket account (128 B, owned by the earn program), RequestExit]. Signers: the user + the fresh ticket key. v6: this only ESCROWS the shares; no price yet. */
export function planRequestExit(c: EarnCtx, a: { user: PublicKey; cls: number; shares: bigint; ticket: Keypair; ticketRent: number; /** `UserEarn.accounts.senior` / `.junior`: take the shares from these; absent = the associated account */ from?: readonly OwnAccount[] }): EarnPlan {
  if (a.shares <= 0n) throw new RangeError("shares must be > 0");
  const g = a.from ? planGather(a.user, a.from, a.shares) : null, shareTok = g?.from ?? getAssociatedTokenAddressSync(mintOf(c, a.cls), a.user);
  return {
    signers: [a.ticket],
    instructions: [
      ...(g?.instructions ?? []),
      SystemProgram.createAccount({ fromPubkey: a.user, newAccountPubkey: a.ticket.publicKey, lamports: a.ticketRent, space: TICKET_SIZE, programId: c.program }),
      earn.requestExit(c.program, {
        cfg: c.address, ticket: a.ticket.publicKey, user: a.user, userShareTok: shareTok, shareMint: mintOf(c, a.cls), cls: a.cls, shares: a.shares,
        vault: c.cfg.pvVault, receipt: c.cfg.pvReceipt, vaultPfl: c.cfg.pvPortfolio, percolator: c.percolator, markets: [],
      }),
    ],
  };
}
export function planCancelExit(c: EarnCtx, a: { user: PublicKey; ticket: PublicKey; cls: number } & Into): EarnPlan {
  const m = maker(a.user, a.shareRent), to = m.account(a.into?.[a.cls === Class.senior ? "senior" : "junior"] ?? usual(mintOf(c, a.cls), a.user), mintOf(c, a.cls), a.user); // the usual one may be gone: closed after all shares were set aside
  return { signers: m.signers, instructions: [...to.make, earn.cancelExit(c.program, { cfg: c.address, ticket: a.ticket, user: a.user, shareMint: mintOf(c, a.cls), userShareTok: to.key, pda: c.pda })] };
}
/** `into` = `UserEarn.into` / `readOwnAccounts().into`; absent = the associated accounts. `shareRent` = rent of one token account, needed when one of them is "fresh". */
interface Into { into?: PayInto; shareRent?: number }
const usual = (mint: PublicKey, owner: PublicKey): OwnerAccount => ({ ata: getAssociatedTokenAddressSync(mint, owner), make: "ata" });
/** Launched tickets that were never materialised. While one exists LaunchBatch is refused (1111), so after a batch closed with uncollected
 *  tickets they are passed to `planLaunchBatch` / `planMaterialize`. No read when the cfg has none. */
export async function readUnplacedTickets(conn: Connection, program: PublicKey, v: Pick<TrancheView, "address" | "cfg">): Promise<UnplacedTicket[]> {
  if (v.cfg.grpS.sh === 0n && v.cfg.grpJ.sh === 0n) return [];
  const rows = await conn.getProgramAccounts(program, { commitment: "confirmed", filters: [{ dataSize: TICKET_SIZE }, { memcmp: { offset: 8, bytes: v.address.toBase58() } }] });
  const out: UnplacedTicket[] = [];
  for (const r of rows) { const t = earn.parseTicket(Buffer.from(r.account.data)); if (t && t.state === 0 && earn.isLaunched(v.cfg, t)) out.push({ address: r.pubkey, ticket: t }); }
  await sharesBack(conn, v.cfg, out);
  return out;
}
/** `mint`'s associated account of each owner, and whether it can take a transfer: whoever owns it may close it or give it away, and that must not stop anybody else */
async function ownerAccounts(conn: Connection, mint: PublicKey, owners: readonly PublicKey[]): Promise<OwnerAccount[]> {
  const out: OwnerAccount[] = [];
  for (let i = 0; i < owners.length; i += 100) {
    const part = owners.slice(i, i + 100), keys = part.map((o) => getAssociatedTokenAddressSync(mint, o, true)), acc = await conn.getMultipleAccountsInfo(keys, "confirmed");
    part.forEach((o, n) => {
      const a = acc[n], d = a?.data, usable = !!d && a!.owner.equals(TOKEN_PROGRAM_ID) && d.length === 165 && mint.equals(new PublicKey(d.subarray(0, 32))) && o.equals(new PublicKey(d.subarray(32, 64))) && d[108] === 1;
      out.push({ ata: keys[n]!, make: usable ? null : d && a!.owner.equals(TOKEN_PROGRAM_ID) ? "fresh" : "ata" });
    });
  }
  return out;
}
/** Only a higher-risk group that was launched in part owes shares back: sets `back` on the tickets of it that are not placed yet. */
async function sharesBack(conn: Connection, cfg: earn.TrancheCfg, tickets: readonly UnplacedTicket[]): Promise<void> {
  const L = cfg.grpJFill < cfg.grpJ.sh ? tickets.filter((x) => x.ticket.cls === Class.junior && x.ticket.state === 0) : [];
  (await ownerAccounts(conn, cfg.juniorMint, L.map((x) => x.ticket.owner))).forEach((b, n) => { L[n]!.back = b; });
}
/** an owner's token account: use it (null), or make it ("ata"), or, because it belongs to somebody else now, make a new account of the owner ("fresh") */
export interface OwnerAccount { ata: PublicKey; make: null | "ata" | "fresh" }
/** The launched withdrawals of a tranche, whoever they belong to, with the account each owner is paid into. For `planPayOwners`. */
export interface OpenTicket extends UnplacedTicket { row: TicketRow; pay: OwnerAccount }
export async function readOpenTickets(conn: Connection, program: PublicKey, v: TrancheView): Promise<OpenTicket[]> {
  const rows = await conn.getProgramAccounts(program, { commitment: "confirmed", filters: [{ dataSize: TICKET_SIZE }, { memcmp: { offset: 8, bytes: v.address.toBase58() } }] }), L: { address: PublicKey; ticket: earn.Ticket; row: TicketRow }[] = [];
  for (const r of rows) { const t = earn.parseTicket(Buffer.from(r.account.data)); if (t && earn.isLaunched(v.cfg, t)) L.push({ address: r.pubkey, ticket: t, row: ticketRow(r.pubkey, t, v) }); }
  const pay = await ownerAccounts(conn, v.cfg.quoteMint, L.map((x) => x.ticket.owner)), out: OpenTicket[] = L.map((x, n) => ({ ...x, pay: pay[n]! }));
  await sharesBack(conn, v.cfg, out);
  return out;
}
export interface UnplacedTicket {
  address: PublicKey; ticket: earn.Ticket;
  /** set when shares may be owed back to the owner: their share account, and whether it has to be made ("ata"), or cannot be used because it belongs to somebody else now and a new account of the owner is needed ("fresh") */
  back?: OwnerAccount;
}
/** permissionless: Materialize each ticket of `readUnplacedTickets`. `payer` pays for an account only when shares are owed back and the owner's share account is gone or no longer theirs
 *  (`shareRent`: rent of a 165 B account, needed for the second case). */
export function planMaterialize(c: EarnCtx, a: { payer: PublicKey; tickets: readonly UnplacedTicket[]; shareRent?: number }): EarnPlan {
  const m = maker(a.payer, a.shareRent);
  return { instructions: a.tickets.flatMap((t) => place(c, t, m.account)), signers: m.signers };
}
/** makes owners' accounts, one new one per owner and mint however many tickets they have */
function maker(payer: PublicKey, rent?: number) {
  const signers: Keypair[] = [], made = new Map<string, PublicKey>();
  const account = (a: OwnerAccount, mint: PublicKey, owner: PublicKey): { key: PublicKey; make: TransactionInstruction[] } => {
    if (a.make === null) return { key: a.ata, make: [] };
    if (a.make === "ata") return { key: a.ata, make: [createAssociatedTokenAccountIdempotentInstruction(payer, a.ata, owner, mint)] };
    if (!rent) throw new RangeError("shareRent is needed for a new account");
    const id = `${owner.toBase58()}:${mint.toBase58()}`, had = made.get(id); if (had) return { key: had, make: [] };
    const k = Keypair.generate(); signers.push(k); made.set(id, k.publicKey);
    return { key: k.publicKey, make: [SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: k.publicKey, lamports: rent, space: 165, programId: TOKEN_PROGRAM_ID }), createInitializeAccount3Instruction(k.publicKey, mint, owner)] };
  };
  return { signers, account };
}
const place = (c: EarnCtx, { address, ticket: t, back }: UnplacedTicket, account: ReturnType<typeof maker>["account"]): TransactionInstruction[] => {
  const b = back ? account(back, c.cfg.juniorMint, t.owner) : null;
  return [...(b?.make ?? []), earn.materialize(c.program, { cfg: c.address, ticket: address, ownerWallet: t.owner, ...(b ? { back: { juniorMint: c.cfg.juniorMint, ownerShareTok: b.key, pda: c.pda } } : {}) })];
};
/** `overdue` "pay": the withdrawals to pay before this batch can be closed, in this order (largest first), and none more. Anybody may pay one while the vault's fixed price for it is not above
 *  today's value, and anybody may close the batch as soon as the fixed price of all that is left is not below today's value. After every payment one of the two holds (`batch_resolvable` in EarnTranche.lean),
 *  but by rounding a small one can stop being payable once the others are gone: then the batch is closed, and it goes with the next one. Empty = close it now.
 *  A withdrawal that is not placed yet gets its vault shares only when its turn comes: its part of what is left of its group then (`matNat`: rounded down, the last one takes the rest). So `row.pvShares` of
 *  what is returned can differ by a share from what `readOpenTickets` said, and one that looked like 0 shares can have one: they are paid in exactly this order. */
export function payUntilClosable(v: Pick<TrancheView, "cfg" | "receipt" | "vaultCapital" | "vaultTotalShares">, open: readonly OpenTicket[]): OpenTicket[] {
  let pend = v.receipt?.pendingWithdrawShares ?? 0n, fixed = v.receipt?.exitCapPayout ?? 0n, cap = v.vaultCapital, T = v.vaultTotalShares; const out: OpenTicket[] = [];
  const left = { [Class.senior]: { sh: v.cfg.grpS.sh, pv: v.cfg.grpS.pv }, [Class.junior]: { sh: v.cfg.grpJ.sh, pv: v.cfg.grpJ.pv } } as Record<number, { sh: bigint; pv: bigint }>;
  const L = [...open].sort((a, b) => (a.row.pvShares > b.row.pvShares ? -1 : a.row.pvShares < b.row.pvShares ? 1 : a.ticket.shares > b.ticket.shares ? -1 : a.ticket.shares < b.ticket.shares ? 1 : a.ticket.ticketNo < b.ticket.ticketNo ? -1 : 1));
  for (const x of L) {
    if (pend === 0n || T === 0n || fixed >= (pend * cap) / T) break;
    let n = x.ticket.pvShares;
    if (x.ticket.state === 0) { const g = left[x.ticket.cls]!; n = model.mat(x.ticket.shares, g.sh, g.pv); g.sh -= x.ticket.shares; g.pv -= n; }
    if (n > pend) break;
    const pays = (n * fixed) / pend; out.push({ ...x, row: { ...x.row, pvShares: n } }); fixed -= pays; cap -= pays; pend -= n; T -= n;
  }
  return out;
}
/** permissionless: pay these launched withdrawals to their owners, who need not sign. For a settled batch that is final (`SettledCash.final`, strays swept in before: ClaimSettled), and for a batch that is open and past
 *  its unlock slot on a vault with a delay while it pays the full fixed price (`TrancheView.overdue` "pay": CompleteExit, `payUntilClosable` says which). `payer` pays the fees and the accounts that have to be made (`shareRent` = rent of one). */
export function planPayOwners(c: EarnCtx, a: { payer: PublicKey; tickets: readonly OpenTicket[]; settled: SettledCash | null; shareRent?: number }): EarnPlan {
  const m = maker(a.payer, a.shareRent), st = a.settled;
  return {
    signers: m.signers,
    instructions: [
      ...(st && !st.recorded ? planCloseBatch(c).instructions : []),
      ...a.tickets.flatMap((x) => {
        const t = x.ticket, owed = x.back !== undefined && x.row.returning > 0n, first = owed ? place(c, x, m.account) : [];
        if (owed && !st && x.row.pvShares === 0n) return first; // Materialize closes it itself
        const to = m.account(x.pay, c.quoteMint, t.owner);
        return [...first, ...to.make, st ? earn.claimSettled(c.program, { cfg: c.address, ticket: x.address, ownerWallet: t.owner, destTok: to.key, cashTok: c.cfg.cashTok, pda: c.pda, quoteMint: c.quoteMint })
          : earn.completeExit(c.program, { cfg: c.address, ticket: x.address, ownerWallet: t.owner, shareMint: mintOf(c, t.cls), pvProgram: c.cfg.pvProgram, pvIx: pvWithdraw(c.cfg.pvProgram, vaultAccounts(c), { ...pvArgs(c), destToken: to.key, burnShares: 1n }), pda: c.pda })];
      }),
    ],
  };
}
/** permissionless, on the upgraded vault only: the vault pays the whole batch into the tranche's own account (its op 9), and the tranche takes note (CloseBatch). Then `planPayOwners`. */
export function planSettleQueue(c: EarnCtx): EarnPlan {
  return { signers: [], instructions: [pvSettleMaturedWithdraw(c.cfg.pvProgram, vaultAccounts(c), { ...pvArgs(c), destToken: c.cfg.cashTok }), ...planCloseBatch(c).instructions] };
}
/** permissionless: [Sync (spot-aligned, flat vault), LaunchBatch]; only inside the launch window (`TrancheView.launch.windowOpen`). */
export function planLaunchBatch(c: EarnCtx): EarnPlan {
  return {
    signers: [],
    instructions: [
      earn.sync(c.program, { cfg: c.address, vault: c.cfg.pvVault, receipt: c.cfg.pvReceipt, vaultPfl: c.cfg.pvPortfolio, percolator: c.percolator, markets: [], seniorMint: c.cfg.seniorMint, juniorMint: c.cfg.juniorMint, spot: {} }),
      earn.launchBatch(c.program, { cfg: c.address, pvProgram: c.cfg.pvProgram, pvIx: pvRequestWithdraw(c.cfg.pvProgram, { ...pvArgs(c), shares: 1n }), pda: c.pda, seniorMint: c.cfg.seniorMint, juniorMint: c.cfg.juniorMint }),
    ],
  };
}
/** the owner collects a launched ticket: [junior share ATA, Materialize when the ticket got only part of its group, the owner's quote account if it is gone, CompleteExit (owner signs)].
 *  The quote account is made by the idempotent instruction every time: whether its address holds an account says nothing, because anybody can send SOL to it. Not with `destTok`, which has to exist.
 *  `minOut` (quote atoms): the program refuses (1009) to pay less (ignored by the program before v7).
 *  `maxShares`: collect only that part; 0 or absent = all. PV shares (`TicketRow.pvShares`), except on a direct tranche, where it counts TRANCHE shares (`TicketRow.direct.collectShares`). */
export function planCompleteExit(c: EarnCtx, a: { owner: PublicKey; ticket: TicketRow; destTok?: PublicKey; minOut?: bigint; maxShares?: bigint } & Into): EarnPlan {
  if ((a.minOut ?? 0n) < 0n || (a.maxShares ?? 0n) < 0n) throw new RangeError("minOut and maxShares must be >= 0");
  const t = a.ticket.ticket, cls = t.cls, owner = a.owner;
  const m = maker(owner, a.shareRent);
  const needsMaterialize = t.state === 0 && a.ticket.launched && cls === Class.junior && t.shares > model.mat(t.shares, c.cfg.grpJ.sh, c.cfg.grpJFill);
  // a part-launched junior ticket whose launched part is 0 PV shares is closed by Materialize itself: a CompleteExit after it would fail the whole transaction
  const back = needsMaterialize ? place(c, { address: a.ticket.address, ticket: t, back: a.into?.junior ?? usual(c.cfg.juniorMint, owner) }, m.account) : [], only = needsMaterialize && a.ticket.pvShares === 0n;
  const to = only ? null : a.destTok ? { key: a.destTok, make: [] } : m.account(a.into?.quote ?? usual(c.quoteMint, owner), c.quoteMint, owner);
  return {
    signers: m.signers,
    instructions: [
      ...back,
      ...(to ? [...to.make, earn.completeExit(c.program, { cfg: c.address, ticket: a.ticket.address, ownerWallet: owner, shareMint: mintOf(c, cls), pvProgram: c.cfg.pvProgram,
        pvIx: pvWithdraw(c.cfg.pvProgram, vaultAccounts(c), { ...pvArgs(c), destToken: to.key, burnShares: 1n }), pda: c.pda, ownerSigns: true, maxShares: a.maxShares, minOut: a.minOut })] : []),
    ],
  };
}
/** a ticket of a batch that someone else settled: ClaimSettled pays its share of the cash in cashTok into the owner's quote account. Without `minOut` nobody has to sign and the program pays whatever is
 *  there once the batch is final; a user's own collect goes through `planCollectSettled` */
export function planClaimSettled(c: EarnCtx, a: { owner: PublicKey; ticket: PublicKey; minOut?: bigint; /** absent = the associated account */ destTok?: PublicKey }): EarnPlan {
  return { signers: [], instructions: [earn.claimSettled(c.program, { cfg: c.address, ticket: a.ticket, ownerWallet: a.owner, destTok: a.destTok ?? getAssociatedTokenAddressSync(c.quoteMint, a.owner), cashTok: c.cfg.cashTok, pda: c.pda, quoteMint: c.quoteMint, minOut: a.minOut })] };
}
/** permissionless: bring stray money of a settled batch into cashTok */
export function planSweep(c: EarnCtx, strays: readonly { key: PublicKey }[]): EarnPlan {
  return { signers: [], instructions: strays.map((x) => earn.sweep(c.program, { cfg: c.address, receipt: c.cfg.pvReceipt, srcTok: x.key, cashTok: c.cfg.cashTok, pda: c.pda, quoteMint: c.quoteMint })) };
}
/** The owner collects a ticket of a settled batch: [Sweep each stray, or CloseBatch when the settle is not recorded yet; Materialize when the ticket's group was launched only in part; the owner's quote account if it is
 *  gone; ClaimSettled signed by the owner]. The program refuses (1009) to pay less than `minOut` (required: 0n says "close it for nothing"). Pass at most a few strays, the rest with `planSweep` before. */
export function planCollectSettled(c: EarnCtx, a: { owner: PublicKey; ticket: TicketRow; settled: SettledCash; minOut: bigint } & Into): EarnPlan {
  if (a.minOut < 0n) throw new RangeError("minOut must be >= 0");
  const m = maker(a.owner, a.shareRent), first = a.settled.strays.length ? planSweep(c, a.settled.strays) : a.settled.recorded ? null : planCloseBatch(c);
  const back = a.ticket.ticket.state === 0 && a.ticket.returning > 0n ? place(c, { address: a.ticket.address, ticket: a.ticket.ticket, back: a.into?.junior ?? usual(c.cfg.juniorMint, a.owner) }, m.account) : [];
  const to = m.account(a.into?.quote ?? usual(c.quoteMint, a.owner), c.quoteMint, a.owner);
  return {
    signers: m.signers,
    instructions: [
      ...(first?.instructions ?? []),
      ...back, ...to.make,
      ...planClaimSettled(c, { owner: a.owner, ticket: a.ticket.address, minOut: a.minOut, destTok: to.key }).instructions,
    ],
  };
}
export function planCloseBatch(c: EarnCtx): EarnPlan {
  return { signers: [], instructions: [earn.closeBatch(c.program, { cfg: c.address, pvProgram: c.cfg.pvProgram, vault: c.cfg.pvVault, receipt: c.cfg.pvReceipt, pda: c.pda, vaultPfl: c.cfg.pvPortfolio })] };
}

/** Shares a deposit of `amount` should mint at today's class price, minus `slippageBps` (a floor for `minSharesOut`).
 *  A class with no shares yet mints its first deposit `min(aEff, amount) - DEAD` (aEff = the NAV the deposit adds; the program refuses it when `min(aEff, amount) <= DEAD`; at least DEAD = 1000
 *  shares stay in the class as dead shares). The floor is `amount - DEAD` less the slippage: it makes a deposit that someone else's first deposit + donation has made expensive revert.
 *  aEff can fall below `amount`: by PV's share rounding, and by 1000 more when the deposit is also the PV vault's own first (PV's dead shares). A first deposit then reverts with nothing lost
 *  when the slippage is smaller than that shortfall, and `slippageBps` 0 can revert a deposit of any size; for that, raise `slippageBps` or lower `minSharesOut`.
 *  A class that has shares but no value cannot take a deposit: floor 0. */
export function minSharesFor(p: ClassPricing, amount: bigint, slippageBps = 100n): bigint {
  if (slippageBps < 0n || slippageBps > 10_000n) throw new RangeError("slippageBps must be 0..10000");
  if (p.shares === 0n) { const m = amount > earn.DEAD ? amount - earn.DEAD : 0n; return m - (m * slippageBps) / 10_000n; }
  if (p.value === 0n) return 0n;
  const exp = (amount * p.shares) / p.value;
  return exp - (exp * slippageBps) / 10_000n;
}
