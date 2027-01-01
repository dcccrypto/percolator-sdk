/**
 * The bytes and the accounts of what changed with controller c40 / FeedRelay (percolator-lean#103) and the next Launcher (#101), written down by hand from the handlers in
 * Companions/{FeedRelay,Launcher,PoolOrders}.lean. That the certified programs take exactly these is shown in test/e2e/hunt/r29-c40.test.ts.
 */
import { describe, expect, it } from "vitest";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { RELAY_CFG_SIZE, crank, deriveRelayRoot, paceRoom, parseRelayCfg, parseRelayRoot, setControl } from "../../src/companions/feedrelay.js";
import { FEE_SPLIT, LAUNCHER_CFG_SIZE, MARKET_RECORD_SIZE, deriveProgramData, distribute, feeParts, initLauncher, parseLauncherCfg, parseMarketRecord } from "../../src/companions/launcher.js";
import { closeUnder, closeWinner, contractsOf, look, lossBook, markWaits, needsLook, settleClose, type Pool } from "../../src/companions/orders.js";
import { deriveTakerRec } from "../../src/companions/risk.js";
import { FEED_SIZE, parseFeed } from "../../src/companions/pushfeed.js";

const key = (i: number) => new PublicKey(Buffer.alloc(32, i)), P = key(200);
/** `w`: writable, `s`: signs; then the name */
const accounts = (ix: TransactionInstruction, names: Record<string, PublicKey>) => ix.keys.map((k) => `${k.isWritable ? "w" : "-"}${k.isSigner ? "s" : "-"} ${Object.entries(names).find(([, v]) => v.equals(k.pubkey))?.[0] ?? "?"}`);
const u64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b.toString("hex"); };

describe("FeedRelay", () => {
  const n = { cfg: key(1), market: key(2), source: key(3), relayPda: key(4), percolator: key(5), root: deriveRelayRoot(P)[0], poolCfg: key(6), lpPortfolio: key(7) };
  it("Crank: one byte, six accounts, and behind the root the pool's config and portfolio, both read only", () => {
    const six = ["w- cfg", "w- market", "-- source", "-- relayPda", "-- percolator", "-- root"], ix = crank(P, { ...n, pool: { cfg: n.poolCfg, lpPortfolio: n.lpPortfolio } });
    expect(ix.data.toString("hex")).toBe("03"); expect(accounts(ix, n)).toEqual([...six, "-- poolCfg", "-- lpPortfolio"]); expect(accounts(crank(P, n), n)).toEqual(six);
  });
  it("SetControl: 40 bytes, the root, and its registrar signs", () => {
    const ix = setControl(P, { registrar: key(8), control: key(9) }); expect(ix.data.toString("hex")).toBe(`08${"00".repeat(7)}${"09".repeat(32)}`); expect(accounts(ix, { ...n, registrar: key(8) })).toEqual(["w- root", "-s registrar"]);
  });
  it("where the root names the controller, the relay keeps the mark's allowance, and the feed the clock of its last agreement", () => {
    const root = Buffer.alloc(10_048); root.writeUInt32LE(0x54525246, 0); key(9).toBuffer().copy(root, 9872); expect(parseRelayRoot(root).control.equals(key(9))).toBe(true);
    root.writeBigUInt64LE(55n, 8); expect(parseRelayRoot(root).entries).toHaveLength(55); root.writeBigUInt64LE(56n, 8); expect(() => parseRelayRoot(root)).toThrow(/at most 55/);
    const c = Buffer.alloc(RELAY_CFG_SIZE); c.writeUInt32LE(0x594c5246, 0); c.writeBigUInt64LE(5n, 216); c.writeBigUInt64LE(6n, 224); c.writeUInt32LE(7, 276); key(4).toBuffer().copy(c, 40); expect(parseRelayCfg(c)).toMatchObject({ paceSlot: 5n, paceLeft: 6n, paceAgg: 7 }); expect(parseRelayCfg(c).feed.equals(key(4))).toBe(true);
    const f = Buffer.alloc(FEED_SIZE); f.writeUInt32LE(0x32524650, 0); f.writeUInt32LE(0x41444650, 32); f.writeBigUInt64LE(77n, 536); expect(parseFeed(f).aggTime).toBe(77n);
  });
  it("paceRoom: what was left and for a new agreement a 1500th for each slot since the crank that paid last, 25 of them at most", () => {
    const m = 1_500_000n; for (const [slot, left, room] of [[100n, 0n, 0n], [101n, 0n, 1_000n], [124n, 0n, 24_000n], [125n, 0n, 25_000n], [126n, 0n, 25_000n], [900n, 0n, 25_000n], [101n, m * 3n, 4_000n], [125n, m, 25_001n], [99n, 0n, 0n]] as const) {
      expect(paceRoom({ paceSlot: 100n, paceLeft: left, paceAgg: 7 }, m, { aggCount: 8n }, slot), `${slot} ${left}`).toBe(room); expect(paceRoom({ paceSlot: 100n, paceLeft: left, paceAgg: 7 }, m, { aggCount: 7n }, slot)).toBe(left / 1500n > 25_001n ? 25_001n : left / 1500n); // the same agreement does not pay again
    }
    expect([(1n << 32n) + 7n, (1n << 32n) + 8n].map((aggCount) => paceRoom({ paceSlot: 100n, paceLeft: 0n, paceAgg: 7 }, m, { aggCount }, 101n))).toEqual([0n, 1_000n]); // 32 bits of the count
  });
});

describe("Launcher", () => {
  const n = { cfg: key(1), record: key(2), percolator: key(3), dex: key(4), market: key(5), splitPda: key(6), mint: key(7), dexVault: key(8), protocolTok: key(9), creatorTok: key(10), tokenProgram: key(11), bufTok: key(12), bufPool: key(13), poolCfg: key(14), portfolio: key(15) };
  const old = ["-- cfg", "w- record", "-- percolator", "-- dex", "w- market", "-- splitPda", "-- mint", "w- dexVault", "w- protocolTok", "w- creatorTok", "-- tokenProgram", "w- bufTok", "-- bufPool"];
  it("Distribute: 13 accounts for a record of three parts, 14 or 15 for one of four", () => {
    expect(distribute(P, n).data.toString("hex")).toBe("02"); expect(accounts(distribute(P, n), n)).toEqual(old);
    expect(accounts(distribute(P, { ...n, liquidity: { cfg: n.poolCfg, portfolio: n.portfolio } }), n)).toEqual([...old, "-- poolCfg", "w- portfolio"]);
    for (const portfolio of [null, undefined]) expect(accounts(distribute(P, { ...n, liquidity: { cfg: n.poolCfg, portfolio } }), n)).toEqual([...old, "-- poolCfg"]);
  });
  it("InitLauncher: 240 bytes as before, or 248 and the controller", () => {
    const a = { cfg: key(1), percolator: key(3), dex: key(4), protocolOwner: key(20), insuranceModule: key(21), oracleAdapter: key(22), protocolBps: 2000n, bufferBps: 1600n, minTradeFeeBps: 10n, bufCooldown: 150n, bufDelay: 4500n, feedOwners: [key(23)], authority: key(24), registry: key(25), feedRelay: key(26), pythPushProg: key(27) };
    const three = initLauncher(P, a), four = initLauncher(P, { ...a, liquidity: { bps: FEE_SPLIT.liquidityBps, riskController: key(28) } });
    expect(three.data).toHaveLength(240); expect(four.data.toString("hex")).toBe(three.data.toString("hex") + u64(4800n)); expect(three.keys).toHaveLength(10); expect(four.keys.slice(0, 10)).toEqual(three.keys);
    expect(four.keys.slice(10)).toEqual([{ pubkey: key(28), isSigner: false, isWritable: false }]); expect(three.keys[7].pubkey.equals(deriveProgramData(P))).toBe(true);
  });
  it("the words of the fourth part: record 208 and 216, config 408 and 440; 0 in what an older Launcher wrote", () => {
    const rec = Buffer.alloc(MARKET_RECORD_SIZE), cfg = Buffer.alloc(LAUNCHER_CFG_SIZE); rec.writeUInt32LE(0x524d4c50, 0); cfg.writeUInt32LE(0x46434c50, 0);
    expect(parseMarketRecord(rec)).toMatchObject({ liquidityBps: 0n, cumLiquidity: 0n }); expect(parseLauncherCfg(cfg)).toMatchObject({ liquidityBps: 0n, riskController: PublicKey.default });
    rec.writeBigUInt64LE(4800n, 208); rec.writeBigUInt64LE(9n, 216); cfg.writeBigUInt64LE(4800n, 440); key(3).toBuffer().copy(cfg, 408); expect(parseMarketRecord(rec)).toMatchObject({ liquidityBps: 4800n, cumLiquidity: 9n }); expect(parseLauncherCfg(cfg).liquidityBps).toBe(4800n); expect(parseLauncherCfg(cfg).riskController.equals(key(3))).toBe(true);
    expect(FEE_SPLIT).toEqual({ protocolBps: 2000n, bufferBps: 1600n, liquidityBps: 4800n });
  });
  it("feeParts: the numbers of LauncherVerify `split_old` and `split_new`, to the atom", () => {
    const three = { protocolBps: 2000n, bufferBps: 1200n, liquidityBps: 0n }, say = (rec: typeof three, fees: bigint, buffer: boolean, pool: boolean) => { const x = feeParts(rec, fees, { buffer, pool }); return [x.protocol, x.buffer, x.liquidity, x.creator]; };
    expect(say(three, 10_007n, true, true)).toEqual([2001n, 1200n, 0n, 6806n]); expect(say(three, 10_007n, false, true)).toEqual([3201n, 0n, 0n, 6806n]);
    expect(say(FEE_SPLIT, 10_007n, true, true)).toEqual([2001n, 1601n, 4804n, 1601n]); expect(say(FEE_SPLIT, 10_007n, false, true)).toEqual([2001n, 0n, 6405n, 1601n]); expect(say(FEE_SPLIT, 10_007n, true, false)).toEqual([2001n, 1601n, 0n, 6405n]); expect(say(FEE_SPLIT, 10_007n, false, false)).toEqual([2001n, 0n, 0n, 8006n]);
  });
});

describe("pool orders", () => {
  const p: Pool = { program: P, cfg: key(1), percolator: key(2), dex: key(3), market: key(4), lpPortfolio: key(5), rcPda: key(6) }, seat = key(7), portfolio = key(8), rec = deriveTakerRec(P, p.cfg, portfolio)[0];
  const n = { cfg: p.cfg, percolator: p.percolator, dex: p.dex, market: p.market, lp: p.lpPortfolio, rcPda: p.rcPda, seat, portfolio, rec, relayCfg: key(9), feed: key(10) };
  it("ops 21, 16 and 22", () => {
    const a = closeWinner(p, { seat, portfolio }), b = settleClose(p, { seat, portfolio, relayCfg: n.relayCfg, price: n.feed }), c = closeUnder(p, { relayCfg: n.relayCfg, source: n.feed, seats: [{ seat, portfolio }] });
    expect([a, b, c].map((x) => x.data.toString("hex"))).toEqual(["15", "10", "16"]); expect(accounts(a, n)).toEqual(["w- cfg", "-- market", "-- lp", "w- seat", "-- portfolio", "w- rec"]);
    expect(accounts(b, n)).toEqual(["w- cfg", "-- percolator", "-- dex", "w- market", "w- lp", "-- rcPda", "w- portfolio", "w- seat", "w- rec", "-- relayCfg", "-- feed"]);
    expect(accounts(c, n)).toEqual(["w- cfg", "-- percolator", "-- dex", "w- market", "w- lp", "-- rcPda", "-- relayCfg", "-- feed", "w- portfolio", "w- seat", "w- rec"]);
  });
  it("markWaits: at the stop, against the pool, for whatever it holds", () => {
    const cfg = (loss: bigint, version = 8) => { const b = Buffer.alloc(472); b.writeUInt32LE(0x43524c50, 0); b[7] = version; b.writeBigUInt64LE(loss, 392); b.writeBigUInt64LE(100_000_000n, 400); b.writeBigUInt64LE(9n, 408); return b; }, U = 1_000_000n, x = { maxMoveBps: 90n, mark: 100n * U, slot: 9n, equity: 1000n * U, position: -1n * U };
    expect([markWaits(cfg(201n * U), x), markWaits(cfg(201n * U), { ...x, position: U }), markWaits(cfg(200n * U), x), markWaits(cfg(201n * U), { ...x, position: 0n }), markWaits(cfg(201n * U), { ...x, position: 1n }), markWaits(cfg(201n * U), { ...x, position: -1n }), markWaits(cfg(201n * U), { ...x, maxMoveBps: 80n })]).toEqual(["up", "down", null, null, "down", "up", null]);
  });
  it("look: op 21 with the pool's three accounts alone", () => {
    const x = look(p); expect(x.data.toString("hex")).toBe("15"); expect(x.programId.equals(p.program)).toBe(true); expect(accounts(x, n)).toEqual(["w- cfg", "-- market", "-- lp"]);
  });
  it("what the pool held at the last look: `needsLook` when it holds less now, on either side, and the loss counts on that; a pool without that word is as before", () => {
    const U = 1_000_000n, cfg = (held: bigint) => { const b = Buffer.alloc(472); b.writeUInt32LE(0x43524c50, 0); b[7] = 8; b.writeBigUInt64LE(5n * U, 392); b.writeBigUInt64LE(90n * U, 400); b.writeBigUInt64LE(9n, 408); b.writeBigUInt64LE(held, 416); return b; }, x = { maxMoveBps: 90n, mark: 100n * U, slot: 9n, equity: 100_000n * U, position: -1n };
    const SEEN = 1n << 62n, LONG = SEEN | (1n << 63n);
    const say = (held: bigint, position: bigint) => { const c = cfg(held), y = { ...x, position }; return [needsLook(c, y), lossBook(c, y)!.loss]; }; // the mark rose by 10: 5 in the book, and 10 for each contract that a short held, less that for a long
    expect([say(SEEN | (3n * U), -3n * U), say(SEEN | (3n * U), -2n * U), say(SEEN | (3n * U), 0n), say(SEEN | (3n * U), -4n * U), say(LONG | 1_000n, 1_000n), say(LONG | 1_000n, 999n), say(SEEN, 0n)]).toEqual([[false, 35n * U], [true, 35n * U], [true, 35n * U], [false, 35n * U], [false, 4_990_000n], [true, 4_990_000n], [false, 5n * U]]);
    expect(say(0n, -2n * U)).toEqual([false, 25n * U]); expect(needsLook(cfg(SEEN | U), { ...x, position: 0n, maxMoveBps: 80n })).toBe(false); expect(markWaits(cfg(SEEN | U), { ...x, position: 0n })).toBeNull(); // no user's market; and after the look it is free
  });
  it("contractsOf: rounded down, and never more than the units", () => { expect([contractsOf(3n, 1n, 10n), contractsOf(15n, 1n, 10n), contractsOf(7n, 10n, 10n), contractsOf(7n, 20n, 10n), contractsOf(7n, 0n, 0n), contractsOf(7n, 0n, 10n)]).toEqual([0n, 1n, 7n, 7n, 7n, 0n]); });
});
