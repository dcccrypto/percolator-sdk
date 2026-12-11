// Intent probe: the devnet-full-api test bodies with the correct DiscoveredMarket field
// (slabAddress) and the current getMarketsByAddress signature. Read-only devnet calls.
import { Connection, Keypair } from "@solana/web3.js";
import {
  discoverMarkets, getMarketsByAddress, fetchSlab, parseHeader, parseConfig, parseEngine,
  detectSlabLayout, fetchAdlRankedPositions, rankAdlPositions, isAdlTriggered, buildAdlTransaction,
  getProgramId,
} from "../../src/index.js";

const conn = new Connection("https://api.devnet.solana.com", { commitment: "confirmed" });
const pid = getProgramId("devnet");
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const short = (e: any) => `${e?.name ?? "Error"}: ${String(e?.message ?? e).split("\n")[0].slice(0, 160)}`;
async function step(name: string, fn: () => Promise<unknown> | unknown) {
  try { const v = await fn(); console.log(`OK   ${name} -> ${JSON.stringify(v, (_k, x) => typeof x === "bigint" ? x.toString() : x)?.slice(0, 160)}`); }
  catch (e) { console.log(`FAIL ${name} -> ${short(e)}`); }
  await sleep(1500);
}

console.warn = () => {};
const markets = await discoverMarkets(conn, pid, { maxTierQueries: 0 });
console.log(`discovered ${markets.length}; keys of [0]: ${Object.keys(markets[0] ?? {}).join(",")}`);
const m = markets[0];
const a = m.slabAddress;
console.log(`market[0] ${a.toBase58()} wrapperVersion=${(m as any).wrapperVersion}`);
const data = await fetchSlab(conn, a);
console.log(`slab bytes ${data.length}`);
await step("detectSlabLayout(data)", () => { const l = detectSlabLayout(data.length, data); return l ? { version: (l as any).version, maxAccounts: l.maxAccounts } : l; });
await step("parseHeader(data)", () => { const h = parseHeader(data); return { maxAccounts: (h as any).maxAccounts, version: (h as any).version }; });
await step("parseConfig(data)", () => typeof parseConfig(data));
await step("parseEngine(data)", () => typeof parseEngine(data));
await step("rankAdlPositions(data)", () => { const r = rankAdlPositions(data); return { trig: r.isTriggered, n: r.ranked.length }; });
await step("isAdlTriggered(data)", () => isAdlTriggered(data));
await step("fetchAdlRankedPositions(conn, slab)", async () => { const r = await fetchAdlRankedPositions(conn, a); return { trig: r.isTriggered, n: r.ranked.length }; });
await step("buildAdlTransaction(conn, caller, slab, oracle, pid)", async () => {
  const r = await buildAdlTransaction(conn, Keypair.generate().publicKey, a, Keypair.generate().publicKey, pid);
  return r === null ? null : { keys: r.keys.length };
});
await step("getMarketsByAddress(conn, pid, 3 addrs)", async () => (await getMarketsByAddress(conn, pid, markets.slice(0, 3).map(x => x.slabAddress))).length);
await step("getMarketsByAddress(conn, pid, [random])", async () => (await getMarketsByAddress(conn, pid, [Keypair.generate().publicKey])).length);
// sample a wider set of markets for the ADL / v2.2 parse paths
let ok = 0, fail = 0; const errs = new Map<string, number>();
for (const x of markets.slice(0, 10)) {
  try { await fetchAdlRankedPositions(conn, x.slabAddress); ok++; } catch (e) { fail++; const k = short(e).slice(0, 90); errs.set(k, (errs.get(k) ?? 0) + 1); }
  await sleep(1200);
}
console.log(`fetchAdlRankedPositions over 10 markets: ok=${ok} fail=${fail}`, JSON.stringify([...errs]));
