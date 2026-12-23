// Read-only devnet probe: Pyth shard-0 push accounts for every PYTH_SOLANA_FEEDS entry (and the Hermes id where
// ours differs). Derives with the SDK's own derivePythPriceUpdateAccount (abi/instructions.ts) and, for comparison,
// derivePythPushOraclePDA (solana/pda.ts); decodes with parsePythPriceUpdateV2 (solana/oracle.ts).
// Usage: npx tsx sample.ts <feeds.json> <outDir> <samples> <intervalSec>
import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { derivePythPriceUpdateAccount } from "../../src/abi/instructions.js";
import { derivePythPushOraclePDA } from "../../src/solana/pda.js";
import { parsePythPriceUpdateV2 } from "../../src/solana/oracle.js";
import { PYTH_SOL_USD_PUSH_FEED_V22, SPOT_PYTH_MAX_AGE_SECS_V22 } from "../../src/abi/v22-spot-gate.js";

const [feedsPath, outDir, nStr, ivStr] = process.argv.slice(2);
const N = Number(nStr ?? 6), IV = Number(ivStr ?? 360);
const RPC = "https://api." + "devnet" + ".solana.com";
const conn = new Connection(RPC, { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withBackoff<T>(f: () => Promise<T>, what: string): Promise<T> {
  let wait = 2000;
  for (let i = 0; ; i++) {
    try { return await f(); } catch (e) {
      const msg = String((e as Error).message ?? e);
      if (i >= 8) throw e;
      appendFileSync(`${outDir}/log.txt`, `${new Date().toISOString()} ${what} retry ${i} ${msg.slice(0, 120)}\n`);
      await sleep(/429|Too Many/i.test(msg) ? Math.max(wait, 15000) : wait);
      wait = Math.min(wait * 2, 60000);
    }
  }
}

type Feed = { symbol: string; mint: string; sdkFeedId: string; hermesFeedId: string | null; sdkIdInHermes: boolean };
const feeds: Feed[] = JSON.parse(readFileSync(feedsPath, "utf8"));
type Target = { symbol: string; which: "sdk" | "hermes"; feedId: string; acct: string; pushPda: string };
const targets: Target[] = [];
const hex = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));
for (const f of feeds) {
  const ids: Array<["sdk" | "hermes", string]> = [["sdk", f.sdkFeedId]];
  if (f.hermesFeedId && f.hermesFeedId !== f.sdkFeedId) ids.push(["hermes", f.hermesFeedId]);
  for (const [which, id] of ids) {
    targets.push({ symbol: f.symbol, which, feedId: id, acct: await derivePythPriceUpdateAccount(hex(id), 0), pushPda: derivePythPushOraclePDA(id)[0].toBase58() });
  }
}
writeFileSync(`${outDir}/targets.json`, JSON.stringify(targets, null, 1));

function decode(data: Buffer | null, owner: string | null, feedId: string, now: number) {
  if (!data) return { exists: false };
  const r: Record<string, unknown> = { exists: true, owner, len: data.length };
  if (data.length >= 134) {
    const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
    r.verification = data[40];
    r.feedIdInAcct = data.subarray(41, 73).toString("hex");
    r.feedIdMatch = r.feedIdInAcct === feedId;
    const price = v.getBigInt64(73, true), conf = v.getBigUint64(81, true), expo = v.getInt32(89, true), pt = v.getBigInt64(93, true);
    r.price = price.toString(); r.conf = conf.toString(); r.expo = expo; r.publishTime = Number(pt);
    r.age = now - Number(pt);
    r.confRatioBps = price > 0n ? Number((conf * 1_000_000n) / price) / 100 : null;
    r.priceFloat = Number(price) * 10 ** expo;
  }
  try {
    const leg = parsePythPriceUpdateV2(data, { feedId: hex(feedId), nowUnixTs: now, maxStalenessSecs: 1_000_000_000, confFilterBps: 0 });
    r.decode = `OK priceE12=${leg.priceE12}`;
  } catch (e) { r.decode = String((e as Error).message).slice(0, 90); }
  return r;
}

async function getMany(keys: string[]) {
  const out: Array<{ data: Buffer; owner: string } | null> = [];
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = keys.slice(i, i + 100).map((k) => new PublicKey(k));
    const res = await withBackoff(() => conn.getMultipleAccountsInfo(chunk), "gma");
    for (const a of res) out.push(a ? { data: a.data as Buffer, owner: a.owner.toBase58() } : null);
    await sleep(1500);
  }
  return out;
}

const start = Date.now();
for (let s = 0; s < N; s++) {
  const due = start + s * IV * 1000;
  if (Date.now() < due) await sleep(due - Date.now());
  const slot = await withBackoff(() => conn.getSlot(), "slot");
  const bt = await withBackoff(() => conn.getBlockTime(slot), "blocktime");
  const now = bt ?? Math.floor(Date.now() / 1000);
  const keys = [...targets.map((t) => t.acct), ...targets.map((t) => t.pushPda), PYTH_SOL_USD_PUSH_FEED_V22.toBase58()];
  const accts = await getMany(keys);
  const rows = targets.map((t, i) => ({ ...t, sdkDerived: decode(accts[i]?.data ?? null, accts[i]?.owner ?? null, t.feedId, now), pushPdaRead: decode(accts[targets.length + i]?.data ?? null, accts[targets.length + i]?.owner ?? null, t.feedId, now) }));
  const solConst = decode(accts[keys.length - 1]?.data ?? null, accts[keys.length - 1]?.owner ?? null, "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d", now);
  const sample = { sample: s + 1, slot, clusterTime: now, wallIso: new Date().toISOString(), maxAge: SPOT_PYTH_MAX_AGE_SECS_V22, solConst: { key: PYTH_SOL_USD_PUSH_FEED_V22.toBase58(), ...solConst }, rows };
  writeFileSync(`${outDir}/sample-${s + 1}.json`, JSON.stringify(sample, null, 1));
  appendFileSync(`${outDir}/log.txt`, `${new Date().toISOString()} sample ${s + 1} slot ${slot} done\n`);
}
