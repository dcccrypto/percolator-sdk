// Lighthouse cost report harness. READ-ONLY devnet: simulateTransaction with sigVerify:false +
// replaceRecentBlockhash:true, getTransaction / getSignaturesForAddress. Never signs, never sends.
//
//   SDK_DIR=<sdk checkout> npx tsx scripts/lighthouse-cost/measure.mts sim  <outDir>
//   SDK_DIR=<sdk checkout> npx tsx scripts/lighthouse-cost/measure.mts scan <outDir> [minTxs=200]
//
// PERCOLATOR_RPC_URL optional (defaults to the public devnet RPC; refuses any other cluster name).
import {
  ComputeBudgetProgram, Connection, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  VersionedTransaction,
} from "@solana/web3.js";
import { mkdirSync, writeFileSync } from "node:fs";

const W = process.env.SDK_DIR ?? process.cwd();
const sdk = await import(`${W}/src/index.ts`);
const rpc = process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com";
if (!/devnet/.test(rpc)) throw new Error("devnet RPC only");
const conn = new Connection(rpc, "confirmed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const [mode, outDir = "/tmp/lh-cost", minArg] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

async function paced<T>(f: () => Promise<T>, gap = 1200): Promise<T> {
  for (let i = 0; ; i++) {
    try { const r = await f(); await sleep(gap); return r; } catch (e: any) {
      if (i < 6 && /429|Too many|fetch failed|ECONNRESET|timeout/i.test(String(e?.message))) { await sleep(15_000); continue; }
      throw e;
    }
  }
}

const LH = sdk.LIGHTHOUSE_PROGRAM_ID as PublicKey;
// Live v2.2 devnet wrapper + SOL market (see ~/jobs-1209/lpseed/RESULT.md). The SDK's own devnet id (6kpg) is idle.
const WRAPPER = new PublicKey("5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe");
const SLAB = new PublicKey("2xM857tp7Epu4cinmd6hRZbwNR64iC3u94Eoxrote4fT");
const VAULT_TOKEN = new PublicKey("4rtgmhsLXfHrcKEXQVGutgjLQM5Snce9e1AjP5JWSphV");
const TRADER = new PublicKey("2FbzdtdtbQJCfuZwjiUdRfHTFR6oXeH4YAZXNpQxy6WK");
const TRADER_PF = new PublicKey("9Jgxatm5qz6mgzxbMEpFy2jA2X1zwmD5Yym8ynEJoyQf");
const LP_PF = new PublicKey("7w7ZxPLsYa4nsBycMMDZxJcmm2v11eZdCfjvWmHWN4jT");
const OPEN_SIG = "595PaGqHShhgu7etWk4K9vh97PagkENSZ34gdKFQKwZSFsueyWU5dZPN4YVhBHzyaPgh3tUExFJ9QBSfCQbvwFWx";
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const ata = (mint: PublicKey, owner: PublicKey) =>
  PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()], ATA_PROGRAM)[0];

// ---- Lighthouse instruction shapes -------------------------------------------------------------
// (F) fixture shape from test/lighthouse.test.ts makeLighthouseIx(): 1 read-only key (the slab), 3 data bytes.
const lhFixture = (slab: PublicKey) => new TransactionInstruction({
  programId: LH, keys: [{ pubkey: slab, isSigner: false, isWritable: false }], data: Buffer.from([1, 2, 3]),
});
// (A) a valid single assertion of the kind wallets inject: AssertAccountInfo (disc 6, the shape seen on devnet: 06 00 00 <u64> 04|05), log_level 0,
// AccountInfoAssertion::Lamports (0) { value: u64 = 0, operator: GreaterThanOrEqual (4) } on the fee payer. 12 data bytes.
const lhAssertLamports = (target: PublicKey) => {
  const d = Buffer.alloc(12); d[0] = 6; d[1] = 0; d[2] = 0; d.writeBigUInt64LE(0n, 3); d[11] = 4;
  return new TransactionInstruction({ programId: LH, keys: [{ pubkey: target, isSigner: false, isWritable: false }], data: d });
};

const HEAP = 128 * 1024; // sdk V17_WRAPPER_HEAP_FRAME_BYTES, added by simulateOrSend by default
function sdkTx(ix: TransactionInstruction | TransactionInstruction[], payer: PublicKey, extra: TransactionInstruction[] = []) {
  const tx = new Transaction();
  tx.add(ComputeBudgetProgram.requestHeapFrame({ bytes: HEAP }));
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }));
  tx.add(...(Array.isArray(ix) ? ix : [ix]), ...extra);
  tx.feePayer = payer;
  tx.recentBlockhash = "11111111111111111111111111111111"; // replaced by the RPC
  return tx;
}
const bytesOf = (tx: Transaction) => tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length;

async function sim(tx: Transaction) {
  const vtx = new VersionedTransaction(tx.compileMessage());
  const r = await paced(() => conn.simulateTransaction(vtx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }), 1500);
  const logs = r.value.logs ?? [];
  return { err: r.value.err, cu: r.value.unitsConsumed ?? null, lhCu: lhConsumed(logs), tail: logs.slice(-4) };
}
function lhConsumed(logs: string[]) {
  let s = 0; for (const l of logs) { const m = l.match(new RegExp(`Program ${LH.toBase58()} consumed (\\d+) of`)); if (m) s += Number(m[1]); }
  return s;
}

async function runSim() {
  const openTx = await paced(() => conn.getTransaction(OPEN_SIG, { maxSupportedTransactionVersion: 0 }));
  const keys = openTx!.transaction.message.getAccountKeys({ accountKeysFromLookups: openTx!.meta!.loadedAddresses });
  const tix = openTx!.transaction.message.compiledInstructions.find((i) => keys.get(i.programIdIndex)!.equals(WRAPPER))!;
  const acc = tix.accountKeyIndexes.map((i) => keys.get(i)!);
  const d = Buffer.from(tix.data);
  const marketId = d.readBigUInt64LE(43), feeBps = d.readBigUInt64LE(67);

  const [pfA, pfB, vaultAcc] = await paced(() => conn.getMultipleAccountsInfo([TRADER_PF, LP_PF, VAULT_TOKEN]));
  const a = sdk.parsePortfolioV17(pfA!.data), b = sdk.parsePortfolioV17(pfB!.data);
  const mint = new PublicKey(vaultAcc!.data.subarray(0, 32)), vaultOwner = new PublicKey(vaultAcc!.data.subarray(32, 64));
  const [vaultAuth] = sdk.deriveVaultAuthority(WRAPPER, SLAB);
  if (!vaultAuth.equals(vaultOwner)) throw new Error("vault authority mismatch");
  const leg = a.legs.find((l: any) => l.active);
  const traderAta = ata(mint, TRADER);

  const trade = (sizeQ: bigint) => sdk.buildIx({
    programId: WRAPPER,
    keys: sdk.buildAccountMetas(sdk.ACCOUNTS_TRADE_CPI, { signerA: TRADER, market: SLAB, accountA: TRADER_PF, accountB: LP_PF, matcherProg: acc[4], matcherCtx: acc[5], matcherDelegate: acc[6] }),
    data: sdk.encodeTradeCpi({ accountAPortfolioId: a.portfolioId, accountAPositionEpoch: a.matcherPositionEpoch, accountBPortfolioId: b.portfolioId, accountBPositionEpoch: b.matcherPositionEpoch, accountBMatcherSequence: b.matcherSequence, assetIndex: 0, marketId, sizeQ, feeBps, limitPrice: 0n, backingFeeCapBps: 0 }),
  });
  const cases: { name: string; ix: TransactionInstruction | TransactionInstruction[]; payer: PublicKey; note: string }[] = [
    { name: "deposit", payer: TRADER, note: "DepositCollateral 1 USDC", ix: sdk.buildIx({ programId: WRAPPER, keys: sdk.buildAccountMetas(sdk.ACCOUNTS_DEPOSIT_COLLATERAL, { owner: TRADER, market: SLAB, portfolio: TRADER_PF, sourceToken: traderAta, vaultToken: VAULT_TOKEN, tokenProgram: TOKEN_PROGRAM }), data: sdk.encodeDepositCollateral({ portfolioId: a.portfolioId, expectedSequence: a.matcherSequence, amount: 1_000_000n }) }) },
    { name: "withdraw", payer: TRADER, note: "WithdrawCollateral 1 USDC", ix: sdk.buildIx({ programId: WRAPPER, keys: sdk.buildAccountMetas(sdk.ACCOUNTS_WITHDRAW_COLLATERAL, { owner: TRADER, market: SLAB, portfolio: TRADER_PF, destToken: traderAta, vaultToken: VAULT_TOKEN, vaultAuthority: vaultAuth, tokenProgram: TOKEN_PROGRAM }), data: sdk.encodeWithdrawCollateral({ portfolioId: a.portfolioId, expectedSequence: a.matcherSequence, amount: 1_000_000n }) }) },
    { name: "trade open", payer: TRADER, note: "TradeCpi +251812 q (~$15 long)", ix: trade(251_812n) },
    { name: "trade close", payer: TRADER, note: `TradeCpi -${leg?.basisPosQ} q (closes live leg)`, ix: trade(-(leg?.basisPosQ ?? 0n)) },
  ];
  const crank = (portfolio: PublicKey) => sdk.buildIx({ programId: WRAPPER, keys: sdk.buildAccountMetas(sdk.ACCOUNTS_PERMISSIONLESS_CRANK_BASE, { owner: TRADER, market: SLAB, portfolio }), data: sdk.encodePermissionlessCrank({ nowSlot: 0n, observations: [{ assetIndex: 0, oracleAccounts: 0 }] }) });
  cases.push({ name: "trade close (crank LP+trader first)", payer: TRADER, note: "2x PermissionlessCrank + close", ix: [crank(LP_PF), crank(TRADER_PF), trade(-(leg?.basisPosQ ?? 0n))] });
  cases.push({ name: "trade open (crank LP+trader first)", payer: TRADER, note: "2x PermissionlessCrank + open", ix: [crank(LP_PF), crank(TRADER_PF), trade(251_812n)] });
  cases.push({ name: "withdraw (crank trader first)", payer: TRADER, note: "PermissionlessCrank + withdraw", ix: [crank(TRADER_PF), cases[1].ix as TransactionInstruction] });
  const stake = process.env.SKIP_STAKE ? null : await stakeCase();
  if (stake) cases.push(stake);

  const rows: any[] = [];
  for (const c of cases) {
    const variants: [string, TransactionInstruction[]][] = [
      ["none", []],
      ["+fixture (1 key, 3 B)", [lhFixture(SLAB)]],
      ["+AssertAccountInfo (1 key, 12 B)", [lhAssertLamports(c.payer)]],
      ["+2x AssertAccountInfo", [lhAssertLamports(c.payer), lhAssertLamports(c.payer)]],
    ];
    for (const [v, extra] of variants) {
      const tx = sdkTx(c.ix, c.payer, extra);
      const bytes = bytesOf(tx);
      const s = await sim(tx);
      const row = { tx: c.name, note: c.note, variant: v, bytes, headroom: 1232 - bytes, ok: s.err === null, err: s.err, cu: s.cu, lighthouseCu: s.lhCu, tail: s.tail };
      rows.push(row);
      console.log(JSON.stringify({ ...row, tail: undefined }));
    }
  }
  const out = { at: new Date().toISOString(), rpcHost: new URL(rpc).host, sdkHead: process.env.SDK_HEAD ?? null, wrapper: WRAPPER.toBase58(), slab: SLAB.toBase58(), marketId: String(marketId), rows };
  writeFileSync(`${outDir}/sim.json`, JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? String(v) : v), 2));
  printTable(rows);
}

// Stake deposit: SDK v22 stake program (PROGRAM_IDS_DEVNET_V22.vault). Depositor = the user of the newest landed
// Deposit (tag 1) on that program; pool decoded with the SDK so depositAccounts() picks legacy vs FIRST_LOSS metas.
async function stakeCase() {
  const pid = new PublicKey(sdk.PROGRAM_IDS_DEVNET_V22?.vault ?? "7JrgAUHi4PxaRv5JKHoGAxodDFbozYexpERei66Xgq4V");
  const sigs = await paced(() => conn.getSignaturesForAddress(pid, { limit: 200 }));
  for (const s of sigs) {
    if (s.err) continue;
    const tx = await paced(() => conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0 }));
    if (!tx?.meta) continue;
    const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses });
    const ix = tx.transaction.message.compiledInstructions.find((i) => keys.get(i.programIdIndex)!.equals(pid) && i.data[0] === 1);
    if (!ix) continue;
    const acc = ix.accountKeyIndexes.map((i) => keys.get(i)!);
    const user = acc[0], pool = acc[1];
    const poolAcc = await paced(() => conn.getAccountInfo(pool));
    let riskMode: number | undefined, wrapperProgram: PublicKey | undefined, slab: PublicKey, vault: PublicKey, lpMint: PublicKey;
    try { const p = sdk.decodeStakePoolV5(poolAcc!.data); riskMode = p.riskMode; wrapperProgram = p.percolatorProgram; slab = p.slab; vault = p.vault; lpMint = p.lpMint; }
    catch { const p = sdk.decodeStakePool(poolAcc!.data); slab = p.slab; vault = p.vault; lpMint = p.lpMint; }
    const collMint = new PublicKey((await paced(() => conn.getAccountInfo(vault)))!.data.subarray(0, 32));
    const keysMeta = sdk.depositAccounts({
      user, pool, userCollateralAta: ata(collMint, user), vault, lpMint, userLpAta: ata(lpMint, user),
      vaultAuth: sdk.deriveStakeVaultAuth(pool, pid)[0], depositPda: sdk.deriveDepositPda(pool, user, pid)[0], slab, riskMode, wrapperProgram,
    });
    return { name: "stake deposit", payer: user, note: `stake Deposit 1 unit, pool ${pool.toBase58().slice(0, 8)} riskMode ${riskMode ?? "v4"} (user from ${s.signature.slice(0, 10)})`, ix: new TransactionInstruction({ programId: pid, keys: keysMeta, data: Buffer.from(sdk.encodeStakeDeposit(1n)) }) };
  }
  console.log("no landed stake Deposit in the last 200 sigs");
  return null;
}

function printTable(rows: any[]) {
  const by = new Map<string, any[]>(); for (const r of rows) by.set(r.tx, [...(by.get(r.tx) ?? []), r]);
  console.log("\n| tx | variant | sim | CU | LH CU | bytes | +bytes | left to 1232 |\n|---|---|---|---|---|---|---|---|");
  for (const [tx, rs] of by) {
    const base = rs[0];
    for (const r of rs) console.log(`| ${tx} | ${r.variant} | ${r.ok ? "ok" : JSON.stringify(r.err)} | ${r.cu} | ${r.lighthouseCu} | ${r.bytes} | ${r.bytes - base.bytes} | ${r.headroom} |`);
  }
}

// ---- Real-transaction scan ------------------------------------------------------------------------
async function runScan() {
  const minTxs = Number(minArg ?? 200);
  const codes: Set<number> = sdk.LIGHTHOUSE_ERROR_CODES;
  const sigInfos: any[] = [];
  let before: string | undefined;
  // Page signatures: keep going until >= minTxs and (all failed ones we can find within 20 pages).
  for (let page = 0; page < 20; page++) {
    const p = await paced(() => conn.getSignaturesForAddress(LH, { before, limit: 1000 }), 2500);
    if (p.length === 0) break;
    sigInfos.push(...p); before = p[p.length - 1].signature;
    if (sigInfos.length >= Math.max(minTxs, 2000)) break;
  }
  const failedSigs = sigInfos.filter((s) => s.err);
  // Fetch every failed tx plus successes until we have >= minTxs full transactions.
  const okSigs = sigInfos.filter((s) => !s.err).slice(0, Math.max(0, minTxs - failedSigs.length));
  // Public devnet RPC throttles getTransaction hard: cap full fetches (failed first, newest first). MAX_FETCH=0 = no cap.
  const cap = Number(process.env.MAX_FETCH ?? minTxs + 20);
  const fetchList = [...failedSigs, ...okSigs].slice(0, cap > 0 ? cap : undefined);
  const txs: any[] = [];
  const shapes = new Map<string, number>();
  for (const s of fetchList) {
    const tx = await paced(() => conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0 }));
    if (!tx?.meta) continue;
    const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses });
    const cix = tx.transaction.message.compiledInstructions;
    const lhIxs = cix.filter((i) => keys.get(i.programIdIndex)!.equals(LH));
    const innerLh = (tx.meta.innerInstructions ?? []).some((g: any) => g.instructions.some((i: any) => keys.get(i.programIdIndex)?.equals(LH)));
    for (const i of lhIxs) { const k = `disc ${i.data[0]} / ${i.data.length} B / ${i.accountKeyIndexes.length} keys`; shapes.set(k, (shapes.get(k) ?? 0) + 1); }
    const logs: string[] = tx.meta.logMessages ?? [];
    const err = tx.meta.err as any;
    let rec: any = { sig: s.signature, slot: tx.slot, failed: !!err, lhTopLevel: lhIxs.length, innerLh, bytes: null };
    if (err) {
      const ie = err.InstructionError;
      const ixIdx = ie ? ie[0] : null;
      const custom = ie && typeof ie[1] === "object" && "Custom" in ie[1] ? Number(ie[1].Custom) : null;
      const failProg = ixIdx !== null ? keys.get(cix[ixIdx].programIdIndex)!.toBase58() : null;
      const lhFailedLog = logs.some((l) => l.startsWith(`Program ${LH.toBase58()} failed`));
      const truthLh = failProg === LH.toBase58() || lhFailedLog;
      const errText = ie ? `Transaction simulation failed: Error processing Instruction ${ixIdx}: ${custom !== null ? `custom program error: 0x${custom.toString(16)}` : JSON.stringify(ie[1])}` : JSON.stringify(err);
      // What the SDK sees: web3.js 1.99 SendTransactionError.message (= message + last 10 logs).
      const sendErrMsg = `Simulation failed. \nMessage: ${errText}. \nLogs: \n${JSON.stringify(logs.slice(-10), null, 2)}. \nCatch the \`SendTransactionError\` and call \`getLogs()\` on it for full details.`;
      rec = {
        ...rec, err, ixIdx, failProg, custom, codeHex: custom !== null ? "0x" + custom.toString(16) : null,
        truthLighthouse: truthLh, inSet: custom !== null && codes.has(custom),
        sdk_isLighthouseError_sendErr: sdk.isLighthouseError(new Error(sendErrMsg)),
        sdk_isLighthouseError_errOnly: sdk.isLighthouseError(new Error(errText)),
        sdk_isLighthouseFailureInLogs: sdk.isLighthouseFailureInLogs(logs),
        lastLogs: logs.slice(-3),
      };
    }
    txs.push(rec);
    if (txs.length % 25 === 0) console.log(`fetched ${txs.length}/${fetchList.length}`);
  }
  const failed = txs.filter((t) => t.failed);
  const lhFailed = failed.filter((t) => t.truthLighthouse);
  const outside = lhFailed.filter((t) => !t.inSet);
  const codeHist = (xs: any[]) => { const m: Record<string, number> = {}; for (const t of xs) { const k = `${t.failProg?.slice(0, 6) ?? "?"}:${t.codeHex ?? JSON.stringify(t.err?.InstructionError?.[1] ?? t.err)}`; m[k] = (m[k] ?? 0) + 1; } return m; };
  const summary = {
    at: new Date().toISOString(), rpcHost: new URL(rpc).host,
    signaturesSeen: sigInfos.length, signaturesFailed: failedSigs.length,
    oldestBlockTime: sigInfos.at(-1)?.blockTime ?? null, newestBlockTime: sigInfos[0]?.blockTime ?? null,
    txsFetched: txs.length, withTopLevelLh: txs.filter((t) => t.lhTopLevel > 0).length, withInnerOnlyLh: txs.filter((t) => !t.lhTopLevel && t.innerLh).length,
    failedFetched: failed.length,
    failedByLighthouse: lhFailed.length,
    failedByLighthouseCodeOutsideSet: outside.length,
    failedByOtherProgram: failed.length - lhFailed.length,
    codeHistogramLighthouseFailures: codeHist(lhFailed),
    codeHistogramOtherFailures: codeHist(failed.filter((t) => !t.truthLighthouse)),
    sdkMisreport: {
      // SendTransactionError message (what an app catches)
      sendErr_falseNegative: lhFailed.filter((t) => !t.sdk_isLighthouseError_sendErr).length,
      sendErr_falsePositive: failed.filter((t) => !t.truthLighthouse && t.sdk_isLighthouseError_sendErr).length,
      // bare "custom program error: 0x.." text (no logs)
      errOnly_falseNegative: lhFailed.filter((t) => !t.sdk_isLighthouseError_errOnly).length,
      errOnly_falsePositive: failed.filter((t) => !t.truthLighthouse && t.sdk_isLighthouseError_errOnly).length,
      logs_falseNegative: lhFailed.filter((t) => !t.sdk_isLighthouseFailureInLogs).length,
      logs_falsePositive: failed.filter((t) => !t.truthLighthouse && t.sdk_isLighthouseFailureInLogs).length,
    },
    lighthouseIxShapes: Object.fromEntries([...shapes].sort((x, y) => y[1] - x[1])),
  };
  writeFileSync(`${outDir}/scan.json`, JSON.stringify({ summary, txs }, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

if (mode === "sim") await runSim();
else if (mode === "scan") await runScan();
else throw new Error("usage: measure.mts sim|scan <outDir> [minTxs]");
