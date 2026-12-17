import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import * as copy from "../../src/pyth-browser.js";
import * as vend from "../../vendor/percolator-cli/lean/pyth.js";

/** a PriceUpdateV2 account body (Full: tag 1 @40, Partial: tag 0 + numSignatures @41) */
function acct(o: { full: boolean; price: bigint; conf: bigint; expo: number}): Buffer {
  const b = Buffer.alloc(134);
  b.writeBigUInt64LE(vend.PRICE_UPDATE_V2_DISC, 0); PublicKey.unique().toBuffer().copy(b, 8);
  b[40] = o.full ? 1 : 0; if (!o.full) b[41] = 5;
  const p = o.full ? 41 : 42;
  for (let i = 0; i < 32; i++) b[p + i] = i + 1;
  b.writeBigInt64LE(o.price, p + 32); b.writeBigUInt64LE(o.conf, p + 40); b.writeInt32LE(o.expo, p + 48);
  b.writeBigInt64LE(1_700_000_000n, p + 52); b.writeBigInt64LE(1_699_999_999n, p + 60); b.writeBigInt64LE(o.price, p + 68); b.writeBigUInt64LE(o.conf, p + 76); b.writeBigUInt64LE(123n, p + 84);
  return b;
}
const run = (f: (b: Buffer) => unknown, b: Buffer) => { try { return { ok: f(b) }; } catch (e) { return { err: (e as Error).message }; } };

describe("browser PriceUpdateV2 reader == vendored one", () => {
  it("constants agree", () => { expect(copy.PRICE_UPDATE_V2_DISC).toBe(vend.PRICE_UPDATE_V2_DISC); });
  const cases: [string, Buffer][] = [
    ["full, expo -8", acct({ full: true, price: 3_000_000_000_000n, conf: 1_234_567n, expo: -8 })],
    ["partial, expo -8", acct({ full: false, price: 3_000_000_000_000n, conf: 1_234_567n, expo: -8 })],
    ["expo -5 (scales up)", acct({ full: true, price: 42_000n, conf: 7n, expo: -5 })],
    ["expo +2", acct({ full: true, price: 12n, conf: 1n, expo: 2 })],
    ["expo +7 (adapter rejects)", acct({ full: true, price: 12n, conf: 1n, expo: 7 })],
    ["expo -19 (adapter rejects)", acct({ full: true, price: 12n, conf: 1n, expo: -19 })],
    ["price 0", acct({ full: true, price: 0n, conf: 1n, expo: -8 })],
    ["negative price", acct({ full: true, price: -5n, conf: 1n, expo: -8 })],
    ["price above MAX_PRICE", acct({ full: true, price: 1n << 62n, conf: 1n, expo: -2 })],
    ["too short", acct({ full: true, price: 1n, conf: 1n, expo: -8 }).subarray(0, 100)],
    ["bad tag", (() => { const b = acct({ full: true, price: 1n, conf: 1n, expo: -8 }); b[40] = 9; return b; })()],
    ["bad discriminator", (() => { const b = acct({ full: true, price: 1n, conf: 1n, expo: -8 }); b[0] ^= 1; return b; })()],
  ];
  it.each(cases)("%s", (_n, b) => { expect(run(copy.parsePriceUpdateV2, b)).toEqual(run(vend.parsePriceUpdateV2, b)); });
  it("scale helpers agree", () => {
    for (const [v, e] of [[1n, -8], [999_999_999n, -9], [5n, 0], [5n, 6], [5n, 7], [5n, -18], [5n, -19], [100n, -7]] as const) {
      expect(run(() => copy.pythScaleE6(v, e) as never, Buffer.alloc(0))).toEqual(run(() => vend.pythScaleE6(v, e) as never, Buffer.alloc(0)));
      expect(run(() => copy.pythScaleConfE6(v, e) as never, Buffer.alloc(0))).toEqual(run(() => vend.pythScaleConfE6(v, e) as never, Buffer.alloc(0)));
    }
  });
});
