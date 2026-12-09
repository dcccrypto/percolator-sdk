// Read-only devnet probe for the Lighthouse cost report. No signing, no sends.
import { Connection, PublicKey } from "@solana/web3.js";
const W = process.env.SDK_DIR ?? process.cwd();
const sdk = await import(`${W}/src/index.ts`);
const conn = new Connection(process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WRAPPER = new PublicKey("5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe");
const SLAB = new PublicKey("2xM857tp7Epu4cinmd6hRZbwNR64iC3u94Eoxrote4fT");
const what = process.argv[2];

if (what === "lh") {
  const a = await conn.getAccountInfo(sdk.LIGHTHOUSE_PROGRAM_ID);
  console.log("lighthouse on devnet:", a ? { exec: a.executable, owner: a.owner.toBase58(), len: a.data.length } : null);
}
if (what === "lhix") {
  const sigs = (await conn.getSignaturesForAddress(sdk.LIGHTHOUSE_PROGRAM_ID, { limit: 60 })).filter((s) => !s.err).slice(0, 6);
  for (const s of sigs) {
    await sleep(2000);
    const tx = await conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0 });
    const keys = tx!.transaction.message.getAccountKeys({ accountKeysFromLookups: tx!.meta!.loadedAddresses });
    for (const ix of tx!.transaction.message.compiledInstructions) {
      if (!keys.get(ix.programIdIndex)!.equals(sdk.LIGHTHOUSE_PROGRAM_ID)) continue;
      console.log(s.signature.slice(0, 10), "keys", ix.accountKeyIndexes.length, "data", Buffer.from(ix.data).toString("hex"));
    }
    console.log("  logs:", (tx!.meta!.logMessages ?? []).filter((l) => l.includes("L2TEx") || l.includes("Program log")).slice(0, 4).join(" | ").slice(0, 300));
  }
}
if (what === "trades") {
  const sigs = await conn.getSignaturesForAddress(SLAB, { limit: 100 });
  console.log("slab sigs", sigs.length, "failed", sigs.filter((s) => s.err).length, "newest", sigs[0]?.blockTime);
  const counts: Record<string, number> = {};
  for (const s of sigs.slice(0, 40)) {
    if (s.err) continue;
    const tx = await conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0 });
    await sleep(1200);
    const keys = tx!.transaction.message.getAccountKeys({ accountKeysFromLookups: tx!.meta!.loadedAddresses });
    for (const ix of tx!.transaction.message.compiledInstructions) {
      if (!keys.get(ix.programIdIndex)!.equals(WRAPPER)) continue;
      const tag = ix.data[0];
      counts[tag] = (counts[tag] ?? 0) + 1;
      console.log(s.signature.slice(0, 12), "tag", tag, "len", ix.data.length, "accts", ix.accountKeyIndexes.map((i) => keys.get(i)!.toBase58()).join(","), "signer0", keys.get(0)!.toBase58());
    }
  }
  console.log(counts);
}
if (what === "ports") {
  const all = await conn.getProgramAccounts(WRAPPER, { filters: [{ dataSize: Number(process.argv[3] ?? 10607) }], dataSlice: undefined });
  let n = 0;
  for (const { pubkey, account } of all) {
    try {
      const p = sdk.parsePortfolioV17(account.data);
      if (!p.marketGroupId.equals(SLAB)) continue;
      n++;
      const act = p.legs.filter((l: any) => l.active);
      console.log(pubkey.toBase58(), "owner", p.owner.toBase58(), "cap", String(p.capital), "active", act.map((l: any) => `${l.assetIndex}:${l.basisPosQ}`).join(" "));
    } catch (e: any) { /* other layouts */ }
  }
  console.log("portfolios on SOL slab", n, "of", all.length);
}
if (what === "stake") {
  const pid = new PublicKey(process.argv[3]);
  const sigs = await conn.getSignaturesForAddress(pid, { limit: 200 });
  console.log("stake sigs", sigs.length, "newest", sigs[0]?.blockTime);
  let shown = 0;
  for (const s of sigs) {
    if (s.err || shown >= 6) continue;
    const tx = await conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0 });
    await sleep(1200);
    const keys = tx!.transaction.message.getAccountKeys({ accountKeysFromLookups: tx!.meta!.loadedAddresses });
    for (const ix of tx!.transaction.message.compiledInstructions) {
      if (!keys.get(ix.programIdIndex)!.equals(pid) || ix.data[0] !== 1) continue;
      shown++;
      console.log(s.signature, new Date((s.blockTime ?? 0) * 1000).toISOString(), "accts", ix.accountKeyIndexes.map((i) => keys.get(i)!.toBase58()).join(","));
    }
  }
}
