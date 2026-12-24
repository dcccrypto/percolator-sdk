/**
 * Which add-on programs (and canonical config accounts) a deployment runs. Public keys only. Two shapes:
 *   flat:  { launcher, betaGate, feedRelay, pushFeed, positionCustody, riskController, bufferTranche, longTailVault, launcherCfgs: [..], gateCfg }
 *   stack manifest (schema percolator-lean-stack/1): programs.<snake_name>.id, singletons.{launcherCfg, betaGateCfg}
 * Every program is optional. An unknown field of the flat shape is refused, so that a typo is not silent.
 */
import { PublicKey } from "@solana/web3.js";
import { COMPANION_OPS, type CompanionName, type CompanionPrograms } from "./ops.js";

export interface CompanionDeployment {
  programs: CompanionPrograms;
  /** canonical LauncherCfg accounts: `isOurMarket` accepts a market record only if its cfg is one of these */
  launcherCfgs: PublicKey[];
  gateCfg: PublicKey | null;
}

const NAMES = Object.keys(COMPANION_OPS) as CompanionName[];
const STACK_NAMES: Record<CompanionName, string> = {
  launcher: "launcher", betaGate: "betagate", feedRelay: "feed_relay", pushFeed: "push_feed", positionCustody: "position_custody",
  riskController: "risk_controller", bufferTranche: "buffer_tranche", longTailVault: "long_tail_vault",
};
const pk = (v: unknown, where: string): PublicKey => {
  if (typeof v !== "string") throw new Error(`${where}: expected a base58 public key string`);
  try { return new PublicKey(v); } catch { throw new Error(`${where}: not a public key: ${v}`); }
};

export function companionDeploymentFromJson(j: unknown): CompanionDeployment {
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("companion deployment: expected an object");
  const o = j as Record<string, any>;
  if (typeof o.schema === "string" && o.schema.startsWith("percolator-lean-stack/")) return fromStack(o);
  const known = new Set<string>([...NAMES, "launcherCfgs", "gateCfg"]);
  for (const k of Object.keys(o)) if (!known.has(k)) throw new Error(`companion deployment: unknown field "${k}" (known: ${[...known].join(", ")})`);
  const programs: CompanionPrograms = {};
  for (const n of NAMES) if (o[n] !== undefined) programs[n] = pk(o[n], n);
  const cfgs = o.launcherCfgs === undefined ? [] : o.launcherCfgs;
  if (!Array.isArray(cfgs)) throw new Error("launcherCfgs: expected an array");
  return { programs, launcherCfgs: cfgs.map((c, i) => pk(c, `launcherCfgs[${i}]`)), gateCfg: o.gateCfg === undefined ? null : pk(o.gateCfg, "gateCfg") };
}

function fromStack(o: Record<string, any>): CompanionDeployment {
  const programs: CompanionPrograms = {};
  for (const n of NAMES) if (o.programs?.[STACK_NAMES[n]]?.id !== undefined) programs[n] = pk(o.programs[STACK_NAMES[n]].id, `programs.${STACK_NAMES[n]}.id`);
  const gate = o.singletons?.betaGateCfg;
  // every launcher cfg of the stack: a market record counts when its cfg is one of them
  const launcherCfgs = ["launcherCfg", "launcherCfgDelay300"].filter((n) => o.singletons?.[n]).map((n) => pk(o.singletons[n], `singletons.${n}`));
  return { programs, launcherCfgs, gateCfg: gate ? pk(gate, "singletons.betaGateCfg") : null };
}
