/** Nothing that is read is older than an own transaction, also when a node behind the RPC address lags. */
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, type Connection } from "@solana/web3.js";
import { LeanClient, discoverPortfolios, noOlderThan, readSlotMs, readTogether, sendIxs } from "../../src/index.js";
import { rentAt } from "../../src/core2/create.js";
import bs58 from "bs58";
import { recordsOf } from "../../src/companions/records.js";

const key = () => Keypair.generate().publicKey, clock = (slot: number) => { const data = Buffer.alloc(40); data.writeBigUInt64LE(BigInt(slot)); return { data, owner: PublicKey.default, lamports: 1 }; };
/** answers with the slots of `at`, one after the other */
const node = (at: number[]) => {
  const lists: unknown[] = [], next = () => (at.length > 1 ? at.shift()! : at[0]);
  return { lists, conn: {
    getMultipleAccountsInfo: async (k: PublicKey[]) => { const c = clock(next()); return k.map((_, i) => (i === k.length - 1 ? c : null)); },
    getProgramAccounts: async (_: PublicKey, o: { minContextSlot?: number }) => { lists.push(o.minContextSlot); if (next() < (o.minContextSlot ?? 0)) throw Object.assign(new Error("failed to get accounts"), { code: -32016 }); return []; },
    getLatestBlockhash: async () => ({ blockhash: PublicKey.default.toBase58(), lastValidBlockHeight: 1 }), sendRawTransaction: async () => "sig", getSignatureStatuses: async () => ({ context: { slot: 100 }, value: [{ slot: 100, confirmations: 1, err: null, confirmationStatus: "confirmed" }] }),
  } as unknown as Connection };
};
describe("a node that lags", () => {
  it("accounts: asked again until the answer is not older than the transaction", async () => {
    const { conn } = node([90, 99, 100]), me = Keypair.generate();
    expect((await readTogether(node([90]).conn, [key()])).slot).toBe(90n); // nothing sent: any state is a state
    await sendIxs(conn, me, [SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: key(), lamports: 1 })]);
    expect((await readTogether(conn, [key()])).slot).toBe(100n);
  });
  it("the slot too", async () => {
    const { conn } = node([90, 100]); noOlderThan(conn, 100n);
    expect(await new LeanClient(conn, { programs: {} } as never).getSlot()).toBe(100n);
  });
  it("lists: the node is told the slot, and asked again when it is behind", async () => {
    for (const list of [(c: Connection) => discoverPortfolios(c, key()), (c: Connection) => recordsOf(c, key(), key())]) {
      const { conn, lists } = node([90, 100]); noOlderThan(conn, 100n); noOlderThan(conn, 50n);
      expect(await list(conn)).toEqual([]); expect(lists).toEqual([100, 100]);
    }
  });
  it("any other refusal of a list is not asked again; a node that stays behind ends in an error", async () => {
    const { conn } = node([90]); noOlderThan(conn, 100n); let n = 0;
    await expect(discoverPortfolios(Object.assign(conn, { getProgramAccounts: async () => { n++; throw new Error("too many requests"); } }) as Connection, key())).rejects.toThrow(/too many/); expect(n).toBe(1);
    vi.useFakeTimers();
    try { const bad = expect(readTogether(conn, [key()])).rejects.toThrow(/the node is behind: it answers for slot 90/); await vi.runAllTimersAsync(); await bad; } finally { vi.useRealTimers(); }
  });
});

/** the live trial: a node without a websocket, on which `confirmTransaction` called two transactions expired that had landed */
describe("what became of a transaction, asked over HTTP", () => {
  type Said = { slot: number; st: { slot: number; err: unknown; confirmationStatus?: string } | null } | null;
  /** answers of the node, one for each question, the last one for ever; `height`: its block height, 10 is the last one in which the transaction could land */
  const ask = async (said: Said[], height: (n: number) => { blockHeight?: number; absoluteSlot: number } | null) => {
    vi.useFakeTimers(); let n = 0, h = 0, deep = 0; const me = Keypair.generate();
    const conn = { getLatestBlockhash: async () => ({ blockhash: PublicKey.default.toBase58(), lastValidBlockHeight: 10 }), sendRawTransaction: async () => "sig", confirmTransaction: async () => { throw new Error("Signature sig has expired: block height exceeded."); },
      getSignatureStatuses: async (_: string[], o: { searchTransactionHistory: boolean }) => { if (o.searchTransactionHistory) deep++; const x = said[Math.min(n++, said.length - 1)]; if (!x) throw new Error("fetch failed"); if ((x as unknown) === "never") return new Promise<never>(() => {}); return { context: { slot: x.slot }, value: [x.st && { confirmations: 1, ...x.st }] }; },
      getEpochInfo: async () => { const x = height(h++); if (!x) throw new Error("fetch failed"); return (x as unknown) === "never" ? new Promise<never>(() => {}) : x; } } as unknown as Connection;
    try { const end = sendIxs(conn, me, [SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: key(), lamports: 1 })]).catch((e: Error) => e.message); await vi.advanceTimersByTimeAsync(1); const left = vi.getTimerCount(); await vi.runAllTimersAsync(); return { left, end: await end, asked: n, heights: h, deep }; } finally { vi.useRealTimers(); }
  };
  const fine = () => ({ blockHeight: 5, absoluteSlot: 105 }), over = () => ({ blockHeight: 11, absoluteSlot: 111 }), none = { slot: 100, st: null }, ok = (slot: number, confirmationStatus = "confirmed", err: unknown = null) => ({ slot, st: { slot, err, confirmationStatus } });
  it("it has landed: unknown first, then processed, then confirmed; a call that fails is asked again", async () => {
    expect(await ask([none, null, none, ok(101, "processed"), ok(102)], fine)).toMatchObject({ end: "sig", asked: 5, heights: 0 }); expect(await ask([ok(102, "finalized")], fine)).toMatchObject({ end: "sig", asked: 1, left: 0 }); // no timer that keeps a program alive
  });
  it("it failed: only when that is confirmed", async () => {
    const err = { InstructionError: [2, { Custom: 107 }] }; expect((await ask([ok(101, "processed", err), ok(101)], fine)).end).toBe("sig"); expect((await ask([ok(101, "processed", err), ok(101, "confirmed", err)], fine)).end).toMatch(/failed: .*107/);
  });
  it("expired only when its blockhash is over and a node that is that far does not know it", async () => {
    expect((await ask([{ slot: 143, st: null }], over)).end).toMatch(/has expired/); expect((await ask([{ slot: 142, st: null }], over)).end).toMatch(/does not say whether/); expect((await ask([{ slot: 900, st: null }], () => ({ blockHeight: 10, absoluteSlot: 200 }))).end).toMatch(/does not say whether/);
    const late = await ask([...Array(30).fill({ slot: 110, st: null }), ok(109)], over); expect(late).toMatchObject({ end: "sig", asked: 31 }); expect(late.deep).toBeGreaterThan(10); // the one that answers is behind
    expect((await ask([...Array(12).fill({ slot: 150, st: { slot: 109, err: null, confirmationStatus: "processed" } }), ok(109)], over)).end).toBe("sig");
  });
  it("it lands in the last slot that counts, and one that answers stands for 30 slots on a fork that is dying: never expired", async () => {
    const r = await ask([...Array(12).fill(none), ...Array.from({ length: 30 }, (_, i) => ({ slot: 112 + i, st: null })), ok(110)], over); expect(r).toMatchObject({ end: "sig", asked: 43 });
  });
  it("an answer that never comes is waited for 20 seconds, then it asks again", async () => {
    for (const from of [0, 1]) { const said = [none, "never" as never, ok(102)].slice(from); const r = await ask(said, fine); expect(r).toMatchObject({ end: "sig", asked: 3 - from }); }
    let n = 0; expect((await ask([...Array(20).fill(none), ok(102)], () => (n++ ? fine() : ("never" as never)))).end).toBe("sig");
  });
  it("a node that says nothing: no word of expired, look it up first", async () => {
    for (const h of [over, () => null]) { const r = await ask([null], h); expect(r.end).toMatch(/does not say whether transaction sig has landed: look it up before you send/); expect(r.asked).toBeLessThan(400); }
  });
});

/** the final review, F1: a connection can stall for ever */
describe("a question that the node never answers ends", () => {
  const me = Keypair.generate(), never = () => new Promise<never>(() => {}), send = (c: Connection) => sendIxs(c, me, [SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: key(), lamports: 1 })]);
  for (const [what, ask, secs, says] of [
    ["getMultipleAccountsInfo", (c) => readTogether(c, [key()]), 20, /has not answered for 20 seconds: read again/], ["getProgramAccounts", (c) => discoverPortfolios(c, key()), 60, /has not answered for 60 seconds/],
    ["getMinimumBalanceForRentExemption", (c) => rentAt(c, 100), 20, /has not answered/], ["getRecentPerformanceSamples", (c) => readSlotMs(c), 20, /has not answered/],
    ["getLatestBlockhash", send, 20, /has not answered/],
  ] as [string, (c: Connection) => Promise<unknown>, number, RegExp][]) it(`${what}: after ${secs} seconds`, async () => {
    vi.useFakeTimers();
    try {
      let said = ""; void ask(Object.assign(node([100]).conn, { [what]: never })).catch((e: Error) => { said = e.message; });
      await vi.advanceTimersByTimeAsync(secs * 1000 - 1); expect(said).toBe(""); await vi.advanceTimersByTimeAsync(1); expect(said).toMatch(says); expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});
/** the reader of these fixes: a node that is only slow passed a deposit on after 25 s, and who sends it again pays twice */
describe("a node that takes a transaction and does not answer", () => {
  const run = async (at: (ms: number) => { slot: number; err: unknown; confirmationStatus: string } | null, height = 0, raw: () => Promise<string> = () => new Promise(() => {})) => {
    vi.useFakeTimers(); const me = Keypair.generate(), asked = new Set<string>(), t0 = Date.now(); let bytes: Uint8Array = Buffer.alloc(0), over = -1;
    const conn = Object.assign(node([100]).conn, { sendRawTransaction: (b: Buffer) => { bytes = b; return raw(); }, getEpochInfo: async () => ({ blockHeight: height, absoluteSlot: 100 }), getSignatureStatuses: async (l: string[]) => { l.forEach((x) => asked.add(x)); return { context: { slot: 100 + (Date.now() - t0) / 400 }, value: [at(Date.now() - t0)] }; } });
    try { const p = sendIxs(conn, me, [SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: key(), lamports: 1 })]).catch((e: Error) => e.message).then((x) => { over = Date.now() - t0; return x; }); await vi.runAllTimersAsync(); return { end: await p, over, asked: [...asked], own: bs58.encode(bytes.subarray(1, 65)) }; } finally { vi.useRealTimers(); }
  };
  const there = { slot: 101, err: null, confirmationStatus: "confirmed" };
  it("it is looked up by its own signature: landed", async () => { const r = await run((ms) => (ms >= 25_000 ? there : null)); expect(r.end).toBe(r.own); expect(r.asked).toEqual([r.own]); expect(r.over).toBeGreaterThanOrEqual(25_000); expect(r.over).toBeLessThan(27_000); });
  it("failed, expired, or not known: as for every other transaction", async () => {
    expect((await run(() => ({ ...there, err: { InstructionError: [0, "x"] } }))).end).toMatch(/failed/); expect((await run(() => null, 2)).end).toMatch(/has expired/); expect((await run(() => null)).end).toMatch(/does not say whether transaction \w{80,} has landed/);
  });
  it("a refusal is thrown at once, and one that comes too late is not", async () => {
    const no = await run(() => there, 0, async () => { throw new Error("custom program error: 0x6b"); }); expect(no).toMatchObject({ end: "custom program error: 0x6b", over: 0, asked: [] });
    const late = await run(() => there, 0, () => new Promise((_, bad) => { setTimeout(() => bad(new Error("too late")), 21_000); })); expect(late.end).toBe(late.own);
  });
});
