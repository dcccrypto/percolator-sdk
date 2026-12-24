/** A protection the caller gives must reach the program, and none may be left open by leaving an argument out. (LeanClient's own: test/e2e/limits.test.ts) */
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { companions, insDeposit, insWithdraw, propAmmUpdate } from "../../src/index.js";

const { riskController: rc, riskExit } = companions;
const key = () => Keypair.generate().publicKey;
const U = 1_000_000n;

describe("an order against a RiskController pool", () => {
  const a = { program: key(), cfg: key(), percolator: key(), dex: key(), market: key(), lpPortfolio: key(), rcPda: key(), takerPortfolio: key(), takerOwner: key(), qty: U,
    m: { marketId: 1n } as never, taker: { legs: [] } as never, rec: null, buys: true, feedProof: { relayCfg: key(), feed: key() } };
  const build = (o: object) => riskExit.orderIxs({ ...a, ...o });
  const limitWord = (ixs: { data: Buffer }[]) => ixs.at(-1)!.data.readBigUInt64LE(16);
  it("opening without a limit throws", () => {
    for (const o of [{}, { reduceOnly: false }, { limitPx: 0n }, { reduceOnly: true, limitPx: 0n }]) expect(() => build(o)).toThrow(/limitPx/);
  });
  it('a limit, or "no limit" said, or a reduce-only order, builds', () => {
    expect([{ limitPx: 123n }, { limitPx: rc.NO_LIMIT }, { reduceOnly: true }, { reduceOnly: true, limitPx: 5n }].map((o) => limitWord(build(o)))).toEqual([123n, 0n, 0n, 5n]);
  });
  it("an order that can open names the price accounts, and the check stands right before it", () => {
    expect(() => build({ limitPx: 1n, feedProof: undefined })).toThrow(/feedProof/);
    expect(build({ limitPx: 1n }).map((ix) => ix.data[0])).toEqual([9, 1]);
  });
  it("the state of the record's address has to be given", () => { expect(() => build({ limitPx: 1n, rec: undefined })).toThrow(/record/); });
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

describe("PropAmm settings", () => {
  it("an update that does not say whether the maker is paused throws", () => {
    const a = { ctx: key(), owner: key(), halfSpreadBps: 1n, impactBps: 1n, maxFillQty: U };
    expect(() => propAmmUpdate(key(), a as never)).toThrow(/paused/);
    expect([true, false].map((paused) => propAmmUpdate(key(), { ...a, paused }).data[1])).toEqual([1, 0]);
  });
});
