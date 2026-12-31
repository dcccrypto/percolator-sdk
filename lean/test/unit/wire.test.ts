/** Bytes, numbers and texts at the edges: what the SDK writes and reads there is what the programs mean, or it throws. */
import { isHandOffRefusal } from "../../src/companions/risk-exit-fallback.js";
import { describe, expect, it } from "vitest";
import { Keypair, TransactionInstruction, type PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  FEED_SIZE, MAGIC, PORTFOLIO_SIZE, PflOff, adapterRecord, customErrorCode, deploymentFromManifest, explainLeanError,
  fundingCfg, leanErrorName, parseFeed, parseLeg, slotsToText, sortMarkets, takeover, tradeWithMatcher,
  buildLegacyTx, contradiction, legacySize, readSlotMs, readTogether, sendIxs, signersOf,
} from "../../src/index.js";
import { DEFAULT_PARAMS, ROOT_SIZE as PUSH_ROOT, SET_SIZE, FEED_SIZE as PUSH_FEED, initFeed, initSet, limitPrice, parseFeed as parsePushFeed, parseRoot as parsePushRoot, parseSet, post } from "../../src/companions/pushfeed.js";
import { ROOT_SIZE as RELAY_ROOT, initRelay, parseRelayRoot, pricePlan } from "../../src/companions/feedrelay.js";
import { FEED_REGISTRY_SIZE, activate, parseFeedRegistry, pythPriceE6 } from "../../src/companions/launcher.js";
import { REC_SIZE, assertCfgBound, openRefusal, parseTakerRec, recordFirst } from "../../src/companions/risk.js";
import { initRootIxs } from "../../src/companions/feedrelay.js";
import { isZero, pack } from "../../src/core2/bytes.js";

const key = () => Keypair.generate().publicKey;

describe("funding terms, which a market keeps for ever", () => {
  it("both numbers keep to their own 16 bits", () => {
    expect([fundingCfg(500n, 100n), fundingCfg(1000n, 1n), fundingCfg(1n, 65_535n), fundingCfg(0n)]).toEqual([(100n << 48n) | (500n << 32n), (1n << 48n) | (1000n << 32n), (65_535n << 48n) | (1n << 32n), 0n]);
  });
  it("the premium always fades: by itself in 3,600 slots, and nobody makes a market where it never does", () => {
    expect(fundingCfg(5n)).toBe((3_600n << 48n) | (5n << 32n));
    expect(() => fundingCfg(5n, 0n)).toThrow(/never fades/);
  });
  it("a cap that would run into the decay, a decay that does not fit, or one without funding, throws", () => {
    for (const [cap, decay] of [[65_537n, 1n], [1_001n, 1n], [-1n, 1n], [500n, 72_000n], [500n, -1n], [0n, 100n]]) expect(() => fundingCfg(cap, decay), `${cap} ${decay}`).toThrow(RangeError);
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
  it("a price account that is longer than it has to be is read, as the OracleAdapter reads it", () => {
    for (const size of [FEED_SIZE, 64]) {
      const f = Buffer.alloc(size); f.writeUInt32LE(MAGIC.FEED, 0); f.writeBigUInt64LE(123n, 8);
      expect(parseFeed(f).price).toBe(123n);
    }
    expect(() => parseFeed(Buffer.alloc(FEED_SIZE - 1))).toThrow();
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

describe("transaction plumbing", () => {
  const signer = key(), ix = (isSigner: boolean) => new TransactionInstruction({ programId: key(), keys: [{ pubkey: signer, isSigner, isWritable: false }], data: Buffer.alloc(0) });
  it("signersOf names the keys that must sign, and no other", () => {
    expect([signersOf([ix(false)]), signersOf([ix(true), ix(false), ix(true)])]).toEqual([[], [signer]]);
  });
  it("a key that signs in one instruction signs the whole transaction: its size has the signature", () => {
    expect(legacySize([ix(true), ix(false)], key())).toBe(legacySize([ix(false), ix(true)], key()));
  });
  it("a transaction asks for 1,000,000 compute units unless told otherwise", () => {
    const tx = buildLegacyTx([ix(false)], { payer: key(), blockhash: key().toBase58() });
    expect(tx.instructions[0].data.readUInt32LE(1)).toBe(1_000_000);
  });
  it("a transaction that failed on the chain throws", async () => {
    const conn = { getLatestBlockhash: async () => ({ blockhash: key().toBase58(), lastValidBlockHeight: 1 }), sendRawTransaction: async () => "sig", getSignatureStatuses: async () => ({ context: { slot: 1 }, value: [{ slot: 1, confirmations: 1, err: { InstructionError: [0, { Custom: 107 }] }, confirmationStatus: "confirmed" }] }) };
    await expect(sendIxs(conn as never, Keypair.generate(), [ix(false)])).rejects.toThrow(/transaction sig failed/);
  });
  const samples = (numSlots: number, samplePeriodSecs: number) => ({ getRecentPerformanceSamples: async () => [{ numSlots, samplePeriodSecs }] }) as never;
  it("the time of a slot is the node's seconds over its slots", async () => { expect(await readSlotMs(samples(150, 60))).toBe(400); });
  it("a node without samples gives no time of a slot", async () => {
    for (const [n, secs] of [[0, 60], [150, 0]]) await expect(readSlotMs(samples(n, secs))).rejects.toThrow(/no samples/);
  });
});

describe("one read", () => {
  const node = (clock: boolean) => ({ getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((_, i) => (clock && i === ks.length - 1 ? { data: Buffer.alloc(40), owner: key(), lamports: 1, executable: false } : null)) }) as never;
  it("takes at most 99 accounts", async () => { await expect(readTogether(node(true), Array.from({ length: 100 }, key))).rejects.toThrow(/at most 99/); });
  it("without the clock is not used", async () => { await expect(readTogether(node(false), [key()])).rejects.toThrow(/did not give the clock/); });
  it("does not answer for an account that was not asked for", async () => {
    const r = await readTogether(node(true), [key()]);
    expect(() => r.account(key())).toThrow(/was not read/);
  });
});

describe("a portfolio and markets that cannot be of one moment", () => {
  const k = key(), leg = { market: k, marketId: 3n, side: 1, rawBasis: 10n } as never;
  const why = (m: object | null) => contradiction({ legs: [leg] }, new Map(m ? [[k.toBase58(), { marketId: 3n, status: 0, rawBasisLong: 10n, rawBasisShort: 0n, ...m } as never]] : []));
  it("are told apart from ones that fit", () => {
    expect(why({})).toBeNull();
    expect(why(null)).toMatch(/not found/);
    expect(why({ marketId: 4n })).toMatch(/has number 4/);
    expect(why({ status: 2, statusName: "Resolved" })).toMatch(/is Resolved, but/);
    expect(why({ rawBasisLong: 9n })).toMatch(/does not hold/);
  });
});

describe("the add-on accounts", () => {
  const account = (size: number, ...words: [number, number][]) => { const b = Buffer.alloc(size); for (const [at, v] of words) b.writeUInt32LE(v, at); return b; };
  it("an account without PushFeed's marker is not read as a root, a set or a feed", () => {
    expect(() => parsePushRoot(account(PUSH_ROOT))).toThrow(/not a PushFeed root/);
    expect(() => parseSet(account(SET_SIZE))).toThrow(/not a PushFeed pusher set/);
    expect(() => parsePushFeed(account(PUSH_FEED, [0, 0x32524650]))).toThrow(/not a PushFeed feed/);
  });
  it("a policy hash of another length, too many keys, or an empty or too long batch is not built", () => {
    const k = key();
    expect(() => initFeed(k, { feed: k, set: k, admin: k, unitExp: 0, policyHash: Buffer.alloc(33), capUsd: 1n })).toThrow(/32 bytes/);
    expect(() => initSet(k, { set: k, admin: k, params: DEFAULT_PARAMS, keys: Array.from({ length: 9 }, key) })).toThrow(/at most 8/);
    for (const n of [0, 29]) expect(() => post(k, { pusher: k, set: k, keyIdx: 0, entries: Array.from({ length: n }, () => ({ feed: k, price: 1n, conf: 0n, pubTime: 0n, policyTag: 0 })) }), String(n)).toThrow(/1 to 28/);
  });
  it("the limited price starts only from 10,000 and then moves at most a tenth in one step, both ways", () => {
    expect([limitPrice(0n, 9_999n, 1n), limitPrice(0n, 10_000n, 1n)]).toEqual([0n, 10_000n]);
    expect([limitPrice(15_000n, 99_000n, 1_000_000n), limitPrice(15_000n, 1n, 150n)]).toEqual([16_500n, 13_500n]);
    expect([limitPrice(12n, 1n, 150n), limitPrice(10n, 1n, 150n), limitPrice(10n, 30n, 150n)]).toEqual([11n, 10n, 11n]); // never under 10: from there no step leads back
  });
  it("a relay's plan is near when the halved rate leaves no room at all", () => { expect(pricePlan(100_000_000n, 1_000_000n, 0n, 0n, 0n, true).near).toBe(true); });
  it("a relay with a feed id of another length is not set up", () => {
    const k = key();
    expect(() => initRelay(k, { cfg: k, percolator: k, source: k, guardian: k, feedOrMarket: k, params: { sourceType: 1, mode: 1, maxSourceAge: 1n, maxConfBps: 1n, feedId: Buffer.alloc(31) } })).toThrow(/feedId must be 32/);
  });
  it("a root that counts more entries than it has room for is refused by its count", () => {
    const b = account(RELAY_ROOT, [0, 0x54525246], [8, 57]);
    expect(() => parseRelayRoot(b)).toThrow(/relay root count 57/);
  });
  it("a feed registry that counts more feeds than fit is none", () => {
    expect(() => parseFeedRegistry(account(FEED_REGISTRY_SIZE, [0, 0x52464c50], [8, 1_000]))).toThrow(/more than fit/);
  });
  it("activate takes one or two legs", () => {
    const k = key(), a = { cfg: k, record: k, market: k, adapterCfg: k, bufPool: k, registry: k };
    for (const n of [0, 3]) expect(() => activate(k, { ...a, legs: Array.from({ length: n }, () => ({ feed: k, idx: 0 })) }), String(n)).toThrow(/1 or 2 legs/);
  });
  it("a Pyth price is shown only within the exponents and the highest price that are read on the chain", () => {
    const at = (price: bigint, expo: number) => { const b = Buffer.alloc(133); b[40] = 1; b.writeBigInt64LE(price, 73); b.writeInt32LE(expo, 89); return pythPriceE6(b); };
    expect([at(100n, 0), at(10n ** 18n, -19), at(1n, 7), at(2n, 6)]).toEqual([100_000_000n, null, null, null]);
  });
});

describe("what the RiskController client refuses before the program does", () => {
  const cfg = { percolator: key(), dex: key(), market: key(), marketId: 3n }, want = { ...cfg };
  it("a cfg of another Core, dex, market or market number is not bound", () => {
    expect(() => assertCfgBound(cfg as never, want)).not.toThrow();
    for (const [over, why] of [[{ percolator: key() }, /bound to Core/], [{ dex: key() }, /bound to dex/], [{ market: key() }, /bound to market/], [{ marketId: 4n }, /market number 3/]] as const) {
      expect(() => assertCfgBound(cfg as never, { ...want, ...over })).toThrow(why);
    }
  });
  it("the check is not made with a part left out", () => {
    for (const k of ["dex", "market", "marketId"] as const) expect(() => assertCfgBound(cfg as never, { ...want, [k]: undefined } as never), k).toThrow(/name percolator/);
  });
  it("without a price there is no opening", () => { expect(openRefusal({ price: 0n, old: false, halted: false }, 100n, 30n)).toBe("no-price"); });
  it("an address without lamports needs no record first", () => {
    expect(recordFirst(key(), { cfg: key(), payer: key(), takerPortfolio: key() }, { owner: key(), lamports: 0 })).toEqual([]);
    // a balance below nothing is a node's untruth: the rent minus it would be more than the rent
    for (const lamports of [-1, -5_000_000_000]) expect(() => recordFirst(key(), { cfg: key(), payer: key(), takerPortfolio: key() }, { owner: key(), lamports })).toThrow(/ask another node/);
    expect(() => initRootIxs(key(), { authority: key(), registrar: key(), pythPushProg: key(), ownerPyth: key() }, -5_000_000_000n)).toThrow(/ask another node/);
  });
  it("bytes that are no record are not read as one", () => { expect(() => parseTakerRec(Buffer.alloc(REC_SIZE))).toThrow(/not a TakerRec/); });
});

describe("whose number it is", () => {
  it("the OracleAdapter, the InsuranceModule and a maker refuse with Core's numbers too", () => {
    const id = key().toBase58();
    for (const kind of ["adapter", "insurance", "matcher"] as const) expect(explainLeanError({ [id]: kind }, [`Program ${id} failed: custom program error: 0x66`])).toMatchObject({ kind, code: 102, name: "unauthorized" });
    expect(explainLeanError({ [id]: "adapter" }, [`Program ${id} failed: custom program error: 0x12c`]).name).toBe("feedStale");
  });
  it("which refusals of a pool a smaller order can pass", () => {
    expect([107, 108, 1031, 1035, 1027, 1034, null].map(isHandOffRefusal)).toEqual([true, true, true, true, false, false, false]);
  });
});
