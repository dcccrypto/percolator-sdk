import { describe, expect, it } from "vitest";
import { PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  IX, deploymentFromManifest, liquidatePortfolio, passedMarkets, refreshPortfolio, takeover, trade,
  tradeWithMatcher, withdrawCollateral,
} from "../../src/index.js";
import { decodeMatcherOrders } from "../orders.js";

const key = (n: number) => new PublicKey(Uint8Array.from({ length: 32 }, () => n));
const [core, dex, a, b, c, d, m1, m2, mint, vault] = Array.from({ length: 10 }, (_, i) => key(i + 1));
/** "s" signer, "w" writable, "sw" both, "r" neither */
const shape = (ix: TransactionInstruction) => ix.keys.map((k) => [k.pubkey.toBase58(), (k.isSigner ? "s" : "") + (k.isWritable ? "w" : "") || "r"]);
const list = (...x: [PublicKey, string][]) => x.map(([k, f]) => [k.toBase58(), f]);
const u64 = (v: bigint) => { const x = Buffer.alloc(8); x.writeBigUInt64LE(v); return [...x]; };

describe("account lists and data of the calls the app wires", () => {
  it("Trade", () => {
    const ix = trade(core, { dex, buyerPortfolio: a, sellerPortfolio: b, buyer: c, seller: d, orders: [{ market: m1, qty: 0n }, { market: m2, qty: 5n, price: 7n, sellerOnlyReduces: true }] });
    expect(shape(ix)).toEqual(list([dex, "r"], [a, "w"], [b, "w"], [c, "s"], [d, "s"], [m1, "w"], [m2, "w"]));
    expect([...ix.data]).toEqual([IX.Trade, 0, 0, ...u64(0n), ...u64(0n), 0, 1, ...u64(5n), ...u64(7n)]);
  });
  it("TradeWithMatcher", () => {
    const ix = tradeWithMatcher(core, { dex, takerPortfolio: a, taker: c, makerPortfolio: b, matcherProgram: d, matcherCtx: mint, orders: [{ market: m1, qty: 3n, buy: true, limit: 9n }] });
    expect(shape(ix)).toEqual(list([dex, "r"], [a, "w"], [c, "s"], [b, "w"], [d, "r"], [mint, "w"], [SYSVAR_INSTRUCTIONS_PUBKEY, "r"], [m1, "w"]));
    expect([...ix.data]).toEqual([IX.TradeWithMatcher, 0, 1, ...u64(3n), ...u64(9n)]);
    expect(decodeMatcherOrders(ix)).toEqual([{ market: m1, qty: 3n, buy: true, limit: 9n, onlyReduce: false }]);
    expect(() => tradeWithMatcher(core, { dex, takerPortfolio: a, taker: c, makerPortfolio: b, matcherProgram: d, matcherCtx: mint, orders: [{ market: m1, qty: 3n, buy: true }] })).toThrow("limit price");
  });
  it("WithdrawCollateral: seven fixed accounts, then the markets of the open positions", () => {
    const ix = withdrawCollateral(core, { dex, mint, vault, portfolio: a, owner: c, destToken: b, amount: 11n, markets: [m1, m2] });
    expect(shape(ix)).toEqual(list([dex, "r"], [a, "w"], [c, "s"], [b, "w"], [mint, "r"], [vault, "w"], [TOKEN_PROGRAM_ID, "r"], [m1, "r"], [m2, "r"]));
    expect([...ix.data]).toEqual([IX.WithdrawCollateral, ...u64(11n)]);
  });
  it("Liquidate and Refresh take the whole portfolio", () => {
    for (const [make, op] of [[liquidatePortfolio, IX.Liquidate], [refreshPortfolio, IX.RefreshPortfolio]] as const) {
      const ix = make(core, { dex, portfolio: a, markets: [m1, m2] });
      expect(shape(ix)).toEqual(list([dex, "r"], [a, "w"], [m1, "w"], [m2, "w"]));
      expect([...ix.data]).toEqual([op]);
    }
  });
  it("Takeover", () => {
    const ix = takeover(core, { dex, loserPortfolio: a, takerPortfolio: b, taker: c, markets: [m1, m2], market: m2, contracts: 4n });
    expect(shape(ix)).toEqual(list([dex, "r"], [a, "w"], [b, "w"], [c, "s"], [m1, "w"], [m2, "w"]));
    expect([...ix.data]).toEqual([IX.Takeover, ...u64(0n), ...u64(4n)]);
    expect(() => takeover(core, { dex, loserPortfolio: a, takerPortfolio: b, taker: c, markets: [m1], market: m2, contracts: 4n })).toThrow();
  });
  it("markets go in ascending market number, once each", () => {
    const got = passedMarkets([{ legs: [{ market: m2, marketId: 9n }] }, { legs: [{ market: m1, marketId: 2n }, { market: m2, marketId: 9n }] }] as never, [{ market: a, marketId: 5n }]);
    expect(got.map((x) => x.marketId)).toEqual([2n, 5n, 9n]);
  });
});

describe("deploymentFromManifest", () => {
  const ids = { percolator: core, oracleAdapter: a, insuranceModule: c, propAmm: d };
  const flat = { coreRules: "rewrite-v1", ...Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, v.toBase58()])), dex: dex.toBase58(), usdc: mint.toBase58(), markets: {} };
  const stack = {
    schema: "percolator-lean-stack/1", network: "devnet", coreRules: "rewrite-v1", dex: dex.toBase58(), mint: mint.toBase58(),
    programs: { percolator: { id: core.toBase58() }, oracle_adapter: { id: a.toBase58() }, insurance_module: { id: c.toBase58() }, propamm: { id: d.toBase58() } },
    legacy: { percolator: SystemProgram.programId.toBase58() },
  };
  it("reads the flat form and the stack manifest alike (never the legacy block)", () => {
    for (const m of [flat, stack]) {
      const dep = deploymentFromManifest(m);
      expect(dep.programs).toEqual(ids);
      expect([dep.dex, dep.quoteMint]).toEqual([dex, mint]);
    }
  });
  it("refuses other Core rules and a missing program", () => {
    expect(() => deploymentFromManifest({ ...flat, coreRules: "portfolio-v1" })).toThrow("rewrite-v1");
    expect(() => deploymentFromManifest({ ...flat, insuranceModule: undefined })).toThrow("insuranceModule");
    // a deployment may have no PropAmm, but then it names no maker
    expect(() => deploymentFromManifest({ ...flat, propAmm: undefined, maker: { portfolio: a.toBase58(), ctx: b.toBase58() } })).toThrow("propAmm");
  });
  it("a key that is missing is told apart from one that is not a key", () => {
    expect(() => deploymentFromManifest({ ...flat, dex: undefined })).toThrow(/missing public key field "dex"/);
    expect(() => deploymentFromManifest({ ...flat, dex: "no" })).toThrow(/field "dex" is not a public key/);
  });
  it("a market without a feed of its own has the one of pythOracle", () => {
    const dep = deploymentFromManifest({ ...flat, markets: { SOL: { market: m1.toBase58(), marketId: 1 } }, pythOracle: { markets: { SOL: { priceFeedAccount: m2.toBase58() } } } });
    expect(dep.markets.SOL.feed).toEqual(m2);
  });
  it("a maker named by one market alone needs the PropAmm too", () => {
    const markets = { SOL: { market: m1.toBase58(), marketId: 1, maker: { portfolio: a.toBase58(), ctx: b.toBase58() } } };
    expect(() => deploymentFromManifest({ ...flat, propAmm: undefined, markets })).toThrow(/propAmm/);
  });
});
