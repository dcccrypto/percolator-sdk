/**
 * The way of a signed order to the three price servers of a network (percolator-lean, companions/docs/pool-orders.md). Every message goes to all three. One of
 * them may lie, and any two can fill an order. A server can refuse after it has signed, and the liar keeps what was signed: so a no is final only when all three
 * say that they never signed it (`never`), or the order's last slot has passed. Whether it filled is decided by the chain alone: `send` reads the seat and finds
 * the transaction.
 */
import { Keypair, type ConfirmedSignatureInfo, type Connection, type PublicKey } from "@solana/web3.js";
import { noOlderThan } from "../core2/snapshot.js";
import { ANSWER_MS as NODE_MS, inTime } from "../core2/wait.js";
import { FRESH_SLOTS, fillEvent, mayTrade, orderMessage, REST_BIT, signOrderIx, type Order, type Pool } from "./orders.js";
import { readSeat } from "./seat-read.js";

/** what a browser's WebSocket and the one of Node 22 have */
export interface OrderSocket { send(s: string): void; close(): void; onopen: (() => void) | null; onmessage: ((e: { data: unknown }) => void) | null; onclose: (() => void) | null; onerror: ((e: unknown) => void) | null }
/** a key that never leaves its place (WebCrypto Ed25519) */
export interface TradingKey { publicKey: PublicKey; sign(message: Uint8Array): Promise<Uint8Array> }
/**
 * `px`: the price of the fill, everything of the pool in it; Core's trade fee comes on top. `filled: false` = it can never fill any more. `code`: what two servers
 * said, a word or the number of the program's refusal; "number" = something else has used the order's number; "late" = nobody filled it in time, or no two agree why
 */
export type OrderResult = { filled: true; signature: string; px: bigint; qty: bigint } | { filled: false; code: string | number };
/** what two of the servers say now: the lower of two answers, the middle one of three. `prices`: of each server that has one, 1e-6 USD */
export interface Desk { slot: bigint; prices: bigint[]; capUsd: bigint; minUsd: bigint }

const NEED = 2, /** slots that an order lives */ LIFE = 25n, /** slots after which what a node shows as confirmed is past one, whatever slot it says */ BEHIND = 32n, /** signatures that one server may name */ HINTS = 2, /** transactions of a seat in one answer, and answers read */ MOST = 100, PAGES = 10, /** answers of one server about one order that are looked into at once */ WAKES = 4, ANSWER_MS = 3_000, LOOK_MS = 700, /** a price older than this is none, for the servers as well */ PRICE_AGE_MS = 12_000, GIVE_UP_MS = 60_000, /** and by then it is signed, or nothing is sent: the order needs the rest to die */ SIGN_BY_MS = 30_000, /** times in a row that the node says alone that an order is over: with the servers silent, longer than it lives */ ALONE = 3, /** and not before this has passed since the order was sent: 25 slots, however slow they come */ ALONE_MS = 20_000;
/** null: the node has not answered, not in time (`end`: when nobody waits any more), or with an error. It is asked again */
const heard = <T>(answer: Promise<T>, end: number): Promise<T | null> => inTime(answer, Math.max(1, Math.min(NODE_MS, end - Date.now()))).catch(() => null);
const big = (v: unknown): bigint => { if (typeof v !== "string" || !/^\d{1,20}$/.test(v)) throw new Error("not a number"); return BigInt(v); };
const sleep = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); });
type Message = Record<string, unknown>;

export class OrderServers {
  private readonly open = new Map<number, OrderSocket>();
  private readonly hears = new Set<(from: number, m: Message) => void>();
  private readonly busy = new Set<string>();
  private constructor(private readonly pool: Pool) {}

  /** `urls`: `CompanionDeployment.orderServers`. Throws when fewer than two answer. `make`: where there is no global WebSocket (Node below 22). A closed line is not opened again: connect again. */
  static async connect(urls: readonly string[] | undefined, pool: Pool, make?: (url: string) => OrderSocket): Promise<OrderServers> {
    if (urls?.length !== 3) throw new Error("this network's manifest names no price servers (orderServers)");
    const WS = (globalThis as { WebSocket?: new (url: string) => unknown }).WebSocket;
    if (!make && !WS) throw new Error("no WebSocket here (Node below 22): pass `make`");
    const me = new OrderServers(pool), sockets: OrderSocket[] = [];
    await Promise.race([sleep(ANSWER_MS), Promise.all(urls.map((url, i) => new Promise<void>((ok) => {
      const s = make ? make(url) : (new WS!(url) as OrderSocket);
      sockets.push(s);
      s.onopen = () => { me.open.set(i, s); ok(); };
      s.onerror = () => ok();
      s.onclose = () => { me.open.delete(i); ok(); };
      s.onmessage = (e) => { let m: Message; try { m = JSON.parse(String(e.data)) as Message; } catch { return; } if (m && typeof m === "object") me.hears.forEach((f) => f(i, m)); };
    })))]);
    me.close = () => sockets.forEach((s) => s.close());
    if (me.open.size < NEED) { me.close(); throw new Error("the price servers are away. A close can be asked on chain: poolOrders.askClose"); }
    return me;
  }
  close: () => void = () => {};
  private tell(m: Message) { for (const s of this.open.values()) try { s.send(JSON.stringify(m)); } catch { /* the line is going down: onclose says so */ } }

  /** The slot, prices and limits of now. `seat`: the servers load it, so its order goes faster. */
  async look(seat?: { address: PublicKey; portfolio: PublicKey }): Promise<Desk> {
    const all = await this.ask(seat), two = (f: (x: (typeof all)[number]) => bigint) => all.map(f).sort((a, b) => (a < b ? 1 : -1))[NEED - 1];
    return { slot: two((x) => x.slot), prices: all.map((x) => x.price).filter((p) => p > 0n), capUsd: two((x) => x.capUsd), minUsd: two((x) => x.minUsd) };
  }
  /** what each server says, two at least */
  private async ask(seat?: { address: PublicKey; portfolio: PublicKey }) {
    const pool = this.pool.cfg.toBase58(), said = new Map<number, { slot: bigint; price: bigint; capUsd: bigint; minUsd: bigint }>();
    await new Promise<void>((ok) => {
      const end = () => { clearTimeout(t); this.hears.delete(hear); ok(); }, t = setTimeout(end, ANSWER_MS);
      const hear = (from: number, m: Message) => {
        if (m.t !== "ready" || m.pool !== pool) return;
        try { said.set(from, { slot: big(m.slot), price: Number(m.ageMs) > PRICE_AGE_MS ? 0n : big(m.price), capUsd: big(m.capUsd), minUsd: big(m.minUsd) }); } catch { return; }
        if (said.size === NEED) setTimeout(end, 150); // the third one gets a moment more
        if (said.size === 3) end();
      };
      this.hears.add(hear);
      this.tell({ t: "hello", pool, ...(seat ? { seat: seat.address.toBase58(), portfolio: seat.portfolio.toBase58() } : {}) });
    });
    if (said.size < NEED) throw new Error("the price servers do not answer for this pool");
    return [...said.values()];
  }
  /** The node says that this slot has come. Do all servers but one, too? One may lie or be behind */
  private bornOut = (slot: bigint, all: readonly { slot: bigint }[]) => this.know(slot, all) >= all.length - 1;
  private know = (slot: bigint, all: readonly { slot: bigint }[]) => all.filter((x) => x.slot >= slot).length;

  /**
   * Signs one order with the seat's next number, sends it, and waits until the chain says that it filled or no longer can: about 2 s, usually at most 15 s, about 25 when servers fall silent or are a slot behind the node, twice that when the chain makes a slot in 0.8 s, and never much more than a minute from the call. Then it throws: the node does not answer, or it and the servers contradict each other. It also throws, with nothing sent, when the node has not shown the seat after half a minute, or the key has not signed by then (it has 3 s at least).
   * `late` can be wrong with a node that is wrong, in two cases: it says a slot that is too far ahead while the servers are silent or lie and the chain is slow, and the order fills after that; or it says the right slot and shows the seat as it was some slots before. So read the seat's position after `late` before you order again.
   * What is read over `conn` after a fill is not older than it.
   * `worst`: the most a buyer pays or the least a seller gets, the pool's cut in it. `qty` with `reduceOnly`: `ALL` = everything. Throws when it cannot be
   * known; the number then protects: sign again only after reading the seat's position, two orders with one number never both fill. Throws, with nothing
   * signed, while an order of the same wallet waits for its answer here (a double click).
   */
  async send(conn: Connection, a: { wallet: PublicKey; key: Keypair | TradingKey; buys: boolean; qty: bigint; worst: bigint; reduceOnly?: boolean }): Promise<OrderResult> {
    const who = a.wallet.toBase58();
    if (this.busy.has(who)) throw new Error("an order of this wallet is still on its way: wait for its answer");
    this.busy.add(who);
    try { return await this.sendOne(conn, a); } finally { this.busy.delete(who); }
  }
  private async sendOne(conn: Connection, a: Parameters<OrderServers["send"]>[1]): Promise<OrderResult> {
    const start = Date.now(), end = start + GIVE_UP_MS; // one clock for all of it
    const seat = await inTime(readSeat(conn, this.pool, a.wallet), SIGN_BY_MS, "the node has not shown the seat for half a minute: nothing was sent"); // one that is behind is asked again and again
    if (!seat) throw new Error("this wallet has no seat in the pool: newSeatIxs");
    if (seat.asked && !(seat.forced && a.reduceOnly)) return { filled: false, code: "asked" }; // while the pool closes the seat, its owner may close too
    if (!mayTrade(seat, a.key.publicKey, seat.slot)) return { filled: false, code: "key" };
    const all = await this.ask(seat), said = all.map((x) => x.slot).sort((x, y) => (x < y ? 1 : -1))[NEED - 1], own = seat.slot - 1n; // the lower one of two answers cannot be ahead of the chain
    const slot = own > said && this.bornOut(own - FRESH_SLOTS, all) ? own : said; // an old one shortens the order's life; with one far ahead the order would live on when it seems over
    const sure = slot === said || this.know(own - FRESH_SLOTS, all) >= NEED; // else one server and the node said it, and both can be wrong: then two servers say when it is over, or nobody
    const order: Order = { seat: seat.address, seq: seat.seq, qty: a.qty, worst: a.worst, buys: a.buys, reduceOnly: !!a.reduceOnly, madeSlot: slot, lastSlot: slot + LIFE };
    const bytes = orderMessage(order), sig = a.key instanceof Keypair ? signOrderIx(a.key, order).data.subarray(48, 112) : await inTime(a.key.sign(bytes), Math.max(ANSWER_MS, start + SIGN_BY_MS - Date.now()), "the key has not signed in half a minute: nothing was sent");
    const id = `${seat.address.toBase58()}/${seat.seq}`, job = `${id}/${Buffer.from(sig.subarray(0, 8)).toString("hex")}`, no = new Map<number, string | number>(), never = new Set<number>(), told = new Map<string, number>(), woke = new Map<number, number>(), known = new Map<string, bigint>();
    let wake = () => {};
    const hear = (from: number, m: Message) => {
      if (m.id !== id || (m.job !== undefined && m.job !== job)) return; // an order before this one can have had the same number
      if (typeof m.sig === "string" && [...told.values()].filter((x) => x === from).length < HINTS && !told.has(m.sig)) told.set(m.sig, from);
      if (m.t === "no") { no.set(from, String(m.code)); if (m.never === true && m.job === job) never.add(from); }
      else if (m.t === "failed") { if (Number.isInteger(m.error) && (m.error as number) >= 0) no.set(from, m.error as number); } else if (m.t !== "done") return;
      woke.set(from, (woke.get(from) ?? 0) + 1);
      if (woke.get(from)! <= WAKES) wake(); // a server that never stops talking does not make this one ask the node without a pause
    };
    this.hears.add(hear);
    const dead = Date.now() + ALONE_MS; let alone = 0, over = false; const not = (): OrderResult => { const words = [...no.values()]; return { filled: false, code: words.find((x, i) => words.indexOf(x) !== i) ?? "late" }; };
    try {
      this.tell({ t: "order", pool: this.pool.cfg.toBase58(), order: bytes.toString("base64"), sig: Buffer.from(sig).toString("base64"), key: a.key.publicKey.toBase58(), portfolio: seat.portfolio.toBase58() });
      while (Date.now() < end) {
        await Promise.race([sleep(LOOK_MS), new Promise<void>((ok) => { wake = ok; })]);
        const now = await heard(readSeat(conn, this.pool, a.wallet), end), used = !!now && now.seq > seat.seq; // a node that stumbles is asked again
        if (used) noOlderThan(conn, now.slot); // the next read shows what this one saw
        if (never.size === 3) return not(); // no two of them ever signed it, whatever has become of the seat
        if (!now) continue;
        if (used) {
          const r = await findFill(conn, this.pool, { ...seat, used: now.seq - seat.seq, seen: now.slot }, bytes, told.keys(), known, end); if (r) return r; continue;
        }
        // its last slot has passed: for the node, and for two servers BEFORE this look at the seat, for it can have filled while they were asked. Do two not answer, the node has to say it several times: one of its answers can be wrong
        if (now.slot <= order.lastSlot) { alone = 0; continue; }
        if (over) return not();
        const words = await this.ask().catch(() => []), proven = this.know(now.slot, words) >= NEED, yes = this.know(order.lastSlot + (proven ? 1n : BEHIND), words); // is the node's slot ahead of the servers', it says nothing about how old the seat is that it showed
        alone = words.length - yes < NEED ? alone + 1 : 0;
        over = yes >= NEED;
        if (sure && alone >= ALONE && Date.now() >= dead) return not(); // only now: their words do not all come in one moment, and the node's own slot can be wrong every time
      }
    } finally { this.hears.delete(hear); }
    throw new Error("the node does not say what became of the order: read the seat's position before you send another one");
  }
}

/** the log lines that `program` itself wrote; `nth`: only those of its nth instruction in the transaction, from 0 */
function linesOf(program: string, logs: readonly string[], nth?: number): string[] {
  const stack: string[] = [], out: string[] = []; let run = -1;
  for (const l of logs) {
    const m = /^Program (\w+) (?:(invoke) \[\d+\]|(success)|(failed): .*)$/.exec(l);
    if (m?.[2]) { if (!stack.length && m[1] === program) run++; stack.push(m[1]); }
    else if (m && m[1] === stack.at(-1)) stack.pop(); else if (stack.at(-1) === program && (nth === undefined || nth === run)) out.push(l);
  }
  return out;
}
/** the ops of the program that use up a seat's next number, each one, and where they name the seat: FastFill, SetKey, AskClose, CloseWinner */
const NUMBER_OPS: Readonly<Record<number, number>> = { 14: 7, 12: 0, 15: 0, 21: 3 };
/** CloseWinner that takes over a wish of the owner uses no number. One that does writes `log64(171, 1, ..)` */
const asks = (lines: readonly string[]) => lines.some((l) => l.startsWith("Program log: 0xab, 0x1, "));
/** `CloseUnder` (op 22) names up to 8 seats and leaves those out that have margin enough; its event names the one it closed: `log64(172, how, price, quantity, first 8 bytes of the portfolio)`.
 *  Only `how` 1 and 2 use a number: `CloseTwo` (op 23) writes 3 and leaves the number alone. One that is not known here is not counted: then the answer waits, and is never wrong. */
const closedUnder = (portfolio: PublicKey, lines: readonly string[]) => lines.filter((l) => /^Program log: 0xac, 0x[12], /.test(l) && BigInt(l.slice(l.lastIndexOf(" ") + 1)) === portfolio.toBuffer().readBigUInt64LE(0)).length;
/**
 * The number is used: by this order, or by something else (another device, a new key, a close asked on chain, a seat closed for its margin)? Null: not known yet, ask again.
 * `s`: the seat as it was read before the order was made; `told`: signatures that servers named, so only looked at, never believed. "number" is said only
 * when every transaction of the seat since then has been read and all uses of its number are among them. `known`: what was read before; `end`: until when it may read on.
 */
async function findFill(conn: Connection, pool: Pool, s: { address: PublicKey; portfolio: PublicKey; seq: bigint; slot: bigint; /** how many numbers had been used at the slot `seen` */ used: bigint; seen: bigint }, order: Buffer, told: Iterable<string>, known: Map<string, bigint>, end: number): Promise<OrderResult | null> {
  /** the fill of this order, or how many numbers the transaction used; null: it cannot be read now */
  const look = async (signature: string): Promise<OrderResult | bigint | null> => {
    const tx = await heard(conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }), end);
    if (!tx?.meta) return null;
    if (tx.meta.err) return 0n;
    const { message } = tx.transaction, keys = message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses }), ixs = message.compiledInstructions;
    const mine = ixs.filter((ix) => keys.get(ix.programIdIndex)?.equals(pool.program)), ops = mine.filter((ix) => keys.get(ix.accountKeyIndexes[NUMBER_OPS[ix.data[0]]])?.equals(s.address)), fills = ops.some((ix) => ix.data[0] === 14);
    // the program takes the signed order from the first instruction
    const ours = fills && Buffer.from(ixs[0].data).includes(order);
    // where a node leaves out lines, the end of the program can be one of them, and what follows is a stranger's
    const logs = tx.meta.logMessages ?? [], cut = logs.includes("Log truncated"), id = pool.program.toBase58(), lines = linesOf(id, logs), f = fills ? fillEvent(lines) : null;
    if (ours && !f) throw new Error(`the order has filled (${signature}), but the node does not say at which price: read the seat's position`); // a node without logs, or one that cuts them
    if (fills && !f) return null; // whose number it was cannot be read
    if (f?.seq === s.seq) return ours ? { filled: true, signature, px: f.px, qty: f.qty } : { filled: false, code: "number" };
    const used = ops.filter((ix) => ix.data[0] !== 21 || (!cut && asks(linesOf(id, logs, mine.indexOf(ix)))));
    const n = BigInt(used.length + (cut ? 0 : closedUnder(s.portfolio, lines))) - (f && f.seq & REST_BIT ? 1n : 0n); // a resting order has a number of its own
    if (logs.length) known.set(signature, n); // without its lines it is read again, another node may have them
    return n;
  };
  for (const x of told) { const r = await look(x); if (r && typeof r === "object") return r; }
  const list: ConfirmedSignatureInfo[] = []; let others = 0n, all = false;
  for (let i = 0; i < PAGES && !all; i++) { // anybody can send something to a seat, and push its fill down the list
    const page = await heard(conn.getSignaturesForAddress(s.address, { limit: MOST, before: list.at(-1)?.signature }, "confirmed"), end);
    if (!page) break;
    list.push(...page); all = page.length < MOST || BigInt(page.at(-1)!.slot) < s.slot;
  }
  for (const x of list) { // the newest first
    if (x.err || BigInt(x.slot) < s.slot) continue;
    if (Date.now() > end) return null;
    const r = known.get(x.signature) ?? await look(x.signature);
    if (r === null) all = false; else if (typeof r === "object") return r;
    else if (BigInt(x.slot) > s.slot && BigInt(x.slot) < s.seen) others += r; // between the two reads of the seat. In the slot of a read: before or after it, nobody knows; the next look has a later one, and what is in the first slot is settled only by three `never`
  }
  return all && others >= s.used ? { filled: false, code: "number" } : null;
}
