/**
 * Print a v2.2 market's state: wrapper config, market-group money fields, the vault token balance,
 * and every portfolio of the market (capital, pnl, reserved pnl, active legs).
 *
 * Read-only. The market is an argument; the owner program is read from the account.
 *
 *   PERCOLATOR_RPC_URL=<rpc> npx tsx full-state.ts <market-pubkey>
 *
 * Amounts are raw collateral atoms (no decimals applied). Positions are the stored `basis_pos_q`.
 * RPC calls: getAccountInfo, getProgramAccounts (portfolios of this market), getTokenAccountBalance.
 */
import { Connection, PublicKey } from "@solana/web3.js";
import { pathToFileURL } from "node:url";
import { requireRpcUrl } from "./scripts/config.mjs";
import {
  deriveMarketVaultAccounts,
  parsePortfolioV17,
  parseWrapperConfigV17,
  portfolioFilterForLayout,
  resolveMarketGeometry,
} from "./src/index.js";

/** The subset of `Connection` the script uses (a fake one serves captured fixtures in tests). */
export interface FullStateRpc {
  getAccountInfo(pk: PublicKey): Promise<{ owner: PublicKey; data: Uint8Array } | null>;
  getProgramAccounts(
    program: PublicKey,
    cfg: { filters: ({ dataSize: number } | { memcmp: { offset: number; bytes: string } })[] },
  ): Promise<readonly { pubkey: PublicKey; account: { data: Uint8Array } }[]>;
  getTokenAccountBalance(pk: PublicKey): Promise<{ value: { amount: string; decimals: number } }>;
}

/** Portfolio provenance header: `market_group_id` is the first field after the 16-byte account header. */
const PORTFOLIO_MARKET_OFF = 16;

function u128(d: Uint8Array, off: number): bigint {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  return (v.getBigUint64(off + 8, true) << 64n) | v.getBigUint64(off, true);
}
function u64(d: Uint8Array, off: number): bigint {
  return new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(off, true);
}

/**
 * Fetch and format a v2.2 market. Throws (typed UnknownLayoutError) on anything that is not a v2.2
 * market account, so a v12 slab or another account kind never prints numbers.
 */
export async function marketStateLinesV22(rpc: FullStateRpc, market: PublicKey): Promise<string[]> {
  const info = await rpc.getAccountInfo(market);
  if (!info) throw new Error(`market account not found: ${market.toBase58()}`);
  const data = new Uint8Array(info.data);
  const g = resolveMarketGeometry(data, { parser: "full-state" });
  const L = g.layout;
  const cfg = parseWrapperConfigV17(data);
  const program = info.owner;
  const G = (k: keyof typeof L.group) => g.groupOff + L.group[k];

  const out: string[] = [];
  out.push("=== MARKET STATE (v2.2) ===");
  out.push(`market=${market.toBase58()} program=${program.toBase58()} len=${data.length} layout="${L.name}"`);
  out.push(`marketauth=${cfg.marketauth.toBase58()}`);
  out.push(`collateralMint=${cfg.collateralMint.toBase58()}`);
  out.push(`vault=${u128(data, G("vault"))}`);
  out.push(`insurance=${u128(data, G("insurance"))}`);
  out.push(`cTot=${u128(data, G("cTot"))}`);
  out.push(`mode=${data[G("mode")]}`);
  out.push(`materializedPortfolioCount=${u64(data, G("materializedPortfolioCount"))}`);  out.push(`oracleMode=${cfg.oracleMode} oracleTargetPriceE6=${cfg.oracleTargetPriceE6} markEwmaE6=${cfg.markEwmaE6} lastGoodOracleSlot=${cfg.lastGoodOracleSlot}`);

  const f = portfolioFilterForLayout(L);
  const pfs = await rpc.getProgramAccounts(program, {
    filters: [{ dataSize: f.dataSize }, { memcmp: f.versionMemcmp }, { memcmp: { offset: PORTFOLIO_MARKET_OFF, bytes: market.toBase58() } }],
  });
  const rows = [...pfs].sort((a, b) => a.pubkey.toBase58().localeCompare(b.pubkey.toBase58()));
  const materialized = u64(data, G("materializedPortfolioCount"));
  out.push("");
  out.push(`=== PORTFOLIOS (${rows.length}) ===`);
  if (BigInt(rows.length) !== materialized) {
    out.push(`note: materializedPortfolioCount=${materialized} but ${rows.length} portfolios of ${f.dataSize} B / VERSION ${L.version} found; portfolios of another size or layout are not listed`);
  }
  for (const { pubkey, account } of rows) {
    let p;
    try {
      p = parsePortfolioV17(new Uint8Array(account.data));
    } catch (e) {
      out.push(`portfolio=${pubkey.toBase58()} error=${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    out.push(`portfolio=${pubkey.toBase58()} owner=${p.owner.toBase58()} capital=${p.capital} pnl=${p.pnl} reservedPnl=${p.reservedPnl}`);
    p.legs.forEach((leg, i) => {
      if (leg.active) out.push(`  leg=${i} asset=${leg.assetIndex} side=${leg.side} basisPosQ=${leg.basisPosQ}`);
    });
  }

  const { vaultToken } = deriveMarketVaultAccounts(program, market, cfg.collateralMint);
  out.push("");
  try {
    const b = await rpc.getTokenAccountBalance(vaultToken);
    out.push(`vaultToken=${vaultToken.toBase58()} amount=${b.value.amount} decimals=${b.value.decimals}`);
  } catch (e) {
    out.push(`vaultToken=${vaultToken.toBase58()} error=${e instanceof Error ? e.message : String(e)}`);
  }
  return out;
}

async function main(): Promise<void> {
  const arg = process.argv[2];
  if (!arg) throw new Error("usage: npx tsx full-state.ts <market-pubkey>");
  const conn = new Connection(requireRpcUrl(), "confirmed");
  for (const line of await marketStateLinesV22(conn, new PublicKey(arg))) console.log(line);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
