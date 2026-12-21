// Audit A-2: the SDK's own builders must not send "no slippage floor" by default. A floor is derived from the state the
// client already reads (vault NAV / pool NAV), `maxSlippageBps` (default 100) is the tolerance, and an explicit `0n` is the
// only way to ask for no floor. The expected values below are written out from the programs' formulas (PercolatorVault
// DepositVault: amount * totalShares / NAV; InsuranceModule Deposit: amount * totalShares / (I + F) or B, Withdraw:
// min(burn * I / totalShares, burn * exitCapPayout / pending)), not taken from the helpers under test.
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  LeanClient, PV_IX, INS_MODULE_IX, MAGIC_INS_RECEIPT, InsRecOff, MODULE_INS_RECEIPT_SIZE,
  defaultMinSharesOut, defaultPoolMinShares, defaultPoolMinPayout, insDepositMint, insQueuedWithdrawPayout,
} from "../../src/index.js";
import { FixtureConnection, loadFixture } from "../helpers/fixture-connection.js";
import { localDeployment } from "../helpers/deployment.js";

const rnd = () => Keypair.generate().publicKey;
const FIXTURE_POOL_SHARES = 200_000_000n;   // ETH insurance pool in "opened": T = I = 200e6, F = 0, withdrawDelaySlots = 300
const FIXTURE_BUF_SHARES = 20_000_000n;     // ETH buffer pool: T = B = 20e6

function setup(extraAccounts: { address: PublicKey; data: Buffer }[] = []) {
  const fx = loadFixture("opened"), d = localDeployment();
  for (const a of extraAccounts) fx.accounts.push({ address: a.address.toBase58(), owner: d.programs.insuranceModule.toBase58(), program: "insurance_module", lamports: 2_000_000, b64: a.data.toString("base64") });
  return { c: new LeanClient(new FixtureConnection(fx).asConnection(), d), d };
}
/** a 136 B InsuranceModule receipt of `owner` on `pool` with a queued withdrawal */
function receiptData(pool: PublicKey, owner: PublicKey, o: { shares: bigint; pending: bigint; exitCap: bigint }): Buffer {
  const b = Buffer.alloc(MODULE_INS_RECEIPT_SIZE);
  b.writeUInt32LE(MAGIC_INS_RECEIPT, InsRecOff.magic);
  b.writeBigUInt64LE(o.shares, InsRecOff.shares);
  pool.toBuffer().copy(b, InsRecOff.pool); owner.toBuffer().copy(b, InsRecOff.owner);
  b.writeBigUInt64LE(o.pending, InsRecOff.pendingWithdrawShares);
  b.writeBigUInt64LE(1n, InsRecOff.withdrawUnlockSlot);
  b.writeBigUInt64LE(o.exitCap, InsRecOff.exitCapPayout);
  return b;
}
const cut = (x: bigint, bps: bigint) => x - (x * bps) / 10_000n;
const vaultDeposit = (c: LeanClient, extra: Record<string, unknown> = {}, amount = 25_000_000n) =>
  c.vaultDeposit({ owner: rnd(), receipt: rnd(), freshReceipt: false, sourceToken: rnd(), amount, ...extra } as Parameters<LeanClient["vaultDeposit"]>[0]);
const floorOf = (ix: { data: Buffer }) => ix.data.readBigUInt64LE(9);

describe("A-2 vaultDeposit: default share floor", () => {
  it("minSharesOut omitted => floor = amount * totalShares / NAV less 1% on the wire", async () => {
    const { c } = setup();
    const v = await c.getVault(), amount = 25_000_000n;
    const exp = (amount * v.state.totalShares) / v.nav;
    const dep = (await vaultDeposit(c, {}, amount)).at(-1)!;
    expect(dep.data[0]).toBe(PV_IX.DepositVault);
    expect(floorOf(dep)).toBe(cut(exp, 100n));
    expect(floorOf(dep)).toBeGreaterThan(0n);
    expect(floorOf(dep)).toBeLessThanOrEqual(exp);
  });
  it("maxSlippageBps widens / tightens the floor; 0 bps is the exact expectation", async () => {
    const { c } = setup();
    const v = await c.getVault(), amount = 25_000_000n, exp = (amount * v.state.totalShares) / v.nav;
    expect(floorOf((await vaultDeposit(c, { maxSlippageBps: 500n })).at(-1)!)).toBe(cut(exp, 500n));
    expect(floorOf((await vaultDeposit(c, { maxSlippageBps: 0n })).at(-1)!)).toBe(exp);
  });
  it("an explicit minSharesOut is sent unchanged (wire format unchanged), including an explicit 0n = no floor", async () => {
    const { c } = setup();
    expect(floorOf((await vaultDeposit(c, { minSharesOut: 777n })).at(-1)!)).toBe(777n);
    expect(floorOf((await vaultDeposit(c, { minSharesOut: 0n })).at(-1)!)).toBe(0n);
    // an explicit floor wins over maxSlippageBps and is not read from state
    expect(floorOf((await vaultDeposit(c, { minSharesOut: 5n, maxSlippageBps: 9_000n })).at(-1)!)).toBe(5n);
  });
  it("an empty vault: floor = (amount - 1000 dead shares) less the tolerance (the program's first-deposit formula)", async () => {
    const { c } = setup();
    const real = await c.getVault();
    vi.spyOn(c, "getVault").mockResolvedValue({ ...real, state: { ...real.state, totalShares: 0n }, nav: 0n });
    const amount = 5_000_000n;
    expect(floorOf((await vaultDeposit(c, {}, amount)).at(-1)!)).toBe(cut(amount - 1_000n, 100n));
  });
  it("a vault with shares but no value is refused, nothing is built; an explicit floor is the caller's decision", async () => {
    const { c } = setup();
    const real = await c.getVault();
    vi.spyOn(c, "getVault").mockResolvedValue({ ...real, nav: 0n });
    await expect(vaultDeposit(c)).rejects.toThrow(/no value|wiped out|minSharesOut/i);
    expect(floorOf((await vaultDeposit(c, { minSharesOut: 0n })).at(-1)!)).toBe(0n);
  });
  it("a deposit that would mint 0 shares is refused instead of being sent with floor 1", async () => {
    const { c } = setup();
    await expect(vaultDeposit(c, {}, 1n)).rejects.toThrow(/mints 0 shares/);
  });
  it("rejects a maxSlippageBps outside 0..10000", async () => {
    const { c } = setup();
    await expect(vaultDeposit(c, { maxSlippageBps: 10_001n })).rejects.toThrow(RangeError);
    await expect(vaultDeposit(c, { maxSlippageBps: -1n })).rejects.toThrow(RangeError);
  });
});

describe("A-2 defaultMinSharesOut (pure)", () => {
  it("never exceeds the exact mint (a legitimate unchanged-state deposit cannot be rejected) and is >= 1", () => {
    const navs = [1n, 7n, 999_999n, 1_102_281_618n, 10n ** 15n], tots = [1n, 3n, 1_099_622_024n, 10n ** 15n + 1n], amts = [1_000n, 12_345n, 25_000_000n, 10n ** 12n];
    for (const nav of navs) for (const totalShares of tots) for (const amount of amts) for (const bps of [0n, 1n, 100n, 9_999n, 10_000n]) {
      const exact = (amount * totalShares) / nav;
      if (exact === 0n) { expect(() => defaultMinSharesOut({ totalShares, nav, amount, maxSlippageBps: bps })).toThrow(); continue; }
      const f = defaultMinSharesOut({ totalShares, nav, amount, maxSlippageBps: bps });
      expect(f).toBeLessThanOrEqual(exact); expect(f).toBeGreaterThanOrEqual(1n);
      expect(f).toBe(bps === 10_000n ? 1n : cut(exact, bps) > 0n ? cut(exact, bps) : 1n);
    }
  });
  it("first deposit below minDeposit / no-value vault throw", () => {
    expect(() => defaultMinSharesOut({ totalShares: 0n, nav: 0n, amount: 900_000n, minDeposit: 1_000_000n })).toThrow();
    expect(() => defaultMinSharesOut({ totalShares: 5n, nav: 0n, amount: 1_000_000n })).toThrow(/no value|wiped out/i);
  });
});

describe("A-2 poolDeposit: default share floor (insurance = kind 0, buffer = kind 1)", () => {
  const dep = (c: LeanClient, kind: "insurance" | "buffer", extra: Record<string, unknown> = {}, amount = 3_000_000n) =>
    c.poolDeposit({ symbol: "ETH", kind, owner: rnd(), receipt: rnd(), freshReceipt: false, sourceToken: rnd(), amount, ...extra } as Parameters<LeanClient["poolDeposit"]>[0]);
  const last = (ixs: { data: Buffer; programId: PublicKey }[]) => ixs.at(-1)!;

  for (const [kind, T] of [["insurance", FIXTURE_POOL_SHARES], ["buffer", FIXTURE_BUF_SHARES]] as const) {
    it(`${kind}: minShares omitted => 17-byte form with floor = amount * totalShares / NAV less 1%`, async () => {
      const { c } = setup();
      const ix = last(await dep(c, kind));
      expect(ix.data[0]).toBe(INS_MODULE_IX.Deposit);
      expect(ix.data.length).toBe(17);
      expect(floorOf(ix)).toBe(cut((3_000_000n * T) / T, 100n)); // fixture pools are at par: NAV = totalShares
      expect(floorOf(ix)).toBe(2_970_000n);
    });
  }
  it("uses the pool's own NAV: insurance = I + F, buffer = B (not I)", async () => {
    const { c } = setup();
    const orig = c.getPool.bind(c);
    vi.spyOn(c, "getPool").mockImplementation(async (s, k) => {
      const p = await orig(s, k);
      return { ...p, market: { ...p.market, insurance: 100_000_000n, insFronted: 20_000_000n, buffer: 40_000_000n } };
    });
    // insurance: T = 200e6, NAV = 120e6 => minted = 3e6 * 200 / 120 = 5e6
    expect(floorOf(last(await dep(c, "insurance")))).toBe(cut(5_000_000n, 100n));
    // buffer: T = 20e6, NAV = B = 40e6 => minted = 3e6 * 20 / 40 = 1.5e6
    expect(floorOf(last(await dep(c, "buffer")))).toBe(cut(1_500_000n, 100n));
    expect(floorOf(last(await dep(c, "buffer", { maxSlippageBps: 250n })))).toBe(cut(1_500_000n, 250n));
  });
  it("an explicit minShares (including 0n) is sent unchanged", async () => {
    const { c } = setup();
    expect(floorOf(last(await dep(c, "buffer", { minShares: 42n })))).toBe(42n);
    const z = last(await dep(c, "buffer", { minShares: 0n }));
    expect(z.data.length).toBe(17); expect(floorOf(z)).toBe(0n);
  });
  it("a pool with shares but no value is refused (insurance I + F == 0, buffer B == 0)", async () => {
    const { c } = setup();
    const orig = c.getPool.bind(c);
    vi.spyOn(c, "getPool").mockImplementation(async (s, k) => {
      const p = await orig(s, k);
      return { ...p, market: { ...p.market, insurance: 0n, insFronted: 0n, buffer: 0n }, nav: 0n };
    });
    await expect(dep(c, "insurance")).rejects.toThrow(/wiped out|no value|minShares/i);
    await expect(dep(c, "buffer")).rejects.toThrow(/wiped out|no value|minShares/i);
    expect(floorOf(last(await dep(c, "buffer", { minShares: 0n })))).toBe(0n);
  });
  it("defaultPoolMinShares agrees with the vendored insDepositMint and never exceeds it", () => {
    for (const [T, I, F, amount] of [[200n, 200n, 0n, 7n], [1_000_003n, 999_000n, 5_000n, 123_456n], [3n, 10n ** 12n, 1n, 10n ** 12n]] as const) {
      const view = { insurance: I, insFronted: F }, q = insDepositMint(T, view, amount);
      if (!q.ok) throw new Error("fixture of the test is wrong");
      const f = defaultPoolMinShares({ totalShares: T, view, amount, maxSlippageBps: 0n });
      expect(f).toBe(q.minted);
      expect(defaultPoolMinShares({ totalShares: T, view, amount })).toBeLessThanOrEqual(q.minted);
    }
    // empty pool: the module mints amount - 1000
    expect(defaultPoolMinShares({ totalShares: 0n, view: { insurance: 0n, insFronted: 0n }, amount: 10_000n, maxSlippageBps: 0n })).toBe(9_000n);
    expect(() => defaultPoolMinShares({ totalShares: 0n, view: { insurance: 0n, insFronted: 0n }, amount: 1_000n })).toThrow();
    expect(() => defaultPoolMinShares({ totalShares: 5n, view: { insurance: 0n, insFronted: 0n }, amount: 10n })).toThrow(/wiped out/);
  });
});

describe("A-2 poolWithdraw: default payout floor", () => {
  const owner = rnd();
  const wd = (c: LeanClient, receipt: PublicKey, burnShares: bigint, extra: Record<string, unknown> = {}, kind: "insurance" | "buffer" = "insurance") =>
    c.poolWithdraw({ symbol: "ETH", kind, owner, receipt, destToken: rnd(), burnShares, ...extra } as Parameters<LeanClient["poolWithdraw"]>[0]);
  const poolOf = (kind: "insurance" | "buffer") => { const m = localDeployment().markets.ETH; return (kind === "buffer" ? m.bufPool : m.insPool)!; };
  const withReceipt = (kind: "insurance" | "buffer", o: { shares: bigint; pending: bigint; exitCap: bigint }) => {
    const receipt = rnd();
    return { receipt, ...setup([{ address: receipt, data: receiptData(poolOf(kind), owner, o) }]) };
  };

  it("queued pool: floor = the request's cap when the cap is below the live value, less 1%", async () => {
    // burn 50e6 of 200e6 shares at I = 200e6 => live 50e6; the request capped it at 40e6
    const { c, receipt } = withReceipt("insurance", { shares: 50_000_000n, pending: 50_000_000n, exitCap: 40_000_000n });
    const ix = (await wd(c, receipt, 50_000_000n))[0];
    expect(ix.data[0]).toBe(INS_MODULE_IX.Withdraw);
    expect(ix.data.length).toBe(17);
    expect(floorOf(ix)).toBe(cut(40_000_000n, 100n));
  });
  it("queued pool: floor = the live value when the cap is above it; partial burn scales the cap", async () => {
    const hi = withReceipt("insurance", { shares: 50_000_000n, pending: 50_000_000n, exitCap: 60_000_000n });
    expect(floorOf((await wd(hi.c, hi.receipt, 50_000_000n))[0])).toBe(cut(50_000_000n, 100n));
    const part = withReceipt("insurance", { shares: 50_000_000n, pending: 50_000_000n, exitCap: 40_000_000n });
    // burn 25e6: live 25e6, cap floor(25e6 * 40e6 / 50e6) = 20e6
    expect(floorOf((await wd(part.c, part.receipt, 25_000_000n))[0])).toBe(cut(20_000_000n, 100n));
    expect(floorOf((await wd(part.c, part.receipt, 25_000_000n, { maxSlippageBps: 0n }))[0])).toBe(20_000_000n);
  });
  it("buffer pool: the payout is priced on the buffer B, not on insurance", async () => {
    const { c, receipt } = withReceipt("buffer", { shares: 10_000_000n, pending: 10_000_000n, exitCap: 10_000_000n });
    // T = 20e6, B = 20e6, burn 10e6 => 10e6
    expect(floorOf((await wd(c, receipt, 10_000_000n, {}, "buffer"))[0])).toBe(cut(10_000_000n, 100n));
  });
  it("pool without a withdraw delay: the live value, no receipt read needed", async () => {
    const { c } = setup();
    const orig = c.getPool.bind(c);
    vi.spyOn(c, "getPool").mockImplementation(async (s, k) => {
      const p = await orig(s, k);
      return { ...p, pool: { ...p.pool, withdrawDelaySlots: 0n }, market: { ...p.market, insurance: 150_000_000n } };
    });
    // burn 10e6 of 200e6 at I = 150e6 => floor(10e6 * 150e6 / 200e6) = 7.5e6
    expect(floorOf((await wd(c, rnd(), 10_000_000n))[0])).toBe(cut(7_500_000n, 100n));
  });
  it("queued pool without a readable / pending request is refused with a pointer to an explicit minPayout", async () => {
    const { c } = setup();
    await expect(wd(c, rnd(), 1_000n)).rejects.toThrow(/minPayout/);                   // receipt account does not exist
    const none = withReceipt("insurance", { shares: 5n, pending: 0n, exitCap: 0n });
    await expect(wd(none.c, none.receipt, 5n)).rejects.toThrow(/minPayout/);          // nothing requested (the program says 511)
  });
  it("a pool whose cash is gone (shares but I == 0) is refused; explicit minPayout (incl. 0n) is sent unchanged", async () => {
    const { c } = setup();
    const orig = c.getPool.bind(c);
    vi.spyOn(c, "getPool").mockImplementation(async (s, k) => {
      const p = await orig(s, k);
      return { ...p, pool: { ...p.pool, withdrawDelaySlots: 0n }, market: { ...p.market, insurance: 0n } };
    });
    await expect(wd(c, rnd(), 10n)).rejects.toThrow(/no cash|no value|minPayout/i);
    const z = (await wd(c, rnd(), 10n, { minPayout: 0n }))[0];
    expect(z.data.length).toBe(17); expect(floorOf(z)).toBe(0n);
  });
  it("an explicit minPayout is sent unchanged and needs no state read of the receipt", async () => {
    const { c } = setup();
    const ix = (await wd(c, rnd(), 5n, { minPayout: 123n }))[0];
    expect(ix.data.length).toBe(17); expect(floorOf(ix)).toBe(123n);
  });
  it("defaultPoolMinPayout agrees with the vendored insQueuedWithdrawPayout and never exceeds it", () => {
    const pool = { withdrawDelaySlots: 300n, totalShares: 1_000_003n }, receipt = { pendingWithdrawShares: 777n, exitCapPayout: 500n };
    for (const burn of [2n, 100n, 777n]) {
      const exact = insQueuedWithdrawPayout(pool, receipt, burn, 999_000n).payout;
      expect(defaultPoolMinPayout({ pool, view: { insurance: 999_000n, insFronted: 0n }, receipt, burnShares: burn, maxSlippageBps: 0n })).toBe(exact);
      expect(defaultPoolMinPayout({ pool, view: { insurance: 999_000n, insFronted: 0n }, receipt, burnShares: burn })).toBeLessThanOrEqual(exact);
    }
    expect(() => defaultPoolMinPayout({ pool, view: { insurance: 999_000n, insFronted: 0n }, receipt, burnShares: 778n })).toThrow(/exceeds/);
  });
  it("a burn that pays 0 at the current pool throws instead of defaulting the floor to 0 (review N1)", () => {
    const pool = { withdrawDelaySlots: 300n, totalShares: 1_000_003n }, receipt = { pendingWithdrawShares: 777n, exitCapPayout: 500n };
    // burn 1 share: exit cap 1*500/777 = 0 -> payout 0
    expect(insQueuedWithdrawPayout(pool, receipt, 1n, 999_000n).payout).toBe(0n);
    expect(() => defaultPoolMinPayout({ pool, view: { insurance: 999_000n, insFronted: 0n }, receipt, burnShares: 1n })).toThrow(/pays 0/);
    // no delay: dust burn of 1 share of a huge pool
    const nd = { withdrawDelaySlots: 0n, totalShares: 10_000_000n };
    expect(() => defaultPoolMinPayout({ pool: nd, view: { insurance: 5n, insFronted: 0n }, receipt: null, burnShares: 1n })).toThrow(/pays 0/);
  });
});
