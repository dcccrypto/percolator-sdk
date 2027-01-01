/** The add-on programs that this package speaks to, and which of them a deployment runs. Public keys only. */
import { PublicKey } from "@solana/web3.js";

export type CompanionName = "launcher" | "feedRelay" | "pushFeed" | "riskController";
/** program ids by add-on (any subset) */
export type CompanionPrograms = Partial<Record<CompanionName, PublicKey>>;
export interface CompanionDeployment {
  programs: CompanionPrograms;
  /** the deployment's own launcher cfg accounts: a market record counts only when its cfg is one of these */
  launcherCfgs: PublicKey[];
  /** where signed orders go (`poolOrders.OrderServers`): three addresses, or none when this network has no price servers */
  orderServers?: string[];
}

const NAMES: Record<CompanionName, string> = { launcher: "launcher", feedRelay: "feed_relay", pushFeed: "push_feed", riskController: "risk_controller" };
/** three different wss:// addresses (ws:// only on this machine), or none */
function serversOf(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  const bad = (): never => { throw new Error("manifest.orderServers: three different wss:// addresses are needed"); };
  const out = (Array.isArray(v) ? v : bad()).map((u: unknown) => {
    let x: URL; try { x = new URL(String(u)); } catch { return bad(); }
    return x.protocol === "wss:" || (x.protocol === "ws:" && ["127.0.0.1", "localhost"].includes(x.hostname)) ? x.href : bad();
  });
  return out.length === 3 && new Set(out).size === 3 ? out : bad();
}
/** The add-ons of a stack manifest (schema percolator-lean-stack/1: `programs.<name>.id`, `singletons.launcherCfg`, `orderServers`). The rest of it: `deploymentFromManifest`. */
export function companionsFromManifest(m: unknown): CompanionDeployment {
  const o = m as { schema?: unknown; programs?: Record<string, { id?: unknown }>; singletons?: Record<string, unknown> } | null;
  if (typeof o?.schema !== "string" || !o.schema.startsWith("percolator-lean-stack/")) throw new Error("companionsFromManifest: not a stack manifest (percolator-lean-stack/1)");
  const key = (v: unknown, where: string) => { try { if (typeof v !== "string") throw 0; return new PublicKey(v); } catch { throw new Error(`manifest.${where}: not a public key: ${String(v)}`); } };
  const programs: CompanionPrograms = {};
  for (const [name, stack] of Object.entries(NAMES) as [CompanionName, string][]) if (o.programs?.[stack]) programs[name] = key(o.programs[stack].id, `programs.${stack}.id`);
  const cfg = o.singletons?.launcherCfg;
  if (programs.launcher && !cfg) throw new Error("manifest: it names a launcher, but no singletons.launcherCfg: no market could be recognised");
  return { programs, launcherCfgs: cfg ? [key(cfg, "singletons.launcherCfg")] : [], orderServers: serversOf((m as { orderServers?: unknown }).orderServers) };
}
