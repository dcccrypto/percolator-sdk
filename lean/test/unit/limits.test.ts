/** A protection the caller gives must reach the program, and none may be left open by leaving an argument out. */
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import {
  LeanClient, SIDE, STATUS, companions, decodeMatcherOrders, insDeposit, insWithdraw, propAmmUpdate, type LeanDeployment,
} from "../../src/index.js";

const { riskController: rc, riskExit, longTailVault: ltv } = companions;
const key = () => Keypair.generate().publicKey;
const U = 1_000_000n;

describe("an order against a RiskController pool", () => {
  const a = { cfg: key(), percolator: key(), dex: key(), market: key(), lpPortfolio: key(), rcPda: key(), takerPortfolio: key(), takerOwner: key(), qty: U };
  const program = key();
  const raw = (o: object) => rc.trade(program, { ...a, marketId: 1n, takerBuys: true, held: [], ...o });
  const viaExit = (o: object) => riskExit.orderIxs({ ...a, program, marketId: 1n, taker: { legs: [] } as never, buys: true, ...o })[0];
  const limitWord = (ix: { data: Buffer }) => ix.data.readBigUInt64LE(16);

  for (const [name, build] of [["trade", raw], ["orderIxs", viaExit]] as const) {
    it(`${name}: opening without a limit throws`, () => {
      expect(() => build({})).toThrow(/limitPx/);
      expect(() => build({ reduceOnly: false })).toThrow(/limitPx/);
      expect(() => build({ limitPx: 0n })).toThrow(/limitPx/);
      expect(() => build({ reduceOnly: true, limitPx: 0n })).toThrow(/limitPx/);
    });
    it(`${name}: a limit, or "no limit" said, or a reduce-only order, builds`, () => {
      expect(limitWord(build({ limitPx: 123n }))).toBe(123n);
      expect(limitWord(build({ limitPx: rc.NO_LIMIT }))).toBe(0n);
      expect(limitWord(build({ reduceOnly: true }))).toBe(0n);
      expect(limitWord(build({ reduceOnly: true, limitPx: 5n }))).toBe(5n);
    });
  }
  it("the raw flags byte decides what is reduce-only", () => {
    expect(limitWord(raw({ flags: 1 }))).toBe(0n);
    expect(() => raw({ flags: 0, reduceOnly: true })).toThrow(/limitPx/);
  });
});

describe("InsuranceModule builders", () => {
  const module = key();
  const a = { dex: key(), mint: key(), vault: key(), pool: key(), receipt: key(), owner: key(), market: key(), percolatorProgram: key() };
  it("a deposit names its least shares", () => {
    const dep = (o: object) => insDeposit(module, { ...a, sourceToken: key(), amount: 100n, ...o } as never);
    expect(() => dep({})).toThrow(/minShares/);
    expect(dep({ minShares: 0n }).data.readBigUInt64LE(9)).toBe(0n);
    expect(dep({ minShares: 7n }).data.readBigUInt64LE(9)).toBe(7n);
  });
  it("a withdrawal asks for at least 1: the program refuses 0", () => {
    const wd = (o: object) => insWithdraw(module, { ...a, destToken: key(), shares: 100n, ...o } as never);
    expect(() => wd({})).toThrow(/minPayout/);
    expect(() => wd({ minPayout: 0n })).toThrow(/minPayout/);
    expect(wd({ minPayout: 1n }).data.readBigUInt64LE(9)).toBe(1n);
  });
});

/** LeanClient with its reads replaced: what it puts into the instruction is all that is looked at */
function client() {
  const market = key(), dex = key(), insPool = key(), maker = { portfolio: key(), ctx: key() };
  const programs = { percolator: key(), oracleAdapter: key(), rewardModule: key(), insuranceModule: key(), propAmm: key() };
  const c = new LeanClient({} as Connection, {
    cluster: "local", programs, dex, quoteMint: key(), coreRules: "rewrite-v1", maker,
    markets: { SOL: { symbol: "SOL", market, marketId: 1n, maker, insPool } },
  } as unknown as LeanDeployment);
  const taker = key();
  const leg = { index: 0, market, marketId: 1n, side: SIDE.LONG, rawBasis: 5n * U };
  const m = { dex, status: STATUS.ACTIVE, marketId: 1n, markPrice: 100n * U, lastOracleSlot: 10n, maxStaleness: 100n, imBps: 1000n, mmBps: 500n,
    oiLong: 5n * U, oiShort: 5n * U, rawBasisLong: 5n * U, rawBasisShort: 5n * U };
  Object.assign(c, {
    requirePortfolio: async (p: PublicKey) => ({ legs: p.equals(taker) ? [leg] : [] }),
    getMakerCtx: async () => ({ paused: false, markets: [1n], halfSpreadBps: 10n, impactBps: 0n, maxFillQty: 1000n * U }),
    getSlot: async () => 11n,
    marketsFor: async () => new Map([[market.toBase58(), m]]),
    vaultAccounts: async () => ({ dex: key(), mint: key(), vault: key() }),
    pool: async () => ({ address: insPool, pool: {} }),
  });
  return { c, taker };
}

describe("LeanClient passes on what the caller asked for", () => {
  const order = (ixs: { programId: PublicKey; data: Buffer }[]) => decodeMatcherOrders(ixs.at(-1) as never)![0];
  it("the limit and the side of an opening order", async () => {
    const { c, taker } = client();
    const long = order(await c.openPosition({ portfolio: taker, taker: key(), symbol: "SOL", side: "long", qty: U, limitPrice: 101n * U }));
    expect([long.limit, long.buy, long.onlyReduce]).toEqual([101n * U, true, false]);
    const short = order(await c.openPosition({ portfolio: taker, taker: key(), symbol: "SOL", side: "short", qty: U, limitPrice: 99n * U }));
    expect([short.limit, short.buy]).toEqual([99n * U, false]);
  });
  it("the limit and reduce-only of a close", async () => {
    const { c, taker } = client();
    const o = order(await c.closePosition({ portfolio: taker, taker: key(), symbol: "SOL", limitPrice: 98n * U }));
    expect([o.limit, o.buy, o.onlyReduce, o.qty]).toEqual([98n * U, false, true, 5n * U]);
  });
  it("minShares and minPayout of the pools", async () => {
    const { c } = client();
    const dep = await c.poolDeposit({ symbol: "SOL", kind: "insurance", owner: key(), receipt: key(), freshReceipt: false, sourceToken: key(), amount: 100n, minShares: 77n });
    expect(dep.at(-1)!.data.readBigUInt64LE(9)).toBe(77n);
    const wd = await c.poolWithdraw({ symbol: "SOL", kind: "insurance", owner: key(), receipt: key(), destToken: key(), burnShares: 100n, minPayout: 88n });
    expect(wd.at(-1)!.data.readBigUInt64LE(9)).toBe(88n);
  });
});

describe("lpExitHeadroom: what a vault's way out may take", () => {
  const lp = (capital: bigint) => ({ capital, totalLockedMm: 0n, totalIm: 0n, legs: [] }) as never;
  const market = { status: STATUS.ACTIVE, markPrice: 100n * U, lastOracleSlot: 10n, maxStaleness: 100n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n } as never;
  const rcfg = { rcLong: 0n, rcShort: 0n, padBps: 2000n, lambdaBps: 50_000n } as never;
  const vault = { market: key(), seniorClaim: 1000n * U, shares: 1000n * U, floorBps: 2000n, minJunior: 500n * U } as never;
  const room = (o: object = {}) => ltv.lpExitHeadroom({ vault, rcfg, market, lp: lp(5000n * U), slot: 11n, ...o });

  it("the junior leaves the floor on the live claim; a redemption may take all that is free", () => {
    // junior 4000, floor 20% of the live claim (1000 - 0.001): the smallest junior (500) is what binds
    expect(room()).toEqual({ junior: 3500n * U, redeem: 5000n * U });
  });
  it("is 0 while a holder record is open, unless the market is resolved", () => {
    expect(room({ rcfg: { ...(rcfg as object), rcShort: 1n } })).toEqual({ junior: 0n, redeem: 0n });
  });
});

describe("PropAmm settings", () => {
  it("an update that does not say whether the maker is paused throws", () => {
    const a = { ctx: key(), owner: key(), halfSpreadBps: 1n, impactBps: 1n, maxFillQty: U };
    expect(() => propAmmUpdate(key(), a as never)).toThrow(/paused/);
    expect([true, false].map((paused) => propAmmUpdate(key(), { ...a, paused }).data[1])).toEqual([1, 0]);
  });
});
