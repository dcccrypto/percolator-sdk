/**
 * close-market-v3.ts — retire a v2.2 market (wrapper VERSION 19) and return its capital / rent.
 *
 * Flow (each step re-reads live CAS values right before it is built):
 *   1. ResolveMarket (tag 19, 17 B)       — only while the market is Live (header mode 0).
 *   2. ClosePortfolio (tag 8, 25 B)        — one per EMPTY portfolio of this market (marketauth terminal cleanup,
 *                                            Resolved only). Non-empty portfolios are listed and skipped: they need
 *                                            CloseResolved first.
 *   3. WithdrawInsurance (tag 41, 17 B)    — only with --withdraw-insurance <atoms> (insurance re-credited by an earlier
 *                                            CloseSlab that returned Ok without closing; signer = insurance authority).
 *   4. CloseSlab (tag 13, 9 B)             — LOOPED with a bound: it can return Ok WITHOUT closing (persisted fee-leg
 *                                            re-book step or windowed ScanProgress, prog rc23 :26131-26145), so the
 *                                            script retries until the account is the 16-byte closed-market tombstone.
 *
 * DEVNET ONLY. Simulates by default and sends NOTHING unless --send is passed.
 *
 *   npx tsx scripts/close-market-v3.ts --program <wrapper id> --market <market> [--authority <pubkey>] \
 *     [--withdraw-insurance <atoms>] [--max-close-attempts 8] [--send]
 *
 * Simulation needs no secret key: pass --authority <marketauth pubkey> (or set PERCOLATOR_ADMIN_KEYPAIR, whose pubkey
 * is then used). --send needs PERCOLATOR_ADMIN_KEYPAIR. PERCOLATOR_RPC_URL must point at devnet.
 *
 * Not planned here: protocol-fee (tag 84) and creator-fee (tag 90) legs. If CloseSlab refuses with 71
 * (CloseSlabFeesOutstanding), use planCloseSlabAttempt (src/solana/market-lifecycle.ts) with those legs.
 */
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { pathToFileURL } from "node:url";
import {
  encodeCloseAccount,
  encodeCloseSlab,
  encodeResolveMarket,
  encodeWithdrawInsurance,
} from "../src/abi/instructions.js";
import {
  ACCOUNTS_CLOSE_ACCOUNT,
  ACCOUNTS_CLOSE_SLAB,
  ACCOUNTS_CLOSE_SLAB_SECONDARY,
  ACCOUNTS_RESOLVE_MARKET,
  ACCOUNTS_WITHDRAW_INSURANCE,
  buildAccountMetas,
} from "../src/abi/accounts.js";
import { resolveMarketGeometry } from "../src/abi/layout.js";
import {
  parseAssetControlSequencesV17,
  parsePortfolioV17,
  parseWrapperConfigV17,
  V17_HEADER_LEN,
  V17_KIND_OFF,
} from "../src/solana/slab.js";
import { deriveCanonicalVaultForAuthority, deriveLpVaultRegistry, deriveVaultAuthority } from "../src/solana/pda.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "../src/solana/spl-token-lite.js";
import { isClosedMarketTombstone } from "../src/solana/market-lifecycle.js";
import { deriveInsuranceUnitsV22, P4_FLAG_INS_UNITS_REQUIRED_V22 } from "../src/abi/v22-wire.js";
import { withInsuranceUnitsTailV22 } from "../src/solana/v22.js";
import { readAdminSecretKey, requireAdminKeypairPath, requireRpcUrl } from "./config.mjs";

// ============================================================================
// Pure readers / builders (no RPC, no keys) — imported by the offline harness
// ============================================================================

const ZERO_KEY = new PublicKey(new Uint8Array(32));

/** Header `mode`: 0 Live, 1 Resolved. */
export const MARKET_MODE_LIVE = 0;
export const MARKET_MODE_RESOLVED = 1;

/** Everything the close flow reads from a v2.2 market account. */
export interface CloseMarketStateV22 {
  mode: number;
  /** Asset-0 `authority_epoch` (CAS for ResolveMarket and CloseSlab, expected-current). */
  authorityEpoch: bigint;
  /** `header.next_market_id` — ResolveMarket's `asset_generation_frontier` CAS (rc23 :14415-14423). */
  assetGenerationFrontier: bigint;
  /** Group insurance (u128 atoms). */
  insurance: bigint;
  /** Group vault accounting balance (u128 atoms). */
  vaultBalance: bigint;
  marketauth: PublicKey;
  collateralMint: PublicKey;
  /** null on single-collateral markets. */
  secondaryCollateralMint: PublicKey | null;
  materializedPortfolioCount: bigint;
  /** Asset-0 profile p4 flag INS_UNITS_REQUIRED: tag 41 then needs the `["ins_units", market]` account (rc23 :39560-39566). */
  insuranceUnitsRequired: boolean;
}

/**
 * Read the close-flow fields from a v2.2 (or v2.1) market account. VERSION-keyed geometry via
 * `resolveMarketGeometry`; throws on anything that is not a market account.
 *
 * `next_market_id` has no SDK reader: in `MarketGroupV16HeaderAccount` it is followed by oracle_epoch,
 * funding_epoch, slot_last (u64 each) and then current_slot, in v2.1 and in the rc23 engine (c630fce4
 * `src/v16.rs` :9229-9233), so it sits at `current_slot - 32`.
 */
export function readCloseMarketStateV22(data: Uint8Array): CloseMarketStateV22 {
  const g = resolveMarketGeometry(data, { parser: "close-market-v3", strictLength: false });
  if (g.slotCount < 1) throw new Error("close-market-v3: market has no asset slot 0");
  const G = g.layout.group;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (off: number) => dv.getBigUint64(off, true);
  const u128 = (off: number) => u64(off) | (u64(off + 8) << 64n);
  const cfg = parseWrapperConfigV17(data);
  return {
    mode: data[g.groupOff + G.mode],
    authorityEpoch: parseAssetControlSequencesV17(data, g.slotOff(0)).authorityEpoch,
    assetGenerationFrontier: u64(g.groupOff + G.currentSlot - 32),
    insurance: u128(g.groupOff + G.insurance),
    vaultBalance: u128(g.groupOff + G.vault),
    marketauth: cfg.marketauth,
    collateralMint: cfg.collateralMint,
    secondaryCollateralMint: cfg.secondaryCollateralMint.equals(ZERO_KEY) ? null : cfg.secondaryCollateralMint,
    materializedPortfolioCount: u64(g.groupOff + G.materializedPortfolioCount),
    insuranceUnitsRequired: (data[g.slotOff(0) + g.layout.wrapperSlot.oracleProfile + g.layout.wrapperSlot.profileP4Flags] & P4_FLAG_INS_UNITS_REQUIRED_V22) !== 0,
  };
}

/** True if the market account is gone or is the 16-byte closed-market tombstone. */
export function isMarketClosed(data: Uint8Array | null): boolean {
  return isClosedMarketTombstone(data);
}

/** ResolveMarket (tag 19): 17 B, [admin(s), market(w)]. */
export function buildResolveMarketIxV22(
  programId: PublicKey, market: PublicKey, admin: PublicKey, s: Pick<CloseMarketStateV22, "assetGenerationFrontier" | "authorityEpoch">,
): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    keys: buildAccountMetas(ACCOUNTS_RESOLVE_MARKET, { admin, market }),
    data: Buffer.from(encodeResolveMarket({ assetGenerationFrontier: s.assetGenerationFrontier, authorityEpoch: s.authorityEpoch })),
  });
}

/** One portfolio's close decision. */
export interface PortfolioClosePlan {
  portfolio: PublicKey;
  owner: PublicKey;
  empty: boolean;
  /** Present only when `empty`. */
  ix?: TransactionInstruction;
}

/**
 * ClosePortfolio (tag 8): 25 B, [closer(sw), market(w), portfolio(w)]. Binds the LIVE portfolio_id,
 * matcher sequence and position epoch (rc23 :21711-21730 → EngineStale if any moved). Only an empty
 * portfolio can be deregistered; others are returned with `empty: false` and no instruction.
 */
export function planClosePortfolioV22(
  programId: PublicKey, market: PublicKey, closer: PublicKey, portfolio: PublicKey, portfolioData: Uint8Array,
): PortfolioClosePlan {
  const p = parsePortfolioV17(portfolioData);
  if (!p.marketGroupId.equals(market)) {
    throw new Error(`close-market-v3: portfolio ${portfolio.toBase58()} belongs to market ${p.marketGroupId.toBase58()}`);
  }
  const empty = p.capital === 0n && p.pnl === 0n && p.reservedPnl === 0n && p.activeBitmap === 0n && !p.legs.some((l) => l.active);
  if (!empty) return { portfolio, owner: p.owner, empty };
  return {
    portfolio,
    owner: p.owner,
    empty,
    ix: new TransactionInstruction({
      programId,
      keys: buildAccountMetas(ACCOUNTS_CLOSE_ACCOUNT, { owner: closer, market, portfolio }),
      data: Buffer.from(encodeCloseAccount({
        portfolioId: p.portfolioId,
        expectedSequence: p.matcherSequence,
        positionEpoch: p.matcherPositionEpoch,
      })),
    }),
  };
}

/**
 * WithdrawInsurance (tag 41): 17 B, [authority(sw), market(w), destToken(w), vaultToken(w), vaultAuthority, tokenProgram],
 * plus the writable `["ins_units", market]` account on a units market (refused without it, rc23 :39807-39810).
 * `authority` must be the insurance domain's insurance_authority; the script passes the closer (marketauth).
 */
export function buildWithdrawInsuranceIxV22(
  programId: PublicKey, market: PublicKey, authority: PublicKey, destToken: PublicKey, collateralMint: PublicKey, amount: bigint,
  insuranceUnitsRequired = false,
): TransactionInstruction {
  if (amount <= 0n) throw new Error("close-market-v3: WithdrawInsurance amount must be > 0");
  const [vaultAuthority] = deriveVaultAuthority(programId, market);
  const [vaultToken] = deriveCanonicalVaultForAuthority(vaultAuthority, collateralMint);
  const ix = new TransactionInstruction({
    programId,
    keys: buildAccountMetas(ACCOUNTS_WITHDRAW_INSURANCE, {
      authority, market, destToken, vaultToken, vaultAuthority, tokenProgram: TOKEN_PROGRAM_ID,
    }),
    data: Buffer.from(encodeWithdrawInsurance({ amount })),
  });
  return insuranceUnitsRequired ? withInsuranceUnitsTailV22(ix, deriveInsuranceUnitsV22(programId, market)[0]) : ix;
}

/**
 * CloseSlab (tag 13): 9 B. `ACCOUNTS_CLOSE_SLAB` (6) on single-collateral markets, `ACCOUNTS_CLOSE_SLAB_SECONDARY`
 * (8) when `secondary_collateral_mint != 0` (rc23 :26249-26251). `dest` must be the live marketauth.
 */
export function buildCloseSlabIxV22(
  programId: PublicKey, market: PublicKey, closer: PublicKey,
  s: Pick<CloseMarketStateV22, "authorityEpoch" | "collateralMint" | "secondaryCollateralMint">,
): TransactionInstruction {
  const [vaultAuthority] = deriveVaultAuthority(programId, market);
  const [vault] = deriveCanonicalVaultForAuthority(vaultAuthority, s.collateralMint);
  const destAta = getAssociatedTokenAddressSync(s.collateralMint, closer, true);
  const base = { dest: closer, slab: market, vault, vaultAuthority, destAta, tokenProgram: TOKEN_PROGRAM_ID };
  const keys = s.secondaryCollateralMint
    ? buildAccountMetas(ACCOUNTS_CLOSE_SLAB_SECONDARY, {
      ...base,
      secondaryVault: deriveCanonicalVaultForAuthority(vaultAuthority, s.secondaryCollateralMint)[0],
      secondaryDestAta: getAssociatedTokenAddressSync(s.secondaryCollateralMint, closer, true),
    })
    : buildAccountMetas(ACCOUNTS_CLOSE_SLAB, base);
  return new TransactionInstruction({ programId, keys, data: Buffer.from(encodeCloseSlab(s.authorityEpoch)) });
}

// ============================================================================
// CLI (RPC). Only runs when this file is executed directly.
// ============================================================================

/** Solana devnet genesis hash; --send refuses any other cluster. */
const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

/** Portfolios per transaction (each adds one account + 25 B data; keeps the tx well under 1232 B). */
const PORTFOLIOS_PER_TX = 8;

interface CliArgs {
  programId: PublicKey;
  market: PublicKey;
  authority: PublicKey | null;
  withdrawInsurance: bigint;
  maxCloseAttempts: number;
  send: boolean;
}

export function parseCliArgs(argv: readonly string[]): CliArgs {
  const val = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    if (i < 0) return undefined;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
    return v;
  };
  const program = val("--program");
  const market = val("--market");
  if (!program || !market) throw new Error("usage: close-market-v3.ts --program <wrapper id> --market <market> [--authority <pubkey>] [--withdraw-insurance <atoms>] [--max-close-attempts N] [--send]");
  const authority = val("--authority");
  const maxCloseAttempts = Number(val("--max-close-attempts") ?? "8");
  if (!Number.isInteger(maxCloseAttempts) || maxCloseAttempts < 1 || maxCloseAttempts > 64) {
    throw new Error("--max-close-attempts must be an integer in [1, 64]");
  }
  const wi = val("--withdraw-insurance");
  if (wi !== undefined && !/^\d+$/.test(wi)) throw new Error("--withdraw-insurance must be a decimal atom amount");
  return {
    programId: new PublicKey(program),
    market: new PublicKey(market),
    authority: authority ? new PublicKey(authority) : null,
    withdrawInsurance: wi === undefined ? 0n : BigInt(wi),
    maxCloseAttempts,
    send: argv.includes("--send"),
  };
}

async function fetchMarketPortfolios(conn: Connection, programId: PublicKey, market: PublicKey): Promise<{ pubkey: PublicKey; data: Uint8Array }[]> {
  const res = await conn.getProgramAccounts(programId, {
    commitment: "confirmed",
    filters: [
      { memcmp: { offset: V17_KIND_OFF, bytes: "3" } }, // base58("\x02") = "3": kind 2 (Portfolio)
      { memcmp: { offset: V17_HEADER_LEN, bytes: market.toBase58() } }, // provenance market_group_id
    ],
  });
  return res.map((r) => ({ pubkey: r.pubkey, data: new Uint8Array(r.account.data) }));
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const conn = new Connection(requireRpcUrl(), "confirmed");
  let signer: Keypair | null = null;
  if (args.send) {
    // DEVNET ONLY: refuse to sign for any other cluster.
    if ((await conn.getGenesisHash()) !== DEVNET_GENESIS_HASH) throw new Error("--send is devnet only: PERCOLATOR_RPC_URL is not a devnet endpoint");
    signer = Keypair.fromSecretKey(readAdminSecretKey(requireAdminKeypairPath()));
    if (args.authority && !args.authority.equals(signer.publicKey)) throw new Error("--authority does not match the admin keypair");
  }
  const authority = args.authority ?? signer?.publicKey
    ?? Keypair.fromSecretKey(readAdminSecretKey(requireAdminKeypairPath())).publicKey;
  const { programId, market } = args;

  const readMarket = async () => {
    const info = await conn.getAccountInfo(market, "confirmed");
    return info ? new Uint8Array(info.data) : null;
  };
  const run = async (label: string, ixs: TransactionInstruction[]): Promise<boolean> => {
    const tx = new Transaction();
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }));
    for (const ix of ixs) tx.add(ix);
    tx.feePayer = authority;
    tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
    if (!signer) {
      const res = await conn.simulateTransaction(tx);
      console.log(`[simulate] ${label}: ${res.value.err ? JSON.stringify(res.value.err) : "OK"} | CU ${res.value.unitsConsumed}`);
      if (res.value.err) console.log((res.value.logs ?? []).slice(-12).join("\n"));
      return !res.value.err;
    }
    const sig = await sendAndConfirmTransaction(conn, tx, [signer], { commitment: "confirmed", maxRetries: 3 });
    console.log(`[send] ${label}: ${sig}`);
    return true;
  };

  let data = await readMarket();
  if (!data) throw new Error(`market ${market.toBase58()} not found`);
  if (isMarketClosed(data)) { console.log("Market is already closed (tombstone)."); return; }
  const s = readCloseMarketStateV22(data);
  console.log("Market:", market.toBase58(), "| mode:", s.mode === MARKET_MODE_LIVE ? "Live" : s.mode === MARKET_MODE_RESOLVED ? "Resolved" : s.mode);
  console.log("  authority_epoch:", s.authorityEpoch, "| next_market_id:", s.assetGenerationFrontier);
  console.log("  insurance atoms:", s.insurance, "| vault atoms:", s.vaultBalance, "| portfolios:", s.materializedPortfolioCount);
  console.log("  marketauth:", s.marketauth.toBase58(), "| closer:", authority.toBase58());
  if (!s.marketauth.equals(authority)) console.log("  WARNING: closer is not the live marketauth; ResolveMarket / CloseSlab will refuse.");
  if (!PublicKey.isOnCurve(authority.toBytes())) {
    console.log("  WARNING: closer is a PDA (off-curve); it can only sign through its owning program's CPI, not this script's --send.");
  }
  if (await conn.getAccountInfo(deriveLpVaultRegistry(programId, market)[0])) {
    console.log("  WARNING: market has an Earn LP vault — CloseSlab can never retire it (dead-share floor); rent is unrecoverable.");
  }
  console.log(signer ? "\n*** SEND MODE ***\n" : "\n*** SIMULATE (default; pass --send to send) ***\n");

  // 1. Resolve.
  const pre: TransactionInstruction[] = [];
  if (s.mode === MARKET_MODE_LIVE) pre.push(buildResolveMarketIxV22(programId, market, authority, s));
  else if (s.mode !== MARKET_MODE_RESOLVED) throw new Error(`unexpected market mode ${s.mode}`);

  // 2. Empty portfolios.
  const found = await fetchMarketPortfolios(conn, programId, market);
  const closeIxs: TransactionInstruction[] = [];
  for (const { pubkey, data: pd } of found) {
    let p: PortfolioClosePlan;
    try {
      p = planClosePortfolioV22(programId, market, authority, pubkey, pd);
    } catch (e) {
      // e.g. a portfolio written by an older engine (layout discriminator mismatch): never guess its CAS fields.
      console.log(`  skip portfolio ${pubkey.toBase58()}: cannot decode (${(e as Error).message})`);
      continue;
    }
    if (p.ix) closeIxs.push(p.ix);
    else console.log(`  skip non-empty portfolio ${p.portfolio.toBase58()} (owner ${p.owner.toBase58()}): needs CloseResolved first`);
  }
  console.log(`  ${closeIxs.length} empty portfolio(s) to close, ${found.length - closeIxs.length} skipped`);

  if (!signer) {
    // One simulated pass: [Resolve] + first portfolio batch + [WithdrawInsurance] + CloseSlab. CAS values are the
    // ones read above; ResolveMarket and ClosePortfolio do not advance them.
    const ixs = [...pre, ...closeIxs.slice(0, PORTFOLIOS_PER_TX)];
    if (args.withdrawInsurance > 0n) {
      ixs.push(buildWithdrawInsuranceIxV22(programId, market, authority, getAssociatedTokenAddressSync(s.collateralMint, authority, true), s.collateralMint, args.withdrawInsurance, s.insuranceUnitsRequired));
    }
    ixs.push(buildCloseSlabIxV22(programId, market, authority, s));
    await run(`${ixs.map((ix) => ix.data[0]).join(",")} (tags)`, ixs);
    if (closeIxs.length > PORTFOLIOS_PER_TX) console.log(`  (${closeIxs.length - PORTFOLIOS_PER_TX} more portfolio closes would go in later txs)`);
    console.log("CloseSlab may return Ok without closing; with --send the script retries it up to --max-close-attempts.");
    return;
  }

  if (pre.length) await run("ResolveMarket", pre);
  for (let i = 0; i < closeIxs.length; i += PORTFOLIOS_PER_TX) {
    await run(`ClosePortfolio x${Math.min(PORTFOLIOS_PER_TX, closeIxs.length - i)}`, closeIxs.slice(i, i + PORTFOLIOS_PER_TX));
  }
  if (args.withdrawInsurance > 0n) {
    await run("WithdrawInsurance", [buildWithdrawInsuranceIxV22(programId, market, authority, getAssociatedTokenAddressSync(s.collateralMint, authority, true), s.collateralMint, args.withdrawInsurance, s.insuranceUnitsRequired)]);
  }

  // 4. CloseSlab, bounded loop: re-read the live authority_epoch before each attempt.
  for (let attempt = 1; attempt <= args.maxCloseAttempts; attempt++) {
    data = await readMarket();
    if (isMarketClosed(data)) { console.log("\nMarket CLOSED."); return; }
    const live = readCloseMarketStateV22(data!);
    await run(`CloseSlab attempt ${attempt}/${args.maxCloseAttempts}`, [buildCloseSlabIxV22(programId, market, authority, live)]);
  }
  data = await readMarket();
  if (isMarketClosed(data)) { console.log("\nMarket CLOSED."); return; }
  throw new Error(`market still open after ${args.maxCloseAttempts} CloseSlab attempts (Ok without closing: scan progress or re-booked fee/insurance legs). Re-run, or withdraw the re-credited insurance with --withdraw-insurance.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error("Fatal:", e instanceof Error ? (e.message || e.name || String(e)) : e); process.exit(1); });
}
