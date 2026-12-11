/**
 * Differential test: which trade tags need the leverage guard (Custom 132 `LevGuardRequired`), and does
 * `withLevGuardTailV22` (src/solana/lev-guard-v22.ts) append it for exactly those tags?
 *
 * Rust source: dcccrypto/percolator-prog feat/v22-rc23-2026-10-22 @ 4e849bcf, read with `git show` only (no cargo).
 * The spot-proof helper (src/abi/v22-spot-gate.ts) follows a later wrapper branch (jobgate/open-gate-1209); 4e849bcf has no spot_proof_split,
 * so the spot tests below check only account ORDER (guard last, spot tail before it), not a program outcome with the spot tail.
 *   P = src/v16_program.rs, G = src/growth_v19.rs, L = src/lev_guard_v22.rs.
 *
 * Every LevGuardRequired site in the program (`git grep LevGuardRequired 4e849bcf -- src`):
 *   P:2107   `LevGuardRequired = 132,`                                         (definition)
 *   P:48133  `return Err(PercolatorError::LevGuardRequired.into());`           handle_batch_trade_cpi: tag 67
 *   P:48356  `return Err(PercolatorError::LevGuardRequired.into());`           lev_trade_post, no guard: tags 10, 119
 *   P:48359  `.map_err(|_| ProgramError::from(PercolatorError::LevGuardRequired))?;`  guard unreadable: tags 10, 119
 *   P:48361  `return Err(PercolatorError::LevGuardRequired.into());`           guard for another asset: tags 10, 119
 * No other file in src/ returns it.
 *
 * Trade family (P:16778-16782 `instruction_manages_own_position_policy`, decode at P:10495 / 10507 / 10520 / 10540 / 11189):
 *   tag   instruction        reaches                                    guard needed?   SDK helper
 *   6     TradeNoCpi         handle_trade_nocpi (P:17003)               never read      refuses (correct)
 *   10    TradeCpi           handle_trade_cpi (P:17033) -> split/post   yes, opens      appends
 *   66    BatchTradeNoCpi    handle_batch_trade_nocpi (P:17057)         never read      refuses (correct)
 *   67    BatchTradeCpi      handle_batch_trade_cpi (P:17078)           an open fails 132 with or without a guard;
 *                                                                       a guard in the tail fails InvalidInstruction
 *                                                                                       refuses (correct)
 *   119   EvictAndTradeCpi   handle_evict_and_trade_cpi (P:16966) -> inner TradeCpi on accounts[1..] (P:28484)
 *                                                                       yes, opens      appends
 *
 * Result: no mismatch. The SDK appends for every tag that can need the guard and refuses the rest.
 * A model of each Rust path is hand-ported below with its lines; the fuzz runs every tag through the SDK helper and the model.
 */
import { randomBytes } from "node:crypto";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { AccountMeta } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import * as B from "../src/solana/lev-guard-v22.js";
import { LEV_GUARD_SEEDS_V22 } from "../src/abi/lev-guard-v22.js";
import { encodeBatchTradeCpi, encodeBatchTradeNoCpi, encodeTradeCpi, encodeTradeNoCpi } from "../src/abi/instructions.js";
import { IX_TAG_EXTENDED_V22, IX_TAG_V22 } from "../src/abi/v22-wire.js";
import { buildEvictAndTradeCpiIxV22 } from "../src/solana/v22.js";
import { spotProofTailV22, withSpotProofTailV22, WSOL_MINT_V22 } from "../src/abi/v22-spot-gate.js";
import type { DepthSourceV22 } from "../src/abi/v22-depth-source.js";

// ============================================================================
// Rust constants (transcribed)
// ============================================================================

/** P:2107 `LevGuardRequired = 132,` (P:2168 `assert!(PercolatorError::LevGuardRequired as u32 == 132)`). */
const RUST_LEV_GUARD_REQUIRED = 132;
/** P:10495 `6 => Self::TradeNoCpi {`, P:10507 `10 => Self::TradeCpi {`, P:10520 `66 => {` (BatchTradeNoCpi), P:10540 `67 => {` (BatchTradeCpi),
 *  P:598 `pub const TAG_EVICT_AND_TRADE_CPI: u8 = 119;`. */
const RUST_TAG = { TradeNoCpi: 6, TradeCpi: 10, BatchTradeNoCpi: 66, BatchTradeCpi: 67, EvictAndTradeCpi: 119 } as const;
/** L:893 `pub const LEV_GUARD_SEED: &[u8] = b"lev_guard";` and P:8331 `&[crate::lev_guard_v22::LEV_GUARD_SEED, market.as_ref()],`. */
const RUST_LEV_GUARD_SEED = "lev_guard";
/** P:686 `pub const KIND_LEV_GUARD: u8 = 17;` */
const RUST_KIND_LEV_GUARD = 17;
/** G:2129 `pub const GROWTH_FLAG_LEV_GUARD: u8 = 0x04;` */
const RUST_GROWTH_FLAG_LEV_GUARD = 0x04;
/** P:707 `pub const LEV_GUARD_REQUIRED_ON_EVERY_GROWTH_ASSET: bool = cfg!(not(feature = "devnet"));` */
const rustRequiredOnEveryGrowthAsset = (build: "devnet" | "mainnet"): boolean => build !== "devnet";

/**
 * Per-tag answer pinned from the Rust paths above.
 *   needsGuard   an open on a guarded asset fails 132 without the guard and passes the guard check with it last.
 *   guardHelps   appending the guard can ever turn a 132 into a pass.
 */
interface TagRow { tag: number; name: string; needsGuard: boolean; guardHelps: boolean; marketIdx: number | null; rust: string }
const RUST_TAG_TABLE: readonly TagRow[] = [
  { tag: RUST_TAG.TradeNoCpi, name: "TradeNoCpi", needsGuard: false, guardHelps: false, marketIdx: null,
    rust: "P:17003 handle_trade_nocpi: no lev_guard_split / lev_trade_pre / lev_trade_post on this path (the guard is never read)" },
  { tag: RUST_TAG.TradeCpi, name: "TradeCpi", needsGuard: true, guardHelps: true, marketIdx: 1,
    rust: "P:17033 handle_trade_cpi -> P:48059 lev_guard_split, P:48060 lev_trade_pre, P:48077 lev_trade_post -> P:48356/48359/48361" },
  { tag: RUST_TAG.BatchTradeNoCpi, name: "BatchTradeNoCpi", needsGuard: false, guardHelps: false, marketIdx: null,
    rust: "P:17057 handle_batch_trade_nocpi: the guard is never read" },
  { tag: RUST_TAG.BatchTradeCpi, name: "BatchTradeCpi", needsGuard: false, guardHelps: false, marketIdx: 1,
    rust: "P:48103 lev_trade_pre per leg, P:48132-48133 risk-increasing -> 132 with no guard lookup; a guard in the tail fails P:20904" },
  { tag: RUST_TAG.EvictAndTradeCpi, name: "EvictAndTradeCpi", needsGuard: true, guardHelps: true, marketIdx: 2,
    rust: "P:28405 market = account 2; P:28484 process_instruction_dispatch(&accounts[1..], TradeCpi) -> handle_trade_cpi" },
];

// ============================================================================
// Hand-port of the Rust guard paths
// ============================================================================

/** G:323-327 `taker_risk_increasing`: `after_q != 0 && (before_q == 0 || (before_q > 0) != (after_q > 0) || after_q.unsigned_abs() > before_q.unsigned_abs())`. */
function rustTakerRiskIncreasing(before: bigint, after: bigint): boolean {
  const abs = (x: bigint): bigint => (x < 0n ? -x : x);
  return after !== 0n && (before === 0n || (before > 0n) !== (after > 0n) || abs(after) > abs(before));
}

/** One account in the simulated runtime. `guard` is set for an initialized guard account (len and kind 17 checked at P:48149-48150). */
interface WorldAcct { programOwned: boolean; guard?: { market: string; asset: number } }
type World = Map<string, WorldAcct>;

/** Market state the guard decision reads (P:48182-48190). */
interface Scenario {
  build: "devnet" | "mainnet";
  growthAsset: boolean;   // P:48182 `let Some(g) = asset_growth_view(&group, a)? else { return Ok(None); };`
  flags: number;          // P:48185 `let guarded = g.flags & growth_v19::GROWTH_FLAG_LEV_GUARD != 0;`
  clamp: boolean;         // P:48186 `let clamp = growth_v19::clamp_enforced_for(...)`
  takerIsLp: boolean;     // P:48190 `if taker_ai.key == lp_ai.key { return Ok(None); }`
  before: bigint;         // taker ADL-effective position before the fill
  after: bigint;          // and after
  asset: number;
}

type Outcome = "ok" | typeof RUST_LEV_GUARD_REQUIRED | "InvalidInstruction" | "ExpectedWritable";

/** P:48166-48199 `lev_trade_pre` (checks at P:48182-48190): does the guard apply? (`Some` = yes.) */
function rustLevTradePreApplies(s: Scenario): boolean {
  if (!s.growthAsset) return false;
  const guarded = (s.flags & RUST_GROWTH_FLAG_LEV_GUARD) !== 0;
  // P:48187 `if !guarded && !(constants::LEV_GUARD_REQUIRED_ON_EVERY_GROWTH_ASSET && clamp) { return Ok(None); }`
  if (!guarded && !(rustRequiredOnEveryGrowthAsset(s.build) && s.clamp)) return false;
  if (s.takerIsLp) return false;
  return true;
}

/**
 * P:48141-48160 `lev_guard_split`: the LAST account only, when program-owned and a guard account.
 *   P:48145 `if let Some((last, rest)) = accounts.split_last() {`
 *   P:48146 `if last.owner == program_id {`
 *   P:48149 `d.len() == state::lev_guard_account_len()` / P:48150 `&& state::check_header_kind(&d, constants::KIND_LEV_GUARD)`
 *   P:48155 `return (rest, Some(last));`   P:48159 `(accounts, None)`
 */
function rustLevGuardSplit(keys: readonly AccountMeta[], world: World): [readonly AccountMeta[], AccountMeta | null] {
  const last = keys[keys.length - 1];
  if (last) {
    const a = world.get(last.pubkey.toBase58());
    if (a?.programOwned && a.guard) return [keys.slice(0, -1), last];
  }
  return [keys, null];
}

/**
 * P:20872-20910 `validate_matcher_tail` (loop at P:20886-20907): any tail account that is a signer or program-owned fails InvalidInstruction
 * (P:20895 `if ai.is_signer`, P:20904 `|| ai.owner == program_id`). Tail = the accounts after the fixed TradeCpi /
 * BatchTradeCpi list (P:21075 / P:22303 `let tail = accounts.get(tail_start..)`); the model uses 7 fixed accounts
 * (signer, market, taker, LP, matcher program, matcher ctx, delegate) and no NFT holder proof.
 */
const FIXED_CPI_ACCOUNTS = 7;
function rustMatcherTailOk(keys: readonly AccountMeta[], world: World): boolean {
  return keys.slice(FIXED_CPI_ACCOUNTS).every((k) => !k.isSigner && !world.get(k.pubkey.toBase58())?.programOwned);
}

/** P:48044-48079 `handle_trade_cpi` + P:48325-48446 `lev_trade_post` up to the guard checks (later rules are LevGuardRefused, 133). */
function rustTradeCpi(keys: readonly AccountMeta[], world: World, s: Scenario): Outcome {
  const [rest, guard] = rustLevGuardSplit(keys, world);   // P:48059
  if (!rustMatcherTailOk(rest, world)) return "InvalidInstruction";
  if (!rustLevTradePreApplies(s)) return "ok";             // P:48078 `None => Ok(()),`
  // P:48351 `if !growth_v19::taker_risk_increasing(taker_before, taker_after) { return Ok(()); }`
  if (!rustTakerRiskIncreasing(s.before, s.after)) return "ok";
  if (!guard) return RUST_LEV_GUARD_REQUIRED;              // P:48355-48356
  const g = world.get(guard.pubkey.toBase58())!.guard!;
  const market = rest[1].pubkey.toBase58();
  // P:48358-48359 lev_guard_read: P:48210 owner, P:48214 `if g.market != market.to_bytes()`, mapped to 132
  if (g.market !== market) return RUST_LEV_GUARD_REQUIRED;
  if (g.asset !== s.asset) return RUST_LEV_GUARD_REQUIRED; // P:48360-48361 `if gd.asset_index != asset_index`
  // P:48446 `lev_guard_store(guard_ai, &gd)` -> P:48221 `expect_writable(ai)?;`
  if (!guard.isWritable) return "ExpectedWritable";
  return "ok";
}

/** P:48086-48136 `handle_batch_trade_cpi`: the inner body validates the whole tail (P:22306), then per leg 132 on any open. */
function rustBatchTradeCpi(keys: readonly AccountMeta[], world: World, s: Scenario): Outcome {
  if (!rustMatcherTailOk(keys, world)) return "InvalidInstruction";
  if (!rustLevTradePreApplies(s)) return "ok";
  // P:48132 `if growth_v19::taker_risk_increasing(before, after) {` / P:48133 `return Err(PercolatorError::LevGuardRequired.into());`
  return rustTakerRiskIncreasing(s.before, s.after) ? RUST_LEV_GUARD_REQUIRED : "ok";
}

/** The guard-relevant outcome of one instruction in the program (other refusals of the trade body are out of scope). */
function rustOutcome(ix: TransactionInstruction, world: World, s: Scenario): Outcome {
  switch (ix.data[0]) {
    case RUST_TAG.TradeNoCpi:
    case RUST_TAG.BatchTradeNoCpi:
      return "ok"; // P:17003 / P:17057: no guard read on the NoCpi paths
    case RUST_TAG.TradeCpi:
      return rustTradeCpi(ix.keys, world, s);
    case RUST_TAG.EvictAndTradeCpi:
      return rustTradeCpi(ix.keys.slice(1), world, s); // P:28484 `process_instruction_dispatch(program_id, &accounts[1..], &trade.encode())?;`
    case RUST_TAG.BatchTradeCpi:
      return rustBatchTradeCpi(ix.keys, world, s);
    default:
      throw new Error(`not a trade tag ${ix.data[0]}`);
  }
}

// ============================================================================
// Fixtures
// ============================================================================

let seed = 0x1ead_6a7d;
const rnd = (): number => {
  seed = (seed * 1_103_515_245 + 12_345) >>> 0;
  return seed / 2 ** 32;
};
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
// random 32 bytes (not Keypair.generate: ed25519 keygen dominates the fuzz time)
const pk = (): PublicKey => new PublicKey(randomBytes(32));
const PROGRAM = new PublicKey("11111111111111111111111111111112");
const MARKET = pk();
const GUARD = B.deriveLevGuardV22(PROGRAM, MARKET)[0];

const tradeCpiData = (asset = 0): Buffer => Buffer.from(encodeTradeCpi({ accountAPortfolioId: 1n, accountAPositionEpoch: 1n, accountBPortfolioId: 2n,
  accountBPositionEpoch: 1n, accountBMatcherSequence: 1n, assetIndex: asset, marketId: 1n, sizeQ: 1n, feeBps: 0n, limitPrice: 0n, backingFeeCapBps: 0 }));

/** [0] signer, [1] market (w), [2] taker (w), [3] LP (w), [4] matcher prog, [5] ctx (w), [6] delegate, then `tail` matcher accounts. */
function cpiKeys(tail: number): AccountMeta[] {
  const ks = [pk(), MARKET, pk(), pk(), pk(), pk(), pk()];
  for (let i = 0; i < tail; i++) ks.push(pk());
  return ks.map((p, i) => ({ pubkey: p, isSigner: i === 0, isWritable: i === 1 || i === 2 || i === 3 || i === 5 }));
}

function buildTagIx(tag: number, asset: number, tail: number): TransactionInstruction {
  const keys = cpiKeys(tail);
  switch (tag) {
    case RUST_TAG.TradeNoCpi:
      return new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.from(encodeTradeNoCpi({ accountAPortfolioId: 1n, accountAPositionEpoch: 1n,
        accountBPortfolioId: 2n, accountBPositionEpoch: 1n, assetIndex: asset, marketId: 1n, sizeQ: 1n, execPrice: 1n, feeBps: 0n, backingFeeCapBps: 0 })) });
    case RUST_TAG.TradeCpi:
      return new TransactionInstruction({ programId: PROGRAM, keys, data: tradeCpiData(asset) });
    case RUST_TAG.BatchTradeNoCpi:
      return new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.from(encodeBatchTradeNoCpi({ legs: [{ assetIndex: asset, marketId: 1n, sizeQ: 1n,
        execPrice: 1n, feeBps: 0n }], accountAPortfolioId: 1n, accountAPositionEpoch: 1n, accountBPortfolioId: 2n, accountBPositionEpoch: 1n })) });
    case RUST_TAG.BatchTradeCpi:
      return new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.from(encodeBatchTradeCpi({ legs: [{ assetIndex: asset, marketId: 1n, sizeQ: 1n,
        feeBps: 0n, limitPrice: 0n }], maxSlippageAtoms: 0n, maxFeeAtoms: 0n, accountAPortfolioId: 1n, accountAPositionEpoch: 1n, accountBPortfolioId: 2n,
        accountBPositionEpoch: 1n, accountBMatcherSequence: 1n })) });
    case RUST_TAG.EvictAndTradeCpi:
      return buildEvictAndTradeCpiIxV22(new TransactionInstruction({ programId: PROGRAM, keys, data: tradeCpiData(asset) }), pk());
    default:
      throw new Error(`no builder for ${tag}`);
  }
}

/** The runtime: the guard PDA is an initialized program-owned guard for MARKET / `asset`; the victim and portfolios are program-owned. */
function worldFor(ix: TransactionInstruction, asset: number): World {
  const w: World = new Map();
  for (const k of ix.keys) w.set(k.pubkey.toBase58(), { programOwned: false });
  const off = ix.data[0] === RUST_TAG.EvictAndTradeCpi ? 1 : 0;
  for (const i of off ? [0, 3, 4] : [2, 3]) w.set(ix.keys[i].pubkey.toBase58(), { programOwned: true }); // (victim,) taker, LP
  w.set(MARKET.toBase58(), { programOwned: true });
  w.set(GUARD.toBase58(), { programOwned: true, guard: { market: MARKET.toBase58(), asset } });
  return w;
}

function randomScenario(asset: number): Scenario {
  const q = (): bigint => pick([0n, 1n, -1n, 5n, -5n, 1_000_000n, -1_000_000n]);
  return { build: pick(["devnet", "mainnet"] as const), growthAsset: rnd() < 0.85, flags: pick([0, 1, 2, RUST_GROWTH_FLAG_LEV_GUARD, 0x07]),
    clamp: rnd() < 0.5, takerIsLp: rnd() < 0.1, before: q(), after: q(), asset };
}

/** The SDK path: the helper when it accepts the tag, else the instruction unchanged. */
function sdkTry(ix: TransactionInstruction): { appended: boolean; ix: TransactionInstruction } {
  try {
    return { appended: true, ix: B.withLevGuardTailV22(ix, MARKET) };
  } catch {
    return { appended: false, ix };
  }
}

const withGuardForced = (ix: TransactionInstruction): TransactionInstruction =>
  new TransactionInstruction({ programId: ix.programId, keys: [...ix.keys, { pubkey: GUARD, isSigner: false, isWritable: true }], data: ix.data });

// ============================================================================
// Tests
// ============================================================================

describe("Rust constants vs SDK", () => {
  it("tags, seed and PDA match", () => {
    expect(IX_TAG_EXTENDED_V22.TradeCpi).toBe(RUST_TAG.TradeCpi);
    expect(IX_TAG_V22.EvictAndTradeCpi).toBe(RUST_TAG.EvictAndTradeCpi);
    expect(LEV_GUARD_SEEDS_V22.guard).toBe(RUST_LEV_GUARD_SEED);
    expect(GUARD.equals(PublicKey.findProgramAddressSync([new TextEncoder().encode(RUST_LEV_GUARD_SEED), MARKET.toBytes()], PROGRAM)[0])).toBe(true);
    expect(RUST_KIND_LEV_GUARD).toBe(17);
    for (const r of RUST_TAG_TABLE) expect(buildTagIx(r.tag, 0, 0).data[0]).toBe(r.tag);
  });
});

describe("per-tag table: SDK helper vs program", () => {
  for (const row of RUST_TAG_TABLE) {
    it(`tag ${row.tag} ${row.name}: SDK ${row.needsGuard ? "appends" : "refuses"} (${row.rust})`, () => {
      const ix = buildTagIx(row.tag, 0, 1);
      const r = sdkTry(ix);
      expect(r.appended).toBe(row.needsGuard);
      if (!r.appended) {
        expect(() => B.withLevGuardTailV22(ix, MARKET)).toThrow(/expected TradeCpi \(10\) or EvictAndTradeCpi \(119\)/);
        return;
      }
      const last = r.ix.keys[r.ix.keys.length - 1];
      expect(last).toEqual({ pubkey: GUARD, isSigner: false, isWritable: true });
      expect(r.ix.keys.filter((k) => k.pubkey.equals(GUARD))).toHaveLength(1);
      expect(r.ix.keys.slice(0, -1)).toEqual(ix.keys);
      expect(r.ix.data.equals(ix.data)).toBe(true);
      expect(B.withLevGuardTailV22(r.ix, MARKET)).toBe(r.ix); // idempotent: same object back
      expect(r.ix.keys[row.marketIdx!].pubkey.equals(MARKET)).toBe(true);
    });
  }

  it("a guarded open: 132 without the guard on 10 / 119 / 67, never on 6 / 66; the guard fixes 10 / 119 only", () => {
    const s: Scenario = { build: "devnet", growthAsset: true, flags: RUST_GROWTH_FLAG_LEV_GUARD, clamp: false, takerIsLp: false, before: 0n, after: 5n, asset: 0 };
    const got = RUST_TAG_TABLE.map((row) => {
      const ix = buildTagIx(row.tag, 0, 0);
      const w = worldFor(ix, 0);
      return [row.tag, rustOutcome(ix, w, s), rustOutcome(withGuardForced(ix), w, s), rustOutcome(sdkTry(ix).ix, w, s)];
    });
    expect(got).toEqual([
      [6, "ok", "ok", "ok"],
      [10, 132, "ok", "ok"],
      [66, "ok", "ok", "ok"],
      [67, 132, "InvalidInstruction", 132], // no account list opens on a guarded asset through a batch: open via TradeCpi
      [119, 132, "ok", "ok"],
    ]);
  });

  it("reduce-only and closing fills never need the guard (P:48351)", () => {
    for (const [before, after] of [[5n, 3n], [5n, 0n], [-5n, -1n], [-5n, 0n], [0n, 0n]] as const) {
      const s: Scenario = { build: "mainnet", growthAsset: true, flags: RUST_GROWTH_FLAG_LEV_GUARD, clamp: true, takerIsLp: false, before, after, asset: 0 };
      for (const row of RUST_TAG_TABLE) {
        const ix = buildTagIx(row.tag, 0, 0);
        expect(rustOutcome(ix, worldFor(ix, 0), s)).toBe("ok");
      }
    }
    expect(rustTakerRiskIncreasing(5n, -1n)).toBe(true); // a flip to a smaller opposite position is an open (G:321-322)
  });

  it("devnet build: clamp alone does not require the guard; mainnet build: it does (P:707, P:48187)", () => {
    const base: Scenario = { build: "devnet", growthAsset: true, flags: 0, clamp: true, takerIsLp: false, before: 0n, after: 1n, asset: 0 };
    const ix = buildTagIx(RUST_TAG.TradeCpi, 0, 0);
    expect(rustOutcome(ix, worldFor(ix, 0), base)).toBe("ok");
    expect(rustOutcome(ix, worldFor(ix, 0), { ...base, build: "mainnet" })).toBe(RUST_LEV_GUARD_REQUIRED);
    expect(rustOutcome(B.withLevGuardTailV22(ix, MARKET), worldFor(ix, 0), { ...base, build: "mainnet" })).toBe("ok");
  });

  it("program guard rules the helper must satisfy: last only, writable, this market, this asset", () => {
    const s: Scenario = { build: "devnet", growthAsset: true, flags: RUST_GROWTH_FLAG_LEV_GUARD, clamp: false, takerIsLp: false, before: 0n, after: 1n, asset: 0 };
    const ix = buildTagIx(RUST_TAG.TradeCpi, 0, 1);
    const w = worldFor(ix, 0);
    const g: AccountMeta = { pubkey: GUARD, isSigner: false, isWritable: true };
    const mk = (keys: AccountMeta[]): TransactionInstruction => new TransactionInstruction({ programId: PROGRAM, keys, data: ix.data });
    // not last: it is a matcher-tail account, program-owned -> P:20904
    expect(rustOutcome(mk([...ix.keys.slice(0, -1), g, ix.keys[ix.keys.length - 1]]), w, s)).toBe("InvalidInstruction");
    // read-only -> P:48221
    expect(rustOutcome(mk([...ix.keys, { ...g, isWritable: false }]), w, s)).toBe("ExpectedWritable");
    // another market's guard (lev_guard_read P:48214, mapped to 132 at P:48359)
    const other = pk();
    const w2 = new Map(w);
    w2.set(other.toBase58(), { programOwned: true, guard: { market: pk().toBase58(), asset: 0 } });
    expect(rustOutcome(mk([...ix.keys, { pubkey: other, isSigner: false, isWritable: true }]), w2, s)).toBe(RUST_LEV_GUARD_REQUIRED);
    // guard bound to another asset -> P:48361
    expect(rustOutcome(mk([...ix.keys, g]), worldFor(ix, 1), s)).toBe(RUST_LEV_GUARD_REQUIRED);
    // the SDK output repairs the first two
    expect(rustOutcome(B.withLevGuardTailV22(mk([...ix.keys.slice(0, -1), g, ix.keys[ix.keys.length - 1]]), MARKET), w, s)).toBe("ok");
    expect(rustOutcome(B.withLevGuardTailV22(mk([...ix.keys, { ...g, isWritable: false }]), MARKET), w, s)).toBe("ok");
  });
});

describe("fuzz: every tag, random market state, SDK path never fails 132 when an account list exists that avoids it", () => {
  it("1,500 cases", () => {
    const tally: Record<string, number> = {};
    const bad: string[] = [];
    for (let n = 0; n < 1_500; n++) {
      const row = pick(RUST_TAG_TABLE);
      const asset = pick([0, 1, 3]);
      const ix = buildTagIx(row.tag, asset, pick([0, 1, 2, 4]));
      const w = worldFor(ix, asset);
      const s = randomScenario(asset);
      const raw = rustOutcome(ix, w, s);
      const forced = rustOutcome(withGuardForced(ix), w, s);
      const sdk = sdkTry(ix);
      const out = rustOutcome(sdk.ix, w, s);
      const required = rustLevTradePreApplies(s) && rustTakerRiskIncreasing(s.before, s.after);
      const key = `${row.tag}:${sdk.appended ? "A" : "R"}:${String(raw)}>${String(out)}`;
      tally[key] = (tally[key] ?? 0) + 1;
      // the program's verdict per tag
      const fixable = raw === RUST_LEV_GUARD_REQUIRED && forced === "ok";
      if (fixable !== (row.guardHelps && required)) bad.push(`model ${key}`);
      if (raw === RUST_LEV_GUARD_REQUIRED && !(row.tag === 10 || row.tag === 119 || row.tag === 67)) bad.push(`132 on ${key}`);
      // the SDK agrees: appends exactly where the guard can help, and its output never fails a fixable 132 or a guard-placement rule
      if (sdk.appended !== row.guardHelps) bad.push(`helper ${key}`);
      if (fixable && out !== "ok") bad.push(`sdk ${key}`);
      if (sdk.appended && out !== "ok") bad.push(`sdk-appended ${key}`);
      if (!sdk.appended && out !== raw) bad.push(`refused-changed ${key}`);
    }
    expect(bad).toEqual([]);
    // every tag hit; both guarded opens (132 -> ok) and batch opens (132 stays) were exercised
    for (const r of RUST_TAG_TABLE) expect(Object.keys(tally).some((k) => k.startsWith(`${r.tag}:`))).toBe(true);
    expect((tally["10:A:132>ok"] ?? 0) + (tally["119:A:132>ok"] ?? 0)).toBeGreaterThan(25);
    expect(tally["67:R:132>132"] ?? 0).toBeGreaterThan(10);
  }, 60_000);
});

describe("tail order with the evict and spot-proof helpers", () => {
  const pin = { active: true, pool: pk(), baseVault: pk(), quoteVault: pk(), quoteMint: WSOL_MINT_V22 } as unknown as DepthSourceV22;
  const spot = spotProofTailV22(PROGRAM, MARKET, pin)!;
  const victim = pk();
  const isGuardLast = (ix: TransactionInstruction): boolean => ix.keys[ix.keys.length - 1]?.pubkey.equals(GUARD) ?? false;
  type Step = "evict" | "spot" | "guard";
  const apply = (ix: TransactionInstruction, step: Step): TransactionInstruction => {
    if (step === "evict") return ix.data[0] === RUST_TAG.TradeCpi ? buildEvictAndTradeCpiIxV22(ix, victim) : ix;
    if (step === "spot") return ix.keys.some((k) => k.pubkey.equals(spot[0].pubkey)) ? ix : withSpotProofTailV22(ix, spot, isGuardLast(ix));
    return B.withLevGuardTailV22(ix, MARKET);
  };
  const orders: Step[][] = [
    ["evict", "spot", "guard"], ["evict", "guard", "spot"], ["spot", "evict", "guard"],
    ["spot", "guard", "evict"], ["guard", "evict", "spot"], ["guard", "spot", "evict"],
  ];

  it("any order of evict / spot / guard: same account list, guard last once (writable, non-signer), spot tail just before it", () => {
    const base = buildTagIx(RUST_TAG.TradeCpi, 0, 1);
    const outs = orders.map((o) => o.reduce(apply, base));
    for (const out of outs) {
      expect(out.data[0]).toBe(RUST_TAG.EvictAndTradeCpi);
      expect(out.keys[0].pubkey.equals(victim)).toBe(true);
      expect(out.keys.filter((k) => k.pubkey.equals(GUARD))).toHaveLength(1);
      expect(out.keys[out.keys.length - 1]).toEqual({ pubkey: GUARD, isSigner: false, isWritable: true });
      expect(out.keys.slice(-1 - spot.length, -1)).toEqual(spot);
      expect(out.keys.map((k) => k.pubkey.toBase58())).toEqual(outs[0].keys.map((k) => k.pubkey.toBase58()));
      // re-applying every helper is a no-op
      expect(B.withLevGuardTailV22(out, MARKET)).toBe(out);
      expect(apply(apply(out, "spot"), "evict")).toBe(out);
    }
    // the program takes the last account of the inner TradeCpi list as the guard (P:28484 accounts[1..] -> P:48059); the spot tail
    // is not modelled at 4e849bcf (see header), so only the split is checked here
    const [rest, g] = rustLevGuardSplit(outs[0].keys.slice(1), worldFor(outs[0], 0));
    expect(g?.pubkey.equals(GUARD)).toBe(true);
    expect(rest).toHaveLength(outs[0].keys.length - 2);
  });

  it("spot proof inserted with levGuardLast=false after the guard is repaired by re-running the guard helper", () => {
    const g = B.withLevGuardTailV22(buildTagIx(RUST_TAG.TradeCpi, 0, 0), MARKET);
    const wrong = withSpotProofTailV22(g, spot, false);
    expect(isGuardLast(wrong)).toBe(false);
    const fixed = B.withLevGuardTailV22(wrong, MARKET);
    expect(isGuardLast(fixed)).toBe(true);
    expect(fixed.keys.slice(-1 - spot.length, -1)).toEqual(spot);
  });
});
