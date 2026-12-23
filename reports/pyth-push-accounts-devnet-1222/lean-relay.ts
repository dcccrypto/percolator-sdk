// Read-only: for each FeedRelay config of the Lean release-set soak markets, find which known Pyth push account's
// 32 raw bytes appear in it (no Lean layout needed). Also lists every FeedRelay-owned account the same way.
// Usage: npx tsx lean-relay.ts <markets.json from soak-bot> <outDir>
import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync, writeFileSync } from "node:fs";

const [mPath, outDir] = process.argv.slice(2);
const conn = new Connection("https://api." + "devnet" + ".solana.com", { commitment: "confirmed", disableRetryOnRateLimit: true });
const targets: Array<{ symbol: string; which: string; acct: string; pushPda: string }> = JSON.parse(readFileSync(`${outDir}/samples/targets.json`, "utf8"));
const keys = new Map<string, string>();
for (const t of targets) { keys.set(t.acct, `${t.symbol}/${t.which}/sdk-derive`); keys.set(t.pushPda, `${t.symbol}/${t.which}/push-pda`); }
function hits(d: Buffer): string[] {
  const out: string[] = [];
  for (const [k, label] of keys) if (d.indexOf(new PublicKey(k).toBuffer()) >= 0) out.push(`${label} ${k}`);
  return out;
}
const FEED_RELAY = new PublicKey("4DYXnrWiFhCf6Xj85yf94HHXZMc5TxEFbdvGJLLnrtfH");
const markets = JSON.parse(readFileSync(mPath, "utf8")).markets as Array<{ name: string; feed: string; market: string; relayCfg: string }>;
const res: Record<string, unknown> = {};
const infos = await conn.getMultipleAccountsInfo(markets.map((m) => new PublicKey(m.relayCfg)));
res.soak = markets.map((m, i) => ({ name: m.name, feed: m.feed, relayCfg: m.relayCfg, exists: !!infos[i], owner: infos[i]?.owner.toBase58(), pins: infos[i] ? hits(infos[i]!.data as Buffer) : [] }));
await new Promise((r) => setTimeout(r, 3000));
const all = await conn.getProgramAccounts(FEED_RELAY);
const byPin: Record<string, number> = {};
const rows = all.map((a) => { const h = hits(a.account.data as Buffer); for (const x of h) byPin[x] = (byPin[x] ?? 0) + 1; if (!h.length) byPin["(no known pyth key)"] = (byPin["(no known pyth key)"] ?? 0) + 1; return { key: a.pubkey.toBase58(), len: a.account.data.length, pins: h }; });
res.feedRelayAccounts = all.length;
res.byPin = byPin;
writeFileSync(`${outDir}/lean-relay.json`, JSON.stringify({ ...res, rows }, null, 1));
console.log(JSON.stringify(res, null, 1));
