/**
 * Tag 122 `InitLpShareMetadata`: SDK ticker rule, wire and ticker-form account tail vs percolator-prog
 * `feat/v22-rc23-2026-10-22` @ b7d02011 (`git show b7d02011:<file>`).
 *
 * Why: the SDK refuses a ticker client-side (`isLpShareTickerV22`, `buildInitLpShareMetadataIxV22`). If its rule were
 * looser than the program's, the app would send a transaction the wrapper refuses; if stricter, a creator could never
 * set a ticker the program allows. The older diffs (`v22-lp-share-ix-rust-diff`, `lp-share-meta-ix-rust-diff`) pin
 * PDAs and account flags but test the ticker at only a few points; this file pins the rule at every boundary.
 *
 * Rust references (b7d02011):
 *   src/lp_share_meta_v22.rs
 *     :53       LP_SHARE_TICKER_MAX = 8
 *     :90       LP_SHARE_META_PAYER_SEED = b"lp_share_meta_payer"
 *     :143-147  ticker_ok: !is_empty && len <= 8 && every byte is_ascii_uppercase || is_ascii_digit (bytes, not chars)
 *   src/v16_program.rs
 *     :680      TAG_INIT_LP_SHARE_METADATA = 122
 *     :11526-11535  decode `[122][n u8]`, n > 8 -> InvalidInstructionData, then n raw bytes (short data -> InvalidInstructionData, read_u8 :12948)
 *     :18532-18538  dispatch passes ticker[..min(n, 8)]; n == 0 -> empty slice -> generic form
 *     :43507-43511  meta-payer PDA = find_program_address([LP_SHARE_META_PAYER_SEED, mint_ai.key], program_id); expect_key
 *     :43514-43527  n > 0: ticker_ok else InvalidInstruction; [7] = market: expect_key(registry.market_group) + expect_owner(program),
 *                   no signer / writable check; [8] = marketauth: expect_signer, key == cfg.marketauth, no writable check
 *   Helpers :48326 expect_signer, :48333 expect_writable, :48340 expect_owner, :57410 expect_key.
 *
 * The ACCEPT table below is the output of the program's own `ticker_ok` (lines :53 and :143-147 copied verbatim into a
 * standalone rustc harness): every byte value at length 1, and 'A' * n for n = 0..=10.
 */
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { buildInitLpShareMetadataIxV22, deriveLpShareMetaPayerPdaV22 } from "../src/solana/v22-lp-share.js";
import { isLpShareTickerV22, LP_SHARE_TICKER_MAX_V22 } from "../src/abi/v22-lp-share.js";
import { encodeInitLpShareMetadataV22 } from "../src/abi/v22-wire.js";

/** rustc output of `ticker_ok(&[b])` for b in 0..=255: the accepted byte values ('0'-'9', 'A'-'Z'). */
const RUST_ACCEPT_1 = new Set([48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90]);
/** rustc output of `ticker_ok(&[b'A'; n])` for n = 0..=10. */
const RUST_LEN = [false, true, true, true, true, true, true, true, true, false, false];

/** Port of ticker_ok (:143-147) over BYTES, used for strings whose UTF-8 form is not a single byte per char. */
const rustTickerOk = (bytes: Uint8Array) =>
  bytes.length > 0 && bytes.length <= 8 && bytes.every((c) => (c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39));

/** Model of the program's decode (:11526-11535) + dispatch (:18532-18538) + named check (:43514-43517). */
function programTicker(data: Uint8Array): { ok: true; ticker: Uint8Array } | { ok: false; err: string } {
  if (data[0] !== 122) return { ok: false, err: "tag" };
  if (data.length < 2) return { ok: false, err: "InvalidInstructionData" };
  const n = data[1];
  if (n > 8) return { ok: false, err: "InvalidInstructionData" };
  if (data.length < 2 + n) return { ok: false, err: "InvalidInstructionData" };
  const ticker = Uint8Array.from(data.subarray(2, 2 + Math.min(n, 8)));
  if (ticker.length > 0 && !rustTickerOk(ticker)) return { ok: false, err: "InvalidInstruction" };
  return { ok: true, ticker };
}

const kp = (i: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? i : (i * 31 + j) & 0xff)));
const PROGRAM = kp(7);
const MARKET = kp(11);
const PAYER = kp(13);
const AUTH = kp(17);

function build(ticker: string, marketauth: PublicKey | undefined = AUTH) {
  return buildInitLpShareMetadataIxV22({ programId: PROGRAM, market: MARKET, payer: PAYER, ticker, marketauth });
}

/** SDK verdict: true = builder returns an ix, false = it throws. */
function sdkBuilds(ticker: string): boolean {
  try {
    build(ticker);
    return true;
  } catch {
    return false;
  }
}

describe("tag 122 ticker rule == prog ticker_ok (lp_share_meta_v22.rs:143-147)", () => {
  it("the rustc table is the A-Z 0-9 set and 1..=8 (self-check of the pinned oracle)", () => {
    expect(RUST_ACCEPT_1.size).toBe(36);
    for (let b = 0; b < 256; b++) expect(rustTickerOk(Uint8Array.of(b)), `byte ${b}`).toBe(RUST_ACCEPT_1.has(b));
    RUST_LEN.forEach((ok, n) => expect(rustTickerOk(new Uint8Array(n).fill(0x41)), `len ${n}`).toBe(ok));
    expect(LP_SHARE_TICKER_MAX_V22).toBe(8);
  });

  it("every single char code 0..=255 (and both UTF-16 surrogate halves) gets the program's verdict", () => {
    const mismatches: string[] = [];
    for (let b = 0; b < 256; b++) {
      const t = String.fromCharCode(b);
      const want = RUST_ACCEPT_1.has(b);
      if (isLpShareTickerV22(t) !== want || sdkBuilds(t) !== want) mismatches.push(`0x${b.toString(16)}`);
    }
    for (const t of ["\ud83d", "\ude00", "\ud83d\ude00"]) if (isLpShareTickerV22(t) || sdkBuilds(t)) mismatches.push(JSON.stringify(t));
    expect(mismatches).toEqual([]);
  });

  it("lengths 0..=10: 0 is the generic form (7 accounts), 1..=8 ticker form (9), 9+ refused like decode :11528", () => {
    for (let n = 0; n <= 10; n++) {
      const t = "A".repeat(n);
      if (n === 0) {
        expect(isLpShareTickerV22(t)).toBe(false); // ticker_ok(&[]) is false; the program never calls it for n == 0
        expect(build(t).keys).toHaveLength(7);
        expect(programTicker(build(t).data)).toEqual({ ok: true, ticker: new Uint8Array(0) });
      } else if (RUST_LEN[n]) {
        expect(isLpShareTickerV22(t), `len ${n}`).toBe(true);
        const ix = build(t);
        expect(ix.keys).toHaveLength(9);
        expect(programTicker(ix.data)).toEqual({ ok: true, ticker: new TextEncoder().encode(t) });
      } else {
        expect(isLpShareTickerV22(t), `len ${n}`).toBe(false);
        expect(() => build(t)).toThrow(/1\.\.8/);
        // the raw encoder, too, never emits n > 8 (decode would refuse it)
        expect(() => encodeInitLpShareMetadataV22(t)).toThrow(/at most 8/);
      }
    }
  });

  it("named boundaries: case, separators, multi-byte, whitespace / NUL / newline padding, digits-only", () => {
    const cases = [
      "A", "Z", "0", "9", "@", "[", "/", ":", "`", "{", "a", "z", "sol", "Sol", "SOL", "1000PEPE", "1000PEPEX", "12345678", "00000000",
      "A B", "A-B", "A_B", "A.B", " SOL", "SOL ", "SOL\n", "\nSOL", "SOL\0", "\0", "\u00c9", "\u00e9", "\u0130", "\u017f", "\uff21", "ABCDEFG\u00c9",
      "\u0410", // Cyrillic A, looks like 'A'
    ];
    const bad: string[] = [];
    for (const t of cases) {
      const want = rustTickerOk(new TextEncoder().encode(t));
      if (isLpShareTickerV22(t) !== want || sdkBuilds(t) !== want) bad.push(JSON.stringify(t));
    }
    expect(bad).toEqual([]);
  });

  it("the SDK never uppercases: a lowercase ticker throws rather than being silently rewritten", () => {
    expect(() => build("pepe")).toThrow(/A-Z 0-9/);
    expect(programTicker(Uint8Array.of(122, 4, ...new TextEncoder().encode("pepe")))).toEqual({ ok: false, err: "InvalidInstruction" });
  });

  it("every accepted ticker round-trips through the program decode byte for byte", () => {
    const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let seed = 1;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 8) % alpha.length;
    for (let i = 0; i < 300; i++) {
      const t = Array.from({ length: 1 + (i % 8) }, () => alpha[rnd()]).join("");
      const ix = build(t);
      expect(Array.from(ix.data.subarray(0, 2))).toEqual([122, t.length]);
      const r = programTicker(ix.data);
      expect(r.ok && new TextDecoder().decode(r.ticker)).toBe(t);
    }
  });
});

describe("tag 122 ticker-form tail and payer seed (v16_program.rs:43507-43527)", () => {
  it("tail is [7] market (== registry.market_group, read-only) then [8] marketauth (signer); generic form has none", () => {
    const ix = build("SOL");
    expect(ix.keys[7]).toEqual({ pubkey: MARKET, isSigner: false, isWritable: false });
    expect(ix.keys[8]).toEqual({ pubkey: AUTH, isSigner: true, isWritable: false });
    // generic form ignores a supplied marketauth: the program reads only [0..=6] when n == 0
    const g = build("", AUTH);
    expect(g.keys).toHaveLength(7);
    expect(g.keys.some((k) => k.pubkey.equals(MARKET))).toBe(false);
  });

  it("model of :43518-43527 accepts the SDK tail and refuses each swap / signer drop", () => {
    type M = { pubkey: PublicKey; isSigner: boolean; isWritable: boolean };
    const check = (keys: M[]) => {
      const market = keys[7], auth = keys[8];
      if (!market || !auth) return "NotEnoughAccountKeys";
      if (!market.pubkey.equals(MARKET)) return "InvalidArgument"; // expect_key(market_ai, market_key)
      if (!auth.isSigner) return "ExpectedSigner";
      if (!auth.pubkey.equals(AUTH)) return "Unauthorized";
      return "ok";
    };
    const keys = build("SOL").keys;
    expect(check(keys)).toBe("ok");
    expect(check([...keys.slice(0, 7), keys[8], keys[7]])).not.toBe("ok");
    expect(check([...keys.slice(0, 8), { ...keys[8], isSigner: false }])).toBe("ExpectedSigner");
    expect(check(keys.slice(0, 8))).toBe("NotEnoughAccountKeys");
  });

  it("ticker without marketauth throws before any ix is built", () => {
    expect(() => buildInitLpShareMetadataIxV22({ programId: PROGRAM, market: MARKET, payer: PAYER, ticker: "SOL" })).toThrow(/marketauth/);
  });

  it("[6] fee-payer PDA = ['lp_share_meta_payer', lpMint] under the program (:90, :43507-43511), not keyed by market or payer", () => {
    const [lpMint] = PublicKey.findProgramAddressSync([Buffer.from("lp_vault_mint"), MARKET.toBuffer()], PROGRAM); // :1121, :7471-7477
    const [want] = PublicKey.findProgramAddressSync([Buffer.from("lp_share_meta_payer"), lpMint.toBuffer()], PROGRAM);
    expect(deriveLpShareMetaPayerPdaV22(PROGRAM, lpMint)[0].equals(want)).toBe(true);
    const ix = build("SOL");
    expect(ix.keys[2].pubkey.equals(lpMint)).toBe(true);
    expect(ix.keys[6]).toEqual({ pubkey: want, isSigner: false, isWritable: true });
    const [byMarket] = PublicKey.findProgramAddressSync([Buffer.from("lp_share_meta_payer"), MARKET.toBuffer()], PROGRAM);
    expect(ix.keys[6].pubkey.equals(byMarket)).toBe(false);
  });
});
