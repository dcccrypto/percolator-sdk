/** Rows of the second hunt before the public review (HUNT7: H1, M1, L1, L2): what `OrderServers.send` says of an order, against one server that lies and a node that fails or lags. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, Transaction, TransactionInstruction, VersionedTransaction, type PublicKey } from "@solana/web3.js";
import { buildLegacyTx } from "../../../src/index.js";
import { PRICE, U, buy, idOf, po, seated, setUp, type S } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); });
type Msg = Record<string, string>;

/** all three refuse, the honest ones after one of them has signed: the liar has kept that transaction and lands it `ms` later */
function refusedThenFills(s: S, what: (id: string, say: (from: number, x: object) => void) => void, ms = 1_000) {
  let once = false;
  s.desk.odd = (_, m) => { if (m.t !== "order") return false; if (once) return true; once = true; what(idOf(m), (from, x) => s.desk.say(from, x)); setTimeout(() => s.desk.fill(m), ms); return true; };
}

describe("three refusals, one of them of an honest server that has signed", () => {
  it.each<[string, Parameters<typeof refusedThenFills>[1]]>([
    ["the liar names a bad price: all say \"worst\", the honest one that signed does not say `never`", (id, say) => [0, 1, 2].forEach((i) => say(i, { t: "no", id, code: "worst", why: "", ...(i === 1 ? { never: false } : { never: true }) }))],
    ["servers that do not know `never`", (id, say) => [0, 1, 2].forEach((i) => say(i, { t: "no", id, code: "far", why: "" }))],
    ["the program refuses a transaction of the liar, and there is a second one", (id, say) => [0, 1, 2].forEach((i) => say(i, { t: "failed", id, sig: "bad", error: 1051 }))],
    ["one server says `never` three times", (id, say) => [0, 0, 0].forEach((i) => say(i, { t: "no", id, code: "far", why: "", never: true }))],
  ])("%s: the fill is told", async (_, what) => {
    const s = setUp(), t = await seated(s); refusedThenFills(s, what);
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true, qty: buy.qty }); expect(t.size()).toBe(buy.qty);
  });
  it("all three have never signed it: told at once, with the reason", async () => {
    const s = setUp(), t = await seated(s), t0 = Date.now(); refusedThenFills(s, (id, say) => [0, 1, 2].forEach((i) => say(i, { t: "no", id, code: "worst", why: "", never: true })), 1e6);
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "worst" }); expect(Date.now() - t0).toBeLessThan(2_000);
  });
  it("examples/quickstart.mjs buys once", async () => {
    const s = setUp(); let first: Msg | null = null; const push = s.lines.push.bind(s.lines);
    s.desk.odd = (from, m) => { if (m.t !== "order") return false; first ||= m; if (m.order !== first.order) return false; s.desk.say(from, { t: "no", id: idOf(m), code: "far", why: "" }); return true; };
    // the liar lands the kept transaction when the order is refused, or before the next one is made
    let n = 0; s.lines.push = (...x) => { if (x[0].startsWith("buying ")) { if (++n === 1) setTimeout(() => s.desk.fill(first!), 1_500); } return push(...x); };
    await s.quick().catch((e: Error) => s.lines.push(e.message));
    expect(Number(/worth ([\d.]+)/.exec(s.lines.find((l) => l.startsWith("open: "))!)![1])).toBeLessThan(21);
  });
});

describe("an order that did fill is not told as filled: false", () => {
  it("the node keeps no logs (`logMessages: null`, allowed by the RPC)", async () => {
    const s = setUp(), t = await seated(s), get = s.conn.getTransaction.bind(s.conn);
    s.desk.before = () => { s.w.warp(1n); };
    Object.assign(s.conn, { getTransaction: async (a: string, o: never) => { const x = await get(a, o) as { meta: { logMessages: unknown } } | null; if (x) x.meta.logMessages = null; return x; } });
    await expect(t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).rejects.toThrow(/^the order has filled \(tx\d+\)/);
    expect(t.size()).toBe(buy.qty);
  });
  /** the second device's order (number + 1) fills right after the first `seat` read that shows this order's fill */
  async function second(s: S, t: Awaited<ReturnType<typeof seated>>, extra: (sig: string) => boolean) {
    const many = s.conn.getMultipleAccountsInfo, get = s.conn.getTransaction.bind(s.conn), { address, seq } = await t.seat(); let done = false, failedOnce = false;
    s.desk.before = () => { s.w.warp(1n); s.desk.before = null; };
    Object.assign(s.conn, {
      getMultipleAccountsInfo: async (k: PublicKey[]) => {
        const r = await many(k);
        if (!done && k[0].equals(address) && (r[0]!.data as Buffer).readBigUInt64LE(8) === seq + 1n) {
          done = true; s.w.warp(1n);
          const o = { seat: address, seq: seq + 1n, qty: U / 10n, worst: buy.worst, buys: true, madeSlot: s.w.slot, lastSlot: s.w.slot + 25n }, ix = po.signOrderIx(s.wallet, o);
          expect(s.desk.fill({ order: po.orderMessage(o).toString("base64"), sig: Buffer.from(ix.data.subarray(48, 112)).toString("base64"), key: s.me.toBase58(), portfolio: t.account.toBase58() }).ok).toBe(true);
        }
        return r;
      },
      getTransaction: async (a: string, o: never) => { if (!failedOnce && extra(a)) { failedOnce = true; throw new Error("node busy"); } return get(a, o); },
    });
    return t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
  }
  it("another device's order fills just after it, and the node fails one call", async () => {
    const s = setUp(), t = await seated(s), n = s.desk.landed.length, r = await second(s, t, (sig) => sig === `tx${n}`);
    expect(t.size()).toBe(buy.qty + U / 10n); expect(r).toMatchObject({ filled: true, qty: buy.qty });
  });
  it("another device's order fills just after it, and a liar has named six signatures first", async () => {
    const s = setUp(), t = await seated(s);
    s.desk.odd = (from, m, say) => { if (m.t === "order" && from === 0) for (let i = 0; i < 6; i++) say({ t: "sent", id: idOf(m), sig: `junk${i}` }); return false; };
    const r = await second(s, t, () => false);
    expect(t.size()).toBe(buy.qty + U / 10n); expect(r).toMatchObject({ filled: true, qty: buy.qty });
  });
  it("another device's order fills just after it, nothing else", async () => {
    const s = setUp(), t = await seated(s); expect(await second(s, t, () => false)).toMatchObject({ filled: true, qty: buy.qty });
  });
});

describe("\"number\" is said only when every transaction of the seat since the order was read", () => {
  /** the order fills unseen (the node shows it only from the `after`-th list on), and the owner sets a key right after it, which every list has */
  async function hidden(change: (all: { signature: string; slot: number; err: null }[], fill: string, key: string) => { signature: string; slot: number; err: null }[], broken = false) {
    const s = setUp(), t = await seated(s), list = s.conn.getSignaturesForAddress.bind(s.conn), get = s.conn.getTransaction.bind(s.conn); let n = 0, fill = "", key = "";
    s.desk.odd = (from, m) => {
      if (m.t !== "order") return false;
      if (from === 0) { s.w.warp(1n); fill = s.desk.fill(m).sig; s.w.warp(1n); s.w.send([po.setKey(s.x.keys, { wallet: s.me, place: 1 })], [s.wallet]).must(); key = s.desk.landed.at(-1)!.sig; }
      return true;
    };
    Object.assign(s.conn, {
      getSignaturesForAddress: async (k: PublicKey) => { const all = (await list(k)) as { signature: string; slot: number; err: null }[]; return ++n < 4 ? change(all, fill, key) : all; },
      getTransaction: async (sig: string, o: never) => (broken && sig === fill && n < 4 ? null : get(sig, o)),
    });
    const r = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    expect(n).toBeGreaterThan(3); expect(t.size()).toBe(buy.qty); expect(r).toMatchObject({ filled: true, qty: buy.qty });
  }
  it("the fill is in the list and can not be read", () => hidden((all) => all, true));
  it("the fill is not in the list yet", () => hidden((all, fill) => all.filter((x) => x.signature !== fill)));
  it("somebody has sent so many transactions that name the seat that the list is cut before the fill", () => hidden((all, _, key) => Array(100).fill(all.find((x) => x.signature === key))));
  it("an old transaction of the seat that the node no longer has does not matter", async () => {
    const s = setUp(), t = await seated(s), get = s.conn.getTransaction.bind(s.conn), set = () => s.w.send([po.setKey(s.x.keys, { wallet: s.me, place: 1 })], [s.wallet]).must(), t0 = Date.now();
    set(); const old = s.desk.landed.at(-1)!.sig; s.w.warp(5n);
    Object.assign(s.conn, { getTransaction: async (sig: string, o: never) => (sig === old ? null : get(sig, o)) });
    s.desk.odd = (from, m) => { if (m.t !== "order") return false; if (from === 0) { s.w.warp(1n); set(); } return true; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "number" }); expect(Date.now() - t0).toBeLessThan(5_000);
  });
  it("a key that was set in the slot in which the seat was read, before it: no word until the fill is seen", async () => {
    const s = setUp(), t = await seated(s), list = s.conn.getSignaturesForAddress.bind(s.conn); let n = 0, fill = "";
    s.w.send([po.setKey(s.x.keys, { wallet: s.me, place: 1 })], [s.wallet]).must();
    s.desk.odd = (from, m) => { if (m.t !== "order") return false; if (from === 0) { s.w.warp(1n); fill = s.desk.fill(m).sig; } return true; };
    Object.assign(s.conn, { getSignaturesForAddress: async (k: PublicKey) => { const all = await list(k); return ++n < 4 ? all.filter((x) => x.signature !== fill) : all; } });
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); expect(n).toBe(4);
  });
});

it("an instruction and a line of another program that look like a new key and the end of the seat (CloseUnder) count for nothing", async () => {
  const s = setUp(), t = await seated(s), list = s.conn.getSignaturesForAddress.bind(s.conn), get = s.conn.getTransaction.bind(s.conn), liar = Keypair.generate().publicKey; let n = 0, fill = "", at = 0;
  s.desk.odd = (from, m) => { if (m.t !== "order") return false; if (from === 0) { s.w.warp(1n); at = Number(s.w.slot); s.w.warp(1n); fill = s.desk.fill(m).sig; } return true; }; // the liar's lands after the order was made and before the fill
  const tx = buildLegacyTx([new TransactionInstruction({ programId: liar, data: Buffer.from([12]), keys: [{ pubkey: (await t.seat()).address, isSigner: false, isWritable: true }] })], { payer: s.w.payer.publicKey, blockhash: s.w.svm.latestBlockhash() }); tx.sign(s.w.payer);
  const mine = () => ({ slot: at, transaction: { message: VersionedTransaction.deserialize(tx.serialize()).message }, meta: { err: null, logMessages: [`Program ${liar} invoke [1]`, `Program log: 0xac, 0x1, 0x1, 0x1, 0x${t.account.toBuffer().readBigUInt64LE(0).toString(16)}`, `Program ${liar} success`] } });
  Object.assign(s.conn, {
    getSignaturesForAddress: async (k: PublicKey) => { const all = await list(k); return [{ signature: "liar", slot: at, err: null }, ...(++n < 4 ? all.filter((x) => x.signature !== fill) : all)]; },
    getTransaction: async (sig: string, o: never) => (sig === "liar" ? mine() : get(sig, o)),
  });
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true, signature: fill });
});

it("in its last slot an order can still fill: no word before that slot is over", async () => {
  const s = setUp(), t = await seated(s); let once = false;
  s.desk.odd = (_, m) => { if (m.t !== "order") return false; if (once) return true; once = true; s.w.warp(po.parseOrder(Buffer.from(m.order, "base64")).lastSlot - s.w.slot); setTimeout(() => s.desk.fill(m), 1_500); return true; };
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
});
it("a seat with a long history: something else that used the number is told at once", async () => {
  const s = setUp(), t = await seated(s), list = s.conn.getSignaturesForAddress.bind(s.conn), t0 = Date.now(), old = Array.from({ length: 200 }, (_, i) => ({ signature: `old${i}`, slot: 1, err: null }));
  Object.assign(s.conn, { getSignaturesForAddress: async (k: PublicKey, o: { limit: number }) => [...(await list(k)), ...old].slice(0, o.limit) });
  s.desk.odd = (from, m) => { if (m.t !== "order") return false; if (from === 0) { s.w.warp(1n); s.w.send([po.setKey(s.x.keys, { wallet: s.me, place: 1 })], [s.wallet]).must(); } return true; };
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "number" }); expect(Date.now() - t0).toBeLessThan(5_000);
});

describe("signatures that a server names", () => {
  /** the node knows one more transaction: the order's own fill, changed */
  async function named(change: (tx: { meta: { err: unknown; logMessages: string[] | null } }) => void) {
    const s = setUp(), t = await seated(s), get = s.conn.getTransaction.bind(s.conn); let fill = "", asked = 0;
    s.desk.odd = (from, m) => { if (m.t !== "order") return false; if (from === 0) { s.w.warp(1n); fill = s.desk.fill(m).sig; for (let i = 0; i < 30; i++) s.desk.say(0, { t: "sent", id: idOf(m), sig: `x${i}` }); } return true; };
    Object.assign(s.conn, { getTransaction: async (sig: string, o: never) => { if (!sig.startsWith("x")) return get(sig, o); asked++; const tx = structuredClone({ slot: 0, meta: { err: null, logMessages: [] as string[] | null } }), real = (await get(fill, o)) as unknown as typeof tx; Object.assign(tx, real, { meta: { ...real.meta } }); change(tx); return tx; } });
    const r = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    return { r, fill, asked };
  }
  it("a transaction that failed is no fill, whatever its lines say; and no server makes the program ask for thirty", async () => {
    const { r, fill, asked } = await named((tx) => { tx.meta.err = { InstructionError: [2, { Custom: 1 }] }; });
    expect(r).toMatchObject({ filled: true, signature: fill }); expect(asked).toBeLessThanOrEqual(2);
  });
  it("a node without logs: a transaction that carries the order and is no fill proves nothing", async () => {
    const s = setUp(), t = await seated(s), get = s.conn.getTransaction.bind(s.conn); let mine: unknown = null;
    Object.assign(s.conn, { getTransaction: async (sig: string, o: never) => (sig === "liar" ? mine : get(sig, o)) });
    s.desk.odd = (from, m, say) => {
      if (m.t !== "order") return false; if (from !== 0) return true;
      s.w.warp(1n); s.w.send([po.setKey(s.x.keys, { wallet: s.me, place: 1 })], [s.wallet]).must();
      const tx = new Transaction({ feePayer: s.w.payer.publicKey, recentBlockhash: s.w.svm.latestBlockhash() }).add(new TransactionInstruction({ programId: Keypair.generate().publicKey, data: Buffer.from(m.order, "base64"), keys: [] })); tx.sign(s.w.payer);
      mine = { slot: Number(s.w.slot), transaction: { message: VersionedTransaction.deserialize(tx.serialize()).message }, meta: { err: null, logMessages: null } }; say({ t: "sent", id: idOf(m), sig: "liar" }); return true;
    };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "number" });
  });
});

it("a refusal without a number of the program (-1), from two servers: no number is shown", async () => {
  const s = setUp(), t = await seated(s);
  s.desk.odd = (from, m, say) => { if (m.t !== "order") return false; if (from < 2) say({ t: "failed", id: idOf(m), sig: "x", error: -1 }); setTimeout(() => s.w.warp(30n), 100); return true; };
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" });
});

it("one server alone does not choose the reason: `failed` with an error that is no number", async () => {
  const s = setUp(), t = await seated(s);
  s.desk.odd = (from, m, say) => { if (m.t !== "order") return false; if (from === 0) say({ t: "failed", id: idOf(m), sig: "x", error: "zzz" }); setTimeout(() => s.w.warp(30n), 100); return true; };
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "late" });
});

describe("a node that is behind", () => {
  for (const lag of [1, 10, 30]) it(`${lag} slots behind all the time: the fill is told`, async () => {
    const s = setUp(), t = await seated(s), many = s.conn.getMultipleAccountsInfo, { address } = await t.seat(), hist: { slot: bigint; r: unknown }[] = [];
    const note = async () => { hist.push({ slot: s.w.slot, r: await many([address, (await import("@solana/web3.js")).SYSVAR_CLOCK_PUBKEY]) }); };
    await note(); for (let i = 0; i < 20; i++) { s.w.tick(s.x, PRICE); await note(); }
    const go = setInterval(() => { s.w.tick(s.x, PRICE); void note(); }, 40);
    Object.assign(s.conn, { getMultipleAccountsInfo: async (k: PublicKey[]) => (k[0].equals(address) ? [...hist].reverse().find((h) => h.slot <= s.w.slot - BigInt(lag))!.r : many(k)) });
    const r = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }).finally(() => clearInterval(go));
    expect(t.size()).toBe(buy.qty); expect(r).toMatchObject({ filled: true });
  });
  it("used by another device while this node was behind: told as not filled, nothing is bought", async () => {
    const s = setUp(), t = await seated(s), many = s.conn.getMultipleAccountsInfo, { address } = await t.seat(), { SYSVAR_CLOCK_PUBKEY } = await import("@solana/web3.js"), old = await many([address, SYSVAR_CLOCK_PUBKEY]); let n = 0;
    s.w.warp(3n); s.w.send([po.setKey(s.x.keys, { wallet: s.me, place: 1 })], [s.wallet]).must(); s.w.warp(1n);
    Object.assign(s.conn, { getMultipleAccountsInfo: async (k: PublicKey[]) => (k[0].equals(address) && n++ < 3 ? old : many(k)) });
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: false }); expect(t.size()).toBe(0n);
  });
});
