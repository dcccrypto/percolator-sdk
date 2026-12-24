/** Little-endian reads and writes with DataView (the browser Buffer polyfill has no BigInt methods). */
import { PublicKey } from "@solana/web3.js";

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
export const u8 = (b: Uint8Array, o: number): number => view(b).getUint8(o);
export const u16 = (b: Uint8Array, o: number): number => view(b).getUint16(o, true);
export const u32 = (b: Uint8Array, o: number): number => view(b).getUint32(o, true);
export const u64 = (b: Uint8Array, o: number): bigint => view(b).getBigUint64(o, true);
export const i64 = (b: Uint8Array, o: number): bigint => view(b).getBigInt64(o, true);
export const pk = (b: Uint8Array, o: number): PublicKey => new PublicKey(b.slice(o, o + 32));
export const isZero = (b: Uint8Array, o: number, n = 32): boolean => {
  if (o < 0 || o + n > b.length) throw new RangeError(`bytes ${o}..${o + n} of ${b.length}`);
  return b.subarray(o, o + n).every((x) => x === 0);
};

export function expectAccount(b: Uint8Array, magic: number, size: number, what: string): void {
  if (b.length !== size) throw new Error(`${what}: account has ${b.length} bytes, expected ${size}`);
  if (u32(b, 0) !== magic) throw new Error(`${what}: wrong account marker 0x${u32(b, 0).toString(16)}`);
}

export type Field =
  | { u8: number } | { u16: number } | { u64: bigint } | { key: PublicKey | null } | { bytes: Uint8Array } | { zero: number };

/** instruction data from a list of fields, in order */
export function pack(...fields: Field[]): Buffer {
  const parts = fields.map((f): Uint8Array => {
    if ("u8" in f) {
      if (!Number.isInteger(f.u8) || f.u8 < 0 || f.u8 > 255) throw new RangeError(`not a byte: ${f.u8}`);
      return Uint8Array.of(f.u8);
    }
    if ("u16" in f) {
      if (!Number.isInteger(f.u16) || f.u16 < 0 || f.u16 > 0xffff) throw new RangeError(`not a u16: ${f.u16}`);
      const a = new Uint8Array(2); view(a).setUint16(0, f.u16, true); return a;
    }
    if ("u64" in f) {
      if (typeof f.u64 !== "bigint" || f.u64 < 0n || f.u64 >= 1n << 64n) throw new RangeError(`not a u64: ${String(f.u64)}`);
      const a = new Uint8Array(8); view(a).setBigUint64(0, f.u64, true); return a;
    }
    if ("key" in f) return f.key ? f.key.toBytes() : new Uint8Array(32);
    if ("bytes" in f) return f.bytes;
    return new Uint8Array(f.zero);
  });
  const out = Buffer.alloc(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
