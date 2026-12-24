import type { LaunchWorld, Launched } from "./launch-world.js";

const STACK = { launcher: "launcher", feedRelay: "feed_relay", pushFeed: "push_feed", riskController: "risk_controller" } as const;
/** the manifest that a network with this world's programs and markets publishes (percolator-lean-stack/1) */
export const stackManifest = (w: LaunchWorld, markets: Record<string, Launched>) => ({
  schema: "percolator-lean-stack/1", network: "local", coreRules: "rewrite-v1",
  programs: {
    ...Object.fromEntries(Object.entries({ percolator: w.programs.percolator, oracle_adapter: w.programs.oracleAdapter, insurance_module: w.programs.insuranceModule }).map(([k, id]) => [k, { id: id.toBase58() }])),
    ...Object.fromEntries(Object.entries(STACK).map(([k, name]) => [name, { id: w.addons[k as keyof typeof STACK].toBase58() }])),
  },
  singletons: { dex: w.dex.publicKey.toBase58(), quoteMint: w.mint.publicKey.toBase58(), launcherCfg: w.lcfg.publicKey.toBase58() },
  markets: Object.fromEntries(Object.entries(markets).map(([symbol, x]) => [symbol, { market: x.market.toBase58(), marketId: x.id.toString() }])),
});
