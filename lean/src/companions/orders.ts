/**
 * Priced orders against a pool (RiskController ops 10 to 22, Companions/PoolOrders.lean, docs/pool-orders.md).
 * A trader's app signs an order; the price servers put their prices and signatures next to it and send one transaction.
 */
import { Ed25519Program, Keypair, PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { RC_CFG_ORDERS, deriveTakerRec, initRec, isUserMarket, parseRiskCfg } from "./risk.js";
import type { PoolKeys } from "./risk-exit.js";
import { refreshPortfolio } from "../core2/ix.js";

const w = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: false });
const words = (...x: bigint[]) => { const b = Buffer.alloc(8 * x.length); x.forEach((v, i) => b.writeBigUInt64LE(v, 8 * i)); return b; };
const head = (op: number, rest: Buffer = Buffer.alloc(0)) => { const b = Buffer.alloc(8); b[0] = op; return Buffer.concat([b, rest]); };

export const SEAT_MAGIC = 0x54534c50, SEAT_SIZE = 320, KEYS = 4, SEAT_SEED = Buffer.from("seat"), ORDER_SIZE = 96, ORDER_TAG = Buffer.from("PLORDER1");
export const FRESH_SLOTS = 10n, ASK_DELAY = 12n, ASK_LIFE = 20n, PUSH_DELAY = 15n, PUSH_AGE = 60n, PUSH_LIFE = 150n, /** bps between the mark and a price, for openings */ ORDER_GAP = 100n;
export const OERR = { ordersOnly: 1040, badSeat: 1041, busy: 1042, badOrder: 1043, notTrader: 1044, usedUp: 1045, expired: 1046, badQuote: 1047, apart: 1048, worstPrice: 1049, far: 1050, full: 1051, notYet: 1052, notOrders: 1053, notHit: 1054, calm: 1055 } as const;

export const deriveSeat = (program: PublicKey, rcfg: PublicKey, wallet: PublicKey) => PublicKey.findProgramAddressSync([SEAT_SEED, rcfg.toBuffer(), wallet.toBuffer()], program);

export type Pool = Omit<PoolKeys, "feedProof">;
export const ALL = (1n << 64n) - 1n, MAX_PRICE = 1_000_000_000_000n;
export type Order = { seat: PublicKey; /** the seat's next number (`seq`), or for a resting order a free one (`restFree`) */ seq: bigint; qty: bigint; worst: bigint; buys: boolean; reduceOnly?: boolean; madeSlot: bigint; lastSlot: bigint;
  /** lives long and has a number of its own, so other trades of the seat do not end it: a limit, a stop loss, a take profit */ resting?: boolean;
  /** fills only when all signed prices are at or below this price, or at or above it (`above`) */ trigger?: bigint; above?: boolean };
/** slots that an ordinary order may live */
export const MOST_SLOTS = 50n, /** resting numbers have this bit */ REST_BIT = 1n << 63n;

/** the 96 bytes that the trader's key signs */
export function orderMessage(o: Order): Buffer {
  const bad = (why: string): never => { throw new RangeError(`order: ${why}`); };
  if (o.worst <= 0n) bad("say the worst price"); if (o.qty <= 0n || o.qty > ALL) bad("quantity"); if (o.qty === ALL && !o.reduceOnly) bad("\"all of it\" is for reduce-only orders");
  if (o.madeSlot < 0n || o.lastSlot < o.madeSlot) bad("it ends before it begins"); if (!o.resting && o.lastSlot - o.madeSlot > MOST_SLOTS) bad("it lives longer than 50 slots: no server takes it");
  const t = o.trigger ?? 0n; if (t < 0n || t > MAX_PRICE) bad("trigger"); if (o.above && t === 0n) bad("a direction without a trigger"); if (((o.seq & REST_BIT) !== 0n) !== !!o.resting) bad("this number is for the other kind of order");
  return Buffer.concat([ORDER_TAG, o.seat.toBuffer(), words(o.seq, o.qty, o.worst, (o.buys ? 1n : 0n) | (o.reduceOnly ? 2n : 0n) | (o.resting ? 4n : 0n) | (o.above ? 8n : 0n), o.madeSlot, o.lastSlot, t)]);
}
export function parseOrder(b: Buffer): Order {
  if (b.length !== ORDER_SIZE || !b.subarray(0, 8).equals(ORDER_TAG)) throw new Error("order: not one of ours");
  const u = (i: number) => b.readBigUInt64LE(i), f = u(64); if (f > 15n) throw new Error("order: flags");
  return { seat: new PublicKey(b.subarray(8, 40)), seq: u(40), qty: u(48), worst: u(56), buys: (f & 1n) === 1n, reduceOnly: (f & 2n) === 2n, madeSlot: u(72), lastSlot: u(80), ...(f & 4n ? { resting: true } : {}), ...(u(88) ? { trigger: u(88), above: (f & 8n) !== 0n } : {}) };
}
/** the Ed25519 instruction; it must be the first of the transaction */
export const orderIx = (key: PublicKey, signature: Uint8Array, o: Order) => Ed25519Program.createInstructionWithPublicKey({ publicKey: key.toBytes(), message: orderMessage(o), signature });
export const signOrderIx = (key: Keypair, o: Order) => Ed25519Program.createInstructionWithPrivateKey({ privateKey: key.secretKey, message: orderMessage(o) });

/** Three instructions that make the empty account of a seat; `payer` pays its rent. */
export function prepareSeatIxs(p: Pool, a: { wallet: PublicKey; payer: PublicKey; lamports: number }) {
  const [seat] = deriveSeat(p.program, p.cfg, a.wallet);
  const step = () => new TransactionInstruction({ programId: p.program, data: Buffer.from([10]), keys: [w(seat), r(p.cfg), r(a.wallet), r(SystemProgram.programId)] });
  return [SystemProgram.transfer({ fromPubkey: a.payer, toPubkey: seat, lamports: a.lamports }), step(), step()];
}
/** a key whose last slot is 0 never trades, and nothing says so */
const keyWords = (a: { key?: PublicKey; keyEnd?: bigint }) => { if (!a.key !== !a.keyEnd) throw new RangeError("`key` and `keyEnd`, its last slot, belong together"); return Buffer.concat([words(a.keyEnd ?? 0n), (a.key ?? PublicKey.default).toBuffer()]); };
/** `portfolio`: a new Core account, it signs. `key`: may trade until slot `keyEnd`, never withdraw. */
export const openSeat = (p: Pool, a: { wallet: PublicKey; portfolio: PublicKey; key?: PublicKey; keyEnd?: bigint }) => new TransactionInstruction({ programId: p.program,
  data: head(11, keyWords(a)),
  keys: [w(deriveSeat(p.program, p.cfg, a.wallet)[0]), r(p.cfg), r(a.wallet, true), r(p.percolator), r(p.dex), w(a.portfolio, true)] });
export const seatRecord = (p: Pool, a: { payer: PublicKey; portfolio: PublicKey }) => initRec(p.program, { cfg: p.cfg, payer: a.payer, takerPortfolio: a.portfolio });
/** `place` 0 to 3, one for each device; without `key` the place is empty again and that device can no longer trade */
export const setKey = (p: Pool, a: { wallet: PublicKey; place: number; key?: PublicKey; keyEnd?: bigint }) => { const data = head(12, keyWords(a)); if (!Number.isInteger(a.place) || a.place < 0 || a.place >= KEYS) throw new RangeError("setKey: place"); data[1] = a.place;
  return new TransactionInstruction({ programId: p.program, data, keys: [w(deriveSeat(p.program, p.cfg, a.wallet)[0]), r(p.cfg), r(a.wallet, true)] }); };
/** Money out, only by the wallet. `holds`: the seat has a position, so Core wants the portfolio fresh first. */
export function seatWithdraw(p: Pool, a: { wallet: PublicKey; portfolio: PublicKey; holds: boolean; dest: PublicKey; mint: PublicKey; vault: PublicKey; tokenProgram: PublicKey; amount: bigint }): TransactionInstruction[] {
  if (a.amount <= 0n) throw new RangeError("withdraw: amount");
  return [...(a.holds ? [fresh(p, a.portfolio)] : []), new TransactionInstruction({ programId: p.program,
    data: head(13, words(a.amount)), keys: [r(p.cfg), w(deriveSeat(p.program, p.cfg, a.wallet)[0]), r(a.wallet, true), r(p.percolator), r(p.dex), w(a.portfolio), w(a.dest), r(a.mint), w(a.vault), r(a.tokenProgram), r(p.market)] })];
}
/** Core Refresh of a portfolio that holds a position in this market and in no other */
export const fresh = (p: Pool, portfolio: PublicKey) => refreshPortfolio(p.percolator, { dex: p.dex, portfolio, markets: [p.market] });

const fillKeys = (p: Pool, seat: PublicKey, portfolio: PublicKey) => [w(p.cfg), r(p.percolator), r(p.dex), w(p.market), w(p.lpPortfolio), r(p.rcPda), w(portfolio), w(seat), w(deriveTakerRec(p.program, p.cfg, portfolio)[0])];
export type Quote = { keyIdx: number; key: PublicKey; price: bigint };
/** `quotes` in rising order of `keyIdx`; every key signs the transaction. `capUsd`: the most open interest a side may have after an opening. */
export function fastFill(p: Pool, a: { seat: PublicKey; portfolio: PublicKey; relayCfg: PublicKey; relayRoot: PublicKey; pusherSet: PublicKey; /** the account that the market's relay reads: its Pyth price account or its PushFeed feed */ source: PublicKey; quotes: Quote[]; capUsd: bigint; seenSlot: bigint; /** the signers' clock, unix s: the fill lands at most `FRESH_TIME` s after it (1046 later) */ time: number }) {
  if (a.quotes.length < 2 || a.quotes.length > 3) throw new RangeError("fill: two or three prices");
  a.quotes.forEach((q, i) => { if (!Number.isInteger(q.keyIdx) || q.keyIdx < 0 || q.keyIdx > 255 || (i > 0 && q.keyIdx <= a.quotes[i - 1].keyIdx)) throw new RangeError("fill: keys in rising order"); });
  const d = Buffer.alloc(48); d[0] = 14; a.quotes.forEach((q, i) => { d[1 + i] = q.keyIdx; d.writeBigUInt64LE(q.price, 8 + 8 * i); }); d.writeUInt32LE(a.time, 4); d.writeBigUInt64LE(a.capUsd, 32); d.writeBigUInt64LE(a.seenSlot, 40);
  return new TransactionInstruction({ programId: p.program, data: d, keys: [...fillKeys(p, a.seat, a.portfolio), r(a.relayCfg), r(a.relayRoot), r(a.pusherSet), r(SYSVAR_INSTRUCTIONS_PUBKEY), r(a.source), ...a.quotes.map((q) => r(q.key, true))] });
}
/** The wish to close, written on chain. `worst`: the least a seller or the most a buyer accepts; left out = any price. It stays until all of it is filled or it is dropped: one
 *  fill closes as much as the pool can take. One wish at a time (1042 else), also while the pool closes the seat (`Seat.forced`): the pool's part goes in any case and does not wait for the wish */
export function askClose(p: Pool, a: { seat: PublicKey; signer: PublicKey; qty: bigint; worst?: bigint }) {
  if (a.worst !== undefined && a.worst <= 0n) throw new RangeError("askClose: a worst price is above 0; leave it out for any price");
  return new TransactionInstruction({ programId: p.program, data: head(15, words(a.qty, a.worst ?? 0n)), keys: [w(a.seat), r(p.cfg), r(a.signer, true)] });
}
/** Anybody fills the wish, with `fresh` of the seat's account and of the pool's in front, for each that holds a position. Refused: 1052 not yet or too late (a price that our pushers agreed on 15 slots after the wish or later, 60 slots old at most, until `PUSH_LIFE`; Pyth: `ASK_DELAY` to `ASK_LIFE`), or a `near` wish further than a tenth from the mark; 106 the market has had
 * no price for `maxStaleness` slots, `crank` first; 108 the settled money of the seat does not pay the way from the mark to the price (it may be owed a gain: `fresh` of the seats that lost it); 107 what stays open would not have its margin, the pool has no room, or, from `fresh`, the seat has lost more than it has (`closeUnder`); 1041 the seat is closed. Lands without a close: no wish; or the wish ends, its worst price is missed, or
 * the price is further from the mark than Core trades and the pool does not hold all of the other side. Read the seat afterwards. `price`: a Pyth price account with the first update of the right second, or the market's PushFeed feed. `poolPart`: of a close by the pool only the pool's own part, for a keeper to whom the program has refused all of it */
export const settleClose = (p: Pool, a: { seat: PublicKey; portfolio: PublicKey; relayCfg: PublicKey; price: PublicKey; poolPart?: boolean }) => new TransactionInstruction({ programId: p.program, data: Buffer.from(a.poolPart ? [16, 1] : [16]), keys: [...fillKeys(p, a.seat, a.portfolio), r(a.relayCfg), r(a.price)] });
/** the owner takes the wish back, ASK_LIFE seconds after it (1052 before; 1042: there is none). While the pool closes the seat only the owner's own part goes, the pool's stays */
export const dropClose = (p: Pool, a: { seat: PublicKey; signer: PublicKey }) => new TransactionInstruction({ programId: p.program, data: Buffer.from([17]), keys: [w(a.seat), r(p.cfg), r(a.signer, true)] });
/** Anybody, when `lossBook(..)?.closeWinners`: the seat's position is against the pool's, so it is closed at the worse of the mark and the last price that our pushers agreed on (at most `maxSourceAge` of the relay old, 150 slots), as far as the pool holds the other side, or as far as the owner asked for if that is more, the price is new enough for their wish and holds their worst price. It waits for nothing: send `settleClose` right after this one, or behind it in the same transaction; with several seats this one for every seat first, then `settleClose` for each (one seat after the other leaves the pool with nearly half of its money against the rest: docs/pool-orders.md). No look is too late for the pool: at its stop the mark waits (`markWaits`) until its winners are closed. But nobody can open meanwhile, so be quick. A seat for which there is nothing to do is left out without an error, here and in `settleClose`. Its owner cannot drop it for `PUSH_LIFE` slots. An own wish that can still be filled keeps its size, its worst price and its own slot; one that is over does not come back. It uses no number. */
export const closeWinner = (p: Pool, a: { seat: PublicKey; portfolio: PublicKey }) => new TransactionInstruction({ programId: p.program, data: Buffer.from([21]), keys: [w(p.cfg), r(p.market), r(p.lpPortfolio), w(a.seat), r(a.portfolio), w(deriveTakerRec(p.program, p.cfg, a.portfolio)[0])] });
/** Anybody, in every transaction with a `crank` of a user's market, right before it: op 21 with the pool's accounts alone. If somebody sent Core's Op 12 past the controller, the pool holds less than at the last look (`needsLook`) and the
 *  mark waits, whichever way it goes, until the loss up to then is in the book. This writes it down; otherwise it does nothing. `closeWinner` with any seat does the same first, and so does every fill. */
export const look = (p: Pool) => new TransactionInstruction({ programId: p.program, data: Buffer.from([21]), keys: [w(p.cfg), r(p.market), r(p.lpPortfolio)] });
/** The contracts of a position of `units` (`rawBasis` of its leg) on a side with `oi` contracts and `raw` units, rounded down, as the programs count them (Lean `sideWorth`). For a side that Core has cut this is less than `units`. */
export const contractsOf = (units: bigint, oi: bigint, raw: bigint) => (raw <= oi ? units : (units * oi) / raw);
/** What the pool held at the last look, long above 0 (Lean `heldNow`); null: a pool that has not been looked at since the programs of 27 Dec. */
const heldThen = (cfg: Uint8Array): bigint | null => { const v = Buffer.from(cfg).readBigUInt64LE(416), m = v & ((1n << 62n) - 1n); return v === 0n ? null : v >> 63n ? m : -m; };
const size = (v: bigint) => (v < 0n ? -v : v);
/**
 * What the pool of a user's market lost lately (docs/pool-orders.md, "Whoever can move the price"), as the next fill will count it. `cfg`: the pool's account; `equity`: the
 * pool's settled money (capital + locked margin); `owed`: the gains that the market still owes it (`posPnl` of its leg after a Refresh), they count for `closeWinners` only; `position`: its contracts now, long above 0, rounded down (`contractsOf`). The loss is counted on what the pool held at the last look, so the answer is the one after a `look`. `room`: how much, in collateral atoms, a side of the market may be worth now.
 * Null: this pool has no book (a market on a public feed, by its `maxMoveBps`, or a pool of version 7).
 */
export function lossBook(cfg: Uint8Array, x: { maxMoveBps: bigint; mark: bigint; slot: bigint; equity: bigint; owed?: bigint; position: bigint }): { loss: bigint; room: bigint; closeWinners: boolean } | null {
  if (parseRiskCfg(Buffer.from(cfg)).version !== RC_CFG_ORDERS || !isUserMarket(x)) return null;
  const q = (o: number) => Buffer.from(cfg).readBigUInt64LE(o), P = 1_000_000n, max0 = (v: bigint) => (v > 0n ? v : 0n), dt = max0(x.slot - q(408));
  const gone = (heldThen(cfg) ?? x.position) * (q(400) - x.mark), fade = ((x.equity / 10n) * (dt < 78_840_000n ? dt : 78_840_000n)) / 216_000n, was = max0(q(392) - fade), all = x.equity + (x.owed ?? 0n);
  const loss = gone > 0n ? was + (gone + P - 1n) / P : max0(was - -gone / P); return { loss, room: 2n * max0(x.equity / 10n - loss), closeWinners: loss > all / 5n || (size(x.position) * x.mark + P - 1n) / P > all / 2n };
}
/** Does the pool hold less than at the last look (Lean `wasCut`)? Then the mark waits, both ways, until somebody has looked (`look`). The arguments are those of `lossBook`. */
export function needsLook(cfg: Uint8Array, x: Parameters<typeof lossBook>[1]): boolean {
  const then = heldThen(cfg); return lossBook(cfg, x) !== null && then !== null && size(x.position) < size(then);
}
/** Does the mark wait, once somebody has looked (Lean `markWaits`; before that it waits both ways: `needsLook`)? The pool is at its stop and holds something, however little, so the mark does not go further against it until its winners are closed. `lost`: that way is up (the pool is
 *  short) or down; null: the mark is free. The arguments are those of `lossBook`. */
export function markWaits(cfg: Uint8Array, x: Parameters<typeof lossBook>[1]): "up" | "down" | null {
  if (x.position === 0n || !lossBook(cfg, x)?.closeWinners) return null; return x.position < 0n ? "up" : "down";
}
/** The margin (bps of the position's value) under which `closeUnder` closes a seat. On a user's market (`book`: `lossBook` is not null) that is before Core's own line. */
export const closeLineBps = (x: { book: boolean; imBps: bigint; mmBps: bigint }) => x.mmBps + (x.book && x.imBps > x.mmBps ? (x.imBps - x.mmBps) / 4n : 0n);
/**
 * Anybody: closes the seats whose margin is under `closeLineBps` at the mark and at the source's price, up to 8 (7 in a transaction without a lookup table), and leaves out the others
 * without an error. On a user's market a seat that has Core's margin at the mark waits while the source is more than 1 % from the mark. The largest first: on a market with a public feed the pool must hold the other side of all of a position; on a user's market it takes contracts over, as far as its money allows. `source`: the relay's source account, as for `fastFill`. No Refresh before it. Refused with 106 when the market has had no price for `maxStaleness` slots: `crank` first.
 */
export const closeUnder = (p: Pool, a: { relayCfg: PublicKey; source: PublicKey; seats: { seat: PublicKey; portfolio: PublicKey }[] }) => {
  if (a.seats.length < 1 || a.seats.length > 8) throw new Error("1 to 8 seats");
  return overSeats(p, 22, a);
};
const overSeats = (p: Pool, op: number, a: Parameters<typeof closeUnder>[1]) => new TransactionInstruction({ programId: p.program, data: Buffer.from([op]), keys: [w(p.cfg), r(p.percolator), r(p.dex), w(p.market), w(p.lpPortfolio), r(p.rcPda), r(a.relayCfg), r(a.source),
    ...a.seats.flatMap((s) => [w(s.portfolio), w(s.seat), w(deriveTakerRec(p.program, p.cfg, s.portfolio)[0])])] });
/**
 * Anybody, when `sideOver(..)` is above 0: closes a long seat against a short seat, as far as the larger side is worth more than half of the pool's money (all of it while the mark is more than 1 % from the
 * source's price; it then lands and closes less than `sideOver` says, or nothing). The pool has no part in it.
 * Price: the source's, at most 1 % from the mark; without any fee. The largest seats first. Nothing to do is no error. No Refresh before it.
 */
export const closeTwo = (p: Pool, a: { relayCfg: PublicKey; source: PublicKey; long: { seat: PublicKey; portfolio: PublicKey }; short: { seat: PublicKey; portfolio: PublicKey } }) => overSeats(p, 23, { ...a, seats: [a.long, a.short] });
/**
 * How many contracts `closeTwo` may close now, over all seats: what the larger side of a user's market holds above half of the pool's money. 0: nothing. `cfg`, `equity`, `owed`, `position` as for
 * `lossBook`; the rest are the market's fields. The pool must not lose more when one side leaves after a run than when there had been only the other.
 */
export function sideOver(cfg: Uint8Array, x: { maxMoveBps: bigint; markPrice: bigint; oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint; equity: bigint; owed?: bigint; position: bigint }): bigint {
  if (parseRiskCfg(Buffer.from(cfg)).version !== RC_CFG_ORDERS || !isUserMarket(x) || x.markPrice === 0n) return 0n;
  const rec = (o: number) => Buffer.from(cfg).readBigUInt64LE(o), max0 = (v: bigint) => (v > 0n ? v : 0n), least = (a: bigint, b: bigint) => (a < b ? a : b), most = (((x.equity + (x.owed ?? 0n)) / 2n) * 1_000_000n) / x.markPrice;
  const held = (units: bigint, oi: bigint, raw: bigint, pool: bigint) => least(raw <= oi ? units : (units * oi) / raw, max0(oi - max0(pool)));
  const l = held(rec(440), x.oiLong, x.rawBasisLong, x.position), s = held(rec(448), x.oiShort, x.rawBasisShort, -x.position); return max0((l < s ? s : l) - most);
}
/** What `closeUnder` and `closeTwo` did, out of a transaction's `[172, how, price, contracts, portfolio]` lines; `portfolio`: the first 8 bytes of its address. */
export const UNDER = { event: 172n, closed: 1n, broke: 2n, two: 3n } as const;
/** the empty seat and its portfolio go, their lamports come back to the wallet; not in the slot in which it was opened (1052) */
export const closeSeat = (p: Pool, a: { wallet: PublicKey; portfolio: PublicKey }) => new TransactionInstruction({ programId: p.program, data: Buffer.from([19]), keys: [w(deriveSeat(p.program, p.cfg, a.wallet)[0]), r(p.cfg), w(a.wallet, true), r(p.percolator), w(a.portfolio)] });

export type Seat = { bump: number; /** a close on chain is open */ asked: boolean; /** and it is the pool's (`closeWinner`): `settleClose` fills it at once, at a price up to `maxSourceAge` of the relay old; it ends `PUSH_LIFE` slots after `askSlot`, and `closeWinner` does nothing until then */ forced: boolean; seq: bigint; wallet: PublicKey; rcfg: PublicKey; portfolio: PublicKey; /** while `forced`: what the owner asked for beside the pool's part, 0: nothing */ askQty: bigint; /** 0: any price. It never stops the pool's part */ askWorst: bigint; /** while `forced`: when the pool's close began */ askSlot: bigint; /** when the owner asked: a price fills the wish from 15 slots after it on */ ownSlot: bigint; /** the owner's wish closes only within a tenth of the mark (1052 further away): it stood beside a close by the pool, or a key was changed since */ near: boolean; askTime: bigint; /** the 64 numbers of resting orders that are valid now begin here; bit i of restUsed: filled or cancelled */ restBase: bigint; restUsed: bigint; keys: { place: number; key: PublicKey; end: bigint }[] };
/** The slot of the owner's wish beside a close by the pool that began in slot `at`, from byte 7 of the seat: so many slots after it, or above 150 before it, one by one up to 60 and in steps of two up to 150. */
export const wishSlot = (at: bigint, late: number) => at + BigInt(late <= 150 ? late : late <= 210 ? 150 - late : 360 - 2 * late);
/** The seat of `wallet` in this pool, out of an account as an RPC node gives it: program, address and pool are checked. */
export function parseSeat(p: Pool, wallet: PublicKey, address: PublicKey, a: { owner: PublicKey; data: Buffer | Uint8Array }): Seat {
  const s = seatFields(p.program, a);
  if (!s.wallet.equals(wallet) || !s.rcfg.equals(p.cfg) || !address.equals(deriveSeat(p.program, p.cfg, wallet)[0])) throw new Error("this seat belongs to another wallet or pool");
  return s;
}
/** Any seat of this program, for programs that serve many. */
export function seatFields(program: PublicKey, a: { owner: PublicKey; data: Buffer | Uint8Array }): Seat {
  const b = Buffer.from(a.data);
  if (!a.owner.equals(program) || b.length !== SEAT_SIZE || b.readUInt32LE(0) !== SEAT_MAGIC || b[5] !== 1 || b[6] > 2) throw new Error("not a seat");
  const k = (i: number) => new PublicKey(b.subarray(i, i + 32)), u = (i: number) => b.readBigUInt64LE(i);
  return { bump: b[4], asked: b[6] !== 0, forced: b[6] === 2, seq: u(8), wallet: k(16), rcfg: k(48), portfolio: k(80), askQty: u(112), askWorst: u(120), askSlot: u(128), ownSlot: b[6] === 2 ? wishSlot(u(128), b[7]) : u(128), near: b[6] === 1 && b[7] !== 0, askTime: u(136), restBase: u(304), restUsed: u(312),
    keys: [0, 1, 2, 3].map((i) => ({ place: i, key: k(144 + 40 * i), end: u(176 + 40 * i) })).filter((x) => !x.key.equals(PublicKey.default)) };
}
/** the free numbers for resting orders; `mine`: orders that this device has signed and that are still open count as taken. None left: `cancelResting` with "all" */
export const restFree = (s: Pick<Seat, "restBase" | "restUsed">, mine: readonly bigint[] = []) => Array.from({ length: 64 }, (_, i) => s.restBase + BigInt(i)).filter((n, i) => !((s.restUsed >> BigInt(i)) & 1n) && !mine.includes(n));
/** is this resting order still open on chain (neither filled nor cancelled)? */
export const restOpen = (s: Pick<Seat, "restBase" | "restUsed">, n: bigint) => n >= s.restBase && n < s.restBase + 64n && !((s.restUsed >> (n - s.restBase)) & 1n);
/** ends resting orders, by the wallet or a trading key; "all" also begins the next 64 numbers */
export function cancelResting(p: Pool, a: { seat: PublicKey; signer: PublicKey; restBase: bigint; which: "all" | readonly bigint[] }) {
  let m = ALL; if (a.which !== "all") { m = 0n; for (const n of a.which) { if (n < a.restBase || n >= a.restBase + 64n) throw new RangeError("cancel: this number is over"); m |= 1n << (n - a.restBase); } if (m === 0n || m === ALL) throw new RangeError("cancel: none, or say \"all\""); }
  return new TransactionInstruction({ programId: p.program, data: head(20, words(m)), keys: [w(a.seat), r(p.cfg), r(a.signer, true)] });
}
/** may this key trade for the seat now? */
export const mayTrade = (s: Seat, key: PublicKey, slot: bigint) => s.wallet.equals(key) || s.keys.some((x) => x.key.equals(key) && slot <= x.end);
/** the fill in the log of a transaction: `log64(170, number, price, quantity, 1 = a close of what was opened here)` */
export function fillEvent(logs: readonly string[]): { seq: bigint; px: bigint; qty: bigint; exit: boolean } | null {
  for (const l of logs) { const m = /^Program log: 0xaa, (0x[0-9a-f]+), (0x[0-9a-f]+), (0x[0-9a-f]+), (0x[0-9a-f]+)$/.exec(l); if (m) return { seq: BigInt(m[1]), px: BigInt(m[2]), qty: BigInt(m[3]), exit: BigInt(m[4]) === 1n }; }
  return null;
}
