// Build the feed list: SDK PYTH_SOLANA_FEEDS entries plus the Hermes id for each symbol where ours differs.
import { readFileSync, writeFileSync } from "node:fs";
const sdkSrc = readFileSync(process.argv[2], "utf8");
const hermes = JSON.parse(readFileSync(new URL("./hermes.json", import.meta.url), "utf8"));
const bySym = new Map(hermes.map((f) => [f.attributes.symbol, f.id]));
const hermesIds = new Set(hermes.map((f) => f.id));
const re = /"([0-9a-f]{64})": \{ symbol: "([A-Z]+)", mint: "([1-9A-HJ-NP-Za-km-z]+)" \}/g;
const rows = [];
for (const m of sdkSrc.matchAll(re)) {
  const [, id, symbol, mint] = m;
  const alt = [`Crypto.${symbol}/USD`];
  let hid = null, hsym = null;
  for (const s of alt) if (bySym.has(s)) { hid = bySym.get(s); hsym = s; break; }
  rows.push({ symbol, mint, sdkFeedId: id, sdkIdInHermes: hermesIds.has(id), hermesSymbol: hsym, hermesFeedId: hid });
}
writeFileSync(new URL("./feeds.json", import.meta.url), JSON.stringify(rows, null, 1));
for (const r of rows) console.log(r.symbol.padEnd(8), r.sdkIdInHermes ? "sdk-ok " : "SDK-BAD", r.hermesSymbol ?? "-", r.hermesFeedId && r.hermesFeedId !== r.sdkFeedId ? r.hermesFeedId : "");
