/**
 * The pools of the InsuranceModule: what stands behind a market. Money that is put in gives shares; losses of the market are paid out of it, and
 * fees that are paid in raise what a share is worth. A market has at most one pool of each kind, and names it itself (`bufferAuth`,
 * `insuranceAuth`), so no address of a pool is ever taken from outside: it is read from the market, or from the holder's receipt.
 * The numbers are the program's own (Insurance/Impl/Deposit, Request, Withdraw), rounded as it rounds them.
 */
import type { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { parseDex, parseInsPool, parseModuleInsReceipt, type InsPool, type Market, type ModuleInsReceipt } from "./core2/accounts.js";
import { BPS_DEN, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, STATUS, U64_MAX } from "./core2/constants.js";
import { createProgramAccount } from "./core2/create.js";
import { deriveInsPool } from "./core2/pda.js";
import { DEAD_INS_SHARES, insCancelWithdraw, insCloseReceipt, insDeposit, insForfeit, insRequestWithdraw, insWithdraw, type PoolKindNo } from "./core2/programs.js";
import { discoverReceipts } from "./core2/reads.js";
import { checkedMarket, isEmpty, marketOrWhy, ownedData, readTogether, type CoreKeys, type OneRead, type Reader } from "./core2/snapshot.js";

/** `buffer`: pays first when the market has a loss (the pool of the Launcher's markets). `insurance`: pays after it */
export type PoolKind = "buffer" | "insurance";
export interface PoolPrograms extends CoreKeys { insuranceModule: PublicKey }
export interface PoolView {
  address: PublicKey; kind: PoolKind; market: PublicKey; marketId: bigint;
  /** the program's record: shares, waiting times */ pool: InsPool;
  /** what all shares together own now. `cash`: what of it can be paid out now (the insurance of a market can be lent to winners) */
  money: bigint; cash: bigint;
  /** the fees that wait in the market until Launcher's `distribute` pays them out; a part of them goes to the buffer. 0 when the market is gone */
  rewardAccrued: bigint;
  /** why nobody can put money in now, or null */ closed: string | null;
  /** the market is resolved (STATUS.RESOLVED, not winding down): a withdrawal request's limit does not count any more. false when the market is closed */ resolved: boolean;
  /** a withdrawal has to be asked for this many slots before; and that long after the last deposit nothing leaves */
  withdrawDelaySlots: bigint; cooldownSlots: bigint;
  /** the slot of this read */ slot: bigint;
}
export interface StakeView {
  address: PublicKey; receipt: ModuleInsReceipt; pool: PoolView;
  /** what the shares are worth now, rounded down */ worth: bigint;
  /** the first slot in which money can leave, because of the last deposit. Every deposit into the same receipt starts this time again for all of it */
  cooldownUntil: bigint;
  /** what was asked for: the shares, the most that they can pay (fixed when it was asked; no limit in a resolved market), the first slot in which they can be taken */
  request: { shares: bigint; most: bigint; unlockSlot: bigint } | null;
}
export interface DepositQuote { market: PublicKey; kind: PoolKind; amount: bigint; /** shares for it now */ shares: bigint; /** the fewest shares taken */ minShares: bigint; /** what the shares are worth right after the deposit */ worth: bigint;
  /** the waiting times of the pool, chosen by whoever made it: a withdrawal has to be asked for so many slots before, and so long after a deposit nothing leaves */
  withdrawDelaySlots: bigint; cooldownSlots: bigint; maxSlippageBps: bigint }
/** `payout`: what is paid now. `worth`: what the shares are a claim on. The payout is less than the worth when a part of the insurance is lent to winners, or when fees came in after the request and the market is not resolved (the request's limit holds then): the shares are gone all the same */
export interface PayoutQuote { shares: bigint; payout: bigint; worth: bigint; /** the least money taken */ minPayout: bigint }

export const DEFAULT_POOL_SLIPPAGE_BPS = 100n;
const NAMES: readonly PoolKind[] = ["insurance", "buffer"];
const kindNo = (k: PoolKind): PoolKindNo => (k === "buffer" ? 1 : 0);
const less = (x: bigint, bps: bigint = DEFAULT_POOL_SLIPPAGE_BPS): bigint => {
  if (bps < 0n || bps > BPS_DEN) throw new RangeError(`maxSlippageBps must be 0..10000, got ${bps}`);
  const y = x - (x * bps) / BPS_DEN; return y < 1n ? 1n : y;
};
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const above0 = (x: bigint, what: string) => { if (x <= 0n) throw new RangeError(`${what} must be above 0, got ${x}`); };

/** A pool account of this module for this Core and dex, at the address that its own numbers give */
function checkedPool(r: OneRead, address: PublicKey, k: PoolPrograms): { pool: InsPool; kind: PoolKind } {
  const what = "the pool", data = ownedData(r.account(address), address, k.insuranceModule, what, "InsuranceModule");
  if (data.length !== INS_POOL_SIZE) throw new Error(`${what} ${address.toBase58()} is not a pool`);
  const pool = parseInsPool(data);
  if (!pool.percolator.equals(k.core) || !pool.dex.equals(k.dex)) throw new Error(`${what} ${address.toBase58()} belongs to another Core or dex`);
  if (pool.poolKind > 1 || !deriveInsPool(k.insuranceModule, pool.market, pool.cooldownSlots, pool.withdrawDelaySlots, pool.poolKind as PoolKindNo)[0].equals(address))
    throw new Error(`${what} ${address.toBase58()} is not at the address of a pool`);
  return { pool, kind: NAMES[pool.poolKind] };
}
/** `m` null: the market of the pool is closed (or was made again): nothing is behind the shares any more */
function view(r: OneRead, address: PublicKey, k: PoolPrograms, at: { pool: InsPool; kind: PoolKind }, m: Market | null): PoolView {
  const { pool, kind } = at, cash = !m ? 0n : kind === "buffer" ? m.buffer : m.insurance, money = m && kind === "insurance" ? cash + m.insFronted : cash;
  const closed = !m ? "the market is closed" : m.status !== STATUS.ACTIVE ? "the market is ending" : kind === "insurance" && m.insFronted > 0n ? "part of the insurance is lent to winners"
    // the program takes no deposit into a pool with more than 1,000 shares for each atom of its money (508)
    : pool.totalShares > DEAD_INS_SHARES * cash ? (cash === 0n ? "the pool has lost everything" : "the pool has lost nearly everything, and takes money again once it holds more") : null;
  return { address, kind, market: pool.market, marketId: pool.marketId, pool, money, cash, rewardAccrued: m?.rewardAccrued ?? 0n, closed, resolved: !!m && m.status === STATUS.RESOLVED, withdrawDelaySlots: pool.withdrawDelaySlots, cooldownSlots: pool.cooldownSlots, slot: r.slot };
}
const TRIES = 4;
/** The pool that the market names. Throws when it names none, or something that is no pool of this module. `also`: further accounts out of the same read. */
export async function readPool(conn: Reader, k: PoolPrograms, a: { market: PublicKey; kind: PoolKind }, also: readonly PublicKey[] = []): Promise<{ pool: PoolView; read: OneRead }> {
  if (!NAMES.includes(a.kind)) throw new Error(`kind must be "buffer" or "insurance", got ${String(a.kind)}`);
  let address: PublicKey | null = null;
  for (let i = 0; i < TRIES; i++) {
    const read = await readTogether(conn, [a.market, k.dex, ...(address ? [address] : []), ...also]), m = checkedMarket(read.account(a.market), { market: a.market }, k);
    const named = a.kind === "buffer" ? m.bufferAuth : m.insuranceAuth;
    if (!named) throw new Error(`market ${a.market.toBase58()} has no ${a.kind} pool`);
    if (address?.equals(named)) {
      const at = checkedPool(read, address, k);
      if (at.kind !== a.kind || !at.pool.market.equals(a.market)) throw new Error(`${address.toBase58()} is not the ${a.kind} pool of market ${a.market.toBase58()}`);
      if (at.pool.marketId !== m.marketId) throw new Error(`the pool ${address.toBase58()} belongs to an earlier market at this address: nothing can be put in`);
      return { pool: view(read, address, k, at, m), read };
    }
    address = named;
  }
  throw new Error("the node's answers do not fit together: read again");
}
/** A receipt with its pool and market, out of one read. The market may be gone: then the shares are worth nothing. */
export async function readStake(conn: Reader, k: PoolPrograms, address: PublicKey): Promise<{ stake: StakeView; read: OneRead }> {
  const s = await stakeAt(conn, k, address);
  if (!s) throw new Error(`the receipt ${address.toBase58()}: account not found`);
  return s;
}
/** null: there is no receipt (any more), or with `bad`: it, its pool or its market is not what it should be. A node that does not answer throws all the same */
async function stakeAt(conn: Reader, k: PoolPrograms, address: PublicKey, bad?: (why: string) => void): Promise<{ stake: StakeView; read: OneRead } | null> {
  let names: PublicKey[] = [];
  for (let i = 0; i < TRIES; i++) {
    const read = await readTogether(conn, [address, k.dex, ...names]);
    try {
      if (isEmpty(read.account(address))) return null;
      const receipt = checkedReceipt(read, address, k), has = (x: PublicKey) => names.some((n) => n.equals(x));
      const at = has(receipt.pool) ? checkedPool(read, receipt.pool, k) : null, next = [receipt.pool, ...(at ? [at.pool.market] : [])];
      if (!at || !has(at.pool.market)) { names = next; continue; }
      const m = marketOrWhy(read.account(at.pool.market), at.pool, k); // the one with the pool's number: whatever else lies there has nothing to do with the shares
      return { stake: stakeOf(address, receipt, view(read, receipt.pool, k, at, typeof m === "string" ? null : m)), read };
    } catch (e) { if (!bad) throw e; bad((e as Error).message); return null; }
  }
  throw new Error("the node's answers do not fit together: read again");
}
/** All receipts of a holder with this Core and dex, each with its pool, also where the market is gone. `market`, `kind`: only those. `skipped`: is told of each receipt that cannot be read, and why; without it such receipts are left out of the list and nothing says so */
export async function findStakes(conn: Connection, k: PoolPrograms, a: { owner: PublicKey; market?: PublicKey; kind?: PoolKind }, skipped?: (receipt: PublicKey, why: string) => void): Promise<StakeView[]> {
  const out: StakeView[] = [];
  for (const row of await discoverReceipts(conn, k.insuranceModule, { owner: a.owner })) {
    const r = await readTogether(conn, [row.data.pool]), bad = (why: string) => skipped?.(row.address, why); let pool;
    try { pool = parseInsPool(ownedData(r.account(row.data.pool), row.data.pool, k.insuranceModule, "the pool", "InsuranceModule")); } catch (e) { bad((e as Error).message); continue; }
    if (!pool.percolator.equals(k.core) || !pool.dex.equals(k.dex) || (a.market && !pool.market.equals(a.market)) || (a.kind && NAMES[pool.poolKind] !== a.kind)) continue;
    const s = await stakeAt(conn, k, row.address, bad);
    if (s) out.push(s.stake); // else it was closed since the list was made
  }
  return out;
}
function checkedReceipt(r: OneRead, address: PublicKey, k: PoolPrograms): ModuleInsReceipt {
  return parseModuleInsReceipt(ownedData(r.account(address), address, k.insuranceModule, "the receipt", "InsuranceModule"));
}
export function stakeOf(address: PublicKey, receipt: ModuleInsReceipt, pool: PoolView): StakeView {
  return {
    address, receipt, pool, worth: worthOf(pool, receipt.shares), cooldownUntil: pool.cooldownSlots === 0n ? 0n : receipt.lastDepositSlot + pool.cooldownSlots,
    request: receipt.pendingWithdrawShares > 0n ? { shares: receipt.pendingWithdrawShares, most: receipt.exitCapPayout, unlockSlot: receipt.withdrawUnlockSlot } : null,
  };
}
const worthOf = (p: PoolView, shares: bigint): bigint => (p.pool.totalShares === 0n ? 0n : (shares * p.money) / p.pool.totalShares);

/**
 * What all shares together are a claim on when the program takes a request or a give-up: for a buffer all the fees that wait count too, whatever
 * part of them the buffer gets later. `paidInFront`: a payout stands in front, in the same transaction, and puts this much into the buffer: then nothing waits.
 */
const claimOf = (p: PoolView, shares: bigint, paidInFront?: bigint): bigint => {
  const waiting = p.kind === "buffer" ? p.rewardAccrued : 0n;
  if (paidInFront !== undefined && (paidInFront < 0n || paidInFront > waiting)) throw new RangeError(`paidInFront must be 0..${waiting}, the fees that wait for this pool, got ${paidInFront}`);
  return p.pool.totalShares === 0n ? 0n : (shares * (p.money + (paidInFront ?? waiting))) / p.pool.totalShares;
};

/** What a deposit gives now. The first deposit of a pool leaves 1,000 shares behind for good. Throws with the reason when the program would refuse it. */
export function quoteDeposit(p: PoolView, amount: bigint, maxSlippageBps?: bigint): DepositQuote {
  above0(amount, "amount");
  if (p.closed) throw new Error(`nothing can be put into this pool now: ${p.closed}`);
  const total = p.pool.totalShares;
  if (total === 0n && amount <= DEAD_INS_SHARES) throw new Error(`the first deposit must be more than ${DEAD_INS_SHARES}`);
  const shares = total === 0n ? amount - DEAD_INS_SHARES : (amount * total) / p.cash;
  if (shares === 0n) throw new Error(`${amount} is worth less than one share of this pool`);
  if (total + shares > U64_MAX) throw new Error("the pool has lost nearly everything: so many shares cannot be counted. Put in less, or wait until fees have come in");
  const worth = total === 0n ? shares : (shares * (p.cash + amount)) / (total + shares);
  // shares are whole: when one is dear, what is left over goes to the others
  if (total > 0n && worth < less(amount, maxSlippageBps)) throw new Error(`one share costs ${ceilDiv(p.cash, total)}, and shares are whole: ${amount} would give ${shares} of them, worth ${worth}. Put in a multiple of that price`);
  return { market: p.market, kind: p.kind, amount, shares, minShares: less(shares, maxSlippageBps), worth, withdrawDelaySlots: p.withdrawDelaySlots, cooldownSlots: p.cooldownSlots, maxSlippageBps: maxSlippageBps ?? DEFAULT_POOL_SLIPPAGE_BPS };
}
/**
 * What `shares` (default: all that can be taken) pay now. Throws with the reason when the program would refuse it.
 * `paidInFront`: what a payout in front of the withdrawal, in the same transaction, puts into the buffer (`feeParts(...).buffer` of the fees that wait).
 */
export function quotePayout(s: StakeView, shares?: bigint, maxSlippageBps?: bigint, paidInFront?: bigint): PayoutQuote {
  const p = s.pool, asked = p.withdrawDelaySlots > 0n, q = shares ?? (asked ? s.request?.shares ?? 0n : s.receipt.shares), wait = (until: bigint) => `${until - p.slot} more slots (until slot ${until})`;
  if (s.receipt.shares === 0n) throw new Error("this receipt holds no shares");
  if (asked && !s.request) throw new Error(`a withdrawal from this pool must be asked for ${p.withdrawDelaySlots} slots before: poolRequestWithdraw`);
  above0(q, "shares");
  if (q > s.receipt.shares) throw new Error(`the receipt holds ${s.receipt.shares} shares, not ${q}`);
  if (s.cooldownUntil > p.slot) throw new Error(`the last deposit has to stay ${wait(s.cooldownUntil)}`);
  if (asked && q > s.request!.shares) throw new Error(`${s.request!.shares} shares were asked for, not ${q}`);
  if (asked && s.request!.unlockSlot > p.slot) throw new Error(`the withdrawal opens in ${wait(s.request!.unlockSlot)}`);
  const claim = claimOf(p, q, paidInFront), in_ = paidInFront ?? 0n;
  const part = (q * (p.cash + in_)) / p.pool.totalShares, most = asked && !p.resolved ? (q * s.request!.most) / s.request!.shares : part, payout = part < most ? part : most;
  if (payout === 0n) throw new Error(p.money + in_ > 0n ? "nothing can be paid out for these shares now"
    : claim > 0n ? "the buffer holds nothing for these shares until the fees that wait are paid out: put Launcher's distribute in front, in the same transaction, and give what it puts into the buffer as paidInFront"
    : "the shares are worth nothing: poolClose gives them up and returns the rent");
  return { shares: q, payout, worth: (q * (p.money + in_)) / p.pool.totalShares, minPayout: less(payout, maxSlippageBps) };
}

// ---------------------------------------------------------------- instructions
type Money = { mint: PublicKey; vault: PublicKey };
const moneyOf = (r: OneRead, k: PoolPrograms): Money => { const d = parseDex(ownedData(r.account(k.dex), k.dex, k.core, "dex")); return { mint: d.quoteMint, vault: d.vault }; };
const accounts = (k: PoolPrograms, p: PoolView, m: Money, receipt: PublicKey, owner: PublicKey) => ({ pool: p.address, receipt, owner, market: p.market, percolatorProgram: k.core, dex: k.dex, ...m });
const mine = (s: StakeView, owner: PublicKey) => { if (!s.receipt.owner.equals(owner)) throw new Error(`the receipt ${s.address.toBase58()} belongs to ${s.receipt.owner.toBase58()}`); };

export interface PoolDepositArgs extends Pick<DepositQuote, "market" | "kind" | "amount"> {
  owner: PublicKey; sourceToken: PublicKey;
  /** the holder's receipt in this pool, or a new key pair's public key (it signs): then the receipt is made first */ receipt: PublicKey;
  /** from the quote that the user saw. Without it: worked out now, less `maxSlippageBps` (default 1 %) */ minShares?: bigint; maxSlippageBps?: bigint;
  /** from the quote: throws when the market's pool has longer waiting times by now */ withdrawDelaySlots?: bigint; cooldownSlots?: bigint;
}
export async function poolDepositIxs(conn: Reader, k: PoolPrograms, a: PoolDepositArgs, receiptRent: () => Promise<number>): Promise<TransactionInstruction[]> {
  const { pool, read } = await readPool(conn, k, a, [a.receipt]), q = quoteDeposit(pool, a.amount, a.maxSlippageBps), fresh = read.account(a.receipt) === null;
  for (const wait of ["withdrawDelaySlots", "cooldownSlots"] as const) if (pool[wait] > (a[wait] ?? pool[wait])) throw new Error(`the pool keeps money for ${pool[wait]} slots now (${wait}), longer than the ${a[wait]} that were agreed to: ask for a new quote`);
  if (a.minShares !== undefined) above0(a.minShares, "minShares");
  if (a.minShares !== undefined && q.shares < a.minShares) throw new Error(`${a.amount} gives ${q.shares} shares now, fewer than the ${a.minShares} that were agreed to: ask for a new quote`);
  if (!fresh) {
    const r = checkedReceipt(read, a.receipt, k);
    if (!r.pool.equals(pool.address) || !r.owner.equals(a.owner)) throw new Error(`the receipt ${a.receipt.toBase58()} belongs to another pool or holder`);
  }
  return [
    ...(fresh ? [createProgramAccount({ payer: a.owner, account: a.receipt, programId: k.insuranceModule, space: MODULE_INS_RECEIPT_SIZE, lamports: await receiptRent() })] : []),
    insDeposit(k.insuranceModule, { ...accounts(k, pool, moneyOf(read, k), a.receipt, a.owner), sourceToken: a.sourceToken, amount: a.amount, minShares: a.minShares ?? q.minShares, freshReceipt: fresh }),
  ];
}
export async function poolRequestIxs(conn: Reader, k: PoolPrograms, a: { receipt: PublicKey; owner: PublicKey; shares?: bigint }): Promise<TransactionInstruction[]> {
  const { stake: s } = await readStake(conn, k, a.receipt), shares = a.shares ?? s.receipt.shares;
  mine(s, a.owner);
  if (s.pool.withdrawDelaySlots === 0n) throw new Error("this pool has no waiting time: withdraw at once");
  if (s.request) throw new Error("a withdrawal is asked for already: take it, or cancel it first");
  above0(shares, "shares");
  if (shares > s.receipt.shares) throw new Error(`the receipt holds ${s.receipt.shares} shares, not ${shares}`);
  // as the program counts them: the fees that wait for a buffer count, so an empty buffer can be asked for while they wait
  if (claimOf(s.pool, shares) === 0n) throw new Error(claimOf(s.pool, s.receipt.shares) === 0n ? "the shares are worth nothing: poolClose gives them up and returns the rent" : "so few shares are worth nothing: ask for more");
  return [insRequestWithdraw(k.insuranceModule, { pool: s.pool.address, receipt: a.receipt, owner: a.owner, market: s.pool.market, shares })];
}
export async function poolCancelIxs(conn: Reader, k: PoolPrograms, a: { receipt: PublicKey; owner: PublicKey }): Promise<TransactionInstruction[]> {
  const { stake: s } = await readStake(conn, k, a.receipt);
  mine(s, a.owner);
  if (!s.request) throw new Error("no withdrawal is asked for");
  return [insCancelWithdraw(k.insuranceModule, a)];
}
/** `paidInFront`: as in `quotePayout`. The caller puts that payout in front of the returned instructions, in the same transaction */
export async function poolWithdrawIxs(conn: Reader, k: PoolPrograms, a: { receipt: PublicKey; owner: PublicKey; destToken: PublicKey; shares?: bigint; minPayout?: bigint; maxSlippageBps?: bigint; paidInFront?: bigint }): Promise<TransactionInstruction[]> {
  const { stake: s, read } = await readStake(conn, k, a.receipt);
  mine(s, a.owner);
  const q = quotePayout(s, a.shares, a.maxSlippageBps, a.paidInFront);
  if (a.minPayout !== undefined && q.payout < a.minPayout) throw new Error(`${q.shares} shares pay ${q.payout} now, less than the ${a.minPayout} asked for`);
  if (a.minPayout === undefined && q.payout < less(q.worth, a.maxSlippageBps))
    throw new Error(`${q.shares} shares are worth ${q.worth}, but only ${q.payout} is paid for them now: ${s.pool.cash < s.pool.money ? "part of the insurance is lent to winners and comes back" : "the pool gained after the withdrawal was asked for, and the payout was fixed then. poolCancelRequest and a new request count the gain"}. To take the smaller sum all the same, give minPayout`);
  return [insWithdraw(k.insuranceModule, { ...accounts(k, s.pool, moneyOf(read, k), a.receipt, a.owner), destToken: a.destToken, shares: q.shares, minPayout: a.minPayout ?? q.minPayout, poolKind: kindNo(s.pool.kind) })];
}
/**
 * Close an empty receipt; the rent goes to the owner. Shares that are worth nothing are given up first; shares that are worth something throw,
 * also when only fees that wait make them so (the program answers 516). `paidInFront`: as in `quotePayout`, when the caller puts a payout in front.
 */
export async function poolCloseIxs(conn: Reader, k: PoolPrograms, a: { receipt: PublicKey; owner: PublicKey; paidInFront?: bigint }): Promise<TransactionInstruction[]> {
  const { stake: s } = await readStake(conn, k, a.receipt), close = insCloseReceipt(k.insuranceModule, a);
  mine(s, a.owner);
  if (s.receipt.shares === 0n) return [close];
  const due = claimOf(s.pool, s.receipt.shares, a.paidInFront);
  if (s.worth > 0n) throw new Error(`the receipt still holds ${s.receipt.shares} shares worth ${s.worth}: withdraw them first`);
  if (due > 0n) throw new Error(`the receipt's ${s.receipt.shares} shares have a part of the fees that wait in the market (${due}), so they cannot be given up: ${s.pool.withdrawDelaySlots > 0n ? "ask for them (poolRequestWithdraw)" : "withdraw them with a payout in front (paidInFront)"}`);
  return [insForfeit(k.insuranceModule, { pool: s.pool.address, receipt: a.receipt, owner: a.owner, market: s.pool.market }), close];
}
