/** Signed orders: the bytes are the ones of the frozen interface (IFACE v1), and what does not fit is refused. */
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { companions, describeCompanionError } from "../../src/index.js";

const { poolOrders: po, riskController: rc, riskExit, orderErrorText } = companions;
const key = (n: number) => new PublicKey(Uint8Array.from({ length: 32 }, () => n));
const seat = key(9), order = { seat, seq: 0x0102n, qty: 3_000_000n, worst: 101_000_000n, buys: true, madeSlot: 500n, lastSlot: 525n };

describe("the 96 bytes of an order", () => {
  it("are laid out as the interface says", () => {
    const b = po.orderMessage({ ...order, buys: false, reduceOnly: true });
    expect(b.length).toBe(96);
    expect(b.subarray(0, 8).toString()).toBe("PLORDER1");
    expect(b.subarray(8, 40)).toEqual(seat.toBuffer());
    // number, quantity, worst price, flags, slot now, last slot, trigger
    expect([40, 48, 56, 64, 72, 80, 88].map((i) => b.readBigUInt64LE(i))).toEqual([0x0102n, 3_000_000n, 101_000_000n, 2n, 500n, 525n, 0n]);
  });
  it("flags: 1 buy, 2 reduce only, 4 resting, 8 at or above", () => {
    const flags = (o: object) => po.orderMessage({ ...order, ...o }).readBigUInt64LE(64);
    const rest = { resting: true, seq: po.REST_BIT + 5n, trigger: 7n };
    expect([flags({}), flags({ buys: false }), flags({ reduceOnly: true }), flags(rest), flags({ ...rest, above: true })]).toEqual([1n, 0n, 3n, 5n, 13n]);
    expect(po.orderMessage({ ...order, ...rest }).readBigUInt64LE(88)).toBe(7n);
  });
  it("are read back", () => {
    for (const o of [{ ...order, reduceOnly: false }, { ...order, reduceOnly: true, resting: true, seq: po.REST_BIT, trigger: 9n, above: true }]) expect(po.parseOrder(po.orderMessage(o))).toEqual(o);
  });
  it("a tag flipped, a flag too many or a wrong length is not an order", () => {
    for (let i = 0; i < 8; i++) { const b = po.orderMessage(order); b[i] ^= 1; expect(() => po.parseOrder(b)).toThrow(/not one of ours/); }
    const b = po.orderMessage(order); b[64] |= 16;
    expect(() => po.parseOrder(b)).toThrow(/flags/);
    expect(() => po.parseOrder(b.subarray(0, 88))).toThrow(/not one of ours/);
  });
  it.each([
    { worst: 0n }, { worst: -1n }, { worst: 1n << 64n }, { qty: 0n }, { qty: 1n << 64n }, { qty: po.ALL }, { seq: -1n }, { seq: 1n << 64n }, { seq: po.REST_BIT },
    { resting: true }, { madeSlot: -1n }, { lastSlot: 499n }, { lastSlot: 551n }, { lastSlot: 1n << 64n }, { trigger: -1n }, { trigger: po.MAX_PRICE + 1n }, { above: true },
  ])("out of range: %o throws", (o) => expect(() => po.orderMessage({ ...order, ...o })).toThrow(RangeError));
  it("the trading key's signature stands next to the same bytes", () => {
    const k = Keypair.generate(), ix = po.signOrderIx(k, order);
    expect(ix.data.subarray(16, 48)).toEqual(k.publicKey.toBuffer());
    expect(ix.data.subarray(112)).toEqual(po.orderMessage(order));
  });
});

describe("errors of signed orders", () => {
  it("every number from 1040 to 1055 has a name and a sentence, and belongs to the RiskController alone", () => {
    for (let code = 1040; code <= 1055; code++) {
      const name = Object.entries(po.OERR).find(([, v]) => v === code)![0];
      expect(describeCompanionError(code)).toEqual({ companion: "riskController", code, name });
      expect(orderErrorText(code)).toMatch(/\.$/);
    }
    for (const code of [1025, 1039, 1056, 0]) expect(orderErrorText(code)).toBeNull();
    for (const code of [1042, 1052]) expect(orderErrorText(code)).toContain(`after ${po.ASK_LIFE} seconds`);
    expect(orderErrorText("twice")).toMatch(/may still fill/); expect(orderErrorText("flat")).toMatch(/no position/);
    expect(orderErrorText(1049)).toBe("The price passed your limit. Nothing happened.");
    for (const word of ["__proto__", "constructor", "toString", "hasOwnProperty", "nothing"]) expect(orderErrorText(word), word).toBeNull(); // only what stands in the two tables has a sentence
  });
});

describe("a pool of version 8", () => {
  const cfg = (version: number) => { const b = Buffer.alloc(rc.RC_CFG_SIZE); b.writeUInt32LE(0x43524c50, 0); b[7] = version; return b; };
  it("its cfg is read; other versions are not", () => {
    expect([7, 8].map((v) => rc.parseRiskCfg(cfg(v)).version)).toEqual([rc.RC_CFG_VERSION, rc.RC_CFG_ORDERS]);
    for (const v of [6, 9]) expect(() => rc.parseRiskCfg(cfg(v))).toThrow(/version/);
  });
  it("orderIxs builds no order for it, and none without the cfg", () => {
    const a = { program: key(1), cfg: key(2), percolator: key(3), dex: key(4), market: key(5), lpPortfolio: key(6), rcPda: key(7), takerPortfolio: key(8), takerOwner: key(9), qty: 1n, buys: true,
      m: { marketId: 1n } as never, taker: { legs: [] } as never, rec: null, feedProof: { relayCfg: key(10), feed: key(11) }, limitPx: 1n };
    expect(() => riskExit.orderIxs({ ...a, riskCfg: { version: 8 } })).toThrow("this pool takes signed orders only: companions.poolOrders");
    expect(() => riskExit.orderIxs(a as never)).toThrow(/riskCfg/);
  });
});
