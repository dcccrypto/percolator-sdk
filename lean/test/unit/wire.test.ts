/** Bytes, numbers and texts at the edges: what the SDK writes and reads there is what the programs mean, or it throws. */
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  FEED_SIZE, MAGIC, PORTFOLIO_SIZE, PflOff, adapterRecord, customErrorCode, decodeAccount, decodeMatcherOrders, deploymentFromManifest, explainLeanError,
  fundingCfg, leanErrorName, parseFeed, parseLeg, slotsToText, sortMarkets, takeover, tradeWithMatcher,
} from "../../src/index.js";
import { isZero, pack } from "../../src/core2/bytes.js";

const key = () => Keypair.generate().publicKey;

describe("funding terms, which a market keeps for ever", () => {
  it("both numbers keep to their own 16 bits", () => {
    expect([fundingCfg(500n, 100n), fundingCfg(1000n), fundingCfg(1n, 65_535n), fundingCfg(0n)]).toEqual([(100n << 48n) | (500n << 32n), 1000n << 32n, (65_535n << 48n) | (1n << 32n), 0n]);
  });
  it("a cap that would run into the decay, a decay that does not fit, or one without funding, throws", () => {
    for (const [cap, decay] of [[65_537n, 0n], [1_001n, 0n], [-1n, 0n], [500n, 72_000n], [500n, -1n], [0n, 100n]]) expect(() => fundingCfg(cap, decay), `${cap} ${decay}`).toThrow(RangeError);
  });
});

describe("bytes", () => {
  it("a u16 out of range throws, as a u8 and a u64 do", () => {
    for (const u16 of [-1, 70_000, 1.5]) expect(() => pack({ u16 }), String(u16)).toThrow(RangeError);
    expect([...pack({ u16: 65_535 })]).toEqual([255, 255]);
  });
  it("bytes that are not there are not zero", () => {
    expect([isZero(new Uint8Array(32), 0, 32), isZero(Uint8Array.of(0, 1), 0, 2)]).toEqual([true, false]);
    for (const [at, n] of [[100, 32], [0, 32], [-1, 4]]) expect(() => isZero(new Uint8Array(10), at, n), `${at} ${n}`).toThrow(RangeError);
  });
});

describe("accounts", () => {
  it("a price account that is longer than it has to be is a price account, for the OracleAdapter too", () => {
    for (const size of [FEED_SIZE, 64]) {
      const f = Buffer.alloc(size); f.writeUInt32LE(MAGIC.FEED, 0); f.writeBigUInt64LE(123n, 8);
      expect(decodeAccount(f)).toMatchObject({ kind: "feed" });
      expect(parseFeed(f).price).toBe(123n);
    }
    expect(decodeAccount(Buffer.alloc(FEED_SIZE - 1))).toBeNull();
  });
  it("a place outside 0 to 7 or with a side that does not exist is not read as a position", () => {
    const p = Buffer.alloc(PORTFOLIO_SIZE); p.writeUInt32LE(MAGIC.PORTFOLIO, 0);
    expect(parseLeg(p, 7).index).toBe(7);
    for (const i of [-1, 8, 0.5]) expect(() => parseLeg(p, i), String(i)).toThrow(RangeError);
    p[PflOff.headerSize] = 1; p[PflOff.headerSize + 1] = 9;
    expect(() => parseLeg(p, 0)).toThrow(/side 9/);
  });
});

describe("instructions", () => {
  it("adapterRecord: a feed type above 3 would have been read as the quote side", () => {
    const ix = (feedType: number, quote: boolean) => adapterRecord(key(), { cfg: key(), feed: key(), feedType, quote }).data[1];
    expect([ix(0, false), ix(3, false), ix(0, true), ix(3, true)]).toEqual([0, 3, 4, 7]);
    for (const t of [4, -1, 1.5]) expect(() => ix(t, false), String(t)).toThrow(RangeError);
  });
  it("takeover: the market in the list twice would be asked for twice, which Core refuses", () => {
    const [m1, m2] = [key(), key()], build = (markets: typeof m1[]) => takeover(key(), { dex: key(), loserPortfolio: key(), takerPortfolio: key(), taker: key(), markets, market: m1, contracts: 5n });
    expect(() => build([m1, m1])).toThrow(/twice/);
    expect(() => build([m1, m2, m2])).toThrow(/twice/);
    expect(build([m1, m2]).data.length).toBe(17);
  });
  it("bytes after the last order do not hide the orders: Core runs them", () => {
    const m = key(), ix = tradeWithMatcher(key(), { dex: key(), takerPortfolio: key(), taker: key(), makerPortfolio: key(), matcherProgram: key(), matcherCtx: key(), orders: [{ market: m, qty: 1n, buy: true, limit: 100n }] });
    const whole = ix.data;
    ix.data = Buffer.concat([whole, Buffer.from([0])]);
    expect(decodeMatcherOrders(ix)).toEqual([{ market: m, qty: 1n, buy: true, limit: 100n, onlyReduce: false }]);
    ix.data = whole.subarray(0, whole.length - 1);
    expect(decodeMatcherOrders(ix)).toBeNull();
  });
  it("a market number below 1 is none: Core never gives it out", () => {
    for (const marketId of [0n, -1n]) expect(() => sortMarkets([{ market: key(), marketId }]), String(marketId)).toThrow(/number/);
  });
});

describe("what a refusal says", () => {
  const [core, matcher, adapter, other] = [key(), key(), key(), key()].map((k) => k.toBase58()), kinds = { [core]: "core", [matcher]: "matcher", [adapter]: "adapter" } as const;
  const said = (program: string, code: number) => explainLeanError(kinds, [`Program ${program} failed: custom program error: 0x${code.toString(16)}`]);
  it("a number is read in the table of the program that failed: 301 is the OracleAdapter's only", () => {
    expect([said(matcher, 301).name, said(adapter, 301).name, said(matcher, 200).name]).toEqual(["custom 301", "feedWideConf", leanErrorName(200)]);
  });
  it("Core's advice comes with Core's refusals only", () => {
    expect(said(core, 107)).toMatchObject({ name: "insufficientMargin" });
    expect(said(core, 107).help).not.toBe("");
    expect(said(TOKEN_PROGRAM_ID.toBase58(), 107).help).toBe("");
    expect(said(other, 107)).toMatchObject({ kind: null, name: "custom 107", help: "" });
  });
  it("the number is found in `err` when the message does not have it", () => {
    const err = { InstructionError: [0, { Custom: 107 }] }, loop: Record<string, unknown> = { message: "Transaction failed", err, slot: 5n };
    loop.self = loop;
    for (const e of [{ err }, { message: "Transaction failed", err }, { message: "x", logs: [], err }, loop]) expect(customErrorCode(e)).toBe(107);
    expect(customErrorCode({ message: "custom program error: 0x6a", err })).toBe(106);
    expect([customErrorCode(null), customErrorCode({ message: "timeout" }), customErrorCode("no")]).toEqual([null, null, null]);
  });
});

describe("slotsToText", () => {
  it("counts with the slot time of the network in use, not always 0.4 s", () => {
    expect([slotsToText(10n, 400), slotsToText(10_000n, 400), slotsToText(10_000n, 240), slotsToText(-5n, 400)]).toEqual(["4 s", "67 min", "40 min", "0 s"]);
    expect(slotsToText(151_260n, 238)).toBe("10.0 h"); // devnet
  });
  it("a number that no clock reaches is words, not Infinity", () => {
    for (const slots of [10n ** 400n, (1n << 64n) - 1n]) expect(slotsToText(slots, 400)).toBe("more than 100 years");
  });
  it("a slot takes some time", () => {
    for (const ms of [0, -1, NaN, Infinity]) expect(() => slotsToText(1n, ms), String(ms)).toThrow(RangeError);
  });
});

describe("the manifest's numbers", () => {
  const k = () => key().toBase58();
  const read = (market: object) => deploymentFromManifest({ coreRules: "rewrite-v1", percolator: k(), oracleAdapter: k(), insuranceModule: k(), propAmm: k(), dex: k(), usdc: k(), markets: { SOL: { market: k(), ...market } } }).markets.SOL;
  it("a market number that is missing, or that no market has, is named", () => {
    for (const marketId of [undefined, null, 0, -1, 1.5, "x", ""]) expect(() => read({ marketId }), String(marketId)).toThrow(/markets\.SOL.*"marketId"/);
  });
  it("a number may be written as text, and a pool without a delay has none", () => {
    expect(read({ marketId: "7", insCooldownSlots: 5 })).toMatchObject({ marketId: 7n, insCooldownSlots: 5n, bufWithdrawDelaySlots: 0n });
    expect(() => read({ marketId: 1, insWithdrawDelaySlots: -1 })).toThrow(/insWithdrawDelaySlots/);
  });
});
