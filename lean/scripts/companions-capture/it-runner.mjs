// Run by the companions' own launcher e2e harness as its TEST step (TEST=<this file>; cwd = the snapshot's e2e dir, env = the harness env):
// executes test/integration/companions-live.test.ts of @percolator/lean against the simnet the harness just built (Toly's d8dee78 stack +
// our launcher ELF). Secrets stay in files: the funder keypair path is passed, never its content.
import { spawnSync } from "node:child_process";
const sdk = process.env.LEAN_SDK_DIR;
if (!sdk) { console.error("LEAN_SDK_DIR (the @percolator/lean package dir) is not set"); process.exit(2); }
const env = { ...process.env, LEAN_IT_RPC: process.env.SOLANA_RPC_URL, LEAN_IT_MANIFEST: process.env.V2_MANIFEST, LEAN_IT_FUNDER: `${process.env.HOME}/.config/solana/id.json`, LEAN_IT_LAUNCHER: process.env.LAUNCHER_ID };
delete env.NODE_OPTIONS; // no capture preload inside the vitest process
const r = spawnSync("pnpm", ["exec", "vitest", "run", "--config", "vitest.integration.config.ts", "test/integration/companions-live.test.ts"], { cwd: sdk, env, stdio: "inherit" });
process.exit(r.status ?? 1);
