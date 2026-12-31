/**
 * The pools' reads and instructions on accounts made by hand, no chain, while fees wait in the market (`rewardAccrued`): what the InsuranceModule counts since program update 1
 * (percolator-lean companions/docs/buffer-end.md). test/e2e/pool-waiting.test.ts holds the same against the programs.
 */
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { DEX_SIZE, INS_POOL_SIZE, MAGIC, MARKET_SIZE, MODULE_INS_RECEIPT_SIZE, MktOff, STATUS } from "../../src/core2/constants.js";
import { deriveInsPool } from "../../src/core2/pda.js";
import { errorHelp } from "../../src/core2/errors.js";
import { MIN_POOL_SHARES } from "../../src/companions/launcher.js";
import { poolCloseIxs, poolRequestIxs, poolWithdrawIxs, quoteDeposit, quotePayout, readPool, readStake } from "../../src/pool.js";

const key = () => Keypair.generate().publicKey;
const k = { core: key(), dex: key(), insuranceModule: key() };
interface At { kind?: "buffer" | "insurance"; buffer?: bigint; insurance?: bigint; fees?: bigint; status?: number; total: bigint; shares: bigint; asked?: { shares: bigint; most: bigint }; delay?: bigint }
function chain(o: At) {
  const kind = o.kind ?? "buffer", no = kind === "buffer" ? 1 : 0, delay = o.delay ?? 100n, market = key(), owner = key(), receipt = key(), pool = deriveInsPool(k.insuranceModule, market, 0n, delay, no)[0];
  const at = new Map<string, { owner: PublicKey; lamports: number; data: Buffer }>();
  const make = (a: PublicKey, program: PublicKey, size: number, magic: number) => { const data = Buffer.alloc(size); data.writeUInt32LE(magic, 0); at.set(a.toBase58(), { owner: program, lamports: 1, data }); return data; };
  const put = (d: Buffer, o_: number, x: bigint) => d.writeBigUInt64LE(x, o_), pk = (d: Buffer, o_: number, x: PublicKey) => x.toBuffer().copy(d, o_);
  make(k.dex, k.core, DEX_SIZE, MAGIC.DEX);
  const m = make(market, k.core, MARKET_SIZE, MAGIC.MARKET);
  m[MktOff.status] = o.status ?? STATUS.ACTIVE; put(m, MktOff.marketId, 1n); pk(m, MktOff.dex, k.dex); pk(m, no ? MktOff.bufferAuth : MktOff.insuranceAuth, pool);
  put(m, MktOff.buffer, o.buffer ?? 0n); put(m, MktOff.insurance, o.insurance ?? 0n); put(m, MktOff.rewardAccrued, o.fees ?? 0n);
  const p = make(pool, k.insuranceModule, INS_POOL_SIZE, MAGIC.INS_POOL);
  p[5] = no; put(p, 16, o.total); pk(p, 24, k.core); pk(p, 56, k.dex); pk(p, 88, market); put(p, 152, delay); put(p, 160, 1n);
  const r = make(receipt, k.insuranceModule, MODULE_INS_RECEIPT_SIZE, MAGIC.INS_RECEIPT);
  put(r, 8, o.shares); pk(r, 16, pool); pk(r, 48, owner);
  if (o.asked) { put(r, 88, o.asked.shares); put(r, 96, 1n); put(r, 112, o.asked.most); }
  const clock = Buffer.alloc(40); put(clock, 0, 1_000n);
  const conn = { getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((x) => (x.equals(SYSVAR_CLOCK_PUBKEY) ? { owner: k.core, lamports: 1, data: clock } : (at.get(x.toBase58()) ?? null))) as never };
  return { conn, market, receipt, owner, kind, mine: { receipt, owner }, view: async () => (await readPool(conn, k, { market, kind })).pool, stake: async () => (await readStake(conn, k, receipt)).stake };
}
// an account that the parsers take must have the layout: the receipt offsets above are checked here
it("the hand-made receipt reads back", async () => {
  const s = await chain({ buffer: 5n, total: 2_000n, shares: 700n, asked: { shares: 600n, most: 3n } }).stake();
  expect([s.receipt.shares, s.request?.shares, s.request?.most, s.request?.unlockSlot]).toEqual([700n, 600n, 3n, 1n]);
});

describe("a pool with many shares for little money takes no deposit (508)", () => {
  it("1,000 shares an atom is open, one share more is closed", async () => {
    const open = await chain({ buffer: 1_000n, total: 1_000_000n, shares: 1n }).view(), shut = await chain({ buffer: 1_000n, total: 1_000_001n, shares: 1n }).view();
    expect(open.closed).toBeNull();
    expect(quoteDeposit(open, 1_000n).shares).toBe(1_000_000n);
    expect(shut.closed).toMatch(/nearly everything/);
    expect(() => quoteDeposit(shut, 1_000n)).toThrow(/nearly everything/);
  });
  it("an empty one says that it has lost everything, as before; a new one is open", async () => {
    expect((await chain({ total: 5_000n, shares: 1n }).view()).closed).toBe("the pool has lost everything");
    expect((await chain({ total: 0n, shares: 0n }).view()).closed).toBeNull();
  });
});

describe("an empty buffer while fees wait", () => {
  const waiting = { fees: 1_000_000n, total: 3_000n, shares: 2_000n };
  it("the view carries the fees", async () => {
    expect((await chain(waiting).view()).rewardAccrued).toBe(1_000_000n);
  });
  it("a withdrawal can be asked for, and not without the fees", async () => {
    const c = chain(waiting);
    expect(await poolRequestIxs(c.conn, k, c.mine)).toHaveLength(1);
    const dead = chain({ ...waiting, fees: 0n });
    await expect(poolRequestIxs(dead.conn, k, dead.mine)).rejects.toThrow(/worth nothing: poolClose/);
    const few = chain({ ...waiting, fees: 3n });
    await expect(poolRequestIxs(few.conn, k, { ...few.mine, shares: 1n })).rejects.toThrow(/so few shares/);
  });
  it("the shares are not given up: ask for them", async () => {
    const c = chain(waiting);
    await expect(poolCloseIxs(c.conn, k, c.mine)).rejects.toThrow(/fees that wait.*ask for them/);
    const now = chain({ ...waiting, delay: 0n });
    await expect(poolCloseIxs(now.conn, k, now.mine)).rejects.toThrow(/payout in front/);
  });
  it("they are given up when their part is under one atom, when nothing waits, and behind a payout that puts nothing in the buffer", async () => {
    for (const [o, extra] of [[{ ...waiting, fees: 1n }, {}], [{ ...waiting, fees: 0n }, {}], [waiting, { paidInFront: 0n }]] as const) {
      const c = chain(o);
      expect(await poolCloseIxs(c.conn, k, { ...c.mine, ...extra })).toHaveLength(2);
    }
    const part = chain(waiting);
    await expect(poolCloseIxs(part.conn, k, { ...part.mine, paidInFront: 100_000n })).rejects.toThrow(/fees that wait/);
  });
  it("an insurance pool gets no part of the fees: they count neither for a request nor for a give-up", async () => {
    const c = chain({ ...waiting, kind: "insurance" });
    await expect(poolRequestIxs(c.conn, k, c.mine)).rejects.toThrow(/worth nothing/);
    expect(await poolCloseIxs(c.conn, k, c.mine)).toHaveLength(2);
  });
});

describe("a withdrawal behind a payout", () => {
  const asked = { fees: 1_000_000n, total: 4_000n, shares: 2_000n, asked: { shares: 2_000n, most: 400_000n } };
  it("without paidInFront an empty buffer pays nothing, and says what to do", async () => {
    const c = chain(asked), s = await c.stake();
    expect(() => quotePayout(s)).toThrow(/paidInFront/);
  });
  it("pays the shares' part of what the payout brings, up to the request's limit while the market runs, and without it once resolved", async () => {
    expect(quotePayout(await chain(asked).stake(), undefined, undefined, 160_000n)).toMatchObject({ payout: 80_000n, worth: 80_000n });
    expect(quotePayout(await chain({ ...asked, asked: { shares: 2_000n, most: 50_000n } }).stake(), undefined, undefined, 160_000n).payout).toBe(50_000n);
    expect(quotePayout(await chain({ ...asked, asked: { shares: 2_000n, most: 50_000n }, status: STATUS.RESOLVED }).stake(), undefined, undefined, 160_000n).payout).toBe(80_000n);
  });
  it("is built with the least sum that follows from it", async () => {
    const c = chain(asked), ixs = await poolWithdrawIxs(c.conn, k, { ...c.mine, destToken: key(), paidInFront: 160_000n });
    expect(ixs).toHaveLength(1);
    expect([ixs[0]!.data.readBigUInt64LE(1), ixs[0]!.data.readBigUInt64LE(9)]).toEqual([2_000n, 79_200n]);
  });
  it("not more than waits, and nothing into an insurance pool", async () => {
    const s = await chain(asked).stake(), ins = await chain({ ...asked, kind: "insurance", insurance: 8_000n }).stake();
    expect(() => quotePayout(s, undefined, undefined, 1_000_001n)).toThrow(RangeError);
    expect(() => quotePayout(s, undefined, undefined, -1n)).toThrow(RangeError);
    expect(() => quotePayout(ins, undefined, undefined, 1n)).toThrow(RangeError);
  });
});

describe("what is said and counted", () => {
  it("508 and 516", () => {
    expect(errorHelp(508)).toMatch(/nearly everything/);
    expect(errorHelp(516)).toMatch(/fees that wait/);
  });
  it("the shares a buffer needs for its part of the fees", () => {
    expect(MIN_POOL_SHARES).toBe(2_000n);
  });
});
