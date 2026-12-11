import { readFileSync } from "node:fs";
import { parseUsedIndices, parseAllAccounts, maxAccountIndex, parseEngine } from "../../src/solana/slab.js";
const L = JSON.parse(readFileSync("/tmp/J1211drift-live.json", "utf8")).accounts["devnet-wrapper-slab-v1d"];
const f = JSON.parse(readFileSync("fixtures/accounts/devnet-wrapper-slab-v1d.json", "utf8"));
const live = new Uint8Array(Buffer.from(L.data_base64, "base64"));
const pad = new Uint8Array(65088); pad.set(Buffer.from(f.data_base64, "base64"));
for (const [n, d] of [["padded fixture", pad], ["live", live]] as const) {
  const e = parseEngine(d) as unknown as Record<string, unknown>;
  console.log(n, "usedIdx", JSON.stringify(parseUsedIndices(d)), "allAccounts", parseAllAccounts(d).length, "maxIdx", maxAccountIndex(d.length), "freeHead", String(e.freeHead));
}
const dv = new DataView(live.buffer);
const nf: number[] = []; for (let i = 0; i < 256; i++) nf.push(dv.getUint16(1080 + 2 * i, true));
console.log("live next_free @1080 [0..5]", nf.slice(0, 5).join(","), "[208..212]", nf.slice(208, 212).join(","), "[255]", nf[255], "sequential", nf.every((v, i) => (i < 255 ? v === i + 1 : v === 0xffff)));
