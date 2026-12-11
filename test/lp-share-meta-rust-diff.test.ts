/**
 * Differential test: LP / Earn share token identity (tag 122 `InitLpShareMetadata`), SDK `src/abi/v22-lp-share.ts` vs the wrapper.
 *
 * Source of truth: percolator-prog c7442467 `src/lp_share_meta_v22.rs` (transcribed below, byte for byte, as `rs*`):
 *   - constants      :38 LP_SHARE_NAME_PREFIX, :40 NAME_MARKET_CHARS, :44 GENERIC_SYMBOL, :47 TICKER_NAME_PREFIX,
 *                    :49 TICKER_NAME_MARKET_CHARS, :51 SYMBOL_PREFIX, :53 TICKER_MAX, :56-58 MPL limits,
 *                    :69 / :75 uri bases, :82 LP_SHARE_URI_PATH, :100 MPL_IX_CREATE, :105 MPL_KEY_METADATA_V1, :107 B58 alphabet
 *   - base58_encode  :111-140
 *   - ticker_ok      :143-147
 *   - generic_name   :150-156, ticker_name :160-171, ticker_symbol :174-182, share_uri_with_base :190-197,
 *                    share_identity :201-207 (handler: src/v16_program.rs:41528 `meta::share_identity(&registry.market_group, ticker)`)
 *   - create data    :209-234 (push_str / push_data_v2 / create_metadata_v3_data)
 *   - record reader  :321-386 (take / take_str / the parse half of record_state; its canonical_generic classification
 *                    :375-383 has no SDK counterpart and is not compared)
 *
 * The SDK side is the code under test; nothing below builds an expected value from an SDK helper.
 */
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  LP_SHARE_URI_BASE_DEVNET_V22,
  LP_SHARE_URI_BASE_MAINNET_V22,
  MPL_MAX_NAME_LEN_V22,
  MPL_MAX_SYMBOL_LEN_V22,
  MPL_MAX_URI_LEN_V22,
  isLpShareTickerV22,
  lpShareIdentityV22,
  lpShareTickerFromSymbolV22,
  parseLpShareMetadataRecordV22,
} from "../src/abi/v22-lp-share.js";

// ---------------------------------------------------------------------------------------------------------------------
// Rust transcription (lp_share_meta_v22.rs @ c7442467). Bytes in, bytes out.
// ---------------------------------------------------------------------------------------------------------------------
const enc = new TextEncoder();
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const RS_NAME_PREFIX = ascii("Percolator Earn Share "); // :38 (22 bytes)
const RS_NAME_MARKET_CHARS = 8; // :40
const RS_GENERIC_SYMBOL = ascii("pEARN"); // :44
const RS_TICKER_NAME_PREFIX = ascii("Percolator Earn "); // :47 (16 bytes)
const RS_TICKER_NAME_MARKET_CHARS = 6; // :49
const RS_SYMBOL_PREFIX = ascii("pe"); // :51
const RS_TICKER_MAX = 8; // :53
const RS_MPL_MAX_NAME_LEN = 32, RS_MPL_MAX_SYMBOL_LEN = 10, RS_MPL_MAX_URI_LEN = 200; // :56-58
const RS_URI_BASE_DEVNET = "https://play.percolator.trade"; // :69
const RS_URI_BASE_MAINNET = "https://percolator.trade"; // :75
const RS_URI_PATH = "/api/earn-share/"; // :82
const RS_MPL_KEY_METADATA_V1 = 4; // :105
const RS_MPL_IX_CREATE_METADATA_ACCOUNT_V3 = 33; // :100
const RS_B58 = ascii("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"); // :107

const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
};
const eqBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** :111-140 `base58_encode` -> (out[44], k). Returns out[..k] plus the full 44-byte buffer (the name slices `b58[..8]` of it). */
function rsBase58Encode(key: Uint8Array): { out: Uint8Array; k: number } {
  const digits = new Uint8Array(45);
  let len = 0;
  for (const byte of key) {
    let carry = byte;
    let i = 0;
    while (i < len) {
      carry += digits[i] << 8;
      digits[i] = carry % 58;
      carry = Math.floor(carry / 58);
      i++;
    }
    while (carry > 0) {
      digits[len] = carry % 58;
      carry = Math.floor(carry / 58);
      len++;
    }
  }
  let zeros = 0;
  while (zeros < key.length && key[zeros] === 0) zeros++;
  const out = new Uint8Array(44).fill(0x31); // b'1'
  let k = zeros;
  let d = len;
  while (d > 0) {
    d--;
    out[k] = RS_B58[digits[d]];
    k++;
  }
  return { out, k };
}

/** :143-147 */
function rsTickerOk(t: Uint8Array): boolean {
  return t.length !== 0 && t.length <= RS_TICKER_MAX && t.every((c) => (c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39));
}
/** :150-156 */
function rsGenericName(market: Uint8Array): Uint8Array {
  return cat(RS_NAME_PREFIX, rsBase58Encode(market).out.subarray(0, RS_NAME_MARKET_CHARS));
}
/** :160-171 */
function rsTickerName(market: Uint8Array, t: Uint8Array): Uint8Array | null {
  if (!rsTickerOk(t)) return null;
  return cat(RS_TICKER_NAME_PREFIX, t, ascii(" "), rsBase58Encode(market).out.subarray(0, RS_TICKER_NAME_MARKET_CHARS));
}
/** :174-182 */
function rsTickerSymbol(t: Uint8Array): Uint8Array | null {
  if (!rsTickerOk(t)) return null;
  return cat(RS_SYMBOL_PREFIX, t);
}
/** :190-197 */
function rsShareUriWithBase(base: string, market: Uint8Array): Uint8Array {
  const { out, k } = rsBase58Encode(market);
  return cat(enc.encode(base), enc.encode(RS_URI_PATH), out.subarray(0, k));
}
/** :201-207, with the build's base passed explicitly (share_uri = share_uri_with_base(LP_SHARE_URI_BASE, _)). */
function rsShareIdentity(market: Uint8Array, t: Uint8Array, base: string): [Uint8Array, Uint8Array, Uint8Array] | null {
  const uri = rsShareUriWithBase(base, market);
  if (t.length === 0) return [rsGenericName(market), RS_GENERIC_SYMBOL, uri];
  const name = rsTickerName(market, t);
  const sym = rsTickerSymbol(t);
  if (!name || !sym) return null;
  return [name, sym, uri];
}
/** :209-234 */
const rsPushStr = (s: Uint8Array) => cat(Uint8Array.of(s.length & 0xff, (s.length >>> 8) & 0xff, (s.length >>> 16) & 0xff, s.length >>> 24), s);
function rsCreateMetadataV3Data(name: Uint8Array, symbol: Uint8Array, uri: Uint8Array, isMutable: boolean): Uint8Array {
  return cat(Uint8Array.of(RS_MPL_IX_CREATE_METADATA_ACCOUNT_V3), rsPushStr(name), rsPushStr(symbol), rsPushStr(uri), Uint8Array.of(0, 0, 0, 0, 0), Uint8Array.of(isMutable ? 1 : 0, 0));
}

/** :321-386 record reader: the parse half of `record_state` (registry / mint comparison factored out: both sides read them raw). */
type RsRecord = { ua: Uint8Array; mint: Uint8Array; name: Uint8Array; symbol: Uint8Array; uri: Uint8Array; fee: Uint8Array; hasCreators: boolean; isMutable: boolean };
function rsParseRecord(data: Uint8Array): RsRecord | null {
  let o = 0;
  const take = (n: number): Uint8Array | null => {
    const end = o + n;
    if (end > data.length) return null;
    const s = data.subarray(o, end);
    o = end;
    return s;
  };
  const takeStr = (max: number): Uint8Array | null => {
    const l = take(4);
    if (!l) return null;
    const n = (l[0] | (l[1] << 8) | (l[2] << 16) | (l[3] << 24)) >>> 0;
    if (n > max) return null;
    const s = take(n);
    if (!s) return null;
    let end = s.length;
    while (end > 0 && s[end - 1] === 0) end--; // rposition(|b| *b != 0) + 1, else 0
    return s.subarray(0, end);
  };
  const k = take(1);
  if (!k || k[0] !== RS_MPL_KEY_METADATA_V1) return null;
  const ua = take(32), mint = take(32);
  if (!ua || !mint) return null;
  const name = takeStr(RS_MPL_MAX_NAME_LEN);
  if (!name) return null;
  const symbol = takeStr(RS_MPL_MAX_SYMBOL_LEN);
  if (!symbol) return null;
  const uri = takeStr(RS_MPL_MAX_URI_LEN);
  if (!uri) return null;
  const fee = take(2);
  if (!fee) return null;
  const hc = take(1);
  if (!hc) return null;
  let hasCreators: boolean;
  if (hc[0] === 0) hasCreators = false;
  else if (hc[0] === 1) {
    const nl = take(4);
    if (!nl) return null;
    const n = (nl[0] | (nl[1] << 8) | (nl[2] << 16) | (nl[3] << 24)) >>> 0;
    if (n > 5) return null;
    if (!take(n * 34)) return null;
    hasCreators = true;
  } else return null;
  if (!take(1)) return null; // primary_sale_happened
  const im = take(1);
  if (!im) return null;
  if (im[0] !== 0 && im[0] !== 1) return null;
  return { ua, mint, name, symbol, uri, fee, hasCreators, isMutable: im[0] === 1 };
}

/**
 * A Metaplex `MetadataV1` account as Metaplex writes it from `CreateMetadataAccountV3` data (key, update authority, mint, then the
 * DataV2 strings and tail), shaped like the Rust test helper `rec` (:585-605): optional NUL padding of each string (older Metaplex),
 * 0..5 creators, primary sale, is_mutable, trailing bytes.
 */
function record(ua: Uint8Array, mint: Uint8Array, name: Uint8Array, symbol: Uint8Array, uri: Uint8Array, o: { pad?: [number, number, number]; fee?: number; creators?: number; mutable?: number; tail?: number } = {}): Uint8Array {
  const [pn, ps, pu] = o.pad ?? [0, 0, 0];
  const c = o.creators ?? 0;
  const fee = o.fee ?? 0;
  return cat(
    Uint8Array.of(RS_MPL_KEY_METADATA_V1),
    ua,
    mint,
    rsPushStr(cat(name, new Uint8Array(pn))),
    rsPushStr(cat(symbol, new Uint8Array(ps))),
    rsPushStr(cat(uri, new Uint8Array(pu))),
    Uint8Array.of(fee & 0xff, fee >>> 8),
    c === 0 ? Uint8Array.of(0) : cat(Uint8Array.of(1, c, 0, 0, 0), new Uint8Array(c * 34).fill(7)),
    Uint8Array.of(0, o.mutable ?? 1),
    new Uint8Array(o.tail ?? 60),
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Corpus
// ---------------------------------------------------------------------------------------------------------------------
let st = 0x9e3779b97f4a7c15n;
const M64 = (1n << 64n) - 1n;
function rnd(): number {
  st ^= (st << 13n) & M64;
  st ^= st >> 7n;
  st ^= (st << 17n) & M64;
  return Number(st & 0xffffffffn);
}
const pick = <T,>(xs: readonly T[]): T => xs[rnd() % xs.length];

const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const DIGIT = "0123456789";
const PUNCT = [" ", "-", "_", ".", "$", "/", "\0", "\n", "\t", "+", "@", "[", "`", "{", ":", "\u007f"];
const NON_ASCII = ["Ö", "ß", "ı", "ſ", "ﬁ", "日", "本", "É", "Ａ", "０", "١", " ", "​", "İ", "Ω", "\ud800", "\udfff"];
const EMOJI = ["🚀", "🐸", "💎", "👍🏽", "🇺🇸", "🔥", "🙂"];
const ALPHABETS = [UPPER, UPPER + DIGIT, LOWER, DIGIT, UPPER + LOWER + DIGIT];

/** >= 5k raw symbols / tickers: fixed edge cases, then mixed random strings of length 0..14. */
function corpus(): string[] {
  const out: string[] = [
    "", "A", "Z", "0", "9", "SOL", "USDC", "BURNIE", "1000PEPE", "ABCDEFGH", "99999999", "ABCDEFGHI", "123456789",
    "sol", "Sol", "SO L", "SOL ", " SOL", "SOL-", "SO.L", "$SOL", "SOL\0", "SÖL", "USDC\n", "\nUSDC", "日本", "🚀", "SOL🚀",
    "1000pepe", "$wif-2", "ß", "STRASSE", "ﬁ", "ıSOL", "ſOL", "ＡＢＣ", "０", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  ];
  for (let len = 1; len <= 12; len++) for (const a of ALPHABETS) for (let r = 0; r < 20; r++) out.push(Array.from({ length: len }, () => pick([...a])).join(""));
  while (out.length < 6_000) {
    const len = rnd() % 15;
    let s = "";
    for (let i = 0; i < len; i++) {
      const cls = rnd() % 10;
      s += cls < 3 ? pick([...UPPER]) : cls < 5 ? pick([...DIGIT]) : cls < 7 ? pick([...LOWER]) : cls < 8 ? pick(PUNCT) : cls < 9 ? pick(NON_ASCII) : pick(EMOJI);
    }
    out.push(s);
  }
  return out;
}

/** Market keys: all-zero, all-0xff, 1..31 leading zero bytes (short base58, the `[b'1'; 44]` fill path), small values, random. */
function markets(): Uint8Array[] {
  const out: Uint8Array[] = [new Uint8Array(32), new Uint8Array(32).fill(0xff), new Uint8Array(32).fill(0xaa), new Uint8Array(32).fill(0x55)];
  for (let z = 1; z <= 31; z++) {
    const k = new Uint8Array(32).fill(0xab);
    k.fill(0, 0, z);
    out.push(k);
  }
  for (const v of [1, 57, 58, 255]) {
    const k = new Uint8Array(32);
    k[31] = v;
    out.push(k);
  }
  while (out.length < 400) out.push(Uint8Array.from({ length: 32 }, () => rnd() & 0xff));
  return out;
}

const SYMBOLS = corpus();
const MARKETS = markets();
const BASES = [
  [LP_SHARE_URI_BASE_DEVNET_V22, RS_URI_BASE_DEVNET],
  [LP_SHARE_URI_BASE_MAINNET_V22, RS_URI_BASE_MAINNET],
] as const;

// ---------------------------------------------------------------------------------------------------------------------
describe("LP share metadata: SDK v22-lp-share.ts vs lp_share_meta_v22.rs @ c7442467", () => {
  it("constants: uri bases, Metaplex limits", () => {
    expect([LP_SHARE_URI_BASE_DEVNET_V22, LP_SHARE_URI_BASE_MAINNET_V22]).toEqual([RS_URI_BASE_DEVNET, RS_URI_BASE_MAINNET]);
    expect([MPL_MAX_NAME_LEN_V22, MPL_MAX_SYMBOL_LEN_V22, MPL_MAX_URI_LEN_V22]).toEqual([RS_MPL_MAX_NAME_LEN, RS_MPL_MAX_SYMBOL_LEN, RS_MPL_MAX_URI_LEN]);
  });

  it("the Rust base58 transcription equals PublicKey#toBase58 for every market (so the name fragment is what explorers show)", () => {
    const bad: string[] = [];
    for (const m of MARKETS) {
      const { out, k } = rsBase58Encode(m);
      const want = new PublicKey(m).toBase58();
      if (new TextDecoder().decode(out.subarray(0, k)) !== want) bad.push(want);
    }
    expect(bad).toEqual([]);
  }, 60_000);

  it(`ticker check: isLpShareTickerV22(s) === ticker_ok(utf8(s)) on ${SYMBOLS.length} inputs, and every single byte`, () => {
    expect(SYMBOLS.length).toBeGreaterThanOrEqual(5_000);
    const bad: string[] = [];
    for (const s of SYMBOLS) if (isLpShareTickerV22(s) !== rsTickerOk(enc.encode(s))) bad.push(JSON.stringify(s));
    for (let b = 0; b < 256; b++) {
      const s = String.fromCharCode(b);
      // a byte >= 0x80 is not one UTF-8 char; compare the program on the raw byte with the SDK on the latin-1 char (both refuse)
      if (isLpShareTickerV22(s) !== rsTickerOk(Uint8Array.of(b))) bad.push(`byte ${b}`);
    }
    expect(bad).toEqual([]);
    // sanity: both sides accept something and refuse something in this corpus
    expect(SYMBOLS.filter((s) => rsTickerOk(enc.encode(s))).length).toBeGreaterThan(500);
    expect(SYMBOLS.filter((s) => !rsTickerOk(enc.encode(s))).length).toBeGreaterThan(2_000);
  }, 60_000);

  it(`name / symbol / uri bytes: lpShareIdentityV22 vs share_identity, raw inputs and derived tickers, both builds`, () => {
    let compared = 0, refused = 0, tickerForm = 0, generic = 0;
    const bad: string[] = [];
    SYMBOLS.forEach((raw, i) => {
      const m = MARKETS[i % MARKETS.length];
      const pk = new PublicKey(m);
      const [sdkBase, rsBase] = BASES[i & 1];
      for (const t of [raw, lpShareTickerFromSymbolV22(raw)]) {
        const want = rsShareIdentity(m, enc.encode(t), rsBase);
        let got: ReturnType<typeof lpShareIdentityV22> | null;
        try {
          got = lpShareIdentityV22(pk, t, sdkBase);
        } catch {
          got = null;
        }
        compared++;
        if (want === null || got === null) {
          if ((want === null) !== (got === null)) bad.push(`refusal differs for ${JSON.stringify(t)}: rust ${want === null}, sdk ${got === null}`);
          refused++;
          continue;
        }
        const [n, s, u] = want;
        if (!eqBytes(enc.encode(got.name), n)) bad.push(`name ${JSON.stringify(t)}: ${got.name}`);
        if (!eqBytes(enc.encode(got.symbol), s)) bad.push(`symbol ${JSON.stringify(t)}: ${got.symbol}`);
        if (!eqBytes(enc.encode(got.uri), u)) bad.push(`uri ${JSON.stringify(t)}: ${got.uri}`);
        // ticker flag = the record's mutability (:225-226: generic mutable, ticker immutable)
        if (got.ticker !== (t.length !== 0)) bad.push(`ticker flag ${JSON.stringify(t)}`);
        if (n.length > RS_MPL_MAX_NAME_LEN || s.length > RS_MPL_MAX_SYMBOL_LEN || u.length > RS_MPL_MAX_URI_LEN) bad.push(`over limit ${JSON.stringify(t)}`);
        if (t.length === 0) generic++;
        else tickerForm++;
      }
      // the client derivation never produces something the program refuses
      const d = lpShareTickerFromSymbolV22(raw);
      if (d !== "" && !rsTickerOk(enc.encode(d))) bad.push(`derived ticker refused: ${JSON.stringify(raw)} -> ${JSON.stringify(d)}`);
    });
    expect(bad).toEqual([]);
    expect(compared).toBeGreaterThanOrEqual(10_000);
    expect(refused).toBeGreaterThan(1_000);
    expect(tickerForm).toBeGreaterThan(3_000);
    expect(generic).toBeGreaterThan(100);
  }, 60_000);

  it("the identity is also byte-equal over every market key at the extremes of the ticker range", () => {
    const bad: string[] = [];
    for (const m of MARKETS) {
      for (const t of ["", "A", "ABCDEFGH", "99999999"]) {
        for (const [sdkBase, rsBase] of BASES) {
          const [n, s, u] = rsShareIdentity(m, enc.encode(t), rsBase)!;
          const got = lpShareIdentityV22(new PublicKey(m), t, sdkBase);
          if (!eqBytes(enc.encode(got.name), n) || !eqBytes(enc.encode(got.symbol), s) || !eqBytes(enc.encode(got.uri), u)) bad.push(`${new PublicKey(m).toBase58()} ${t}`);
        }
      }
    }
    expect(bad).toEqual([]);
  }, 60_000);

  it("a Metaplex record built from the Rust output parses in the SDK to the same name / symbol / uri / mutability the program reads", () => {
    const bad: string[] = [];
    let n = 0;
    SYMBOLS.forEach((raw, i) => {
      const t = enc.encode(lpShareTickerFromSymbolV22(raw));
      const m = MARKETS[i % MARKETS.length];
      const [name, symbol, uri] = rsShareIdentity(m, t, BASES[i & 1][1])!;
      // the record carries exactly what create_metadata_v3_data hands Metaplex; mutability is the form's (:225-226)
      const mutable = t.length === 0 ? 1 : 0;
      const cdata = rsCreateMetadataV3Data(name, symbol, uri, mutable === 1);
      // Metaplex stores the DataV2 strings of the CPI data: read them back out of `cdata` and build the record from those
      let co = 1;
      const field = () => {
        const l = cdata[co] | (cdata[co + 1] << 8) | (cdata[co + 2] << 16) | (cdata[co + 3] << 24);
        const f = cdata.subarray(co + 4, co + 4 + l);
        co += 4 + l;
        return f;
      };
      const [cn, cs, cu] = [field(), field(), field()];
      if (cdata[0] !== 33 || cdata[co + 5] !== mutable || co + 7 !== cdata.length) bad.push(`create data ${i}`);
      const ua = Uint8Array.from({ length: 32 }, () => rnd() & 0xff);
      const mint = Uint8Array.from({ length: 32 }, () => rnd() & 0xff);
      const pad: [number, number, number] =
        i % 3 === 0 ? [0, 0, 0] : [RS_MPL_MAX_NAME_LEN - name.length, RS_MPL_MAX_SYMBOL_LEN - symbol.length, RS_MPL_MAX_URI_LEN - uri.length];
      const rec = record(ua, mint, cn, cs, cu, { pad, creators: i % 6, mutable: i % 7 === 0 ? 1 - mutable : mutable, tail: i % 61 });
      const r = rsParseRecord(rec);
      const p = parseLpShareMetadataRecordV22(rec);
      n++;
      if (!r || !p) {
        bad.push(`parse ${i}: rust ${!!r} sdk ${!!p}`);
        return;
      }
      if (!eqBytes(r.name, name) || !eqBytes(r.symbol, symbol) || !eqBytes(r.uri, uri)) bad.push(`rust read-back ${i}`);
      if (!eqBytes(enc.encode(p.name), r.name) || !eqBytes(enc.encode(p.symbol), r.symbol) || !eqBytes(enc.encode(p.uri), r.uri)) bad.push(`sdk strings ${i}`);
      if (p.isMutable !== r.isMutable) bad.push(`mutable ${i}`);
      if (!eqBytes(p.updateAuthority.toBytes(), r.ua) || !eqBytes(p.mint.toBytes(), r.mint)) bad.push(`keys ${i}`);
    });
    expect(bad).toEqual([]);
    expect(n).toBeGreaterThanOrEqual(5_000);
  }, 60_000);

  it("record accept / refuse agrees with the program's parser on every truncation and on random byte mutations", () => {
    const bad: string[] = [];
    let accepted = 0, refused = 0;
    for (let i = 0; i < 40; i++) {
      const m = MARKETS[i];
      const [name, symbol, uri] = rsShareIdentity(m, enc.encode(i % 2 ? "" : "1000PEPE"), RS_URI_BASE_DEVNET)!;
      const full = record(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2), name, symbol, uri, { creators: i % 6, tail: 0 });
      for (let k = 0; k <= full.length; k++) {
        const d = full.subarray(0, k);
        const r = rsParseRecord(d), p = parseLpShareMetadataRecordV22(d);
        if (!!r !== !!p) bad.push(`trunc ${i}/${k}`);
        r ? accepted++ : refused++;
      }
      for (let j = 0; j < 150; j++) {
        const d = full.slice();
        const hits = 1 + (rnd() % 3);
        for (let h = 0; h < hits; h++) {
          // aim at the structural bytes most of the time: key, the three length words, creators tag / count, is_mutable
          const ct = 79 + name.length + symbol.length + uri.length; // creators option tag (then its u32 count when 1)
          const structural = [0, 65, 66, 67, 68, 69 + name.length, 73 + name.length + symbol.length, ct, ct + 1, full.length - 2, full.length - 1];
          const at = rnd() % 2 ? pick(structural) : rnd() % d.length;
          d[at] = rnd() % 3 ? rnd() & 0xff : pick([0, 1, 2, 4, 5, 6, 0xff]);
        }
        const r = rsParseRecord(d), p = parseLpShareMetadataRecordV22(d);
        if (!!r !== !!p) bad.push(`mut ${i}/${j}`);
        else if (r && p) {
          if (p.isMutable !== r.isMutable) bad.push(`mut-flag ${i}/${j}`);
          // strings: the SDK decodes UTF-8 non-fatally; compare where the program's bytes are valid UTF-8
          for (const [a, b] of [[p.name, r.name], [p.symbol, r.symbol], [p.uri, r.uri]] as const) {
            let valid = true;
            try {
              new TextDecoder("utf-8", { fatal: true }).decode(b);
            } catch {
              valid = false;
            }
            if (valid && !eqBytes(enc.encode(a), b)) bad.push(`mut-str ${i}/${j}`);
          }
        }
        r ? accepted++ : refused++;
      }
    }
    expect(bad).toEqual([]);
    expect(accepted).toBeGreaterThan(500);
    expect(refused).toBeGreaterThan(5_000);
  }, 60_000);
});
