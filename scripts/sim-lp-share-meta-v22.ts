/**
 * Read-only devnet check of tag 122 InitLpShareMetadata (src/solana/v22-lp-share.ts buildInitLpShareMetadataIxV22).
 *
 * For every v2.2 market on both devnet wrappers (SDK 6kpg id + live 5NGg) it derives the LP share mint and the Metaplex
 * metadata PDA. Markets that already have a record are listed and skipped. Every other market gets a simulated GENERIC
 * tag 122 (7 accounts). One market (TICKER_MARKET, default the 5NGg SOL market) also gets the TICKER form with
 * payer == config.marketauth (9 accounts, deduped to one signer).
 *
 * Never signs, never sends: only getProgramAccounts, getMultipleAccountsInfo, getBalance, getSlot and simulateTransaction
 * (sigVerify:false, replaceRecentBlockhash:true). Lamport deltas come from the simulation's post-state of payer,
 * metadata PDA and fee-payer PDA versus their pre-state.
 *
 * Usage: PAYER=<funded devnet pubkey> [TICKER_MARKET=<market>] [TICKER=SOL] npx tsx scripts/sim-lp-share-meta-v22.ts <out.json>
 */
import { Connection, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { writeFileSync } from "node:fs";
import { buildInitLpShareMetadataIxV22, deriveLpShareMetadataPdaV22, deriveLpShareMetaPayerPdaV22 } from "../src/solana/v22-lp-share.js";
import { deriveInsuranceLpMint } from "../src/solana/pda.js";
import { LP_SHARE_META_FUND_LAMPORTS_V22 } from "../src/abi/v22-lp-share.js";
import { WRAPPER_ACCOUNT_MAGIC } from "../src/abi/layout.js";
import { PROGRAM_IDS_DEVNET_V22 } from "../src/config/program-id-strings.js";
import { getErrorName } from "../src/abi/errors.js";

const out = process.argv[2] ?? "/tmp/sim-lp-share-meta-v22.json";
const rpc = process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(rpc, { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let retries = 0;
async function retry<T>(f: () => Promise<T>, n = 6): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await f(); } catch (e: any) { if (i >= n) throw e; retries++; await sleep(/429/.test(String(e?.message)) ? 8000 : 3000); }
  }
}
if (!process.env.PAYER) throw new Error("set PAYER to a funded devnet pubkey");
const payer = new PublicKey(process.env.PAYER);
const TICKER = process.env.TICKER ?? "SOL";
const TICKER_MARKET = process.env.TICKER_MARKET ?? "2xM857";
const PROGRAMS: [string, PublicKey][] = [
  ["6kpg", new PublicKey(PROGRAM_IDS_DEVNET_V22.percolator)],
  ["5NGg", new PublicKey("5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe")],
];
const A58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(b: Uint8Array): string { let n = 0n; for (const x of b) n = n * 256n + BigInt(x); let s = ""; while (n > 0n) { s = A58[Number(n % 58n)] + s; n /= 58n; } for (const x of b) { if (x !== 0) break; s = "1" + s; } return s; }
const magic = Buffer.alloc(8); magic.writeBigUInt64LE(WRAPPER_ACCOUNT_MAGIC);
const marketFilter = b58(Buffer.concat([magic, Buffer.from([19, 0, 1])])); // v2.2 header: magic, version 19, kind 1 = market
const CONFIG_OFF = 16; // config.marketauth is the first 32 bytes after the 16-byte header

async function getMany(keys: PublicKey[]) {
  const r: any[] = [];
  for (let i = 0; i < keys.length; i += 100) { r.push(...(await retry(() => conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed")))); await sleep(600); }
  return r;
}

// preL = pre-state lamports of [feePayer, metadata PDA, fee-payer PDA], read in batches before the simulations (one RPC call per market).
async function sim(programId: PublicKey, market: PublicKey, feePayer: PublicKey, preL: number[], ticker?: string, marketauth?: PublicKey) {
  const ix = buildInitLpShareMetadataIxV22({ programId, market, payer: feePayer, ticker, marketauth });
  const [mint] = deriveInsuranceLpMint(programId, market);
  const [meta] = deriveLpShareMetadataPdaV22(mint);
  const [feePda] = deriveLpShareMetaPayerPdaV22(programId, mint);
  const watch = [feePayer, meta, feePda];
  const msg = new TransactionMessage({ payerKey: feePayer, recentBlockhash: "11111111111111111111111111111111", instructions: [ix] }).compileToV0Message();
  const s = await retry(() => conn.simulateTransaction(new VersionedTransaction(msg), {
    sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed",
    accounts: { encoding: "base64", addresses: watch.map((k) => k.toBase58()) },
  }));
  const v = s.value;
  const err = v.err ? JSON.stringify(v.err) : null;
  const custom = (v.err as any)?.InstructionError?.[1]?.Custom;
  // A failed simulation returns no post-state (null entries), so deltas are only meaningful on success.
  const ok = !v.err && !!v.accounts && v.accounts[0] != null;
  const postL = ok ? v.accounts!.map((a: any) => (a ? a.lamports : 0)) : [];
  return {
    keys: ix.keys.length, signers: msg.header.numRequiredSignatures, err, custom: custom ?? null, sdkErrName: custom !== undefined ? getErrorName(custom) : null,
    cu: v.unitsConsumed ?? null,
    payerDelta: ok ? postL[0] - preL[0] : null, metadataPost: ok ? postL[1] : null, metadataSize: ok && (v.accounts![1] as any)?.data ? Buffer.from((v.accounts![1] as any).data[0], "base64").length : null,
    feePdaPost: ok ? postL[2] : null, payerPre: preL[0],
    logs: v.logs ?? [],
  };
}

const slot0 = await retry(() => conn.getSlot("confirmed"));
const payerBal = await retry(() => conn.getBalance(payer));
console.log(JSON.stringify({ rpcHost: new URL(rpc).host, slot0, payer: payer.toBase58(), payerBal, needs: Number(LP_SHARE_META_FUND_LAMPORTS_V22) }));
if (BigInt(payerBal) < LP_SHARE_META_FUND_LAMPORTS_V22) throw new Error("payer holds < 30,000,000 lamports");
const report: any = { rpcHost: new URL(rpc).host, at: new Date().toISOString(), slot0, payer: payer.toBase58(), payerBal, rows: [], ticker: null };
let tickerTarget: { programId: PublicKey; market: PublicKey; marketauth: PublicKey } | null = null;

for (const [label, programId] of PROGRAMS) {
  const accts = await retry(() => conn.getProgramAccounts(programId, { commitment: "confirmed", dataSlice: { offset: CONFIG_OFF, length: 32 }, filters: [{ memcmp: { offset: 0, bytes: marketFilter } }] }));
  await sleep(2500);
  const mkts = [...accts].sort((a, b) => a.pubkey.toBase58().localeCompare(b.pubkey.toBase58()));
  const mints = mkts.map((m) => deriveInsuranceLpMint(programId, m.pubkey)[0]);
  const metas = mints.map((k) => deriveLpShareMetadataPdaV22(k)[0]);
  const feePdas = mints.map((k) => deriveLpShareMetaPayerPdaV22(programId, k)[0]);
  const mi = await getMany(mints), me = await getMany(metas), fp = await getMany(feePdas);
  for (let i = 0; i < mkts.length; i++) {
    const market = mkts[i].pubkey;
    const marketauth = new PublicKey(mkts[i].account.data.subarray(0, 32));
    const row: any = { wrapper: label, market: market.toBase58(), marketauth: marketauth.toBase58(), mintExists: !!mi[i], metadataExists: !!me[i] };
    if (market.toBase58().startsWith(TICKER_MARKET) && !me[i]) tickerTarget = { programId, market, marketauth };
    if (!me[i]) {
      const r = await sim(programId, market, payer, [payerBal, 0, fp[i]?.lamports ?? 0]);
      Object.assign(row, { form: "generic", ...r, logs: r.logs.slice(-4) });
      await sleep(2500);
    }
    report.rows.push(row);
    console.log(JSON.stringify({ ...row, logs: undefined, lastLog: row.logs?.at(-1)?.slice(0, 120) }));
  }
}

if (tickerTarget) {
  const { programId, market, marketauth } = tickerTarget;
  const bal = await retry(() => conn.getBalance(marketauth));
  if (BigInt(bal) < LP_SHARE_META_FUND_LAMPORTS_V22) console.log(JSON.stringify({ warn: "marketauth holds < 30,000,000 lamports", bal }));
  const feePda = deriveLpShareMetaPayerPdaV22(programId, deriveInsuranceLpMint(programId, market)[0])[0];
  const fpBal = (await retry(() => conn.getBalance(feePda))) ?? 0;
  const r = await sim(programId, market, marketauth, [bal, 0, fpBal], TICKER, marketauth);
  report.ticker = { market: market.toBase58(), marketauth: marketauth.toBase58(), marketauthBal: bal, ticker: TICKER, ...r };
  console.log(JSON.stringify({ ticker: { ...report.ticker, logs: undefined } }));
  console.log(r.logs.join("\n"));
} else console.log(JSON.stringify({ ticker: `no metadata-less market starting ${TICKER_MARKET}` }));

report.slot1 = await retry(() => conn.getSlot("confirmed"));
report.retries = retries;
writeFileSync(out, JSON.stringify(report, null, 1));
console.log("wrote", out);
