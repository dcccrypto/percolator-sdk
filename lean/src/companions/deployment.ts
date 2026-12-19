/**
 * Which companion programs (and canonical config accounts) a deployment runs. Public keys only. JSON shape:
 *   { "launcher": "<program id>", "betaGate": "...", "feedRelay": "...", "positionCustody": "...", "riskController": "...",
 *     "earnTranche": "...", "bufferTranche": "...", "longTailVault": "...",
 *     "launcherCfgs": ["<canonical LauncherCfg>"], "gateCfg": "<GateCfg>", "ltvRoots": ["<canonical LtvRoot>"] }
 * Every field is optional (a deployment may run only some companions); unknown fields are rejected so a typo is not silent.
 * Staking needs no program id of its own: it is Toly's InsuranceModule (kind-1 buffer pool) from the Lean deployment.
 */
import { PublicKey } from "@solana/web3.js";
import { COMPANION_OPS, type CompanionName, type CompanionPrograms } from "./ops.js";

export interface CompanionDeployment {
  programs: CompanionPrograms;
  /** canonical LauncherCfg accounts: `isOurMarket` accepts a market record only if its cfg is one of these */
  launcherCfgs: PublicKey[];
  gateCfg: PublicKey | null;
  /** canonical LtvRoot accounts (the root is a fresh account the LTV program owns, not a PDA): `getLtvRoot()` reads the first */
  ltvRoots?: PublicKey[];
}

const NAMES = Object.keys(COMPANION_OPS) as CompanionName[];
const pk = (v: unknown, where: string): PublicKey => {
  if (typeof v !== "string") throw new Error(`${where}: expected a base58 public key string`);
  try { return new PublicKey(v); } catch { throw new Error(`${where}: not a public key: ${v}`); }
};

export function companionDeploymentFromJson(j: unknown): CompanionDeployment {
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("companion deployment: expected an object");
  const o = j as Record<string, unknown>;
  const known = new Set<string>([...NAMES, "launcherCfgs", "gateCfg", "ltvRoots"]);
  for (const k of Object.keys(o)) if (!known.has(k)) throw new Error(`companion deployment: unknown field "${k}" (known: ${[...known].join(", ")})`);
  const programs: CompanionPrograms = {};
  for (const n of NAMES) if (o[n] !== undefined) programs[n] = pk(o[n], n);
  const cfgs = o.launcherCfgs === undefined ? [] : o.launcherCfgs;
  if (!Array.isArray(cfgs)) throw new Error("launcherCfgs: expected an array");
  const roots = o.ltvRoots === undefined ? [] : o.ltvRoots;
  if (!Array.isArray(roots)) throw new Error("ltvRoots: expected an array");
  return { programs, launcherCfgs: cfgs.map((c, i) => pk(c, `launcherCfgs[${i}]`)), gateCfg: o.gateCfg === undefined ? null : pk(o.gateCfg, "gateCfg"),
    ltvRoots: roots.map((c, i) => pk(c, `ltvRoots[${i}]`)) };
}
