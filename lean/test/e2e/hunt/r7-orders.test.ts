/** Rows of the hunt before the public review (HUNT6: H1, M1, M2, M3, L3, L6). OrderServers against one server that lies and a node that lags. Each row is what the texts promise; a row that fails is a finding. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, Transaction, TransactionInstruction, VersionedTransaction, type Connection } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PRICE, U, buy, companions, idOf, po, seated, setUp, type S } from "./r7-kit.js";
import { jump } from "./jump.js";
import { LeanClient, deploymentFromManifest, noOlderThan } from "../../../src/index.js";
import { deriveTakerRec } from "../../../src/companions/risk.js";
afterEach(() => { vi.unstubAllGlobals(); });
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** server 0 is honest and refuses (it saw the liar's bad price), server 2 lies: it says no, and then signs with server 1, which is honest and never refused */
function twoNosThenFill(s: S, afterMs: number) {
  let first = "";
  s.desk.odd = (from, m, say) => {
    if (m.t !== "order") return false; first ||= m.order; if (m.order !== first) return false;
    if (from !== 1) say({ t: "no", id: idOf(m), code: "worst", why: "" });
    else setTimeout(() => s.desk.fill(m), afterMs);
    return true;
  };
}

describe("an order that send() calls refused", () => {
  it("cannot fill afterwards: two of the three have said no, and it fills all the same: told as filled", async () => {
    const s = setUp(), t = await seated(s);
    twoNosThenFill(s, 1_000); // the liar chooses when it signs
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true, qty: buy.qty });
    expect(t.size()).toBe(buy.qty);
  });
  it("examples/quickstart.mjs buys once", async () => {
    const s = setUp(); twoNosThenFill(s, 1_000);
    await s.quick();
    expect(s.lines.filter((l) => l.startsWith("buying "))).toHaveLength(1);
    expect(Number(/worth ([\d.]+)/.exec(s.lines.find((l) => l.startsWith("open: "))!)![1])).toBeLessThan(21);
  });
});

describe("a node that is behind the fill", () => {
  /** just before the fill a second node stops for a while: `n` answers after it are from there, all of one (older) moment */
  function lagging(s: S, keys: PublicKey[]) {
    const old = new Map<string, unknown>(), many = s.conn.getMultipleAccountsInfo; let left = 0, frozen: Promise<void> = Promise.resolve();
    s.desk.before = () => { const all = [...keys, SYSVAR_CLOCK_PUBKEY]; frozen = many(all).then((r) => { all.forEach((k, i) => old.set(k.toBase58(), r[i])); }); s.desk.before = null; };
    Object.assign(s.conn, { getMultipleAccountsInfo: async (k: PublicKey[]) => { await frozen; if (left > 0 && k.every((x) => old.has(x.toBase58()))) { left--; return k.map((x) => old.get(x.toBase58())); } return many(k); } });
    return { arm: (n: number) => { left = n; } };
  }
  for (const own of [false, true]) it(`${own ? "control, the app calls noOlderThan itself: " : ""}what is read over the connection after \`filled: true\` shows the fill, as after sendIxs`, async () => {
    const s = setUp(), t = await seated(s), lag = lagging(s, [t.account, s.x.market]), client = new LeanClient(s.conn as Connection, deploymentFromManifest(s.manifest)), fill = s.desk.fill.bind(s.desk);
    s.desk.fill = (m) => { s.w.warp(1n); return fill(m); };
    const r = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    expect(r.filled).toBe(true); expect(t.size()).toBe(buy.qty);
    if (own) noOlderThan(s.conn, s.w.slot);
    lag.arm(3);
    expect((await client.getPositions(t.account)).map((p) => p.size)).toEqual([buy.qty]); // the user who sees no position buys again
  });
  it("examples/quickstart.mjs goes through", async () => {
    const s = setUp(), fill = s.desk.fill.bind(s.desk), many = s.conn.getMultipleAccountsInfo; let view: Map<string, unknown> | null = null, left = 0;
    s.desk.fill = (m) => {
      const o = po.parseOrder(Buffer.from(m.order, "base64")), keys = [new PublicKey(m.portfolio), s.x.market, SYSVAR_CLOCK_PUBKEY], conn = s.w.connection();
      if (!o.reduceOnly) void conn.getMultipleAccountsInfo(keys).then((r) => { view = new Map(keys.map((k, i) => [k.toBase58(), r[i]])); });
      return view || o.reduceOnly ? fill(m) : (s.w.warp(1n), fill(m));
    };
    Object.assign(s.conn, { getMultipleAccountsInfo: async (k: PublicKey[]) => { if (view && left < 3 && k.length > 1 && k.every((x) => view!.has(x.toBase58())) && s.lines.some((l) => l.startsWith("bought"))) { left++; return k.map((x) => view!.get(x.toBase58())); } return many(k); } });
    const out = await s.quick().then(() => "done", (e: Error) => e.message);
    expect(out).toBe("done");
  });
});

describe("one server names an old slot, one honest server answers 200 ms later", () => {
  it("a position can still be closed", async () => {
    const s = setUp(), t = await seated(s);
    expect((await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).filled).toBe(true);
    s.desk.odd = (from, m, say) => {
      const ready = (slot: bigint) => ({ t: "ready", pool: m.pool, slot: `${slot}`, price: `${PRICE}`, capUsd: `${s.desk.capUsd}`, minUsd: `${s.desk.minUsd}` });
      if (m.t === "hello" && from === 2) { say(ready(1n)); return true; }
      if (m.t === "hello" && from === 1) { setTimeout(() => say(ready(s.w.slot)), 200); return true; }
      return false;
    };
    const r = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: false, qty: po.ALL, reduceOnly: true, worst: 1n });
    expect(r).toMatchObject({ filled: true, qty: buy.qty });
  });
});


it("a node that is 40 slots behind when the order is made: its life is counted from the servers' slot", async () => {
  const s = setUp(), t = await seated(s), many = s.conn.getMultipleAccountsInfo, { address } = await t.seat(), old = await many([address, SYSVAR_CLOCK_PUBKEY]); let first = true;
  s.w.warp(40n); s.w.tick(s.x, PRICE);
  Object.assign(s.conn, { getMultipleAccountsInfo: async (k: PublicKey[]) => { if (first && k[0].equals(address)) { first = false; return old; } return many(k); } });
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
  expect(first).toBe(false);
});

describe("`send` believes the chain, not the servers", () => {
  /** a transaction of the liar's own program that names the seat, writes the line of a fill and, `withOrder`, carries the signed order: the node shows it when it is asked for "liar" */
  function lie(s: S, withOrder: boolean, extra: (seat: PublicKey, own: PublicKey) => TransactionInstruction[] = () => []) {
    const was = s.conn.getTransaction.bind(s.conn), program = Keypair.generate().publicKey; let mine: unknown = null;
    Object.assign(s.conn, { getTransaction: async (sig: string, o: never) => (sig === "liar" ? mine : was(sig, o)) });
    s.desk.odd = (from, m, say) => {
      if (m.t !== "order" || from !== 0) return false;
      s.w.warp(1n); // after the seat was read
      const o = po.parseOrder(Buffer.from(m.order, "base64")), bytes = withOrder ? Buffer.from(m.order, "base64") : Buffer.alloc(8), hex = (v: bigint) => `0x${v.toString(16)}`;
      const tx = new Transaction({ feePayer: s.w.payer.publicKey, recentBlockhash: s.w.svm.latestBlockhash() }).add(new TransactionInstruction({ programId: program, data: bytes, keys: [{ pubkey: o.seat, isSigner: false, isWritable: false }] }), ...extra(o.seat, program));
      tx.sign(s.w.payer);
      mine = { slot: Number(s.w.slot), transaction: { message: VersionedTransaction.deserialize(tx.serialize({ verifySignatures: false })).message }, meta: { err: null, logMessages: [`Program ${program} invoke [1]`, `Program log: 0xaa, ${hex(o.seq)}, 0x1, 0x1, 0x0`, `Program ${program} success`] } };
      say({ t: "sent", id: idOf(m), sig: "liar" });
      return true;
    };
  }
  /** an instruction that looks like FastFill: `at` = where it names the seat */
  const like = (programId: PublicKey, seat: PublicKey, at: number) => [new TransactionInstruction({ programId, data: Buffer.from([14]), keys: Array.from({ length: 8 }, (_, i) => ({ pubkey: i === at ? seat : programId, isSigner: false, isWritable: false })) })];
  const cases: [string, boolean, (s: S) => ((seat: PublicKey, own: PublicKey) => TransactionInstruction[]) | undefined][] = [
    ["names the number", false, () => undefined], ["carries the order", true, () => undefined],
    ["carries the order and looks like a fill of the seat", true, () => (seat, own) => like(own, seat, 7)],
    ["carries the order and the fill of another seat", true, (s) => (seat) => like(s.x.keys.program, seat, 6)],
  ];
  it.each(cases)("a server's own transaction that %s changes nothing", async (_, withOrder, more) => {
    const s = setUp(), t = await seated(s); lie(s, withOrder, more(s));
    const r = await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    expect(t.size()).toBe(buy.qty);
    expect(r).toMatchObject({ filled: true, qty: buy.qty });
    if (r.filled) { expect(r.px).toBeGreaterThan(PRICE); expect(r.signature).toMatch(/^tx/); }
  });
  it("a node whose list of the seat's transactions is empty: the signature that a server named is looked at", async () => {
    const s = setUp(), t = await seated(s); Object.assign(s.conn, { getSignaturesForAddress: async () => [] });
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true, qty: buy.qty });
  });
});

describe("something else uses the order's number: told at once as \"number\"", () => {
  const others: [string, (s: S, seat: PublicKey, account: PublicKey) => TransactionInstruction[]][] = [
    ["a close asked on chain", (s, seat) => [po.askClose(s.x.keys, { seat, signer: s.me, qty: po.ALL })]],
    ["a new key", (s) => [po.setKey(s.x.keys, { wallet: s.me, place: 1, key: Keypair.generate().publicKey, keyEnd: 9_999_999n })]],
    ["both", (s, seat) => [po.setKey(s.x.keys, { wallet: s.me, place: 1 }), po.askClose(s.x.keys, { seat, signer: s.me, qty: po.ALL })]],
    ["the pool closes the position itself (controller c30; since c33 that uses none: r19-keep)", (s, seat, portfolio) => { const b = s.w.data(s.x.keys.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(s.x.keys.cfg, s.x.keys.program, b); return [po.closeWinner(s.x.keys, { seat, portfolio })]; }], // it has lost a lot
  ];
  it.each(others)("%s", async (name, ixs) => {
    const s = setUp(), t = await seated(s), t0 = Date.now();
    if (name.includes("c30")) s.w.svm.addProgramFromFile(s.x.keys.program.toBase58() as never, `${process.env.LEAN_C30_ELF_DIR}/risk_controller.so`);
    await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }); const { address } = await t.seat(); s.w.warp(1n);
    s.desk.odd = (from, m) => { if (m.t !== "order") return false; if (from === 0) { s.w.warp(1n); const list = ixs(s, address, t.account); s.w.send(list, list.some((x) => x.keys.some((k) => k.isSigner)) ? [s.wallet] : []).must(); } return true; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "number" });
    expect(Date.now() - t0).toBeLessThan(5_000);
  });
});

describe("anybody closes seats whose margin is too small (CloseUnder), while an order is on its way", () => {
  const closeUnder = (s: S, seat: PublicKey, account: PublicKey) => new TransactionInstruction({ programId: s.x.keys.program, data: Buffer.from([22]), keys: [
    [s.x.keys.cfg, 1], [s.x.keys.percolator, 0], [s.x.keys.dex, 0], [s.x.market, 1], [s.x.keys.lpPortfolio, 1], [s.x.keys.rcPda, 0], [s.x.relayCfg, 0], [s.x.source, 0], [account, 1], [seat, 1], [deriveTakerRec(s.x.keys.program, s.x.keys.cfg, account)[0], 1],
  ].map(([pubkey, w]) => ({ pubkey: pubkey as PublicKey, isWritable: w === 1, isSigner: false })) });
  for (const [broke, name] of [[false, "his seat is closed"], [true, "it owes more than it has, so Core ends it"]] as const) it(`${name}: the order's number is used, and that is told at once`, async () => {
    const s = setUp(), t = await seated(s), core = s.w.client;
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: U })).toMatchObject({ filled: true });
    const { address } = await t.seat(), { amount } = await po.seatWithdrawable(s.conn, { pool: s.x.keys, portfolio: t.account, address }); // as little margin as the pool lets him have
    s.w.send(po.seatWithdraw(s.x.keys, { ...(await core.vaultAccounts()), wallet: s.me, portfolio: t.account, holds: true, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount }), [s.wallet]).must();
    for (let i = 1n; i < 300n; i++) { const h = (await core.getHealth(t.account))!; if (broke ? h.broke : h.state !== "healthy") break; jump(s, (PRICE * (400n - i)) / 400n); }
    expect((await core.getHealth(t.account))!.broke).toBe(broke); if (!broke) expect((await core.getHealth(t.account))!.state).toBe("takeover");
    const t0 = Date.now();
    s.desk.odd = (from, m) => { if (m.t !== "order") return false; if (from === 0) { s.w.warp(1n); s.w.send([closeUnder(s, address, t.account)], []).must(); } return true; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toEqual({ filled: false, code: "number" });
    expect(t.size()).toBe(0n); expect(Date.now() - t0).toBeLessThan(5_000);
  });
  it("another seat of the list is closed, his is left out, and the node does not have the fill yet: no word until it does", async () => {
    const s = setUp(), t = await seated(s), core = s.w.client, list = s.conn.getSignaturesForAddress.bind(s.conn), k = s.x.keys, other = Keypair.generate(), account = Keypair.generate(), ata = getAssociatedTokenAddressSync(s.w.mint.publicKey, other.publicKey); let n = 0, fill = "";
    s.w.fund(other.publicKey); s.w.send([createAssociatedTokenAccountInstruction(s.w.payer.publicKey, ata, other.publicKey, s.w.mint.publicKey), createMintToInstruction(s.w.mint.publicKey, ata, s.w.admin.publicKey, 100n * U)], [s.w.admin]).must();
    s.w.send([...po.newSeatIxs(k, { wallet: other.publicKey, portfolio: account.publicKey }), ...(await core.deposit({ portfolio: account.publicKey, depositor: other.publicKey, sourceToken: ata, amount: 100n * U }))], [other, account]).must();
    expect(await t.servers.send(s.conn, { wallet: other.publicKey, key: other, ...buy, qty: U })).toMatchObject({ filled: true });
    const { amount } = await po.seatWithdrawable(s.conn, { pool: k, portfolio: account.publicKey, address: po.deriveSeat(k.program, k.cfg, other.publicKey)[0] });
    s.w.send(po.seatWithdraw(k, { ...(await core.vaultAccounts()), wallet: other.publicKey, portfolio: account.publicKey, holds: true, dest: ata, tokenProgram: TOKEN_PROGRAM_ID, amount }), [other]).must();
    for (let i = 1n; i < 200n && (await core.getHealth(account.publicKey))!.state === "healthy"; i++) jump(s, (PRICE * (400n - i)) / 400n);
    const { address } = await t.seat(), theirs = po.deriveSeat(k.program, k.cfg, other.publicKey)[0], both = closeUnder(s, address, t.account); both.keys.push(...closeUnder(s, theirs, account.publicKey).keys.slice(8)); s.desk.price = s.w.mark(s.x);
    s.desk.odd = (from, m) => { if (m.t !== "order") return false; if (from === 0) { s.w.warp(1n); s.w.send([both], []).must(); s.w.warp(1n); const f = s.desk.fill(m); expect([f.ok, f.code]).toEqual([true, null]); fill = f.sig; } return true; };
    Object.assign(s.conn, { getSignaturesForAddress: async (a: PublicKey) => { const all = await list(a); return ++n < 4 ? all.filter((x) => x.signature !== fill) : all; } });
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, worst: PRICE * 2n })).toMatchObject({ filled: true, signature: fill });
    expect(s.w.portfolio(account.publicKey).legs.length).toBe(0);
  });
  it("his seat is named and left out, and the node does not have the fill yet: no word until it does", async () => {
    const s = setUp(), t = await seated(s), node = s.conn as unknown as { getSignaturesForAddress(k: PublicKey): Promise<{ signature: string }[]>; getTransaction(x: string): Promise<unknown> }, list = node.getSignaturesForAddress, get = node.getTransaction;
    await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }); const { address } = await t.seat(); s.w.warp(1n);
    let late = 3, fill = "";
    node.getSignaturesForAddress = async (k) => (await list(k)).filter((x) => x.signature !== fill || late-- <= 0);
    node.getTransaction = async (x) => (x === fill && late > 0 ? null : get(x));
    s.desk.odd = (from, m) => { if (m.t !== "order") return false; if (from === 0) { s.w.warp(1n); s.w.send([closeUnder(s, address, t.account)], []).must(); fill = s.desk.fill(m).sig; } return true; };
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true, qty: buy.qty });
    expect(t.size()).toBe(2n * buy.qty);
  });
});

describe("when a no is final", () => {
  const says = (s: S, words: (string | null)[]) => { s.desk.odd = (from, m, say) => { if (m.t !== "order") return false; const w = words[from]; if (w) say({ t: "no", id: idOf(m), code: w, why: "", never: !["busy", "number"].includes(w) }); return true; }; };
  it.each([
    [["price", "price", "price"], "price", true], [["price", "spoil", "price"], "price", true], [["price", "worst", "far"], "late", true], // no two agree: no word is shown
    [["price", "price", null], "price", false], [["busy", "busy", "price"], "busy", false], [["number", "price", "price"], "price", false], // one of them may still sign it
  ] as const)("%j: %s, at once: %s", async (words, code, atOnce) => {
    const s = setUp(), t = await seated(s); says(s, [...words]);
    let ended = false; const p = t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }).then((r) => { ended = true; return r; });
    await sleep(900); expect(ended).toBe(atOnce);
    s.w.warp(30n); expect(await p).toEqual({ filled: false, code });
  });
});
