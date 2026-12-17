/**
 * Browser-safe PriceUpdateV2 reader. The vendored `pyth.ts` (Toly's percolator-cli) imports node:crypto for its Anchor-discriminator helper, so the
 * browser entry cannot reach it. This file is a copy of the pure part of it (`PRICE_UPDATE_V2_DISC`, `pythScaleE6`, `pythScaleConfE6`,
 * `PriceUpdateV2`, `parsePriceUpdateV2`); test/unit/pyth-browser.test.ts proves it returns exactly what the vendored function returns
 * (and throws on the same inputs) for valid, partial, short and out-of-range accounts. Node code keeps using the vendored ones (`@percolator/lean/node`).
 */
import { PublicKey } from "@solana/web3.js";
import { MAX_PRICE, PythOff } from "../vendor/percolator-cli/lean/constants.js";

export const PRICE_UPDATE_V2_DISC = 0xcdf47e9d6323f122n;
export interface PriceUpdateV2 {
  writeAuthority: PublicKey;
  /** true = VerificationLevel::Full (what the adapter requires); false = Partial { numSignatures } */
  full: boolean; numSignatures: number | null;
  feedId: Buffer; price: bigint; conf: bigint; expo: number; publishTime: bigint; prevPublishTime: bigint; emaPrice: bigint; emaConf: bigint; postedSlot: bigint;
  priceE6: bigint | null; confE6: bigint | null;
}
export function pythScaleE6(v: bigint, expo: number): bigint {
  if (expo < 0) {
    const n = -expo;
    if (n > 18) throw new RangeError(`pyth exponent ${expo} is not supported by the adapter`);
    return n >= 6 ? v / 10n ** BigInt(n - 6) : v * 10n ** BigInt(6 - n);
  }
  if (expo > 6) throw new RangeError(`pyth exponent ${expo} is not supported by the adapter`);
  return v * 10n ** BigInt(expo + 6);
}
export function pythScaleConfE6(v: bigint, expo: number): bigint {
  const f = pythScaleE6(v, expo);
  return expo < -6 && v % 10n ** BigInt(-expo - 6) !== 0n ? f + 1n : f;
}
export function parsePriceUpdateV2(d: Buffer): PriceUpdateV2 {
  if (d.length < PythOff.minSize || d.readBigUInt64LE(0) !== PRICE_UPDATE_V2_DISC) throw new Error("not a PriceUpdateV2 account");
  const tag = d[40];
  if (tag !== 0 && tag !== 1) throw new Error(`PriceUpdateV2: unknown verification level ${tag}`);
  const full = tag === 1, o = full ? 41 : 42;
  const price = d.readBigInt64LE(o + 32), conf = d.readBigUInt64LE(o + 40), expo = d.readInt32LE(o + 48);
  let priceE6: bigint | null = null, confE6: bigint | null = null;
  try { if (price > 0n) { const p = pythScaleE6(price, expo); if (p > 0n && p <= MAX_PRICE) { priceE6 = p; confE6 = pythScaleConfE6(conf, expo); } } } catch { /* adapter would reject */ }
  return { writeAuthority: new PublicKey(d.subarray(8, 40)), full, numSignatures: full ? null : d[41], feedId: Buffer.from(d.subarray(o, o + 32)),
    price, conf, expo, publishTime: d.readBigInt64LE(o + 52), prevPublishTime: d.readBigInt64LE(o + 60), emaPrice: d.readBigInt64LE(o + 68), emaConf: d.readBigUInt64LE(o + 76),
    postedSlot: d.readBigUInt64LE(o + 84), priceE6, confE6 };
}
