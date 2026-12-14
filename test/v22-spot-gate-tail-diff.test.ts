/**
 * Differential: SDK spot-proof tail placement (`spotProofTailV22` / `withSpotProofTailV22`, src/abi/v22-spot-gate.ts) vs how the wrapper
 * splits it off, per instruction shape.
 *
 * Program source: percolator-prog branch `jobgate/open-gate-1209` @ f1362d07 (read with `git show`, never built here):
 *   P1  v16_program.rs:47929-47946  lev_guard_split: the guard is recognised ONLY as the LAST account (program-owned, kind 17).
 *   P2  v16_program.rs:47838-47841  handle_trade_cpi (tag 10): lev_guard_split FIRST, then spot_proof_split(.., MATCHER_TAIL_BASE).
 *   P3  v16_program.rs:47891-47892  handle_batch_trade_cpi (tag 67): spot_proof_split(.., MATCHER_TAIL_BASE) only; NO guard split
 *                                   ("BatchTradeCpi carries no guard, so the proof is last").
 *   P4  v16_program.rs:28296        handle_evict_and_trade_cpi (tag 119): the inner TradeCpi runs on accounts[1..] (victim dropped),
 *                                   so tag 119 = P2 shifted by one; decode at v16_program.rs:11174-11185.
 *   P5  v16_program.rs:20709        MATCHER_TAIL_BASE = 7 (fixed accounts 0..=6 of TradeCpi / BatchTradeCpi).
 *   P6  v16_program.rs:51153-51175  spot_proof_split: last account = program-owned kind-16 depth-source record; n pool accounts from
 *                                   the STORED pin (P8); cut = rest.len - n only when rest.len >= min_index + n (51161, 51171-51172).
 *   P7  v16_program.rs:51204-51275  read_spot_proof_inner: accs.len >= 3 (51211); accs[0..3] = pool, base vault, quote vault (51242);
 *                                   accs[3] = Pyth push feed only on the WSOL branch (51275).
 *   P8  depth_src_v22.rs:647-653    spot_proof_pool_accounts: 4 iff pin.quote_mint == WSOL_MINT (642), else 3. Never base_mint.
 *   P9  v16_program.rs:20011, 19291 TradeNoCpi / BatchTradeNoCpi: spot_proof_split(accounts, .., 5).1, no guard split; only the proof
 *                                   is kept, the handler reads fixed accounts 0..4 of the UNSPLIT list.
 *
 * Mismatches found: 0. The "wrong flag" rows show what the program does when a caller passes `levGuardLast` wrongly; the SDK has no
 * internal caller of withSpotProofTailV22 (grep src/), and withLevGuardTailV22 already refuses tag 67.
 */
import { describe, it, expect, afterAll, beforeEach, afterEach } from "vitest";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { AccountMeta } from "@solana/web3.js";
import { spotProofTailV22, withSpotProofTailV22, WSOL_MINT_V22, PYTH_SOL_USD_PUSH_FEED_V22 } from "../src/abi/v22-spot-gate.js";
import { deriveDepthSourceV22 } from "../src/abi/v22-depth-source.js";
import type { DepthSourceV22 } from "../src/abi/v22-depth-source.js";
import { encodeTradeCpi, encodeBatchTradeCpi, encodeTradeNoCpi } from "../src/abi/instructions.js";
import { ACCOUNTS_TRADE_CPI, ACCOUNTS_TRADE_NOCPI, buildAccountMetas } from "../src/abi/accounts.js";
import { buildEvictAndTradeCpiIxV22 } from "../src/solana/v22.js";
import { withLevGuardTailV22, deriveLevGuardV22 } from "../src/solana/lev-guard-v22.js";

// Every test derives the same two PDAs (fixed PROGRAM + MARKET) inside spotProofTailV22 / withLevGuardTailV22; each real derivation is a
// bump search (~ms under load). Memoise findProgramAddressSync by (seeds, program): the first call per key is the real derivation, so the
// SDK's seeds and program id are still what is exercised; only repeat calls are served from the cache. Restored after this file.
const realFindPda = PublicKey.findProgramAddressSync;
const pdaCache = new Map<string, [PublicKey, number]>();
PublicKey.findProgramAddressSync = (seeds: Array<Buffer | Uint8Array>, programId: PublicKey): [PublicKey, number] => {
  const key = seeds.map((s) => Buffer.from(s).toString("hex")).join("/") + "|" + programId.toBase58();
  let hit = pdaCache.get(key);
  if (!hit) pdaCache.set(key, (hit = realFindPda.call(PublicKey, seeds, programId)));
  return hit;
};
afterAll(() => { PublicKey.findProgramAddressSync = realFindPda; });

const PROGRAM = new PublicKey(new Uint8Array(32).fill(7));
let seq = 0;
const pk = (): PublicKey => {
  const b = new Uint8Array(32);
  b[0] = 200;
  b[1] = ++seq & 0xff;
  b[2] = seq >> 8;
  return new PublicKey(b);
};
const MARKET = pk();
const COLLATERAL_MINT = pk();
const GUARD = deriveLevGuardV22(PROGRAM, MARKET)[0];
const PDA = deriveDepthSourceV22(PROGRAM, MARKET)[0];

function pin(quoteMint: PublicKey, baseMint: PublicKey = pk()): DepthSourceV22 {
  return {
    market: MARKET, ammProgram: pk(), pool: pk(), baseVault: pk(), quoteVault: pk(), baseMint, quoteMint,
    marketId: 1n, setSlot: 0n, assetIndex: 0, baseDecimals: 6, quoteDecimals: 9, flags: 1, active: true, baseIsSide1: false,
    version: 1, bump: 255, ammKind: 1,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The program's account world and split functions, transcribed.
// ---------------------------------------------------------------------------------------------------------------------------------
type Acct = { programOwned: boolean; kind?: 16 | 17; pin?: DepthSourceV22 };
type World = Map<string, Acct>;
const at = (w: World, k: PublicKey): Acct => w.get(k.toBase58()) ?? { programOwned: false };

/** P8 */
const progPoolAccounts = (p: DepthSourceV22): number => (p.quoteMint.equals(WSOL_MINT_V22) ? 4 : 3);

/** P1 */
function levGuardSplit(accts: PublicKey[], w: World): [PublicKey[], PublicKey | null] {
  const last = accts[accts.length - 1];
  if (last && at(w, last).programOwned && at(w, last).kind === 17) return [accts.slice(0, -1), last];
  return [accts, null];
}

type Proof = { pda: PublicKey; pool: PublicKey[] } | null;
/** P6 */
function spotProofSplit(accts: PublicKey[], w: World, minIndex: number): [PublicKey[], Proof] {
  if (accts.length === 0) return [accts, null];
  const last = accts[accts.length - 1];
  const rest = accts.slice(0, -1);
  const a = at(w, last);
  if (rest.length < minIndex || !a.programOwned) return [accts, null];
  if (a.kind !== 16 || !a.pin) return [accts, null];
  const n = progPoolAccounts(a.pin);
  const cut = rest.length >= minIndex + n ? rest.length - n : rest.length;
  return [rest.slice(0, cut), { pda: last, pool: rest.slice(cut) }];
}

/** P7: the account-shape half of read_spot_proof_inner (data checks are covered by pin_matches, not modelled). */
function proofShapeOk(proof: Proof, w: World, p: DepthSourceV22, collateralMint: PublicKey = COLLATERAL_MINT): boolean {
  if (!proof || proof.pool.length < 3 || !at(w, proof.pda).programOwned) return false;
  if (!proof.pda.equals(PDA)) return false;
  const [pool, bv, qv] = proof.pool;
  if (!pool.equals(p.pool) || !bv.equals(p.baseVault) || !qv.equals(p.quoteVault)) return false;
  if (p.quoteMint.equals(collateralMint)) return true; // conv = 1 branch is checked first (51272)
  if (p.quoteMint.equals(WSOL_MINT_V22)) return !!proof.pool[3]?.equals(PYTH_SOL_USD_PUSH_FEED_V22);
  return false;
}

type Shape = "trade10" | "batch67" | "evict119" | "nocpi";
type Seen = { body: PublicKey[]; guard: PublicKey | null; proof: Proof };
/** P2 / P3 / P4 / P9 */
function progSees(shape: Shape, accts: PublicKey[], w: World): Seen {
  if (shape === "evict119") return progSees("trade10", accts.slice(1), w);
  if (shape === "trade10") {
    const [a1, guard] = levGuardSplit(accts, w);
    const [body, proof] = spotProofSplit(a1, w, 7);
    return { body, guard, proof };
  }
  if (shape === "batch67") {
    const [body, proof] = spotProofSplit(accts, w, 7);
    return { body, guard: null, proof };
  }
  return { body: accts, guard: null, proof: spotProofSplit(accts, w, 5)[1] }; // P9: `.1` only
}

// ---------------------------------------------------------------------------------------------------------------------------------
// SDK-built instructions.
// ---------------------------------------------------------------------------------------------------------------------------------
const TRADE_ARGS = { accountAPortfolioId: 1n, accountAPositionEpoch: 1n, accountBPortfolioId: 2n, accountBPositionEpoch: 1n, assetIndex: 0, marketId: 1n, sizeQ: 1n, feeBps: 0n };

function cpiKeys(matcherTail: number, escrowed: boolean): AccountMeta[] {
  const fixed = buildAccountMetas(ACCOUNTS_TRADE_CPI, {
    signerA: pk(), market: MARKET, accountA: pk(), accountB: pk(), matcherProg: pk(), matcherCtx: pk(), matcherDelegate: pk(),
  });
  const nft = escrowed ? [pk(), pk(), pk()] : []; // NFT holder proof at [7..10) (NFT_HOLDER_PROOF_ACCOUNTS, v16_program.rs:20713)
  const tail = Array.from({ length: matcherTail }, () => pk());
  return [...fixed, ...[...nft, ...tail].map((p) => ({ pubkey: p, isSigner: false, isWritable: false }))];
}

function baseIx(shape: Shape, matcherTail: number, escrowed: boolean): TransactionInstruction {
  if (shape === "nocpi") {
    const keys = buildAccountMetas(ACCOUNTS_TRADE_NOCPI, { signerA: pk(), signerB: pk(), market: MARKET, accountA: pk(), accountB: pk() });
    return new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.from(encodeTradeNoCpi({ ...TRADE_ARGS, execPrice: 1n, backingFeeCapBps: 0 })) });
  }
  const keys = cpiKeys(matcherTail, escrowed);
  if (shape === "batch67") {
    const data = encodeBatchTradeCpi({
      legs: [{ assetIndex: 0, marketId: 1n, sizeQ: 1n, feeBps: 0n, limitPrice: 0n }], maxSlippageAtoms: 0n, maxFeeAtoms: 0n,
      accountAPortfolioId: 1n, accountAPositionEpoch: 1n, accountBPortfolioId: 2n, accountBPositionEpoch: 1n, accountBMatcherSequence: 1n,
    });
    return new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.from(data) });
  }
  const t = new TransactionInstruction({
    programId: PROGRAM, keys,
    data: Buffer.from(encodeTradeCpi({ ...TRADE_ARGS, accountBMatcherSequence: 1n, limitPrice: 0n, backingFeeCapBps: 0 })),
  });
  return shape === "evict119" ? buildEvictAndTradeCpiIxV22(t, pk()) : t;
}

function worldFor(p: DepthSourceV22, ix: TransactionInstruction, shape: Shape): World {
  const w: World = new Map();
  w.set(PDA.toBase58(), { programOwned: true, kind: 16, pin: p });
  w.set(GUARD.toBase58(), { programOwned: true, kind: 17 });
  // Market and portfolios are program-owned (neither kind 16 nor 17); matcher-tail / NFT accounts are not (validate_matcher_tail).
  const off = shape === "evict119" ? 1 : 0;
  const progOwned = shape === "nocpi" ? [2, 3, 4] : [1, 2, 3].map((i) => i + off);
  if (off) progOwned.push(0);
  for (const i of progOwned) w.set(ix.keys[i].pubkey.toBase58(), { programOwned: true });
  return w;
}

const keysOf = (ix: TransactionInstruction): PublicKey[] => ix.keys.map((k) => k.pubkey);
const b58 = (ks: PublicKey[]): string[] => ks.map((k) => k.toBase58());

const PINS: [string, () => DepthSourceV22, number][] = [
  ["collateral-quoted", () => pin(COLLATERAL_MINT), 3],
  ["WSOL-quoted", () => pin(WSOL_MINT_V22), 4],
  ["WSOL as BASE mint (quote = collateral)", () => pin(COLLATERAL_MINT, WSOL_MINT_V22), 3],
];

describe("P8: pool-account count is keyed on the stored quote mint, in both", () => {
  for (const [name, mk, n] of PINS) {
    it(`${name}: SDK tail = ${n} pool accounts + PDA = prog spot_proof_pool_accounts`, () => {
      const p = mk();
      const tail = spotProofTailV22(PROGRAM, MARKET, p)!;
      expect(tail.length - 1).toBe(progPoolAccounts(p));
      expect(tail.length - 1).toBe(n);
      expect(tail[tail.length - 1].pubkey.equals(PDA)).toBe(true);
    });
  }
  it("WSOL collateral and WSOL quote: prog still expects 4 (Pyth), SDK still sends it; conv=1 branch accepts the split", () => {
    const p = pin(WSOL_MINT_V22);
    expect(progPoolAccounts(p)).toBe(4);
    const tail = spotProofTailV22(PROGRAM, MARKET, p)!;
    expect(tail.map((m) => m.pubkey.toBase58())).toContain(PYTH_SOL_USD_PUSH_FEED_V22.toBase58());
    const ix = withSpotProofTailV22(baseIx("trade10", 0, false), tail, false);
    const w = worldFor(p, ix, "trade10");
    const seen = progSees("trade10", keysOf(ix), w);
    expect(seen.proof!.pool).toHaveLength(4);
    expect(proofShapeOk(seen.proof, w, p, WSOL_MINT_V22)).toBe(true);
  });
});

// One row per instruction shape: how the SDK must be called and what the program then sees.
type Row = { shape: Shape; guard: boolean; matcherTail: number; escrowed: boolean; order: "spot-then-guard" | "guard-then-spot" | "none" };
const ROWS: Row[] = [];
for (const shape of ["trade10", "evict119"] as Shape[]) {
  for (const matcherTail of [0, 3]) {
    for (const escrowed of [false, true]) {
      ROWS.push({ shape, guard: false, matcherTail, escrowed, order: "none" });
      ROWS.push({ shape, guard: true, matcherTail, escrowed, order: "guard-then-spot" });
      ROWS.push({ shape, guard: true, matcherTail, escrowed, order: "spot-then-guard" });
    }
  }
}
for (const matcherTail of [0, 3]) for (const escrowed of [false, true]) ROWS.push({ shape: "batch67", guard: false, matcherTail, escrowed, order: "none" });
ROWS.push({ shape: "nocpi", guard: false, matcherTail: 0, escrowed: false, order: "none" });

function build(r: Row, p: DepthSourceV22, ix: TransactionInstruction): TransactionInstruction {
  const tail = spotProofTailV22(PROGRAM, MARKET, p);
  if (!r.guard) return withSpotProofTailV22(ix, tail, false);
  if (r.order === "guard-then-spot") return withSpotProofTailV22(withLevGuardTailV22(ix, MARKET), tail, true);
  return withLevGuardTailV22(withSpotProofTailV22(ix, tail, false), MARKET);
}

describe("table: SDK placement == program split (P1-P7, P9)", () => {
  for (const r of ROWS) {
    for (const [pname, mk] of PINS) {
      const label = `${r.shape} matcherTail=${r.matcherTail}${r.escrowed ? " escrowed" : ""} guard=${r.guard ? r.order : "no"} | ${pname}`;
      it(label, () => {
        const p = mk();
        const base = baseIx(r.shape, r.matcherTail, r.escrowed);
        const ix = build(r, p, base);
        const w = worldFor(p, ix, r.shape);
        const seen = progSees(r.shape, keysOf(ix), w);
        // guard
        if (r.guard) expect(seen.guard?.equals(GUARD)).toBe(true);
        else expect(seen.guard).toBeNull();
        // proof shape accepted by read_spot_proof_inner
        expect(proofShapeOk(seen.proof, w, p)).toBe(true);
        // the trade body (and the matcher tail) sees exactly the builder's accounts, nothing of the tail
        const expectedBody = r.shape === "nocpi" ? keysOf(ix) : keysOf(base).slice(r.shape === "evict119" ? 1 : 0);
        if (r.shape === "nocpi") expect(b58(keysOf(ix).slice(0, 5))).toEqual(b58(keysOf(base))); // fixed 0..4 unmoved
        expect(b58(seen.body)).toEqual(b58(expectedBody));
        // every tail account read-only, non-signer
        const tailKeys = new Set([...seen.proof!.pool, seen.proof!.pda].map((k) => k.toBase58()));
        for (const m of ix.keys) if (tailKeys.has(m.pubkey.toBase58())) expect([m.isSigner, m.isWritable]).toEqual([false, false]);
        // data untouched
        expect(Buffer.from(ix.data).equals(Buffer.from(base.data))).toBe(true);
      });
    }
  }
});

describe("wrong levGuardLast: the program misplaces the guard or misses the proof, so the flag is load-bearing", () => {
  const p = pin(COLLATERAL_MINT);
  it("tag 10 with guard, levGuardLast=false (tail after guard): guard not stripped (P1), PDA found but guard lands in body", () => {
    const base = withLevGuardTailV22(baseIx("trade10", 3, false), MARKET);
    const ix = withSpotProofTailV22(base, spotProofTailV22(PROGRAM, MARKET, p), false);
    const w = worldFor(p, ix, "trade10");
    const seen = progSees("trade10", keysOf(ix), w);
    expect(seen.guard).toBeNull();
    expect(seen.body[seen.body.length - 1].equals(GUARD)).toBe(true); // matcher tail then refuses a program-owned account
  });
  for (const shape of ["batch67", "trade10"] as Shape[]) {
    it(`${shape} without guard, levGuardLast=true: tail lands before the last builder account, no proof found`, () => {
      const base = baseIx(shape, 3, false);
      const ix = withSpotProofTailV22(base, spotProofTailV22(PROGRAM, MARKET, p), true);
      const w = worldFor(p, ix, shape);
      const seen = progSees(shape, keysOf(ix), w);
      expect(seen.proof).toBeNull();
    });
  }
  it("tag 67 never carries a guard: withLevGuardTailV22 refuses it (P3)", () => {
    expect(() => withLevGuardTailV22(baseIx("batch67", 0, false), MARKET)).toThrow(/TradeCpi/);
  });
});

describe("edges", () => {
  const p = pin(COLLATERAL_MINT);
  const tail = spotProofTailV22(PROGRAM, MARKET, p)!;
  it("empty account list + levGuardLast=true: Math.max(-1, 0) inserts at 0 (same as append); prog sees rest.len < MATCHER_TAIL_BASE -> no proof (P6 51161)", () => {
    const empty = new TransactionInstruction({ programId: PROGRAM, keys: [], data: Buffer.from([10]) });
    const a = withSpotProofTailV22(empty, tail, true);
    const b = withSpotProofTailV22(empty, tail, false);
    expect(b58(keysOf(a))).toEqual(b58(keysOf(b)));
    expect(b58(keysOf(a))).toEqual(b58(tail.map((m) => m.pubkey)));
    const w: World = new Map([[PDA.toBase58(), { programOwned: true, kind: 16, pin: p }]]);
    expect(progSees("trade10", keysOf(a), w).proof).toBeNull();
  });
  it("single-account list + levGuardLast=true: tail goes before that one account", () => {
    const one = new TransactionInstruction({ programId: PROGRAM, keys: [{ pubkey: GUARD, isSigner: false, isWritable: true }], data: Buffer.from([10]) });
    expect(b58(keysOf(withSpotProofTailV22(one, tail, true)))).toEqual(b58([...tail.map((m) => m.pubkey), GUARD]));
  });
  it("short fixed list: rest.len >= min_index but < min_index + n -> cut = rest.len, empty pool, inner refuses (P6 51172, P7 51211)", () => {
    const w: World = new Map([[PDA.toBase58(), { programOwned: true, kind: 16, pin: p }]]);
    const accts = [...Array.from({ length: 8 }, () => pk()), PDA];
    const [body, proof] = spotProofSplit(accts, w, 7);
    expect(body).toHaveLength(8);
    expect(proof!.pool).toHaveLength(0);
    expect(proofShapeOk(proof, w, p)).toBe(false);
  });
  it("inactive pin: SDK adds nothing (opens on a pinned asset then fail 150, as the prog requires)", () => {
    const ix = baseIx("trade10", 0, false);
    expect(withSpotProofTailV22(ix, spotProofTailV22(PROGRAM, MARKET, { ...p, active: false, flags: 0 }), false)).toBe(ix);
  });
});
