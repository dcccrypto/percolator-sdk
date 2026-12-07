/**
 * Mutation killers for the MetadataV1 reader's bounds checks (src/abi/v22-lp-share.ts parseLpShareMetadataRecordV22).
 *
 * Buffers follow the Metaplex token-metadata `Metadata` Borsh layout up to `is_mutable`:
 *   key u8 (=4 MetadataV1) | update_authority [32] | mint [32] |
 *   name String (u32 LE len + bytes, MPL pads to 32) | symbol String (pads to 10) | uri String (pads to 200) |
 *   seller_fee_basis_points u16 | creators Option<Vec<Creator{address[32], verified u8, share u8}>> |
 *   primary_sale_happened bool | is_mutable bool | ...(edition_nonce, token_standard, collection, uses: not read)
 *
 * Every buffer here is its own exact-size ArrayBuffer (never a subarray of a bigger one), so a read one byte past
 * the end cannot be hidden by spare bytes in the backing store.
 *
 * M23 (:121 seller-fee `take(2)` result ignored) and M27 (:130 primary_sale `take(1)` result ignored) are equivalent
 * mutants. A failed take does not advance the cursor. M23: the seller-fee take fails only when 0 or 1 bytes remain, and
 * the reads that must follow (creators tag + primary_sale + is_mutable) need 3, so the result is still null. M27: the
 * primary_sale take fails only when 0 bytes remain, so the is_mutable take fails and the result is still null. The prefix sweep below pins that outcome (null, no throw) for every truncation point.
 */
import { describe, expect, it } from "vitest";
import { parseLpShareMetadataRecordV22 as P } from "../src/abi/v22-lp-share.js";

const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((a, x) => a + x.length, 0)); let k = 0; for (const x of p) { o.set(x, k); k += x.length; } return o; };
const bytes = (s: string | Uint8Array) => (typeof s === "string" ? new TextEncoder().encode(s) : s);
/** Borsh String, optionally NUL-padded to `pad` bytes the way MPL's puffed metadata stores it. */
const str = (s: string | Uint8Array, pad = 0) => { const b = bytes(s); const body = new Uint8Array(Math.max(pad, b.length)); body.set(b); return cat(u32(body.length), body); };
/** A fresh exact-size copy: its own ArrayBuffer, byteOffset 0, byteLength === length. */
const exact = (b: Uint8Array, len = b.length) => new Uint8Array(b.subarray(0, len));

const UA = new Uint8Array(32).fill(7);
const MINT = new Uint8Array(32).fill(8);

interface Layout { name?: string | Uint8Array; symbol?: string | Uint8Array; uri?: string | Uint8Array; pad?: boolean; creators?: number; isMutable?: number }

/** MetadataV1 ending exactly at is_mutable (no trailing edition_nonce / token_standard / ...). */
function metadataV1(l: Layout = {}): Uint8Array {
  const pad = l.pad ?? false;
  const parts: Uint8Array[] = [
    Uint8Array.of(4), UA, MINT,
    str(l.name ?? "Percolator Earn SOL 9xQeWv", pad ? 32 : 0),
    str(l.symbol ?? "peSOL", pad ? 10 : 0),
    str(l.uri ?? "https://play.percolator.trade/api/earn-share/9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", pad ? 200 : 0),
    Uint8Array.of(0xf4, 0x01), // seller_fee_basis_points = 500
  ];
  const n = l.creators ?? 0;
  if (n === 0) parts.push(Uint8Array.of(0));
  else {
    const cs: Uint8Array[] = [];
    for (let i = 0; i < n; i++) cs.push(new Uint8Array(32).fill(0x10 + i), Uint8Array.of(1, Math.floor(100 / n)));
    parts.push(Uint8Array.of(1), u32(n), ...cs);
  }
  parts.push(Uint8Array.of(1)); // primary_sale_happened
  parts.push(Uint8Array.of(l.isMutable ?? 1));
  return exact(cat(...parts));
}

const LAYOUTS: Array<[string, Layout]> = [
  ["unpadded, no creators", {}],
  ["MPL-padded strings, no creators", { pad: true }],
  ["unpadded, 1 creator", { creators: 1 }],
  ["MPL-padded strings, 5 creators", { pad: true, creators: 5 }],
  ["empty strings", { name: "", symbol: "", uri: "" }],
];

describe("parseLpShareMetadataRecordV22: exact-length and one-byte-short MetadataV1 buffers", () => {
  for (const [label, l] of LAYOUTS) {
    it(`${label}: the exact-length buffer parses; every shorter exact-size copy is null and never throws (M10)`, () => {
      const full = metadataV1(l);
      const r = P(full);
      expect(r).not.toBeNull();
      expect(r!.name).toBe(new TextDecoder().decode(bytes(l.name ?? "Percolator Earn SOL 9xQeWv")));
      expect(r!.symbol).toBe(new TextDecoder().decode(bytes(l.symbol ?? "peSOL")));
      expect(r!.uri).toBe(new TextDecoder().decode(bytes(l.uri ?? "https://play.percolator.trade/api/earn-share/9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin")));
      expect(r!.isMutable).toBe(true);
      expect(r!.mint.toBytes()).toEqual(MINT);
      expect(r!.updateAuthority.toBytes()).toEqual(UA);

      // one byte short: is_mutable missing (baseline; M10 itself is killed by the sweep below)
      const short = exact(full, full.length - 1);
      expect(short.buffer.byteLength).toBe(full.length - 1);
      expect(() => P(short)).not.toThrow();
      expect(P(short)).toBeNull();

      for (let i = 0; i < full.length; i++) {
        const cut = exact(full, i);
        let out: ReturnType<typeof P> | "threw" = "threw";
        try { out = P(cut); } catch { /* recorded as "threw" */ }
        expect(out, `prefix of ${i}/${full.length} bytes`).toBeNull();
      }
    });
  }

  it("a buffer ending 3 bytes into the name length prefix is null, not a RangeError (M10)", () => {
    const cut = exact(metadataV1(), 1 + 32 + 32 + 3);
    expect(() => P(cut)).not.toThrow();
    expect(P(cut)).toBeNull();
  });

  it("a buffer ending 3 bytes into the creators count is null, not a RangeError (M10)", () => {
    const full = metadataV1({ creators: 1 });
    // creators count starts after the option tag: total - (34 + 1 primary + 1 mutable) - 4
    const at = full.length - 34 - 2 - 4;
    expect(full[at - 1]).toBe(1); // option tag Some
    const cut = exact(full, at + 3);
    expect(() => P(cut)).not.toThrow();
    expect(P(cut)).toBeNull();
  });
});

describe("parseLpShareMetadataRecordV22: an over-limit name stops the parse (M35)", () => {
  it("a 40-byte name whose body is laid out as symbol + uri + tail is null, not a record with attacker-chosen symbol/uri", () => {
    const smuggled = cat(str("pSOL"), str("https://evil/x"), Uint8Array.of(0, 0, 0, 1, 1));
    const body = new Uint8Array(40);
    body.set(smuggled);
    // the name declares 40 bytes (over the 32 limit); its body is the smuggled bytes, unpadded here and 40-padded below
    const buf = exact(cat(Uint8Array.of(4), UA, MINT, u32(40), smuggled));
    expect(P(buf)).toBeNull();
    const padded = exact(cat(Uint8Array.of(4), UA, MINT, u32(40), body));
    expect(P(padded)).toBeNull();
  });

  it("names of 33 and 0xFFFFFFFF bytes are null even when what follows parses as symbol/uri/tail", () => {
    for (const n of [33, 0xffffffff]) {
      const buf = exact(cat(Uint8Array.of(4), UA, MINT, u32(n), str("pX"), str("u"), Uint8Array.of(0, 0, 0, 0, 1)));
      expect(P(buf), `name len ${n}`).toBeNull();
    }
  });
});

describe("parseLpShareMetadataRecordV22: only NUL padding is trimmed (M33)", () => {
  it("trailing spaces, tabs, newlines and control bytes are kept; trailing NULs are dropped", () => {
    expect(P(metadataV1({ name: "AB  " }))!.name).toBe("AB  ");
    expect(P(metadataV1({ name: Uint8Array.of(0x41, 0x09, 0x0a, 0) }))!.name).toBe("A\t\n");
    expect(P(metadataV1({ symbol: Uint8Array.of(0x70, 0x01, 0x1f, 0x20, 0, 0) }))!.symbol).toBe("p\x01\x1f ");
    expect(P(metadataV1({ uri: "https://x/ ", pad: true }))!.uri).toBe("https://x/ ");
  });
});
