/**
 * The way of a signed order to the three price servers of a network (percolator-lean, companions/docs/pool-orders.md). Every message goes to all three. One of
 * them may lie: any two can fill an order, so a no is final only when all three have said it or the order's last slot has passed, and whether it filled is
 * decided by the chain alone: `send` reads the seat and finds the transaction.
 */
import { Ed25519Program, Keypair, type Connection, type PublicKey } from "@solana/web3.js";
import { noOlderThan } from "../core2/snapshot.js";
import { fillEvent, mayTrade, orderMessage, signOrderIx, type Order, type Pool } from "./orders.js";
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

const NEED = 2, /** slots that an order lives */ LIFE = 25n, ANSWER_MS = 3_000, LOOK_MS = 700, GIVE_UP_MS = 60_000;
const big = (v: unknown): bigint => { if (typeof v !== "string" || !/^\d{1,20}$/.test(v)) throw new Error("not a number"); return BigInt(v); };
const sleep = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); });
type Message = Record<string, unknown>;
/** refusals after which that server might still sign the same order */
const NOT_FINAL = new Set<unknown>(["busy", "number"]);

export class OrderServers {
  private readonly open = new Map<number, OrderSocket>();
  private readonly hears = new Set<(from: number, m: Message) => void>();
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
    const pool = this.pool.cfg.toBase58(), said = new Map<number, { slot: bigint; price: bigint; capUsd: bigint; minUsd: bigint }>();
    await new Promise<void>((ok) => {
      const end = () => { clearTimeout(t); this.hears.delete(hear); ok(); }, t = setTimeout(end, ANSWER_MS);
      const hear = (from: number, m: Message) => {
        if (m.t !== "ready" || m.pool !== pool) return;
        try { said.set(from, { slot: big(m.slot), price: big(m.price), capUsd: big(m.capUsd), minUsd: big(m.minUsd) }); } catch { return; }
        if (said.size === NEED) setTimeout(end, 150); // the third one gets a moment more
        if (said.size === 3) end();
      };
      this.hears.add(hear);
      this.tell({ t: "hello", pool, ...(seat ? { seat: seat.address.toBase58(), portfolio: seat.portfolio.toBase58() } : {}) });
    });
    if (said.size < NEED) throw new Error("the price servers do not answer for this pool");
    const all = [...said.values()], two = (f: (x: (typeof all)[number]) => bigint) => all.map(f).sort((a, b) => (a < b ? 1 : -1))[NEED - 1];
    return { slot: two((x) => x.slot), prices: all.map((x) => x.price).filter((p) => p > 0n), capUsd: two((x) => x.capUsd), minUsd: two((x) => x.minUsd) };
  }

  /**
   * Signs one order with the seat's next number, sends it, and waits until the chain says that it filled or no longer can: about 2 s, at most about 15 s.
   * What is read over `conn` after a fill is not older than it.
   * `worst`: the most a buyer pays or the least a seller gets, the pool's cut in it. `qty` with `reduceOnly`: `ALL` = everything. Throws when it cannot be
   * known; the number then protects: sign again only after reading the seat's position, two orders with one number never both fill.
   */
  async send(conn: Connection, a: { wallet: PublicKey; key: Keypair | TradingKey; buys: boolean; qty: bigint; worst: bigint; reduceOnly?: boolean }): Promise<OrderResult> {
    const seat = await readSeat(conn, this.pool, a.wallet);
    if (!seat) throw new Error("this wallet has no seat in the pool: newSeatIxs");
    if (seat.asked) return { filled: false, code: "asked" };
    if (!mayTrade(seat, a.key.publicKey, seat.slot)) return { filled: false, code: "key" };
    const said = (await this.look(seat)).slot, own = seat.slot - 1n, slot = own > said ? own : said; // neither can be ahead of the chain, and an old one would shorten the order's life
    const order: Order = { seat: seat.address, seq: seat.seq, qty: a.qty, worst: a.worst, buys: a.buys, reduceOnly: !!a.reduceOnly, madeSlot: slot, lastSlot: slot + LIFE };
    const bytes = orderMessage(order), sig = a.key instanceof Keypair ? signOrderIx(a.key, order).data.subarray(48, 112) : await a.key.sign(bytes);
    const id = `${seat.address.toBase58()}/${seat.seq}`, no = new Map<number, string | number>(), told = new Set<string>();
    let wake = () => {};
    const hear = (from: number, m: Message) => {
      if (m.id !== id) return;
      if (typeof m.sig === "string" && told.size < 6) told.add(m.sig);
      if (m.t === "no") no.set(from, String(m.code)); else if (m.t === "failed") no.set(from, Number(m.error)); else if (m.t !== "done") return;
      wake();
    };
    this.hears.add(hear);
    try {
      this.tell({ t: "order", pool: this.pool.cfg.toBase58(), order: bytes.toString("base64"), sig: Buffer.from(sig).toString("base64"), key: a.key.publicKey.toBase58(), portfolio: seat.portfolio.toBase58() });
      for (const end = Date.now() + GIVE_UP_MS; Date.now() < end; ) {
        await Promise.race([sleep(LOOK_MS), new Promise<void>((ok) => { wake = ok; })]);
        const words = [...no.values()], code = words.find((x, i) => words.indexOf(x) !== i) ?? "late", now = await readSeat(conn, this.pool, a.wallet).catch(() => null); // a node that stumbles is asked again
        if (!now) continue;
        if (now.seq > seat.seq) {
          noOlderThan(conn, now.slot); // the next read shows what this one saw
          const r = await findFill(conn, this.pool, { ...seat, used: now.seq - seat.seq }, bytes, told); if (r) return r; continue;
        }
        if (now.slot > order.lastSlot || (words.length === 3 && !words.some((x) => NOT_FINAL.has(x)))) return { filled: false, code };
      }
    } finally { this.hears.delete(hear); }
    throw new Error("the node does not say what became of the order: read the seat's position before you send another one");
  }
}

/** the log lines that `program` itself wrote */
function linesOf(program: string, logs: readonly string[]): string[] {
  const stack: string[] = [], out: string[] = [];
  for (const l of logs) {
    const m = /^Program (\w+) (?:(invoke) \[\d+\]|(success)|(failed): .*)$/.exec(l);
    if (m?.[2]) stack.push(m[1]); else if (m && m[1] === stack.at(-1)) stack.pop(); else if (stack.at(-1) === program) out.push(l);
  }
  return out;
}
/** the ops of the program that use up a seat's next number, each one, and where they name the seat: FastFill, SeatTakeover, SetKey, AskClose, CloseWinner */
const NUMBER_OPS: Readonly<Record<number, number>> = { 14: 7, 18: 7, 12: 0, 15: 0, 21: 3 };
/**
 * The number is used: by this order, or by something else (another device, a new key, a close asked on chain)? Null: the node has not got all transactions yet.
 * `s`: the seat as it was read before the order was made; `told`: signatures that servers named, not to be believed.
 */
async function findFill(conn: Connection, pool: Pool, s: { address: PublicKey; seq: bigint; slot: bigint; /** how many numbers have been used since */ used: bigint }, order: Buffer, told: ReadonlySet<string>): Promise<OrderResult | null> {
  let others = 0n;
  const look = async (signature: string): Promise<OrderResult | null> => {
    const tx = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
    if (!tx || tx.meta?.err) return null;
    const { message } = tx.transaction, keys = message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses }), ixs = message.compiledInstructions;
    const ops = ixs.filter((ix) => keys.get(ix.programIdIndex)?.equals(pool.program) && keys.get(ix.accountKeyIndexes[NUMBER_OPS[ix.data[0]]])?.equals(s.address));
    const f = ops.some((ix) => ix.data[0] === 14) ? fillEvent(linesOf(pool.program.toBase58(), tx.meta?.logMessages ?? [])) : null;
    // the program takes the signed order from the first instruction
    if (f?.seq === s.seq && keys.get(ixs[0].programIdIndex)?.equals(Ed25519Program.programId) && Buffer.from(ixs[0].data).includes(order)) return { filled: true, signature, px: f.px, qty: f.qty };
    if (BigInt(tx.slot) > s.slot) others += BigInt(ops.length);
    return f?.seq === s.seq || others === s.used ? { filled: false, code: "number" } : null;
  };
  for (const x of told) { const r = await look(x); if (r) return r; }
  // no server has named the right one: the last transactions of the seat
  for (const x of await conn.getSignaturesForAddress(s.address, { limit: 20 }, "confirmed").catch(() => [])) { const r = x.err || told.has(x.signature) ? null : await look(x.signature); if (r) return r; }
  return null;
}
