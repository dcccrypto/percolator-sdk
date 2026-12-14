/**
 * Differential (static Rust-source parse): SDK tag 122 `buildInitLpShareMetadataIxV22` (src/solana/v22-lp-share.ts:43)
 * vs the program's `handle_init_lp_share_metadata`. If the SDK's account list, flags, PDA seeds or ticker rule drift from
 * the handler, the program refuses a market's LP share metadata init, so this file derives every expected value by
 * PARSING the Rust source, not from a hand-written table (the hand-written one is test/v22-lp-share-ix-rust-diff.test.ts,
 * pinned at d27f3d73).
 *
 * Source: dcccrypto/percolator-prog `feat/v22-rc23-2026-10-22` @ 7e9c1b65eb8afc991a98d15b7d4565f4c67eccde (2026-12-12 tip).
 * The slices the parser reads are byte-for-byte copies in test/fixtures/prog-rc23-7e9c1b65-lp-share-init/, one file per
 * `<file>.L<start>-<end>.txt`, so every finding below carries its Rust file:line:
 *
 *   src/v16_program.rs        :680-684   TAG_INIT_LP_SHARE_METADATA = 122, MPL_TOKEN_METADATA_PROGRAM_ID
 *                             :1118-1119 LP_VAULT_REGISTRY_SEED, LP_VAULT_MINT_SEED
 *                             :7435-7453 derive_lp_vault_registry / derive_lp_vault_mint
 *                             :11482-11492 decode arm (`ticker_len > LP_SHARE_TICKER_MAX` refused)
 *                             :18471-18477 dispatch (`&ticker[..ticker_len]` handed to the handler)
 *                             :42996-43171 handle_init_lp_share_metadata
 *                             :47718-47723 account() (missing index -> NotEnoughAccountKeys)
 *                             :47774-47786 expect_signer / expect_writable
 *   src/lp_share_meta_v22.rs  :53 LP_SHARE_TICKER_MAX, :90 LP_SHARE_META_PAYER_SEED, :103 MPL_METADATA_SEED, :142-147 ticker_ok
 *
 * When ~/agent-work/percolator-prog (or PERCOLATOR_PROG_DIR) has the pinned commit, the last block re-reads each slice
 * with `git show` and checks the copy; CI (no sibling repo) skips that block, the parse checks still run.
 * To re-pin: re-cut the slices at the new SHA, rename the directory and PROG_SHA, re-run.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { buildInitLpShareMetadataIxV22 } from "../src/solana/v22-lp-share.js";

const PROG_SHA = "7e9c1b65eb8afc991a98d15b7d4565f4c67eccde";
const FIX_DIR = fileURLToPath(new URL("./fixtures/prog-rc23-7e9c1b65-lp-share-init/", import.meta.url));

// ---------------------------------------------------------------------------------------------------------------
// Slice loading and line-aware search
// ---------------------------------------------------------------------------------------------------------------

interface Slice { file: string; start: number; end: number; text: string }
const SLICES: Slice[] = readdirSync(FIX_DIR).filter((f) => f.endsWith(".txt")).map((f) => {
  const m = /^(.+\.rs)\.L(\d+)-(\d+)\.txt$/.exec(f);
  if (!m) throw new Error(`bad fixture name ${f}`);
  return { file: `src/${m[1]}`, start: Number(m[2]), end: Number(m[3]), text: readFileSync(join(FIX_DIR, f), "utf8") };
});
const sliceAt = (file: string, start: number): Slice => {
  const s = SLICES.find((x) => x.file === file && x.start === start);
  if (!s) throw new Error(`no slice ${file}:${start}`);
  return s;
};
const V16 = "src/v16_program.rs";

/** `file:line` of a character offset inside a slice. */
const lineOf = (s: Slice, offset: number) => `${s.file}:${s.start + s.text.slice(0, offset).split("\n").length - 1}`;

/** The one match of `re` (no /g) across the given slices; throws on 0 or >1 so a reshaped source cannot be read silently. */
function one(slices: Slice[], re: RegExp): { m: RegExpExecArray; at: string } {
  const hits: { m: RegExpExecArray; at: string }[] = [];
  for (const s of slices) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    for (let m = g.exec(s.text); m; m = g.exec(s.text)) hits.push({ m, at: lineOf(s, m.index) });
  }
  if (hits.length !== 1) throw new Error(`${re} matched ${hits.length} times`);
  return hits[0];
}

/** `pub const NAME: &[u8] = b"..."` / `usize = N` / `u8 = N` / `pubkey!("...")`, resolved from the vendored slices. */
function rustConst(name: string): { value: string; at: string } {
  const { m, at } = one(SLICES, new RegExp(`pub const ${name}: [^=]+=\\s*(?:b"([^"]*)"|(\\d+)|solana_program::pubkey!\\("([1-9A-HJ-NP-Za-km-z]+)"\\));`));
  return { value: m[1] ?? m[2] ?? m[3], at };
}

// ---------------------------------------------------------------------------------------------------------------
// Parse of handle_init_lp_share_metadata into an account table
// ---------------------------------------------------------------------------------------------------------------

interface Ctx { programId: PublicKey; market: PublicKey; payer: PublicKey; marketauth: PublicKey }
interface ParsedRow {
  index: number;
  rustVar: string;
  signer: boolean;
  writable: boolean;
  /** Present only when the ticker is non-empty (`account(accounts, i)` sits inside `if named {`). */
  tickerOnly: boolean;
  /** The key the handler binds this index to; `null` = unconstrained (the caller's own wallet). */
  key: ((c: Ctx) => PublicKey) | null;
  keyText: string;
  at: string[];
}

const te = new TextEncoder();

function parseHandler(h: Slice): ParsedRow[] {
  const S = [h];
  // 1. index -> variable
  const accRe = /let (\w+) = account\(accounts, (\d+)\)\?;/g;
  const vars: { v: string; i: number; off: number; at: string }[] = [];
  for (let m = accRe.exec(h.text); m; m = accRe.exec(h.text)) vars.push({ v: m[1], i: Number(m[2]), off: m.index, at: lineOf(h, m.index) });

  // 2. the ticker-only block: `let named = !ticker.is_empty();` then `if named { ... }` (brace-matched)
  one(S, /let named = !ticker\.is_empty\(\);/);
  const nb = one(S, /if named \{/);
  let depth = 0, blockEnd = -1;
  for (let k = nb.m.index + nb.m[0].length - 1; k < h.text.length; k++) {
    if (h.text[k] === "{") depth++;
    else if (h.text[k] === "}" && --depth === 0) { blockEnd = k; break; }
  }
  if (blockEnd < 0) throw new Error("unbalanced `if named {`");
  const inNamed = (off: number) => off > nb.m.index && off < blockEnd;
  // the ticker form starts with ticker_ok (v16_program.rs:43055); the rule parsed below applies only through this call
  one(S, /if named \{\s*if !meta::ticker_ok\(ticker\) \{/);
  // flags and indices are read only via the helpers: refuse inline `.is_signer` / `.is_writable` or a raw `accounts` access
  if (/\.is_signer\b|\.is_writable\b/.test(h.text)) throw new Error("inline signer/writable check: parser would miss it");
  const rawAcc = h.text.replace(/accounts: &'a \[AccountInfo<'a>\],/, "").replace(/account\(accounts, \d+\)/g, "");
  if (/\baccounts\b/.test(rawAcc)) throw new Error("raw `accounts` access: parser would miss it");

  // 3. flags
  const flagged = (fn: string) => {
    const out = new Map<string, string>();
    const re = new RegExp(`${fn}\\((\\w+)\\)\\?;`, "g");
    for (let m = re.exec(h.text); m; m = re.exec(h.text)) out.set(m[1], lineOf(h, m.index));
    return out;
  };
  const signers = flagged("expect_signer");
  const writables = flagged("expect_writable");

  // 4. key bindings
  const mplConst = one(S, /const MPL: Pubkey = crate::constants::(\w+);/);
  const MPL = new PublicKey(rustConst(mplConst.m[1]).value);
  const sysCheck = one(S, /(\w+)\.key != &system_program::ID \{/);
  const mplCheck = one(S, /(\w+)\.key != &MPL \|\|/);
  const marketKey = one(S, /let market_key = Pubkey::new_from_array\(registry\.market_group\);/);
  const authCheck = one(S, /(\w+)\.key\.to_bytes\(\) != cfg\.marketauth/);

  /** `state::derive_lp_vault_*` -> its seeds (v16_program.rs:7435-7453 -> :1118-1119). */
  const deriveSeeds = (fn: string): { seed: string; at: string[] } => {
    const d = one(SLICES, new RegExp(`pub fn ${fn}\\([\\s\\S]*?find_program_address\\(\\s*&\\[(\\w+), market_group\\.as_ref\\(\\)\\],\\s*program_id,`));
    const c = rustConst(d.m[1]);
    return { seed: c.value, at: [d.at, c.at] };
  };
  /** Rust seed expression -> bytes (mint var resolves through the table being built). */
  const keyOfVar = new Map<string, { key: (c: Ctx) => PublicKey; text: string; at: string[] }>();
  const seedBytes = (expr: string, c: Ctx): Uint8Array => {
    let m = /^meta::(\w+)$/.exec(expr);
    if (m) return te.encode(rustConst(m[1]).value);
    if (expr === "MPL.as_ref()") return MPL.toBytes();
    m = /^(\w+)\.key\.as_ref\(\)$/.exec(expr);
    if (m && keyOfVar.has(m[1])) return keyOfVar.get(m[1])!.key(c).toBytes();
    throw new Error(`unknown seed expression ${expr}`);
  };

  const pdaOf = new Map<string, { key: (c: Ctx) => PublicKey; text: string; at: string[] }>();
  // state::derive_lp_vault_* (program_id, &market_key)
  const derRe = /let \((\w+), \w+\) =\s*state::(derive_lp_vault_\w+)\(program_id, &market_key\);/g;
  for (let m = derRe.exec(h.text); m; m = derRe.exec(h.text)) {
    const { seed, at } = deriveSeeds(m[2]);
    pdaOf.set(m[1], {
      key: (c) => PublicKey.findProgramAddressSync([te.encode(seed), c.market.toBytes()], c.programId)[0],
      text: `["${seed}", market] @ program`, at: [lineOf(h, m.index), ...at, marketKey.at],
    });
  }
  // Pubkey::find_program_address(&[...], &MPL | program_id)
  const fpaRe = /let \((\w+), \w+\) = Pubkey::find_program_address\(\s*&\[([^\]]*)\],\s*(&MPL|program_id),\s*\);/g;
  const pending: { pda: string; seeds: string[]; owner: string; at: string }[] = [];
  for (let m = fpaRe.exec(h.text); m; m = fpaRe.exec(h.text)) {
    pending.push({ pda: m[1], seeds: m[2].split(",").map((x) => x.trim()).filter(Boolean), owner: m[3], at: lineOf(h, m.index) });
  }
  // expect_key(var, &pda)
  const ekRe = /expect_key\((\w+), &(\w+)\)\?;/g;
  const bound: { v: string; target: string; at: string }[] = [];
  for (let m = ekRe.exec(h.text); m; m = ekRe.exec(h.text)) bound.push({ v: m[1], target: m[2], at: lineOf(h, m.index) });

  const resolve = () => {
    for (const b of bound) {
      if (keyOfVar.has(b.v)) continue;
      if (b.target === "market_key") {
        keyOfVar.set(b.v, { key: (c) => c.market, text: "market (registry.market_group)", at: [b.at, marketKey.at] });
      } else if (pdaOf.has(b.target)) {
        const p = pdaOf.get(b.target)!;
        keyOfVar.set(b.v, { key: p.key, text: p.text, at: [b.at, ...p.at] });
      }
    }
  };
  resolve();
  for (const p of pending) {
    const owner = p.owner === "&MPL" ? () => MPL : (c: Ctx) => c.programId;
    const seeds = p.seeds;
    pdaOf.set(p.pda, {
      key: (c) => PublicKey.findProgramAddressSync(seeds.map((e) => seedBytes(e, c)), owner(c))[0],
      text: `[${seeds.join(", ")}] @ ${p.owner === "&MPL" ? "MPL" : "program"}`, at: [p.at, ...seeds.flatMap((e) => (/^meta::(\w+)$/.exec(e) ? [rustConst(e.slice(6)).at] : []))],
    });
    resolve();
  }
  keyOfVar.set(sysCheck.m[1], { key: () => new PublicKey("11111111111111111111111111111111"), text: "system_program::ID", at: [sysCheck.at] });
  keyOfVar.set(mplCheck.m[1], { key: () => MPL, text: `MPL ${MPL.toBase58()}`, at: [mplCheck.at, mplConst.at, rustConst(mplConst.m[1]).at] });
  keyOfVar.set(authCheck.m[1], { key: (c) => c.marketauth, text: "config.marketauth", at: [authCheck.at] });

  return vars.map(({ v, i, off, at }) => {
    const k = keyOfVar.get(v);
    const atList = [at, ...(signers.has(v) ? [signers.get(v)!] : []), ...(writables.has(v) ? [writables.get(v)!] : []), ...(k?.at ?? [])];
    return {
      index: i, rustVar: v, signer: signers.has(v), writable: writables.has(v), tickerOnly: inNamed(off),
      key: k ? k.key : null, keyText: k ? k.text : "unconstrained", at: atList,
    };
  }).sort((a, b) => a.index - b.index);
}

// ---------------------------------------------------------------------------------------------------------------
// Parse of the ticker rule: decode bound + dispatch slice + ticker_ok
// ---------------------------------------------------------------------------------------------------------------

/** Rust `u8` ASCII classifiers the parser understands; anything else throws (no silent default). */
const BYTE_CLASS: Record<string, (b: number) => boolean> = {
  is_ascii_uppercase: (b) => b >= 0x41 && b <= 0x5a,
  is_ascii_lowercase: (b) => b >= 0x61 && b <= 0x7a,
  is_ascii_digit: (b) => b >= 0x30 && b <= 0x39,
  is_ascii_alphanumeric: (b) => (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || (b >= 0x30 && b <= 0x39),
};

interface TickerRule { decodeMax: number; min: number; max: number; classes: string[]; at: string[] }

function parseTickerRule(slices: Slice[] = SLICES): TickerRule {
  const dec = one(slices, /crate::constants::TAG_INIT_LP_SHARE_METADATA => \{\s*let ticker_len = read_u8\(&mut rest\)\?;\s*if ticker_len as usize > crate::lp_share_meta_v22::(\w+) \{\s*return Err/);
  const decodeMax = Number(rustConst(dec.m[1]).value);
  const disp = one(slices, /handle_init_lp_share_metadata\(\s*program_id,\s*accounts,\s*&ticker\[\.\.\(ticker_len as usize\)\.min\(8\)\],\s*\)/);
  const ok = one(slices, /pub fn ticker_ok\(ticker: &\[u8\]\) -> bool \{\s*!ticker\.is_empty\(\)\s*&& ticker\.len\(\) <= (\w+)\s*&& ticker\.iter\(\)\.all\(\|c\| ([^)]*\(\)(?:\s*\|\|\s*[^)]*\(\))*)\)\s*\}/);
  const classes = ok.m[2].split("||").map((x) => { const m = /^c\.(\w+)\(\)$/.exec(x.trim()); if (!m || !BYTE_CLASS[m[1]]) throw new Error(`unknown classifier ${x}`); return m[1]; });
  return { decodeMax, min: 1, max: Number(rustConst(ok.m[1]).value), classes, at: [dec.at, rustConst(dec.m[1]).at, disp.at, ok.at] };
}

/** What the program does with ticker bytes: decode refuses len > decodeMax; empty = generic form; else ticker_ok must hold. */
function rustAcceptsTicker(r: TickerRule, bytes: Uint8Array): boolean {
  if (bytes.length > r.decodeMax) return false;
  if (bytes.length === 0) return true;
  return bytes.length >= r.min && bytes.length <= r.max && [...bytes].every((b) => r.classes.some((c) => BYTE_CLASS[c](b)));
}

// ---------------------------------------------------------------------------------------------------------------

const HANDLER = sliceAt(V16, 42996);
const ROWS = parseHandler(HANDLER);
const RULE = parseTickerRule();
const TAG = Number(rustConst("TAG_INIT_LP_SHARE_METADATA").value);

/** Deterministic keys (random keys make bump-dependent failures flaky). */
const key = (seed: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (seed * 31 + i * 7 + 1) & 0xff));
const CTXS: Ctx[] = [
  { programId: key(1), market: key(2), payer: key(3), marketauth: key(4) },
  { programId: key(11), market: key(12), payer: key(13), marketauth: key(13) }, // payer == marketauth
  { programId: key(21), market: key(22), payer: key(23), marketauth: key(24) },
];

const sdkIx = (c: Ctx, ticker: string, withAuth = true): TransactionInstruction =>
  buildInitLpShareMetadataIxV22({ programId: c.programId, market: c.market, payer: c.payer, ticker, marketauth: withAuth ? c.marketauth : undefined });

describe(`tag 122 InitLpShareMetadata: SDK builder vs parsed Rust handler (prog ${PROG_SHA.slice(0, 8)})`, () => {
  it("the parse finds 9 contiguous indices; [0..6] always, [7] and [8] only inside `if named {`", () => {
    expect(ROWS.map((r) => r.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(ROWS.filter((r) => r.tickerOnly).map((r) => r.index)).toEqual([7, 8]);
    expect(TAG).toBe(122);
    for (const r of ROWS) expect(r.at[0]).toMatch(/^src\/v16_program\.rs:\d+$/);
    // the parsed table, quoted for the reader / reviewer
    expect(ROWS.map((r) => `[${r.index}] ${r.rustVar} ${r.signer ? "S" : "-"}${r.writable ? "W" : "-"}${r.tickerOnly ? " ticker-only" : ""} key=${r.keyText} @ ${r.at.join(", ")}`)).toMatchInlineSnapshot(`
      [
        "[0] payer SW key=unconstrained @ src/v16_program.rs:43003, src/v16_program.rs:43011, src/v16_program.rs:43012",
        "[1] registry_ai -- key=["lp_vault", market] @ program @ src/v16_program.rs:43004, src/v16_program.rs:43028, src/v16_program.rs:43026, src/v16_program.rs:7435, src/v16_program.rs:1118, src/v16_program.rs:43025",
        "[2] mint_ai -- key=["lp_vault_mint", market] @ program @ src/v16_program.rs:43005, src/v16_program.rs:43030, src/v16_program.rs:43029, src/v16_program.rs:7445, src/v16_program.rs:1119, src/v16_program.rs:43025",
        "[3] metadata_ai -W key=[meta::MPL_METADATA_SEED, MPL.as_ref(), mint_ai.key.as_ref()] @ MPL @ src/v16_program.rs:43006, src/v16_program.rs:43013, src/v16_program.rs:43045, src/v16_program.rs:43041, src/lp_share_meta_v22.rs:103",
        "[4] mpl_program_ai -- key=MPL metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s @ src/v16_program.rs:43007, src/v16_program.rs:43019, src/v16_program.rs:43002, src/v16_program.rs:683",
        "[5] system_program_ai -- key=system_program::ID @ src/v16_program.rs:43008, src/v16_program.rs:43016",
        "[6] meta_payer_ai -W key=[meta::LP_SHARE_META_PAYER_SEED, mint_ai.key.as_ref()] @ program @ src/v16_program.rs:43009, src/v16_program.rs:43014, src/v16_program.rs:43050, src/v16_program.rs:43046, src/lp_share_meta_v22.rs:90",
        "[7] market_ai -- ticker-only key=market (registry.market_group) @ src/v16_program.rs:43058, src/v16_program.rs:43060, src/v16_program.rs:43025",
        "[8] marketauth_ai S- ticker-only key=config.marketauth @ src/v16_program.rs:43059, src/v16_program.rs:43062, src/v16_program.rs:43065",
      ]
    `);
  });

  for (const ticker of ["", "SOL", "ABCDEFGH"]) {
    const form = ticker === "" ? "generic" : `ticker ${ticker}`;
    it(`${form}: SDK account list == parsed Rust list (count, order, key/PDA seeds, signer, writable)`, () => {
      const expected = ROWS.filter((r) => ticker !== "" || !r.tickerOnly);
      for (const c of CTXS) {
        const ix = sdkIx(c, ticker);
        expect(ix.programId.equals(c.programId)).toBe(true);
        expect(ix.keys.length).toBe(expected.length);
        for (const r of expected) {
          const k = ix.keys[r.index];
          const want = r.key ? r.key(c) : c.payer;
          expect({ i: r.index, key: k.pubkey.toBase58(), s: k.isSigner, w: k.isWritable }, `${r.rustVar} ${r.at.join(", ")}`)
            .toEqual({ i: r.index, key: want.toBase58(), s: r.signer, w: r.writable });
        }
      }
    });
  }

  it("marketauth is at [8] only in the ticker form: generic omits it even when given; ticker without it is refused (Rust account(accounts, 8) -> NotEnoughAccountKeys)", () => {
    one([sliceAt(V16, 47718)], /accounts\.get\(idx\)\.ok_or\(ProgramError::NotEnoughAccountKeys\)/);
    const c = CTXS[0];
    const generic = sdkIx(c, "", true);
    expect(generic.keys.length).toBe(ROWS.filter((r) => !r.tickerOnly).length);
    expect(generic.keys.some((k) => k.pubkey.equals(c.marketauth))).toBe(false);
    expect(sdkIx(c, "", false).keys.map((k) => k.pubkey.toBase58())).toEqual(generic.keys.map((k) => k.pubkey.toBase58()));
    expect(() => sdkIx(c, "SOL", false)).toThrow(/marketauth/);
    const named = sdkIx(c, "SOL");
    const authRow = ROWS.find((r) => r.keyText === "config.marketauth")!;
    expect(authRow.index).toBe(8);
    expect(named.keys[8].pubkey.equals(c.marketauth)).toBe(true);
    expect(named.keys[8].isSigner).toBe(true);
  });

  it(`ticker rule parsed from Rust: decode max ${RULE.decodeMax}, ticker_ok len ${RULE.min}..=${RULE.max} of ${RULE.classes.join(" | ")} (${RULE.at.join(", ")})`, () => {
    expect(RULE).toMatchObject({ decodeMax: 8, min: 1, max: 8, classes: ["is_ascii_uppercase", "is_ascii_digit"] });
  });

  const NAMED_CASES: [label: string, ticker: string][] = [
    ["empty (generic)", ""], ["1 char", "A"], ["8 chars", "ABCDEFGH"], ["8 digits", "12345678"], ["mixed", "1000PEPE"],
    ["9 chars", "ABCDEFGHI"], ["9 digits", "123456789"], ["lowercase", "sol"], ["mixed case", "Sol"], ["space", "A B"], ["dash", "W-IF"],
    ["underscore", "A_B"], ["NUL", "A\u0000"], ["non-ASCII Latin", "ÄB"], ["sharp s", "ß"], ["dotted I", "İ"], ["CJK", "日本"],
    ["fullwidth A", "Ａ"], ["emoji", "🚀"], ["4 x 2-byte = 8 bytes", "ÄÄÄÄ"], ["5 x 2-byte = 10 bytes", "ÄÄÄÄÄ"], ["trailing newline", "SOL\n"],
  ];
  for (const [label, ticker] of NAMED_CASES) {
    it(`ticker ${label} ${JSON.stringify(ticker)}: SDK accepts iff the parsed Rust rule accepts; accepted wire = [${122}][n][bytes]`, () => {
      const bytes = te.encode(ticker);
      const rust = rustAcceptsTicker(RULE, bytes);
      let ix: TransactionInstruction | null = null;
      try { ix = sdkIx(CTXS[0], ticker); } catch { ix = null; }
      expect(ix !== null, `rust accepts=${rust}`).toBe(rust);
      if (ix) expect([...ix.data]).toEqual([TAG, bytes.length, ...bytes]);
    });
  }

  it("every single UTF-16 code unit 0..0xFFFF (and every byte as a 1-char string): SDK builder gate == parsed Rust rule", () => {
    const c = CTXS[0];
    const mism: string[] = [];
    let accepted = 0;
    for (let u = 0; u <= 0xffff; u++) {
      const t = String.fromCharCode(u);
      const rust = rustAcceptsTicker(RULE, te.encode(t));
      let ok = true;
      try { if (!rust) sdkIx(c, t); else accepted++; } catch { ok = false; }
      // valid ones are built once below in bulk (PDA derivation is the slow part); invalid ones must throw
      if (!rust && ok) mism.push(u.toString(16));
    }
    expect(mism).toEqual([]);
    expect(accepted).toBe(36);
    // the 36 the program accepts all build
    for (const ch of "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") expect(sdkIx(c, ch).data.length).toBe(3);
  }, 30_000);

  it("the parser is not vacuous: Rust mutations change the parsed table / rule", () => {
    const mutate = (from: string | RegExp, to: string): ParsedRow[] => {
      const t = HANDLER.text.replace(from, to);
      expect(t).not.toBe(HANDLER.text);
      return parseHandler({ ...HANDLER, text: t });
    };
    const view = (rows: ParsedRow[]) => rows.map((r) => [r.index, r.signer, r.writable, r.tickerOnly, r.keyText]);
    const base = view(ROWS);
    expect(view(mutate("expect_writable(meta_payer_ai)?;", ""))).not.toEqual(base);
    expect(view(mutate("expect_signer(marketauth_ai)?;", ""))).not.toEqual(base);
    expect(view(mutate("account(accounts, 3)", "account(accounts, 9)"))).not.toEqual(base);
    expect(view(mutate("&[meta::LP_SHARE_META_PAYER_SEED, mint_ai.key.as_ref()]", "&[mint_ai.key.as_ref(), meta::LP_SHARE_META_PAYER_SEED]"))).not.toEqual(base);
    // marketauth fetched before `if named {` -> no longer ticker-only
    const hoisted = mutate(/(let meta_payer_ai = account\(accounts, 6\)\?;)/, "$1\n        let marketauth_ai = account(accounts, 8)?;");
    expect(hoisted.filter((r) => r.index === 8).some((r) => !r.tickerOnly)).toBe(true);
    // ticker rule mutations
    const ruleWith = (from: string, to: string) => parseTickerRule(SLICES.map((s) => {
      if (!s.text.includes(from)) return s;
      return { ...s, text: s.text.replace(from, to) };
    }));
    const alnum = ruleWith("c.is_ascii_uppercase() || c.is_ascii_digit()", "c.is_ascii_alphanumeric()");
    expect(alnum.classes).toEqual(["is_ascii_alphanumeric"]);
    expect(rustAcceptsTicker(alnum, te.encode("sol"))).toBe(true);
    expect(rustAcceptsTicker(RULE, te.encode("sol"))).toBe(false);
    expect(() => ruleWith("c.is_ascii_digit()", "c.is_ascii_punctuation()")).toThrow(/unknown classifier/);
    // inline flag check / raw accounts access: the parser refuses instead of missing them
    expect(() => mutate("expect_writable(meta_payer_ai)?;", "if !meta_payer_ai.is_writable { return Err(e); }")).toThrow(/inline/);
    expect(() => mutate("let named = !ticker.is_empty();", "let named = !ticker.is_empty(); let _x = accounts.get(9);")).toThrow(/raw/);
    expect(() => mutate("if !meta::ticker_ok(ticker) {", "if false {")).toThrow(/matched 0 times/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Vendored slices == the pinned commit (local only)
// ---------------------------------------------------------------------------------------------------------------

const PROG_DIR = process.env.PERCOLATOR_PROG_DIR ?? join(homedir(), "agent-work", "percolator-prog");
const hasCommit = (() => {
  if (!existsSync(PROG_DIR)) return false;
  try { execFileSync("git", ["-C", PROG_DIR, "cat-file", "-e", `${PROG_SHA}^{commit}`], { stdio: "ignore" }); return true; } catch { return false; }
})();

describe.skipIf(!hasCommit)(`vendored Rust slices are byte-identical to percolator-prog @ ${PROG_SHA.slice(0, 8)}`, () => {
  const cache = new Map<string, string[]>();
  const fileLines = (f: string) => {
    if (!cache.has(f)) cache.set(f, execFileSync("git", ["-C", PROG_DIR, "show", `${PROG_SHA}:${f}`], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n"));
    return cache.get(f)!;
  };
  it.each(SLICES.map((s) => [`${s.file}:${s.start}-${s.end}`, s] as const))("%s", (_n, s) => {
    const want = fileLines(s.file).slice(s.start - 1, s.end).join("\n") + "\n";
    expect(s.text).toBe(want);
  });
});
