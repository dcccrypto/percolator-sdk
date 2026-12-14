#!/usr/bin/env node
// Snapshot every account owned by the six Lean programs of a deployment (+ the oracle feed accounts and the Dex vault
// token balance) from a running validator into one JSON fixture. Pubkeys + account bytes only; no key material.
//   node scripts/capture-fixtures.mjs <rpcUrl> <manifest.json> <out.json> <label>
import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync, writeFileSync } from "node:fs";
const [rpc, manifestPath, out, label] = process.argv.slice(2);
if (!label) { console.error("usage: capture-fixtures.mjs <rpcUrl> <manifest.json> <out.json> <label>"); process.exit(2); }
const m = JSON.parse(readFileSync(manifestPath, "utf8"));
const conn = new Connection(rpc, "confirmed");
const programs = {
  percolator: m.percolator, oracleAdapter: m.oracleAdapter, rewardModule: m.rewardModule,
  insuranceModule: m.insuranceModule, oracleAmmMatcher: m.oracleAmmMatcher, percolatorVault: m.percolatorVault,
};
const accounts = [];
for (const [name, id] of Object.entries(programs)) {
  for (const { pubkey, account } of await conn.getProgramAccounts(new PublicKey(id), "confirmed"))
    accounts.push({ address: pubkey.toBase58(), owner: id, program: name, lamports: account.lamports, b64: Buffer.from(account.data).toString("base64") });
}
const feeds = Object.values(m.pythOracle?.markets ?? {}).map((x) => x.priceFeedAccount);
for (const f of feeds) {
  const a = await conn.getAccountInfo(new PublicKey(f), "confirmed");
  if (a) accounts.push({ address: f, owner: a.owner.toBase58(), program: "feed", lamports: a.lamports, b64: Buffer.from(a.data).toString("base64") });
}
const slot = await conn.getSlot("confirmed");
const dexAcc = accounts.find((a) => a.address === m.dex);
const dexVault = new PublicKey(Buffer.from(dexAcc.b64, "base64").subarray(40, 72));
const bal = await conn.getTokenAccountBalance(dexVault, "confirmed");
const markets = Object.fromEntries(Object.entries(m.markets).map(([sym, x]) => [sym, { market: x.market, marketId: x.marketId, adapterCfg: x.adapterCfg, insPool: x.insPool, bufPool: x.bufPool, rewardCfg: x.rewardCfg }]));
writeFileSync(out, JSON.stringify({
  label, slot, programs, dex: m.dex, usdcMint: m.usdc, markets,
  ammCtx: m.ammVault?.ctx, ammLpPortfolio: m.ammVault?.lpPortfolio,
  vault: m.ammVault?.vault ? { state: m.ammVault.vault.state, portfolio: m.ammVault.vault.portfolio, receipt: m.ammVault.vault.receipt, authority: m.ammVault.vault.authority } : undefined,
  feeds: Object.fromEntries(Object.entries(m.pythOracle?.markets ?? {}).map(([s, x]) => [s, x.priceFeedAccount])),
  dexVaultToken: { address: dexVault.toBase58(), amount: bal.value.amount },
  accounts,
}, null, 1) + "\n");
console.log(`captured ${accounts.length} accounts @slot ${slot} -> ${out}`);
