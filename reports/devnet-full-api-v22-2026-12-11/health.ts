import { checkRpcHealth } from "../../src/index.js";
const r = await checkRpcHealth("https://api.devnet.solana.com");
console.log("HEALTH", JSON.stringify({ healthy: r.healthy, latencyMs: r.latencyMs, error: r.error }));
