/** Which program ids and accounts a deployment consists of, read from its JSON manifest. Public keys only. */
import { PublicKey } from "@solana/web3.js";
import { parseCoreRules, type CoreRules } from "./core2/constants.js";

export interface LeanPrograms {
  percolator: PublicKey; oracleAdapter: PublicKey; insuranceModule: PublicKey;
  /** null: a deployment without the PropAmm (its trades go against RiskController pools) */ propAmm: PublicKey | null;
}
export interface LeanMakerRef { portfolio: PublicKey; ctx: PublicKey }
export interface LeanMarketRef {
  symbol: string; market: PublicKey; marketId: bigint;
  adapterCfg: PublicKey | null;
  /** the oracle feed account the adapter config names */
  feed: PublicKey | null;
  insPool: PublicKey | null; insCooldownSlots: bigint; insWithdrawDelaySlots: bigint;
  bufPool: PublicKey | null; bufCooldownSlots: bigint; bufWithdrawDelaySlots: bigint;
  /** this market's maker, when it is not the deployment's */
  maker: LeanMakerRef | null;
}
export interface LeanDeployment {
  cluster: string | null;
  programs: LeanPrograms;
  dex: PublicKey;
  quoteMint: PublicKey;
  markets: Record<string, LeanMarketRef>;
  /** the PropAmm maker trades go against */
  maker: LeanMakerRef | null;
  coreRules: CoreRules;
}

type Obj = Record<string, any>;
const key = (o: Obj | undefined, field: string, where: string): PublicKey => {
  const v = o?.[field];
  if (typeof v !== "string") throw new Error(`${where}: missing public key field "${field}"`);
  try { return new PublicKey(v); } catch { throw new Error(`${where}: field "${field}" is not a public key: ${v}`); }
};
const optKey = (o: Obj | undefined, field: string, where: string) => (typeof o?.[field] === "string" ? key(o, field, where) : null);
const big = (o: Obj | undefined, field: string, where: string, least = 0n): bigint => {
  const v = o?.[field] ?? (least === 0n ? 0 : undefined);
  let n: bigint;
  try { n = BigInt(v as string | number); } catch { throw new Error(`${where}: field "${field}" is not a whole number: ${v ?? "(missing)"}`); }
  if (n < least) throw new Error(`${where}: field "${field}" must be at least ${least}, got ${n}`);
  return n;
};
const maker = (o: Obj | undefined, where: string): LeanMakerRef | null =>
  o ? { portfolio: key(o, "portfolio", where), ctx: key(o, "ctx", where) } : null;

/**
 * A stack manifest (schema percolator-lean-stack/1: programs.<name>.id, dex, mint) in the flat shape. Toly's programs are
 * read from `programs`, not from a `legacy` block. Markets are launched through the Launcher, so none are listed.
 */
function fromStack(m: Obj): Obj {
  const id = (...names: string[]) => names.map((n) => m.programs?.[n]?.id).find((v) => typeof v === "string");
  return {
    coreRules: m.coreRules, cluster: m.network,
    percolator: id("percolator"), oracleAdapter: id("oracle_adapter"),
    insuranceModule: id("insurance_module"), propAmm: id("propamm", "prop_amm"),
    dex: m.dex ?? m.singletons?.dex, usdc: m.mint ?? m.singletons?.quoteMint, markets: m.markets ?? {}, maker: m.maker,
  };
}

/**
 * The flat manifest or a stack manifest. Throws on a manifest of other Core rules, or a missing program id, dex or market
 * field.
 */
export function deploymentFromManifest(m: unknown): LeanDeployment {
  const raw = m as Obj;
  const man: Obj = typeof raw?.schema === "string" && raw.schema.startsWith("percolator-lean-stack/") ? fromStack(raw) : raw;
  const coreRules = parseCoreRules(man?.coreRules, "manifest.coreRules");
  const programs: LeanPrograms = {
    percolator: key(man, "percolator", "manifest"), oracleAdapter: key(man, "oracleAdapter", "manifest"),
    insuranceModule: key(man, "insuranceModule", "manifest"), propAmm: optKey(man, "propAmm", "manifest"),
  };
  const markets: Record<string, LeanMarketRef> = {};
  for (const [symbol, x] of Object.entries<Obj>(man.markets ?? {})) {
    const where = `manifest.markets.${symbol}`;
    markets[symbol] = {
      symbol, market: key(x, "market", where), marketId: big(x, "marketId", where, 1n), adapterCfg: optKey(x, "adapterCfg", where),
      feed: optKey(x, "feed", where) ?? optKey(man.pythOracle?.markets?.[symbol], "priceFeedAccount", where),
      insPool: optKey(x, "insPool", where), insCooldownSlots: big(x, "insCooldownSlots", where), insWithdrawDelaySlots: big(x, "insWithdrawDelaySlots", where),
      bufPool: optKey(x, "bufPool", where), bufCooldownSlots: big(x, "bufCooldownSlots", where), bufWithdrawDelaySlots: big(x, "bufWithdrawDelaySlots", where),
      maker: maker(x.maker, `${where}.maker`),
    };
  }
  const usesMaker = man.maker || Object.values<Obj>(man.markets ?? {}).some((x) => x.maker);
  if (usesMaker && !programs.propAmm) throw new Error('manifest: it names a maker, but no program "propAmm"');
  return {
    cluster: typeof man.cluster === "string" ? man.cluster : null,
    programs, dex: key(man, "dex", "manifest"), quoteMint: key(man, "usdc", "manifest"), markets,
    maker: maker(man.maker, "manifest.maker"), coreRules,
  };
}
