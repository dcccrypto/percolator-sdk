/**
 * Deployment description: which program ids / accounts a Lean deployment consists of. Read from the manifest format
 * Toly's runbooks write (lean-mainnet-v9.json; scripts/lean-v2-deploy.ts, _ub-deploy.ts), so one parser serves
 * mainnet, devnet and the local e2e. Only public keys are read; nothing here touches a secret.
 */
import { PublicKey } from "@solana/web3.js";
import { parseCoreRules, type CoreRules } from "./core-rules.js";
import { manifestAbi } from "../vendor/percolator-cli/lean/abi.js";

export interface LeanPrograms {
  percolator: PublicKey; oracleAdapter: PublicKey; rewardModule: PublicKey;
  insuranceModule: PublicKey; oracleAmmMatcher: PublicKey; percolatorVault: PublicKey;
}
export interface LeanMarketRef {
  symbol: string; market: PublicKey; marketId: bigint; adapterCfg: PublicKey;
  /** the oracle feed account the adapter cfg pins (manifest pythOracle.markets[sym].priceFeedAccount) */
  feed: PublicKey | null;
  rewardCfg: PublicKey | null;
  insPool: PublicKey | null; insCooldownSlots: bigint; insWithdrawDelaySlots: bigint;
  bufPool: PublicKey | null; bufCooldownSlots: bigint; bufWithdrawDelaySlots: bigint;
}
export interface LeanVaultRef { state: PublicKey; portfolio: PublicKey; authority: PublicKey | null }
export interface LeanDeployment {
  cluster: string | null;
  programs: LeanPrograms;
  dex: PublicKey;
  quoteMint: PublicKey;
  markets: Record<string, LeanMarketRef>;
  /** the OracleAmmMatcher ctx whose LP portfolio the PercolatorVault owns */
  ammCtx: PublicKey | null;
  vault: LeanVaultRef | null;
  /** which Core rule set the stack runs (manifest `coreRules`; missing = leg-v1) */
  coreRules?: CoreRules;
}

const key = (o: Record<string, unknown> | undefined, field: string, where = "manifest"): PublicKey => {
  const v = o?.[field];
  if (typeof v !== "string") throw new Error(`${where}: missing public key field "${field}"`);
  try { return new PublicKey(v); } catch { throw new Error(`${where}: field "${field}" is not a public key: ${v}`); }
};
const optKey = (o: Record<string, unknown> | undefined, field: string) => (typeof o?.[field] === "string" ? new PublicKey(o[field] as string) : null);
const big = (o: Record<string, unknown> | undefined, field: string) => BigInt((o?.[field] as string | number | undefined) ?? 0);

/** Parse a Lean deployment manifest (abi "v2"). Throws on another ABI or on a missing program id / dex / market field. */
export function deploymentFromManifest(m: unknown): LeanDeployment {
  const man = m as Record<string, any>;
  manifestAbi(man);
  const programs: LeanPrograms = {
    percolator: key(man, "percolator"), oracleAdapter: key(man, "oracleAdapter"), rewardModule: key(man, "rewardModule"),
    insuranceModule: key(man, "insuranceModule"), oracleAmmMatcher: key(man, "oracleAmmMatcher"), percolatorVault: key(man, "percolatorVault"),
  };
  const markets: Record<string, LeanMarketRef> = {};
  for (const [symbol, x] of Object.entries<any>(man.markets ?? {})) {
    const where = `manifest.markets.${symbol}`;
    markets[symbol] = {
      symbol, market: key(x, "market", where), marketId: BigInt(x.marketId), adapterCfg: key(x, "adapterCfg", where),
      feed: optKey(man.pythOracle?.markets?.[symbol], "priceFeedAccount"),
      rewardCfg: optKey(x, "rewardCfg"),
      insPool: optKey(x, "insPool"), insCooldownSlots: big(x, "insCooldownSlots"), insWithdrawDelaySlots: big(x, "insWithdrawDelaySlots"),
      bufPool: optKey(x, "bufPool"), bufCooldownSlots: big(x, "bufCooldownSlots"), bufWithdrawDelaySlots: big(x, "bufWithdrawDelaySlots"),
    };
  }
  const v = man.ammVault?.vault;
  return {
    cluster: typeof man.cluster === "string" ? man.cluster : null,
    programs, dex: key(man, "dex"), quoteMint: key(man, "usdc"), markets,
    coreRules: parseCoreRules(man.coreRules, "manifest.coreRules"),
    ammCtx: optKey(man.ammVault, "ctx"),
    vault: v ? { state: key(v, "state", "manifest.ammVault.vault"), portfolio: key(v, "portfolio", "manifest.ammVault.vault"), authority: optKey(v, "authority") } : null,
  };
}
