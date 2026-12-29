/** Signed orders on their whole way: the README's program and `OrderServers`, against the real programs and three servers in this process. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, Transaction, type Connection, type PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PRICE as ROUND, U } from "./world.js";
import { LaunchWorld, haveOrders, ORDERS_DIR, type Launched } from "./launch-world.js";
import { OrderDesk } from "./order-desk.js";
import { stackManifest } from "./manifest.js";
// @ts-expect-error a plain .mjs example without types
import { quickstart as run } from "../../examples/quickstart.mjs";
import { companions, signOrderBytes } from "./order-key.js";

const { poolOrders: po } = companions, PRICE = ROUND + 37n;
const quickstart = run as (c: Connection, manifest: unknown, wallet: Keypair, symbol: string, log: (s: string) => void) => Promise<{ account: PublicKey; amount: bigint }>;

function setUp(kind: "verified" | "user" = "user") {
  const w = new LaunchWorld(undefined, ORDERS_DIR), x = kind === "verified" ? w.verified() : w.userMarket(), wallet = Keypair.generate(), me = wallet.publicKey, mint = w.mint.publicKey, ata = getAssociatedTokenAddressSync(mint, me);
  w.fund(me);
  w.send([createAssociatedTokenAccountInstruction(w.payer.publicKey, ata, me, mint), createMintToInstruction(mint, ata, w.admin.publicKey, 100n * U)], [w.admin]).must();
  for (let i = 0; i < 5; i++) w.tick(x, PRICE);
  const desk = new OrderDesk(w, x), lines: string[] = [], sent: Transaction[] = [];
  desk.price = PRICE;
  // it lands what it is sent, one new price later
  const conn = desk.node(Object.assign(w.connection(), {
    sendRawTransaction: async (raw: Uint8Array) => { const tx = Transaction.from(raw); w.sendSigned(tx).must(); sent.push(tx); w.tick(x, w.mark(x)); return "sig"; },
    getSignatureStatuses: async () => ({ context: { slot: Number(w.slot) }, value: [{ slot: Number(w.slot), confirmations: 1, err: null, confirmationStatus: "confirmed" }] }),
  }) as unknown as Connection);
  vi.stubGlobal("WebSocket", class { constructor(url: string) { return desk.make(url) as never; } });
  const manifest = { ...stackManifest(w, { COIN: x }), orderServers: desk.urls }, go = () => quickstart(conn, manifest, wallet, "COIN", (s) => lines.push(s));
  return { w, x, wallet, me, ata, desk, conn, lines, sent, manifest, go };
}
type World = ReturnType<typeof setUp>;
/** a seat with 100 USDC, and the servers */
async function seated(s: World, key?: PublicKey) {
  const account = Keypair.generate(), core = s.w.client;
  s.w.send([...po.newSeatIxs(s.x.keys, { wallet: s.me, portfolio: account.publicKey, key, keyEnd: key ? 1_000_000n : undefined }),
    ...(await core.deposit({ portfolio: account.publicKey, depositor: s.me, sourceToken: s.ata, amount: 100n * U }))], [s.wallet, account]).must();
  const servers = await po.OrderServers.connect(s.desk.urls, s.x.keys, s.desk.make);
  return { account: account.publicKey, servers, seat: async () => (await po.readSeat(s.conn, s.x.keys, s.me))!, size: () => s.w.portfolio(account.publicKey).legs.find((l) => l.side !== 0)?.rawBasis ?? 0n };
}
const buy = { buys: true, qty: U / 5n, worst: (PRICE * 103n) / 100n };
const rejects = (p: Promise<unknown>) => p.then(() => { throw new Error("it went through"); }, (e: Error) => e.message);
afterEach(() => { vi.unstubAllGlobals(); });

describe.skipIf(!haveOrders)("examples/quickstart.mjs", () => {
  for (const kind of ["verified", "user"] as const) it(`${kind} market: seat, deposit, open, close, withdraw, and the rent back`, async () => {
    const s = setUp(kind), { account, amount } = await s.go();
    expect(s.lines[2]).toMatch(/^buying .*the pool asks at most [\d.]+ % on top, the worst price taken is/);
    expect(s.lines.find((l) => l.startsWith("open: "))).toMatch(/^open: long .* contracts, worth (19\.9|20)/);
    expect(s.lines.at(-1)).toMatch(/USDC back in the wallet$/);
    expect(s.sent.length).toBe(3); // seat with the deposit, withdraw, close the seat: orders cost the wallet nothing
    expect(s.w.tokens(s.ata)).toBe(amount);
    expect(amount).toBeLessThan(100n * U);
    expect(amount).toBeGreaterThan(99n * U + U / 2n);
    expect(await po.readSeat(s.conn, s.x.keys, s.me)).toBeNull();
    expect(s.w.exists(account)).toBe(false);
    // what came back is a little less than the next run wants; with enough it starts anew
    expect(await rejects(s.go())).toMatch(/^the wallet has 99\.\d+ USDC \(\w+\), 100 are needed$/);
    s.w.send([createMintToInstruction(s.w.mint.publicKey, s.ata, s.w.admin.publicKey, U)], [s.w.admin]).must();
    await s.go();
    expect(s.lines.filter((l) => l.startsWith("bought at"))).toHaveLength(2);
  }, 30_000);

  it("the price runs away: three orders at most, each looked at anew, then the money is back", async () => {
    const s = setUp(); let n = 0;
    s.desk.odd = (_, m, say) => { if (m.t !== "order") return false; const o = po.parseOrder(Buffer.from(m.order, "base64")); n++; say({ t: "no", id: `${o.seat.toBase58()}/${o.seq}`, code: "worst", why: "", never: true }); return true; };
    expect(await rejects(s.go())).toBe("the order was not filled, and the money is back in the wallet: The price passed your limit. Nothing happened.");
    expect(n).toBe(9); // three servers, three orders
    expect(s.w.tokens(s.ata)).toBe(100n * U);
  });

  it("a refusal that a new look does not change: one order, no second one, and the money is back", async () => {
    const s = setUp(); let n = 0;
    s.desk.odd = (_, m, say) => { if (m.t !== "order") return false; const o = po.parseOrder(Buffer.from(m.order, "base64")); n++; say({ t: "no", id: `${o.seat.toBase58()}/${o.seq}`, code: "spoil", why: "", never: true }); return true; };
    expect(await rejects(s.go())).toMatch(/^the order was not filled, and the money is back in the wallet: The price servers take no more orders/);
    expect(n).toBe(3); // three servers, one order
    expect(s.w.tokens(s.ata)).toBe(100n * U);
  });

  for (const code of ["worst", "price"]) it(`stopped with an open position (${code}): it says where the money is; run again, it closes and takes it out`, async () => {
    const s = setUp(); let orders = 0;
    s.desk.odd = (_, m, say) => { if (m.t !== "order") return false; const o = po.parseOrder(Buffer.from(m.order, "base64")); if (!o.reduceOnly) return false; orders++; say({ t: "no", id: `${o.seat.toBase58()}/${o.seq}`, code, why: "", never: true }); return true; };
    expect(await rejects(s.go())).toMatch(/^not closed: .*\. Your money is in the trading account \w+: run this program again, or go to https:\/\/devnet\.percolator\.trade\/portfolio$/);
    expect(orders).toBe(3); expect(s.w.tokens(s.ata)).toBe(0n);
    s.desk.odd = null; const { amount } = await s.go();
    expect(s.w.tokens(s.ata)).toBe(amount); expect(amount).toBeGreaterThan(99n * U);
    expect(s.lines.filter((l) => l.startsWith("bought at"))).toHaveLength(1);
  });

  it("nothing is spent when the servers are away, the pool asks too much, or takes no order this small", async () => {
    const away = setUp(); away.desk.down.add(0).add(2);
    expect(await rejects(away.go())).toMatch(/price servers are away.*askClose/);
    const small = setUp(); small.desk.minUsd = 21n * U;
    expect(await rejects(small.go())).toBe("the smallest order here is 21 USDC");
    const none = setUp(); delete (none.manifest as { orderServers?: unknown }).orderServers;
    expect(await rejects(none.go())).toMatch(/names no price servers/);
    for (const s of [away, small, none]) { expect(s.sent).toEqual([]); expect(s.w.tokens(s.ata)).toBe(100n * U); }
  });
});

describe.skipIf(!haveOrders)("OrderServers", () => {
  it("a trading key signs; the answer carries the price of the chain, not what a server says", async () => {
    const s = setUp(), key = Keypair.generate(), t = await seated(s, key.publicKey), { seq } = await t.seat();
    const r = await t.servers.send(s.conn, { wallet: s.me, key: { publicKey: key.publicKey, sign: async (m) => signOrderBytes(key, m) }, ...buy });
    expect(r).toMatchObject({ filled: true, qty: buy.qty });
    if (r.filled) { expect(r.px).toBeGreaterThan((PRICE * 1005n) / 1000n); expect(r.px).toBeLessThanOrEqual(buy.worst); }
    expect(t.size()).toBe(buy.qty);
    expect((await t.seat()).seq).toBe(seq + 1n);
    const close = await t.servers.send(s.conn, { wallet: s.me, key, buys: false, qty: po.ALL, reduceOnly: true, worst: 1n });
    expect(close).toMatchObject({ filled: true, qty: buy.qty });
    expect(t.size()).toBe(0n);
  });

  it("one server cannot call an order dead or filled, nor move the slot and the limits", async () => {
    const s = setUp(), t = await seated(s);
    s.desk.odd = (from, m, say) => {
      if (from !== 2) return false;
      if (m.t === "hello") say({ t: "ready", pool: m.pool, slot: "99999999", price: "1", capUsd: "999999999999999", minUsd: "999999999999" });
      else { const o = po.parseOrder(Buffer.from(m.order, "base64")), id = `${o.seat.toBase58()}/${o.seq}`; say({ t: "no", id, code: "spoil", why: "" }); say({ t: "failed", id, sig: "x", error: 1049 }); }
      return true;
    };
    expect(await t.servers.look()).toMatchObject({ slot: s.w.slot, capUsd: s.desk.capUsd, minUsd: s.desk.minUsd });
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
    // "done" for an order that nobody sent: the chain does not know it, and it ends with its last slot
    s.desk.odd = (_, m, say) => { if (m.t !== "order") return false; const o = po.parseOrder(Buffer.from(m.order, "base64")); say({ t: "done", id: `${o.seat.toBase58()}/${o.seq}`, sig: "fill0", px: "1", qty: "1" }); s.w.warp(13n); return true; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" });
    expect(t.size()).toBe(buy.qty);
  });

  it("two servers are enough; what they say about another pool does not count", async () => {
    const s = setUp(); s.desk.down.add(1);
    const t = await seated(s), other = Keypair.generate().publicKey.toBase58();
    s.desk.odd = (_, m, say) => { if (m.t === "hello") say({ t: "ready", pool: other, slot: "1", price: "1", capUsd: "1", minUsd: "1" }); return false; };
    expect(await t.servers.look()).toEqual({ slot: s.w.slot, prices: [PRICE, PRICE], capUsd: s.desk.capUsd, minUsd: s.desk.minUsd });
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
    s.desk.odd = (from, m, say) => { if (m.t === "hello" && from === 0) { say({ t: "ready", pool: other, slot: "1", price: "1", capUsd: "1", minUsd: "1" }); return true; } return false; };
    expect(await rejects(t.servers.look())).toMatch(/do not answer for this pool/);
  });

  it("nor does a low answer of one server count, a no for another order, or a node that fails while the order is on its way", async () => {
    const s = setUp(), t = await seated(s), many = s.conn.getMultipleAccountsInfo; let fail = 0;
    s.desk.odd = (from, m, say) => { if (from !== 2 || m.t !== "hello") return false; say({ t: "ready", pool: m.pool, slot: "1", price: "1", capUsd: "1", minUsd: "0" }); return true; };
    expect(await t.servers.look()).toMatchObject({ slot: s.w.slot, capUsd: s.desk.capUsd, minUsd: s.desk.minUsd });
    s.desk.odd = (from, m, say) => {
      if (m.t !== "order") return false;
      say({ t: "no", id: `${s.me}/1`, code: "worst", why: "", never: true }); // about another order
      if (from === 0) { fail = 1; setTimeout(() => s.desk.fill(m), 1_000); }
      return true;
    };
    Object.assign(s.conn, { getMultipleAccountsInfo: async (k: PublicKey[]) => { if (fail === 1) { fail = 2; throw new Error("node down"); } return many(k); } });
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
    expect(fail).toBe(2);
  });

  it("the program's own refusal comes back as its number", async () => {
    const s = setUp(), t = await seated(s), { seq } = await t.seat();
    const later = setTimeout(() => s.w.warp(30n), 1_000), t0 = Date.now(); // the refused transaction may not be the only one that was signed: known after the last slot
    const r = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, worst: PRICE });
    clearTimeout(later); expect(Date.now() - t0).toBeGreaterThan(900);
    expect(r).toEqual({ filled: false, code: po.OERR.worstPrice });
    expect(companions.orderErrorText((r as { code: number }).code)).toBe("The price passed your limit. Nothing happened.");
    expect((await t.seat()).seq).toBe(seq);
  });

  it("another device was faster with the same number: this order did not fill", async () => {
    const s = setUp(), t = await seated(s), o = { seat: (await t.seat()).address, seq: (await t.seat()).seq, qty: U / 10n, worst: buy.worst, buys: true, madeSlot: s.w.slot, lastSlot: s.w.slot + 25n };
    s.desk.odd = (_, m) => { if (m.t !== "order") return false; if (t.size() === 0n) {
      const ix = po.signOrderIx(s.wallet, o); expect(s.desk.fill({ order: po.orderMessage(o).toString("base64"), sig: Buffer.from(ix.data.subarray(48, 112)).toString("base64"), key: s.me.toBase58(), portfolio: t.account.toBase58() }).ok).toBe(true); } return true; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "number" });
    expect(t.size()).toBe(U / 10n);
  });

  it("no order leaves for a seat that waits for a close, a key that may not trade, or a wallet without a seat", async () => {
    const s = setUp(), bare = await po.OrderServers.connect(s.desk.urls, s.x.keys, s.desk.make);
    expect(await rejects(bare.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }))).toMatch(/no seat in the pool: newSeatIxs/);
    const t = await seated(s);
    expect(await t.servers.send(s.conn, { wallet: s.me, key: Keypair.generate(), ...buy })).toEqual({ filled: false, code: "key" });
    await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    s.w.send([po.askClose(s.x.keys, { seat: (await t.seat()).address, signer: s.me, qty: po.ALL })], [s.wallet]).must();
    s.desk.got.length = 0;
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "asked" });
    expect(s.desk.got).toEqual([]);
  });
});
