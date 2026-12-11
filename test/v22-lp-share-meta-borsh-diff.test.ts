/**
 * Differential test: parseLpShareMetadataRecordV22 (src/abi/v22-lp-share.ts) vs an independent Borsh reader of the Metaplex struct.
 *
 * Reference = Metaplex Token Metadata program, tag `token-metadata@v1.14.0`, programs/token-metadata/program/src:
 *   - state/metadata.rs:65  `pub struct Metadata { key, update_authority, mint, data: Data, primary_sale_happened: bool, is_mutable: bool, edition_nonce, ... }`
 *   - state/data.rs:6       `pub struct Data { name: String, symbol: String, uri: String, seller_fee_basis_points: u16, creators: Option<Vec<Creator>> }`
 *   - state/creator.rs:10   `pub struct Creator { address: Pubkey, verified: bool, share: u8 }`; creator.rs:3 MAX_CREATOR_LIMIT = 5
 *   - state/metadata.rs:13-17 MAX_NAME_LENGTH 32, MAX_SYMBOL_LENGTH 10, MAX_URI_LENGTH 200
 *   - state/mod.rs:131      `enum Key` (MetadataV1 = 4); utils/metadata.rs:207 meta_deser_unchecked reads fields in this order with plain Borsh
 * Borsh semantics from borsh 0.9.3 (the program's pin, program/Cargo.toml): bool must be 0|1 (de/mod.rs:205), Option tag 0|1
 * (de/mod.rs:228), String must be valid UTF-8 (de/mod.rs:287-290). The same struct order is in the Rust client crate
 * mpl-token-metadata 5.1.1 src/generated/accounts/metadata.rs:21-46.
 *
 * The SDK's documented contract on top of Borsh (module doc of parseLpShareMetadataRecordV22): only fields through is_mutable are read
 * (the tail is ignored), strings over the Metaplex limits and > 5 creators are refused, and trailing NUL padding is trimmed. The reference
 * applies exactly those rules as a separate layer, so every disagreement is either Borsh decoding or one of those rules.
 *
 * Run: npx vitest run test/v22-lp-share-meta-borsh-diff.test.ts --maxWorkers=4   (LPSM_DIFF_N=50000 for a wider seeded run)
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import {
  LP_SHARE_URI_BASE_DEVNET_V22,
  LP_SHARE_URI_BASE_MAINNET_V22,
  METAPLEX_TOKEN_METADATA_PROGRAM_ID_V22,
  isLpShareTickerV22,
  lpShareIdentityV22,
  lpShareTickerFromSymbolV22,
  parseLpShareMetadataRecordV22,
} from "../src/abi/v22-lp-share.js";

const N = Number(process.env.LPSM_DIFF_N ?? 4000);
const TIMEOUT = 120_000;

// ---------- independent reference: plain Borsh reader in Metaplex struct order ----------
class BorshErr extends Error {}
class Reader {
  o = 0;
  constructor(readonly b: Uint8Array) {}
  bytes(n: number): Uint8Array {
    if (n < 0 || this.o + n > this.b.length) throw new BorshErr("unexpected EOF");
    const s = this.b.slice(this.o, this.o + n);
    this.o += n;
    return s;
  }
  u8(): number { return this.bytes(1)[0]; }
  u16(): number { const x = this.bytes(2); return x[0] | (x[1] << 8); }
  u32(): number { const x = this.bytes(4); return (x[0] | (x[1] << 8) | (x[2] << 16) | (x[3] << 24)) >>> 0; }
  bool(): boolean { const v = this.u8(); if (v === 0) return false; if (v === 1) return true; throw new BorshErr(`Invalid bool representation: ${v}`); }
  pubkey(): Uint8Array { return this.bytes(32); }
  /** Rust String::from_utf8: byte-level validation (isUtf8, not TextDecoder), then a decode that keeps a leading BOM as U+FEFF. */
  string(): string { const n = this.u32(); const raw = this.bytes(n); if (!isUtf8(raw)) throw new BorshErr("invalid utf-8"); return new TextDecoder("utf-8", { ignoreBOM: true }).decode(raw); }
  option<T>(f: () => T): T | null { const t = this.u8(); if (t === 0) return null; if (t === 1) return f(); throw new BorshErr(`Invalid Option representation: ${t}`); }
  vec<T>(f: () => T): T[] { const n = this.u32(); const out: T[] = []; for (let i = 0; i < n; i++) out.push(f()); return out; }
}

/** Well-formed UTF-8 per Unicode Table 3-7 (no overlongs, no surrogates, max U+10FFFF). Independent of TextDecoder. */
function isUtf8(b: Uint8Array): boolean {
  for (let i = 0; i < b.length; ) {
    const c = b[i];
    if (c < 0x80) { i++; continue; }
    let n: number, lo = 0x80, hi = 0xbf;
    if (c >= 0xc2 && c <= 0xdf) n = 1;
    else if (c >= 0xe0 && c <= 0xef) { n = 2; if (c === 0xe0) lo = 0xa0; if (c === 0xed) hi = 0x9f; }
    else if (c >= 0xf0 && c <= 0xf4) { n = 3; if (c === 0xf0) lo = 0x90; if (c === 0xf4) hi = 0x8f; }
    else return false;
    if (i + n >= b.length) return false;
    if (b[i + 1] < lo || b[i + 1] > hi) return false;
    for (let k = 2; k <= n; k++) if (b[i + k] < 0x80 || b[i + k] > 0xbf) return false;
    i += n + 1;
  }
  return true;
}

const KEY_VARIANTS = 14; // state/mod.rs:131 enum Key: Uninitialized .. EditionMarkerV2
const KEY_METADATA_V1 = 4;
const MAX_NAME_LENGTH = 32, MAX_SYMBOL_LENGTH = 10, MAX_URI_LENGTH = 200, MAX_CREATOR_LIMIT = 5;

interface RefMetadata {
  key: number; updateAuthority: Uint8Array; mint: Uint8Array;
  data: { name: string; symbol: string; uri: string; sellerFeeBasisPoints: number; creators: { address: Uint8Array; verified: boolean; share: number }[] | null };
  primarySaleHappened: boolean; isMutable: boolean;
}

/** Borsh-decode Metadata through is_mutable (utils/metadata.rs:209-214). Throws BorshErr on anything Borsh refuses. */
function borshMetadataPrefix(b: Uint8Array): RefMetadata {
  const r = new Reader(b);
  const key = r.u8();
  if (key >= KEY_VARIANTS) throw new BorshErr("bad enum variant");
  const updateAuthority = r.pubkey(), mint = r.pubkey();
  const name = r.string(), symbol = r.string(), uri = r.string();
  const sellerFeeBasisPoints = r.u16();
  const creators = r.option(() => r.vec(() => ({ address: r.pubkey(), verified: r.bool(), share: r.u8() })));
  const primarySaleHappened = r.bool();
  const isMutable = r.bool();
  return { key, updateAuthority, mint, data: { name, symbol, uri, sellerFeeBasisPoints, creators }, primarySaleHappened, isMutable };
}

const utf8Len = (s: string) => new TextEncoder().encode(s).length;
const trimNul = (s: string) => s.replace(/\0+$/, "");

/** Reference view in the SDK's output shape: Borsh, then the documented SDK rules (key 4, MPL limits, trailing-NUL trim). */
function reference(b: Uint8Array): { updateAuthority: string; mint: string; name: string; symbol: string; uri: string; isMutable: boolean } | null {
  let m: RefMetadata;
  try { m = borshMetadataPrefix(b); } catch (e) { if (e instanceof BorshErr) return null; throw e; }
  if (m.key !== KEY_METADATA_V1) return null;
  if (utf8Len(m.data.name) > MAX_NAME_LENGTH || utf8Len(m.data.symbol) > MAX_SYMBOL_LENGTH || utf8Len(m.data.uri) > MAX_URI_LENGTH) return null;
  if (m.data.creators && m.data.creators.length > MAX_CREATOR_LIMIT) return null;
  return {
    updateAuthority: new PublicKey(m.updateAuthority).toBase58(), mint: new PublicKey(m.mint).toBase58(),
    name: trimNul(m.data.name), symbol: trimNul(m.data.symbol), uri: trimNul(m.data.uri), isMutable: m.isMutable,
  };
}

function sdk(b: Uint8Array) {
  const r = parseLpShareMetadataRecordV22(b);
  return r && { updateAuthority: r.updateAuthority.toBase58(), mint: r.mint.toBase58(), name: r.name, symbol: r.symbol, uri: r.uri, isMutable: r.isMutable };
}

// ---------- serializer (writes the struct; used only to build inputs) ----------
const enc = new TextEncoder();
const u32le = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, true); return b; };
const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((a, x) => a + x.length, 0)); let k = 0; for (const x of p) { o.set(x, k); k += x.length; } return o; };
interface Spec {
  key: number; ua: Uint8Array; mint: Uint8Array; name: Uint8Array; symbol: Uint8Array; uri: Uint8Array; fee: number;
  creatorsTag: number; creators: { address: Uint8Array; verified: number; share: number }[]; creatorsLenOverride?: number;
  primary: number; mutable: number; tail: Uint8Array;
}
function serialize(s: Spec): Uint8Array {
  const parts = [Uint8Array.of(s.key), s.ua, s.mint, u32le(s.name.length), s.name, u32le(s.symbol.length), s.symbol, u32le(s.uri.length), s.uri, Uint8Array.of(s.fee & 255, s.fee >> 8), Uint8Array.of(s.creatorsTag)];
  if (s.creatorsTag === 1) {
    parts.push(u32le(s.creatorsLenOverride ?? s.creators.length));
    for (const c of s.creators) parts.push(c.address, Uint8Array.of(c.verified, c.share));
  }
  parts.push(Uint8Array.of(s.primary, s.mutable), s.tail);
  return cat(...parts);
}

// ---------- seeded generator ----------
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
type R = () => number;
const int = (r: R, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
const pick = <T,>(r: R, xs: readonly T[]): T => xs[int(r, 0, xs.length - 1)];
const randBytes = (r: R, n: number) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = int(r, 0, 255); return b; };
const GLYPHS = ["a", "Z", "0", " ", "-", "é", "ß", "日", "本", "€", "🚀", "\u0000", "ı", "ﬁ", "\uFEFF"];

/** Valid UTF-8 string of at most maxBytes bytes; sometimes NUL-padded to exactly maxBytes like Metaplex puff_out_data_fields. */
function randStr(r: R, maxBytes: number): Uint8Array {
  const style = int(r, 0, 3);
  let s = "";
  const target = int(r, 0, maxBytes);
  if (style === 0) { while (utf8Len(s) < target) s += String.fromCharCode(int(r, 0x21, 0x7e)); }
  else { for (let i = 0; i < 64; i++) { const g = pick(r, GLYPHS); if (utf8Len(s + g) > target) break; s += g; } }
  let b = enc.encode(s);
  if (b.length > maxBytes) b = enc.encode(s.slice(0, 1)).length <= maxBytes ? enc.encode(s.slice(0, 1)) : new Uint8Array(0);
  if (style === 3 || r() < 0.3) { const p = new Uint8Array(maxBytes); p.set(b.subarray(0, maxBytes)); return p; } // NUL-padded
  return b.subarray(0, maxBytes);
}

function validSpec(r: R): Spec {
  const nCreators = int(r, 0, 5);
  const tailKind = int(r, 0, 2);
  const tail = tailKind === 0 ? new Uint8Array(0) : tailKind === 1 ? randBytes(r, int(r, 1, 80)) : new Uint8Array(int(r, 1, 300));
  return {
    key: KEY_METADATA_V1, ua: randBytes(r, 32), mint: randBytes(r, 32),
    name: randStr(r, MAX_NAME_LENGTH), symbol: randStr(r, MAX_SYMBOL_LENGTH), uri: randStr(r, MAX_URI_LENGTH), fee: int(r, 0, 65535),
    creatorsTag: r() < 0.5 ? 0 : 1,
    creators: Array.from({ length: nCreators }, () => ({ address: randBytes(r, 32), verified: int(r, 0, 1), share: int(r, 0, 255) })),
    primary: int(r, 0, 1), mutable: int(r, 0, 1), tail,
  };
}
const withCreators = (s: Spec): Spec => (s.creatorsTag === 1 ? s : { ...s, creators: [] });

/** One perturbation of a valid spec into the edges the goal lists (and the ones Borsh adds). */
function perturb(r: R, s0: Spec): { kind: string; bytes: Uint8Array } {
  const s = withCreators({ ...s0 });
  const kind = pick(r, ["is_mutable", "primary_sale", "creators_count", "creators_tag", "creator_verified", "key", "name_over", "symbol_over", "uri_over", "invalid_utf8", "len_past_end", "non_ascii_cut"] as const);
  switch (kind) {
    case "is_mutable": s.mutable = int(r, 2, 255); break;
    case "primary_sale": s.primary = int(r, 2, 255); break;
    case "creators_count": { const n = int(r, 0, 6); s.creatorsTag = 1; s.creators = Array.from({ length: n }, () => ({ address: randBytes(r, 32), verified: int(r, 0, 1), share: 0 })); break; }
    case "creators_tag": s.creatorsTag = int(r, 2, 255); break;
    case "creator_verified": s.creatorsTag = 1; s.creators = [{ address: randBytes(r, 32), verified: int(r, 2, 255), share: 1 }, ...s.creators.slice(0, 4)]; break;
    case "key": s.key = pick(r, [0, 1, 2, 3, 5, 6, 13, 14, 255]); break;
    case "name_over": s.name = new Uint8Array(MAX_NAME_LENGTH + int(r, 1, 3)).fill(0x41); break;
    case "symbol_over": s.symbol = new Uint8Array(MAX_SYMBOL_LENGTH + int(r, 1, 3)); break;
    case "uri_over": s.uri = new Uint8Array(MAX_URI_LENGTH + 1).fill(0x68); break;
    case "invalid_utf8": { const f = pick(r, ["name", "symbol", "uri"] as const); const bad = pick(r, [[0xff], [0xc3], [0xe6, 0x97], [0xed, 0xa0, 0x80], [0xc0, 0xaf]]); s[f] = cat(Uint8Array.of(0x41), Uint8Array.from(bad)); break; }
    case "len_past_end": { const b = serialize(s); const at = 65; new DataView(b.buffer).setUint32(at, int(r, 1, 32) + b.length, true); return { kind, bytes: b }; }
    case "non_ascii_cut": { const full = enc.encode("日本日本日本日本日本"); s.name = full.subarray(0, int(r, 1, full.length)); break; }
  }
  return { kind, bytes: serialize(s) };
}

function cmp(bytes: Uint8Array) {
  return { got: sdk(bytes), want: reference(bytes) };
}

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

// ---------- pinned devnet fixtures ----------
interface Fx { program: string; market: string; lpMint: string; metadata: string; owner: string; dataLen: number; dataBase64: string }
const FX: { slot: number; accounts: Fx[] } = JSON.parse(readFileSync(new URL("./fixtures/v22-lp-share-meta-devnet-20261211.json", import.meta.url), "utf8"));

describe("parseLpShareMetadataRecordV22 vs Borsh reference (Metaplex token-metadata@v1.14.0 struct order)", () => {
  it(`seeded valid records (N=${N}): identical output, never null`, () => {
    const r = rng(0x1a5e);
    const bad: string[] = [];
    let nul = 0, nonAscii = 0, withTail = 0, creatorsSome = 0;
    for (let i = 0; i < N; i++) {
      const s = validSpec(r);
      const b = serialize(withCreators(s));
      const { got, want } = cmp(b);
      if (want === null || JSON.stringify(got) !== JSON.stringify(want)) bad.push(`#${i} ${hex(b)}`);
      if (s.name.includes(0)) nul++;
      if (s.name.some((x) => x >= 0x80)) nonAscii++;
      if (s.tail.length) withTail++;
      if (s.creatorsTag === 1) creatorsSome++;
    }
    expect(bad.slice(0, 3)).toEqual([]);
    // the generator actually reaches the cases the goal names
    expect(Math.min(nul, nonAscii, withTail, creatorsSome)).toBeGreaterThan(N / 10);
  }, TIMEOUT);

  it(`seeded perturbed records (N=${N}): identical accept/reject and output`, () => {
    const r = rng(0xbad5eed);
    const bad: string[] = [];
    const seen = new Map<string, { n: number; null: number }>();
    for (let i = 0; i < N; i++) {
      const { kind, bytes } = perturb(r, validSpec(r));
      const { got, want } = cmp(bytes);
      const k = seen.get(kind) ?? { n: 0, null: 0 };
      k.n++; if (want === null) k.null++;
      seen.set(kind, k);
      if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${kind} #${i} sdk=${got ? "rec" : "null"} ref=${want ? "rec" : "null"} ${hex(bytes)}`);
    }
    const byKind: Record<string, number> = {};
    for (const x of bad) byKind[x.split(" ")[0]] = (byKind[x.split(" ")[0]] ?? 0) + 1;
    expect({ byKind, first: bad.slice(0, 2) }).toEqual({ byKind: {}, first: [] });
    expect(seen.size).toBe(12);
    for (const [k, v] of seen) if (k !== "creators_count" && k !== "non_ascii_cut") expect(v.null, k).toBe(v.n); // every other edge is a reject
  }, TIMEOUT);

  it("creators 0..6 x tag 0/1, is_mutable 0..2, primary 0..2: exhaustive small grid", () => {
    const r = rng(7);
    const base = validSpec(r);
    let rows = 0;
    for (const tag of [0, 1, 2]) for (let n = 0; n <= 6; n++) for (const mutable of [0, 1, 2]) for (const primary of [0, 1, 2]) for (const verified of [0, 1, 2]) {
      const s: Spec = { ...base, creatorsTag: tag, creators: tag === 1 ? Array.from({ length: n }, () => ({ address: new Uint8Array(32).fill(n), verified, share: 20 })) : [], mutable, primary };
      const b = serialize(s);
      const { got, want } = cmp(b);
      expect(got, `tag=${tag} n=${n} mut=${mutable} prim=${primary} ver=${verified}`).toEqual(want);
      const accept = tag <= 1 && (tag === 0 || n <= 5) && mutable <= 1 && primary <= 1 && (tag !== 1 || n === 0 || verified <= 1);
      expect(want !== null, `ref accept tag=${tag} n=${n} mut=${mutable} prim=${primary} ver=${verified}`).toBe(accept);
      rows++;
    }
    expect(rows).toBe(3 * 7 * 3 * 3 * 3);
  });

  it("every truncation point of seeded records and of every devnet fixture", () => {
    const r = rng(0x7c);
    const inputs: Uint8Array[] = FX.accounts.map((a) => new Uint8Array(Buffer.from(a.dataBase64, "base64")));
    for (let i = 0; i < 150; i++) inputs.push(serialize(withCreators(validSpec(r))));
    let rows = 0, accepted = 0;
    const bad: string[] = [];
    for (const full of inputs) {
      for (let cut = 0; cut <= full.length; cut++) {
        const b = full.subarray(0, cut);
        const { got, want } = cmp(b);
        if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`cut ${cut}/${full.length} ${hex(full)}`);
        rows++; if (want) accepted++;
      }
    }
    expect(bad.slice(0, 3)).toEqual([]);
    expect(accepted).toBeGreaterThan(0);
    expect(rows).toBeGreaterThan(10_000);
  }, TIMEOUT);

  it("reference isUtf8 agrees with WHATWG fatal decoding on 200k random short byte strings (the two specs define the same set)", () => {
    const r = rng(0x0f8);
    const fatal = new TextDecoder("utf-8", { fatal: true });
    let valid = 0;
    for (let i = 0; i < 200_000; i++) {
      const b = randBytes(r, int(r, 1, 5));
      if (r() < 0.5) b[0] = int(r, 0xc0, 0xf7);
      let ok = true;
      try { fatal.decode(b); } catch { ok = false; }
      expect(isUtf8(b), hex(b)).toBe(ok);
      if (ok) valid++;
    }
    expect(valid).toBeGreaterThan(1000);
  }, TIMEOUT);

  it("named NUL / non-ASCII cases", () => {
    const r = rng(11);
    const base = withCreators(validSpec(r));
    const cases: [string, Uint8Array][] = [
      ["NUL-padded ascii", cat(enc.encode("Percolator Earn X 1"), new Uint8Array(13))],
      ["all NUL", new Uint8Array(32)],
      ["embedded NUL kept", enc.encode("a\0b\0\0")],
      ["non-ascii exact 32 bytes", enc.encode("日本日本日本日本日本ab")],
      ["non-ascii 33 bytes", enc.encode("日本日本日本日本日本abc")],
      ["emoji + NUL pad", cat(enc.encode("🚀🚀"), new Uint8Array(24))],
      ["half a 3-byte char", enc.encode("日").subarray(0, 2)],
      ["lone continuation", Uint8Array.of(0x80)],
      ["overlong slash", Uint8Array.of(0xc0, 0xaf)],
      ["UTF-16 surrogate", Uint8Array.of(0xed, 0xa0, 0x80)],
      ["U+FFFD literal ok", enc.encode("�")],
      ["leading BOM kept (String::from_utf8 keeps U+FEFF)", cat(Uint8Array.of(0xef, 0xbb, 0xbf), enc.encode("pEARN"))],
      ["BOM only", Uint8Array.of(0xef, 0xbb, 0xbf)],
      ["BOM pushes 30 ascii to 33 bytes", cat(Uint8Array.of(0xef, 0xbb, 0xbf), new Uint8Array(30).fill(0x41))],
      ["max scalar U+10FFFF", Uint8Array.of(0xf4, 0x8f, 0xbf, 0xbf)],
      ["above U+10FFFF", Uint8Array.of(0xf4, 0x90, 0x80, 0x80)],
    ];
    for (const [label, name] of cases) {
      const { got, want } = cmp(serialize({ ...base, name }));
      expect(got, label).toEqual(want);
    }
  });

  it(`pinned devnet LP-share records (${FX.accounts.length}, slot ${FX.slot}): SDK == reference == lpShareIdentityV22`, () => {
    expect(FX.accounts.length).toBeGreaterThanOrEqual(3);
    for (const a of FX.accounts) {
      const b = new Uint8Array(Buffer.from(a.dataBase64, "base64"));
      expect(a.owner).toBe(METAPLEX_TOKEN_METADATA_PROGRAM_ID_V22.toBase58());
      expect(b.length).toBe(a.dataLen);
      const [pda] = PublicKey.findProgramAddressSync([enc.encode("metadata"), METAPLEX_TOKEN_METADATA_PROGRAM_ID_V22.toBytes(), new PublicKey(a.lpMint).toBytes()], METAPLEX_TOKEN_METADATA_PROGRAM_ID_V22);
      expect(pda.toBase58()).toBe(a.metadata);
      const { got, want } = cmp(b);
      expect(want).not.toBeNull();
      expect(got).toEqual(want);
      expect(got!.mint).toBe(a.lpMint);
      const ticker = got!.symbol === "pEARN" ? "" : got!.symbol.slice(2);
      const id = lpShareIdentityV22(new PublicKey(a.market), ticker, LP_SHARE_URI_BASE_DEVNET_V22);
      expect({ name: got!.name, symbol: got!.symbol, uri: got!.uri, isMutable: got!.isMutable }).toEqual({ name: id.name, symbol: id.symbol, uri: id.uri, isMutable: !id.ticker });
    }
  });
});

describe("lpShareIdentityV22 fits Metaplex limits for every ticker length 1..8", () => {
  it("random + extreme tickers of each length, random markets, both uri bases: name<=32, symbol<=10, uri<=200 bytes, round-trips", () => {
    const r = rng(0x1d);
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let rows = 0;
    const tickers: string[] = [""];
    for (let len = 1; len <= 8; len++) {
      for (const c of ["A", "Z", "0", "9", "W", "M"]) tickers.push(c.repeat(len));
      for (let i = 0; i < 60; i++) tickers.push(Array.from({ length: len }, () => pick(r, [...A])).join(""));
    }
    for (const sym of ["1000pepe", "$wif-2", "日本", "ßtraße", "ﬁsh", "BTC/USD-PERP", "a".repeat(40)]) tickers.push(lpShareTickerFromSymbolV22(sym));
    const markets = [new PublicKey(new Uint8Array(32)), new PublicKey(new Uint8Array(32).fill(255)), ...Array.from({ length: 20 }, () => new PublicKey(randBytes(r, 32)))];
    for (const t of tickers) {
      expect(t === "" || isLpShareTickerV22(t), t).toBe(true);
      for (const m of markets) for (const base of [LP_SHARE_URI_BASE_DEVNET_V22, LP_SHARE_URI_BASE_MAINNET_V22]) {
        const id = lpShareIdentityV22(m, t, base);
        expect(utf8Len(id.name)).toBeLessThanOrEqual(MAX_NAME_LENGTH);
        expect(utf8Len(id.symbol)).toBeLessThanOrEqual(MAX_SYMBOL_LENGTH);
        expect(utf8Len(id.uri)).toBeLessThanOrEqual(MAX_URI_LENGTH);
        // Metaplex puffs name/symbol/uri with NULs to the max length (program utils `puff_out_data_fields`); both readers recover the identity.
        const pad = (s: string, n: number) => { const p = new Uint8Array(n); p.set(enc.encode(s)); return p; };
        const b = serialize({ key: 4, ua: randBytes(r, 32), mint: randBytes(r, 32), name: pad(id.name, 32), symbol: pad(id.symbol, 10), uri: pad(id.uri, 200), fee: 0, creatorsTag: 0, creators: [], primary: 0, mutable: id.ticker ? 0 : 1, tail: Uint8Array.of(0, 0, 0, 0, 0, 0) });
        const { got, want } = cmp(b);
        expect(got).toEqual(want);
        expect(got).toMatchObject({ name: id.name, symbol: id.symbol, uri: id.uri, isMutable: !id.ticker });
        rows++;
      }
    }
    expect(rows).toBe(tickers.length * markets.length * 2);
  }, TIMEOUT);
});
