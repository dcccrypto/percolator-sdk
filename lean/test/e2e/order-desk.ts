/** Three price servers in this process, on a LaunchWorld with the pool-order programs: they speak the messages of docs/pool-orders.md, and two of their keys sign the real FastFill. */
import { ComputeBudgetProgram, Transaction, PublicKey, VersionedTransaction, type Connection } from "@solana/web3.js";
import { PRICE } from "./world.js";
import type { LaunchWorld, Launched } from "./launch-world.js";
import { companions } from "../../src/index.js";
import { deriveRelayRoot } from "../../src/companions/feedrelay.js";
import { fastFill } from "../../src/companions/orders.js"; // the price servers' instruction: not offered by the package

const po = companions.poolOrders;
type Socket = companions.poolOrders.OrderSocket;
type Msg = Record<string, string>;
export class OrderDesk {
  readonly urls = [0, 1, 2].map((i) => `wss://price${i}.test/`);
  readonly got: { from: number; m: Msg }[] = [];
  price = PRICE; minUsd = 1_000_000n; capUsd = 1_000_000_000_000n;
  /** what a server does instead of its work; `true` = nothing (its own answer was given) */
  odd: ((from: number, m: Msg, say: (x: object) => void) => boolean) | null = null;
  /** servers that cannot be reached */ down = new Set<number>();
  /** before a fill is made */ before: (() => void) | null = null;
  private readonly lines = new Map<number, Set<Socket>>([0, 1, 2].map((i) => [i, new Set<Socket>()]));
  private readonly taken = new Set<string>();
  /** every transaction that landed in the world since the desk opened */ readonly landed: { sig: string; keys: PublicKey[]; tx: VersionedTransaction; logs: string[]; slot: bigint }[] = [];
  constructor(readonly w: LaunchWorld, readonly x: Launched) {
    const send = w.sendSigned.bind(w);
    w.sendSigned = (tx) => {
      const slot = w.slot, r = send(tx), v = VersionedTransaction.deserialize(tx.serialize());
      if (r.ok) this.landed.push({ sig: `tx${this.landed.length}`, keys: v.message.staticAccountKeys, tx: v, logs: r.logs.split("\n"), slot });
      return r;
    };
  }

  readonly make = (url: string): Socket => {
    const i = this.urls.indexOf(url), s: Socket = { onopen: null, onmessage: null, onclose: null, onerror: null, close: () => { this.lines.get(i)!.delete(s); s.onclose?.(); }, send: (t) => { queueMicrotask(() => this.hear(i, JSON.parse(t) as Msg, s)); } };
    if (i < 0) throw new Error(`no server at ${url}`);
    queueMicrotask(() => { if (this.down.has(i)) { s.onerror?.({}); s.onclose?.(); } else { this.lines.get(i)!.add(s); s.onopen?.(); } });
    return s;
  };
  /** every answer names the order that came last under its number, as the servers do, if the row does not name one itself */
  private readonly jobs = new Map<string, string>();
  private stamp(x: object) { return JSON.stringify({ job: this.jobs.get((x as Msg).id), ...x }); }
  say(from: number, x: object) { for (const s of this.lines.get(from)!) s.onmessage?.({ data: this.stamp(x) }); }
  private all(x: object) { [0, 1, 2].forEach((i) => this.say(i, x)); }
  private hear(from: number, m: Msg, s: Socket) {
    this.got.push({ from, m });
    if (m.t === "order") { const o = po.parseOrder(Buffer.from(m.order, "base64")), id = `${o.seat.toBase58()}/${o.seq}`; this.jobs.set(id, `${id}/${Buffer.from(m.sig, "base64").subarray(0, 8).toString("hex")}`); }
    if (this.odd?.(from, m, (x) => s.onmessage?.({ data: this.stamp(x) }))) return;
    if (m.t === "hello") return s.onmessage?.({ data: JSON.stringify({ t: "ready", pool: m.pool, slot: `${this.w.slot}`, price: `${this.price}`, capUsd: `${this.capUsd}`, minUsd: `${this.minUsd}` }) });
    if (m.t !== "order" || this.taken.has(m.order)) return;
    this.taken.add(m.order);
    const o = po.parseOrder(Buffer.from(m.order, "base64")), id = `${o.seat.toBase58()}/${o.seq}`;
    this.before?.();
    const r = this.fill(m);
    if (r.ok) this.all({ t: "sent", id, sig: r.sig }); // "done" comes with the news of the block
    this.all(r.ok ? { t: "done", id, sig: r.sig, slot: `${this.w.slot}`, px: "0", qty: "0", exit: false } : { t: "failed", id, sig: r.sig, error: r.code });
  }
  /** the transaction of two servers, as `fillTx` of orders-server/rules.ts makes it */
  fill(m: Msg) {
    const { w, x } = this, o = po.parseOrder(Buffer.from(m.order, "base64")), keys = w.pushers.slice(0, 2), portfolio = new PublicKey(m.portfolio), key = new PublicKey(m.key);
    const tx = new Transaction({ feePayer: w.payer.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(
      po.orderIx(key, Buffer.from(m.sig, "base64"), o), ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
      ...[portfolio, x.keys.lpPortfolio].filter((k) => w.portfolio(k).legs.length).map((k) => po.fresh(x.keys, k)),
      fastFill(x.keys, { seat: o.seat, portfolio, relayCfg: x.relayCfg, relayRoot: deriveRelayRoot(w.addons.feedRelay)[0], pusherSet: w.set.publicKey, source: x.source,
        quotes: keys.map((k, i) => ({ keyIdx: i, key: k.publicKey, price: this.price })), capUsd: this.capUsd, seenSlot: w.slot, time: Number(w.time) }));
    tx.sign(w.payer, ...keys);
    const r = w.sendSigned(tx);
    return { ...r, sig: r.ok ? this.landed.at(-1)!.sig : "refused" };
  }
  /** the world's node, and the transactions that it knows */
  node<C extends Connection>(c: C): C {
    return Object.assign(c, {
      // a chain does not stand still: the next read is a slot later
      getSignaturesForAddress: async (k: PublicKey) => { const r = this.landed.filter((t) => t.keys.some((x) => x.equals(k))).map((t) => ({ signature: t.sig, slot: Number(t.slot), err: null })).reverse(); this.w.warp(1n); return r; },
      getTransaction: async (sig: string) => { const t = this.landed.find((q) => q.sig === sig); return t ? { slot: Number(t.slot), transaction: { message: t.tx.message }, meta: { err: null, logMessages: t.logs } } : null; },
    });
  }
}
