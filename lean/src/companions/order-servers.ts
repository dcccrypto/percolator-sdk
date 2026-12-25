/**
 * The way of a signed order to the three price servers of a network (percolator-lean, companions/docs/pool-orders.md). Every message goes to all three, and
 * two of them have to agree on a no. Whether an order filled is decided by the chain alone: `send` reads the seat and finds the transaction.
 */
import { Keypair, type Connection, type PublicKey } from "@solana/web3.js";
import { fillEvent, mayTrade, orderMessage, signOrderIx, type Order, type Pool } from "./orders.js";
import { readSeat } from "./seat-read.js";

/** what a browser's WebSocket and the one of Node 22 have */
export interface OrderSocket { send(s: string): void; close(): void; onopen: (() => void) | null; onmessage: ((e: { data: unknown }) => void) | null; onclose: (() => void) | null; onerror: ((e: unknown) => void) | null }
/** a key that never leaves its place (WebCrypto Ed25519) */
export interface TradingKey { publicKey: PublicKey; sign(message: Uint8Array): Promise<Uint8Array> }
/** `px`: the price of the fill, everything of the pool in it; Core's trade fee comes on top. `code`: a word of the servers or a number of the program */
export type OrderResult = { filled: true; signature: string; px: bigint; qty: bigint } | { filled: false; code: string | number };
/** what two of the servers say now: the lower of two answers, the middle one of three. `prices`: of each server that has one, 1e-6 USD */
export interface Desk { slot: bigint; prices: bigint[]; capUsd: bigint; minUsd: bigint }

const NEED = 2, /** slots that an order lives */ LIFE = 25n, ANSWER_MS = 3_000, LOOK_MS = 700, GIVE_UP_MS = 60_000;
const big = (v: unknown): bigint => { if (typeof v !== "string" || !/^\d{1,20}$/.test(v)) throw new Error("not a number"); return BigInt(v); };
const sleep = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); });
type Message = Record<string, unknown>;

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
   * Signs one order with the seat's next number, sends it, and waits until the chain says that it filled or no longer can: about 1 s, at most about 15 s.
   * `worst`: the most a buyer pays or the least a seller gets, the pool's cut in it. `qty` with `reduceOnly`: `ALL` = everything. Throws when it cannot be
   * known; the number then protects: sign again only after reading the seat's position, two orders with one number never both fill.
   */
  async send(conn: Connection, a: { wallet: PublicKey; key: Keypair | TradingKey; buys: boolean; qty: bigint; worst: bigint; reduceOnly?: boolean }): Promise<OrderResult> {
    const seat = await readSeat(conn, this.pool, a.wallet);
    if (!seat) throw new Error("this wallet has no seat in the pool: newSeatIxs");
    if (seat.asked) return { filled: false, code: "asked" };
    if (!mayTrade(seat, a.key.publicKey, seat.slot)) return { filled: false, code: "key" };
    const { slot } = await this.look(seat), order: Order = { seat: seat.address, seq: seat.seq, qty: a.qty, worst: a.worst, buys: a.buys, reduceOnly: !!a.reduceOnly, madeSlot: slot, lastSlot: slot + LIFE };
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
        const words = [...no.values()], now = await readSeat(conn, this.pool, a.wallet).catch(() => null); // a node that stumbles is asked again
        if (!now) continue;
        if (now.seq > seat.seq) { const r = await findFill(conn, seat.address, seat.seq, bytes, told); if (r) return r; continue; }
        if (words.length >= NEED) return { filled: false, code: words.find((x, i) => words.indexOf(x) !== i) ?? words[0] };
        if (now.slot > order.lastSlot) return { filled: false, code: "late" };
      }
    } finally { this.hears.delete(hear); }
    throw new Error("the node does not say what became of the order: read the seat's position before you send another one");
  }
}

/** The number is used: by this order, or by something else (another device, a new key, a close asked on chain)? Null: the node has not got the transaction yet. */
async function findFill(conn: Connection, seat: PublicKey, seq: bigint, order: Buffer, told: ReadonlySet<string>): Promise<OrderResult | null> {
  const look = async (signature: string): Promise<OrderResult | null> => {
    const tx = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null), f = tx && !tx.meta?.err ? fillEvent(tx.meta?.logMessages ?? []) : null;
    if (!tx || f?.seq !== seq || !tx.transaction.message.staticAccountKeys.some((k) => k.equals(seat))) return null;
    return tx.transaction.message.compiledInstructions.some((ix) => Buffer.from(ix.data).includes(order)) ? { filled: true, signature, px: f.px, qty: f.qty } : { filled: false, code: "number" };
  };
  for (const s of told) { const r = await look(s); if (r) return r; }
  // no server has named the right one: the last transactions of the seat
  for (const s of await conn.getSignaturesForAddress(seat, { limit: 20 }, "confirmed").catch(() => [])) { const r = s.err || told.has(s.signature) ? null : await look(s.signature); if (r) return r; }
  return null;
}
