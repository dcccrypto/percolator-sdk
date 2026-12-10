/**
 * Differential test: tag 122 `InitLpShareMetadata` builder and PDAs (`src/solana/v22-lp-share.ts`) vs percolator-prog c7442467.
 *
 * Why: a wrong PDA, account order or signer/writable flag makes the wrapper refuse tag 122, so an LP vault share mint never
 * gets its Metaplex record (wallets show "Unknown Token"). This file pins the SDK against the Rust handler at the current
 * prog head, and adds what the older diff (`v22-lp-share-ix-rust-diff.test.ts`, prog d27f3d73) does not: an independent
 * PDA derivation (node:crypto sha256 + noble ed25519 on-curve, no web3.js) over 1,000 random mints, the Metaplex crate's
 * own seeds, the funding constant, and a model of the handler's account checks that refuses every swap / drop / flag flip.
 *
 * Rust references (percolator-prog c7442467, `git show c7442467:<file>`):
 *   src/v16_program.rs
 *     :671          TAG_INIT_LP_SHARE_METADATA = 122
 *     :674-675      MPL_TOKEN_METADATA_PROGRAM_ID = metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
 *     :1062-1063    LP_VAULT_REGISTRY_SEED "lp_vault", LP_VAULT_MINT_SEED "lp_vault_mint"
 *     :7202-7220    derive_lp_vault_registry / derive_lp_vault_mint (seed, market_group)
 *     :11142-11151  decode `[122][n u8][n bytes]`, n > LP_SHARE_TICKER_MAX refused
 *     :12376-12380  encode (the program's own wire writer)
 *     :17636-17640  dispatch passes ticker[..min(n, 8)]
 *     :41455        handle_init_lp_share_metadata
 *     :41462-41468  account(accounts, 0..=6)
 *     :41470-41474  expect_signer(payer), expect_writable(payer / metadata / meta_payer), expect_owner(registry, program)
 *     :41475-41481  [5] == system_program::ID; [4] == MPL && executable
 *     :41485-41493  registry + mint re-derived from registry.market_group; mint == registry.lp_mint
 *     :41500-41504  metadata PDA = find_program_address(["metadata", MPL, mint], MPL)
 *     :41505-41509  fee-payer PDA = find_program_address(["lp_share_meta_payer", mint], program_id)
 *     :41512-41526  n > 0: ticker_ok, [7] == market_group && owned by program, [8] signer == cfg.marketauth
 *     :41572        fee-payer PDA must be a system-owned empty account
 *     :41580-41592  System transfer payer -> fee-payer PDA of LP_SHARE_META_FUND_LAMPORTS
 *     :41594-41614  create CPI (metadata, mint, registry, meta_payer, system, mpl infos)
 *     :41617-41626  refund the remainder to payer
 *   src/lp_share_meta_v22.rs
 *     :90 LP_SHARE_META_PAYER_SEED, :94 LP_SHARE_META_FUND_LAMPORTS = 30_000_000, :103 MPL_METADATA_SEED,
 *     :143 ticker_ok, :261-283 create_metadata_ix (6 accounts), :288-304 update_metadata_ix (2 accounts)
 *   mpl-token-metadata 5.1.1 src/generated/accounts/metadata.rs:73-82 Metadata::find_pda = ["metadata", MPL_TOKEN_METADATA_ID, mint];
 *     src/generated/programs.rs:11 MPL_TOKEN_METADATA_ID.
 */
import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import { PublicKey, type AccountMeta } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { buildInitLpShareMetadataIxV22, deriveLpShareMetaPayerPdaV22, deriveLpShareMetadataPdaV22 } from "../src/solana/v22-lp-share.js";
import { LP_SHARE_META_FUND_LAMPORTS_V22, METAPLEX_TOKEN_METADATA_PROGRAM_ID_V22 } from "../src/abi/v22-lp-share.js";

const MPL_B58 = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"; // v16_program.rs:675, mpl-token-metadata programs.rs:11
const MPL = new PublicKey(MPL_B58);
const SYSTEM = new PublicKey(new Uint8Array(32)); // system_program::ID = 32 zero bytes
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const utf8 = (s: string) => new TextEncoder().encode(s);

// ---------------------------------------------------------------------------------------------------------------------
// Independent find_program_address (Solana runtime algorithm; no web3.js): for bump 255..=0,
// h = sha256(seeds || [bump] || program_id || "ProgramDerivedAddress"); first h that is NOT an ed25519 point wins.
// ---------------------------------------------------------------------------------------------------------------------
function onCurve(b: Uint8Array): boolean {
  try {
    ed25519.ExtendedPoint.fromHex(b);
    return true;
  } catch {
    return false;
  }
}
const pdaCache = new Map<string, [Uint8Array, number]>();
function findPda(seeds: Uint8Array[], program: Uint8Array): [Uint8Array, number] {
  const key = [...seeds, program].map((s) => Buffer.from(s).toString("hex")).join("|");
  const hit = pdaCache.get(key);
  if (hit) return hit;
  const found = findPdaUncached(seeds, program);
  pdaCache.set(key, found);
  return found;
}
function findPdaUncached(seeds: Uint8Array[], program: Uint8Array): [Uint8Array, number] {
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash("sha256");
    for (const s of seeds) h.update(s);
    h.update(Uint8Array.of(bump));
    h.update(program);
    h.update(utf8("ProgramDerivedAddress"));
    const out = new Uint8Array(h.digest());
    if (!onCurve(out)) return [out, bump];
  }
  throw new Error("no viable bump");
}
/** Rust :41500-41504 / mpl Metadata::find_pda. */
const rustMetadataPda = (mint: Uint8Array) => findPda([utf8("metadata"), MPL.toBytes(), mint], MPL.toBytes());
/** Rust :41505-41509 with lp_share_meta_v22.rs:90. */
const rustMetaPayerPda = (program: Uint8Array, mint: Uint8Array) => findPda([utf8("lp_share_meta_payer"), mint], program);
/** Rust :7202-7220 with :1062-1063. */
const rustRegistry = (program: Uint8Array, market: Uint8Array) => findPda([utf8("lp_vault"), market], program)[0];
const rustMint = (program: Uint8Array, market: Uint8Array) => findPda([utf8("lp_vault_mint"), market], program)[0];

/** Deterministic PRNG (mulberry32) so a failure names a reproducible row. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const bytes32 = (r: () => number) => Uint8Array.from({ length: 32 }, () => Math.floor(r() * 256));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

// ---------------------------------------------------------------------------------------------------------------------
// Model of the handler's account checks (v16_program.rs:41462-41526, 41572), in Rust order. World = what tag 74 left on chain.
// Returns null when the handler would get past its account checks, else the first failing check's Rust line.
// ---------------------------------------------------------------------------------------------------------------------
interface World { program: PublicKey; market: PublicKey; payer: PublicKey; marketauth: PublicKey }
function ownerOf(w: World, k: PublicKey): PublicKey | "executable-mpl" {
  const reg = new PublicKey(rustRegistry(w.program.toBytes(), w.market.toBytes()));
  const mint = new PublicKey(rustMint(w.program.toBytes(), w.market.toBytes()));
  if (k.equals(reg) || k.equals(w.market)) return w.program;
  if (k.equals(mint)) return TOKEN;
  if (k.equals(MPL)) return "executable-mpl";
  return SYSTEM; // wallets, the empty fee-payer PDA, the metadata PDA before create
}
const ownedBy = (w: World, k: PublicKey, owner: PublicKey) => { const o = ownerOf(w, k); return o !== "executable-mpl" && o.equals(owner); };
function handlerRefuses(w: World, keys: AccountMeta[], data: Uint8Array): string | null {
  // decode :11142-11151
  if (data[0] !== 122) return ":671 tag";
  const n = data[1];
  if (n === undefined || n > 8) return ":11144 n > 8";
  if (data.length < 2 + n) return ":11148 short ticker";
  const ticker = data.slice(2, 2 + n);
  const acc = (i: number) => keys[i];
  for (let i = 0; i <= 6; i++) if (!acc(i)) return `:${41462 + i} account(${i})`;
  const [payer, registry, mint, metadata, mpl, system, metaPayer] = [0, 1, 2, 3, 4, 5, 6].map(acc);
  if (!payer.isSigner) return ":41470 expect_signer(payer)";
  if (!payer.isWritable) return ":41471 expect_writable(payer)";
  if (!metadata.isWritable) return ":41472 expect_writable(metadata)";
  if (!metaPayer.isWritable) return ":41473 expect_writable(meta_payer)";
  if (!ownedBy(w, registry.pubkey, w.program)) return ":41474 expect_owner(registry)";
  if (!system.pubkey.equals(SYSTEM)) return ":41475 system program";
  if (!mpl.pubkey.equals(MPL) || ownerOf(w, mpl.pubkey) !== "executable-mpl") return ":41478 MPL program";
  const P = w.program.toBytes(), M = w.market.toBytes();
  if (!registry.pubkey.equals(new PublicKey(rustRegistry(P, M)))) return ":41487 expect_key(registry)";
  const mintKey = new PublicKey(rustMint(P, M));
  if (!mint.pubkey.equals(mintKey)) return ":41489 expect_key(mint)";
  if (!metadata.pubkey.equals(new PublicKey(rustMetadataPda(mintKey.toBytes())[0]))) return ":41504 expect_key(metadata)";
  if (!metaPayer.pubkey.equals(new PublicKey(rustMetaPayerPda(P, mintKey.toBytes())[0]))) return ":41509 expect_key(meta_payer)";
  if (ticker.length > 0) {
    if (!/^[A-Z0-9]{1,8}$/.test(Buffer.from(ticker).toString("latin1"))) return ":41514 ticker_ok";
    const market = acc(7), auth = acc(8);
    if (!market) return ":41517 account(7)";
    if (!auth) return ":41518 account(8)";
    if (!market.pubkey.equals(w.market)) return ":41519 expect_key(market)";
    if (!ownedBy(w, market.pubkey, w.program)) return ":41520 expect_owner(market)";
    if (!auth.isSigner) return ":41521 expect_signer(marketauth)";
    if (!auth.pubkey.equals(w.marketauth)) return ":41524 cfg.marketauth";
  }
  if (!ownedBy(w, metaPayer.pubkey, SYSTEM)) return ":41572 meta_payer not system-owned";
  return null;
}

function world(seed: number, sameAuth = false): World {
  const r = rng(seed);
  const k = () => new PublicKey(bytes32(r));
  const program = k(), market = k(), payer = k();
  return { program, market, payer, marketauth: sameAuth ? payer : k() };
}
const build = (w: World, ticker = "") =>
  buildInitLpShareMetadataIxV22({ programId: w.program, market: w.market, payer: w.payer, ticker, marketauth: ticker === "" ? undefined : w.marketauth });

describe("tag 122 InitLpShareMetadata: SDK vs percolator-prog c7442467", () => {
  it("constants: tag 122, Metaplex program id, funding 30_000_000 lamports (lp_share_meta_v22.rs:94)", () => {
    expect(build(world(1)).data[0]).toBe(122); // v16_program.rs:671
    expect(METAPLEX_TOKEN_METADATA_PROGRAM_ID_V22.toBase58()).toBe(MPL_B58);
    expect(LP_SHARE_META_FUND_LAMPORTS_V22).toBe(30_000_000n);
  });

  it("data bytes equal the Rust encoder (:12376-12380) with and without the ticker tail", () => {
    const rustEncode = (t: string) => { const b = utf8(t); return [122, b.length, ...b.slice(0, Math.min(b.length, 8))]; };
    const w = world(2);
    for (const t of ["", "A", "SOL", "BTC2", "1000PEPE", "ABCDEFGH", "Z9"]) {
      expect([...build(w, t).data], t).toEqual(rustEncode(t));
    }
    expect([...build(w).data]).toEqual([122, 0]);
    expect([...build(w, "SOL").data]).toEqual([122, 3, 0x53, 0x4f, 0x4c]);
  });

  for (const [label, ticker, sameAuth] of [["generic", "", false], ["ticker", "SOL", false], ["ticker, payer == marketauth", "ABCDEFGH", true]] as const) {
    it(`${label}: account count / order / signer / writable vs handler :41462-41526`, () => {
      for (const seed of [11, 12, 13, 14]) {
        const w = world(seed, sameAuth);
        const ix = build(w, ticker);
        const P = w.program.toBytes(), M = w.market.toBytes();
        const mint = rustMint(P, M);
        const want: [string, boolean, boolean][] = [
          [w.payer.toBase58(), true, true], // [0] :41470-41471
          [new PublicKey(rustRegistry(P, M)).toBase58(), false, false], // [1] :41487
          [new PublicKey(mint).toBase58(), false, false], // [2] :41489 (create CPI passes it read-only, lp_share_meta_v22.rs:275)
          [new PublicKey(rustMetadataPda(mint)[0]).toBase58(), false, true], // [3] :41472, :41504
          [MPL_B58, false, false], // [4] :41478
          [SYSTEM.toBase58(), false, false], // [5] :41475
          [new PublicKey(rustMetaPayerPda(P, mint)[0]).toBase58(), false, true], // [6] :41473, :41509
        ];
        if (ticker !== "") want.push([w.market.toBase58(), false, false], [w.marketauth.toBase58(), true, false]); // [7] :41519, [8] :41521
        expect(ix.programId.equals(w.program)).toBe(true);
        expect(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual(want);
        expect(handlerRefuses(w, ix.keys, ix.data)).toBeNull();
      }
    }, 30_000);
  }

  it("the outer list carries every account the CPIs need with compatible flags (:41580-41626, lp_share_meta_v22.rs:261-304)", () => {
    const ix = build(world(3), "SOL");
    const k = ix.keys;
    // System transfer payer -> fee-payer PDA (:41580-41592) and the refund (:41617-41626): both writable; payer signs.
    expect([k[0].isSigner, k[0].isWritable, k[6].isWritable]).toEqual([true, true, true]);
    // create CPI: metadata (w), mint (ro), registry (signer via invoke_signed), meta_payer (signer via invoke_signed, w), registry, system.
    expect([k[3].isWritable, k[1].isSigner, k[6].isSigner]).toEqual([true, false, false]);
    // R3: neither the market nor marketauth is writable; marketauth signs only this instruction.
    expect([k[7].isWritable, k[8].isWritable]).toEqual([false, false]);
  });

  it("1,000 random mints x programs: fee-payer PDA and metadata PDA (and bumps) equal the independent Rust / Metaplex derivation", () => {
    const r = rng(0x122);
    for (let i = 0; i < 1000; i++) {
      const program = bytes32(r), mint = bytes32(r);
      const [payerPda, payerBump] = deriveLpShareMetaPayerPdaV22(new PublicKey(program), new PublicKey(mint));
      const [wantPayer, wantPayerBump] = rustMetaPayerPda(program, mint);
      expect([hex(payerPda.toBytes()), payerBump], `row ${i} mint ${hex(mint)}`).toEqual([hex(wantPayer), wantPayerBump]);
      const [md, mdBump] = deriveLpShareMetadataPdaV22(new PublicKey(mint));
      const [wantMd, wantMdBump] = rustMetadataPda(mint);
      expect([hex(md.toBytes()), mdBump], `row ${i} mint ${hex(mint)}`).toEqual([hex(wantMd), wantMdBump]);
    }
  }, 120_000);

  it("PDAs hang off the MINT: market, program-owned metadata, or a swapped seed derive a different key", () => {
    for (const seed of [21, 22, 23]) {
      const w = world(seed);
      const ix = build(w);
      const P = w.program.toBytes(), M = w.market.toBytes();
      expect(ix.keys[3].pubkey.equals(new PublicKey(rustMetadataPda(M)[0]))).toBe(false);
      expect(ix.keys[3].pubkey.equals(new PublicKey(findPda([utf8("metadata"), MPL.toBytes(), rustMint(P, M)], P)[0]))).toBe(false);
      expect(ix.keys[6].pubkey.equals(new PublicKey(rustMetaPayerPda(P, M)[0]))).toBe(false);
      expect(ix.keys[6].pubkey.equals(new PublicKey(findPda([utf8("lp_share_meta_payer"), rustMint(P, M)], MPL.toBytes())[0]))).toBe(false);
    }
  });

  it("liveness model: the builder passes; every account swap, truncation and required-flag flip is refused", () => {
    for (const [ticker, sameAuth] of [["", false], ["SOL", false], ["SOL", true]] as const) {
      const w = world(31, sameAuth);
      const ix = build(w, ticker);
      expect(handlerRefuses(w, ix.keys, ix.data)).toBeNull();
      const n = ix.keys.length;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          if (ix.keys[i].pubkey.equals(ix.keys[j].pubkey)) continue; // payer == marketauth: same key, nothing to swap
          const ks = ix.keys.map((k) => ({ ...k }));
          [ks[i], ks[j]] = [ks[j], ks[i]];
          expect(handlerRefuses(w, ks, ix.data), `${ticker || "generic"} swap ${i}<->${j}`).not.toBeNull();
        }
        expect(handlerRefuses(w, ix.keys.slice(0, i), ix.data), `${ticker || "generic"} truncate to ${i}`).not.toBeNull();
      }
      const flips: [number, "isSigner" | "isWritable"][] = [[0, "isSigner"], [0, "isWritable"], [3, "isWritable"], [6, "isWritable"]];
      if (ticker) flips.push([8, "isSigner"]);
      for (const [i, flag] of flips) {
        const ks = ix.keys.map((k) => ({ ...k }));
        ks[i] = { ...ks[i], [flag]: false };
        expect(handlerRefuses(w, ks, ix.data), `${ticker || "generic"} clear [${i}].${flag}`).not.toBeNull();
      }
      // A ticker with the generic 7-account list fails at account(7) (:41517).
      if (ticker) expect(handlerRefuses(w, ix.keys.slice(0, 7), ix.data)).toBe(":41517 account(7)");
    }
  }, 60_000);
});
