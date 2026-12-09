// Read-only devnet CU measurement of buildMultiAssetTradeIxsV22 plans. simulateTransaction only
// (sigVerify:false, replaceRecentBlockhash:true). Nothing is signed or sent.
import { Connection, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { writeFileSync } from "node:fs";
import {
  parsePortfolioV17, PROGRAM_IDS_DEVNET_V22, buildMultiAssetTradeIxsV22, refineMultiAssetTradePlanV22,
  ACCOUNTS_TRADE_CPI, buildAccountMetas, encodeTradeCpi, type MultiAssetTradePlanV22,
  ACCOUNTS_PUSH_AUTH_MARK, encodePushAuthMark,
} from "../src/index.js";
import { parseAssetOracleProfileV17, parseAssetControlSequencesV17 } from "../src/solana/slab.js";
import { resolveMarketGeometry } from "../src/abi/layout.js";
import { toEngineDisc20Portfolio } from "../test/helpers/portfolio-disc20.js";

const conn = new Connection(process.env.RPC ?? "https://api.devnet.solana.com", "confirmed");
const W = new PublicKey(PROGRAM_IDS_DEVNET_V22.percolator);
const MKT = new PublicKey("2xhsLP9NLkUMMsCsyzkHM9R1zsVU2V2vDo6v9WuPBzVw");
const LP = new PublicKey("6w14eZR3S4e1AxkWEtruGZ6dRSj2mDaNsWtfcKZ3Dg4W");
const MATCHER = new PublicKey("AsHvEJ8zNctKmdeS57H5E4w6nkTLi3bPVpd6ZCLc2ayN");
const CTX = new PublicKey("Cz7NwjBRer2vnyhPzd1E6RU1HxWL6kyvw3r4GfdNrHep");
const DELEG = new PublicKey("Ag2azLE6TCsSSb2AJ9e6aUmDToqhoJkLg5Rf78qLjvAD");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function raw(k: PublicKey): Promise<Uint8Array> {
  const a = await conn.getAccountInfo(k, "confirmed");
  if (!a) throw new Error(`missing ${k.toBase58()}`);
  return new Uint8Array(a.data);
}

export interface IxCu { program: string; cu: number }
/** Top-level instruction CU from the logs (ComputeBudget ixs log no `consumed` line and count 150 each in the runtime). */
function perIx(logs: string[]): IxCu[] {
  const out: IxCu[] = []; let depth = 0; let cur = "";
  for (const l of logs) {
    let m = /^Program (\S+) invoke \[(\d+)\]$/.exec(l);
    if (m) { depth = Number(m[2]); if (depth === 1) { cur = m[1]!; out.push({ program: cur, cu: 0 }); } continue; }
    m = /^Program (\S+) consumed (\d+) of (\d+) compute units$/.exec(l);
    if (m && depth === 1 && m[1] === cur) out[out.length - 1]!.cu = Number(m[2]);
    m = /^Program (\S+) (success|failed.*)$/.exec(l);
    if (m) depth = Math.max(0, depth - 1);
  }
  return out;
}

/** Simulation-only harness prefix: re-push each asset's current EWMA mark (AuthMark markets go 27 OracleStale with no pusher). Not part of the SDK plan. */
async function pushes(): Promise<TransactionInstruction[]> {
  const md = await raw(MKT); const g = resolveMarketGeometry(md, { parser: "sim", strictLength: false });
  const slot = BigInt(await conn.getSlot("confirmed"));
  const out: TransactionInstruction[] = [];
  for (let k = 0; k < 5; k++) {
    const prof = parseAssetOracleProfileV17(md, g.slotOff(k) + 0 /* oracleProfile offset 0 (layout.ts:240) */);
    const seq = parseAssetControlSequencesV17(md, g.slotOff(k)).oracleObservation;
    const marketId = new DataView(md.buffer, md.byteOffset).getBigUint64(g.engineOff(k), true);
    out.push(new TransactionInstruction({ programId: W, keys: buildAccountMetas(ACCOUNTS_PUSH_AUTH_MARK, { oracleAuthority: prof.oracleAuthority, market: MKT }),
      data: Buffer.from(encodePushAuthMark({ assetIndex: k, marketId, nowSlot: slot, markE6: prof.markEwmaE6 > 0n ? prof.markEwmaE6 : 1_000_000n, observationSequence: seq + 1n })) }));
  }
  return out;
}
let PUSH_N = 0;
/** Insert the pushes after the plan's budget ixs; shift an InstructionError index back so the SDK's refine sees plan indices. */
async function simulatePlan(payer: PublicKey, plan: MultiAssetTradePlanV22) {
  const pre = process.env.NOPUSH ? [] : await pushes(); PUSH_N = pre.length;
  const ixs = [...plan.budgetIxs, ...pre, ...plan.instructions.slice(plan.budgetIxs.length)];
  const s = await simulate(payer, ixs);
  const ie = (s.err as { InstructionError?: [number, unknown] } | null)?.InstructionError;
  let err = s.err;
  if (ie) {
    if (ie[0] >= plan.budgetIxs.length && ie[0] < plan.budgetIxs.length + pre.length) return { ...s, pushErr: true };
    err = { InstructionError: [ie[0] >= plan.budgetIxs.length + pre.length ? ie[0] - pre.length : ie[0], ie[1]] };
  }
  return { ...s, err, pushErr: false };
}

async function simulate(payer: PublicKey, ixs: TransactionInstruction[]) {
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: "11111111111111111111111111111111", instructions: ixs }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  for (let a = 0; a < 6; a++) {
    try {
      const s = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
      return { err: s.value.err, logs: s.value.logs ?? [], units: s.value.unitsConsumed ?? 0, bytes: msg.serialize().length };
    } catch (e) { if (a === 5) throw e; await sleep(1500); }
  }
  throw new Error("unreachable");
}

async function tradeIx(taker: PublicKey, owner: PublicKey, asset: number, sizeQ: bigint): Promise<TransactionInstruction> {
  const a = parsePortfolioV17(toEngineDisc20Portfolio(await raw(taker))), b = parsePortfolioV17(toEngineDisc20Portfolio(await raw(LP)));
  const md = await raw(MKT); const g = resolveMarketGeometry(md, { parser: "sim", strictLength: false });
  const marketId = new DataView(md.buffer, md.byteOffset).getBigUint64(g.engineOff(asset), true);
  return new TransactionInstruction({
    programId: W,
    keys: buildAccountMetas(ACCOUNTS_TRADE_CPI, { signerA: owner, market: MKT, accountA: taker, accountB: LP, matcherProg: MATCHER, matcherCtx: CTX, matcherDelegate: DELEG }),
    data: Buffer.from(encodeTradeCpi({ accountAPortfolioId: a.portfolioId, accountAPositionEpoch: a.matcherPositionEpoch, accountBPortfolioId: b.portfolioId, accountBPositionEpoch: b.matcherPositionEpoch, accountBMatcherSequence: b.matcherSequence, assetIndex: asset, marketId, sizeQ, feeBps: 100n, limitPrice: 0n, backingFeeCapBps: 0 })),
  });
}

export interface Row {
  label: string; takerLegs: number; lpLegs: number; observed: number; extraCranks: number; cranks: string[];
  ok: boolean; err: string | null; total: number; pushCu: number; perIx: IxCu[]; bytes: number; refineSteps: string[];
}

/** Build the plan with the SDK, run the SDK's own refine loop (simulate-only), optionally force `extra` appended refreshes. */
async function measure(label: string, taker: PublicKey, asset: number, sizeQ: bigint, o: { observe?: number[]; extra?: number; force?: boolean } = {}): Promise<Row> {
  const td = await raw(taker); const tp = parsePortfolioV17(toEngineDisc20Portfolio(td)); const owner = tp.owner;
  const md = await raw(MKT); const ld = await raw(LP);
  const t = await tradeIx(taker, owner, asset, sizeQ);
  let plan: MultiAssetTradePlanV22 = buildMultiAssetTradeIxsV22({
    programId: W, market: MKT, marketData: md, cranker: owner, takerPortfolio: taker, takerData: toEngineDisc20Portfolio(td), lpPortfolio: LP, lpData: toEngineDisc20Portfolio(ld), tradeIx: t,
    ...(o.observe ? { observeAssets: o.observe } : {}), ...(o.force ? { forcePath: "multiAsset" as const } : {}),
  });
  // Forced extra refreshes go through the SDK's refine rule (a synthetic trade-19 at the trade index), so the
  // appended cranks are exactly what a client would get after n stale-health refusals.
  for (let n = 0; n < (o.extra ?? 0); n++) {
    const r = refineMultiAssetTradePlanV22(plan, { InstructionError: [plan.instructions.length - 1, { Custom: 19 }] });
    if (r.action !== "retry") throw new Error(`refine did not append: ${r.reason}`);
    plan = r.plan;
  }
  const steps: string[] = [];
  let s = await simulatePlan(owner, plan);
  for (let k = 0; k < 10 && s.err; k++) {
    const r = refineMultiAssetTradePlanV22(plan, s.err, s.logs);
    steps.push(`${JSON.stringify(s.err)} -> ${r.action}: ${r.reason}`);
    if (r.action === "fail") break;
    if (r.action === "wait") await sleep(800);
    plan = r.plan; s = await simulatePlan(owner, plan);
  }
  const all = perIx(s.logs); const nb = plan.budgetIxs.length;
  const pushCu = all.slice(nb, nb + PUSH_N).reduce((a, x) => a + x.cu, 0);
  const ixs = [...all.slice(0, nb), ...all.slice(nb + PUSH_N)];
  if (s.pushErr) steps.push(`harness mark push refused: ${JSON.stringify(s.err)} ${s.logs.filter((l) => /Program log|failed/.test(l)).slice(-3).join(" | ")}`);
  return {
    label, takerLegs: tp.legs.filter((l) => l.active).length, lpLegs: plan.lpActiveLegs, observed: plan.cranks[0]?.observations.length ?? 0,
    extraCranks: plan.extraCranks, cranks: plan.cranks.map((c) => c.role), ok: !s.err, err: s.err ? JSON.stringify(s.err) : null, total: s.units - pushCu, pushCu, perIx: ixs, bytes: s.bytes, refineSteps: steps,
  };
}

const GV86 = new PublicKey("GV86syBheFoAZkCB9EXEHfphAoKJSgQ3dvfwCwiK7QJ4");
const B1XC = new PublicKey("B1xCpgJ3HWefUNeWsUSm8t3BjnfADfotvMPh5TqZvqGb");
const mode = process.argv[2] ?? "base";
const rows: Row[] = [];
const run = async (...a: Parameters<typeof measure>) => {
  const r = await measure(...a); rows.push(r);
  console.log(`${r.label.padEnd(44)} ok=${r.ok} total=${r.total} cranks=${r.cranks.join(",")} extra=${r.extraCranks} push=${r.pushCu} ix=[${r.perIx.map((x) => x.cu).join(",")}] ${r.err ?? ""}`);
  for (const st of r.refineSteps) console.log("    ", st);
};
if (mode === "base") {
  for (const k of [0, 1, 2, 3]) {
    await run(`increase asset ${k} (+1000)`, GV86, k, 1000n);
    await run(`reduce asset ${k} (-1000)`, GV86, k, -1000n);
  }
  await run("close asset 0 (taker 4->3 legs)", GV86, 0, -100000n);
  await run("close asset 2 (taker 4->3 legs)", GV86, 2, -5000n);
  await run("open asset 4 (5th leg, cap 4)", GV86, 4, 1000n);
}
if (mode === "extra") {
  for (const e of [0, 1, 2, 3, 4]) await run(`increase asset 0, extra ${e}`, GV86, 0, 1000n, { extra: e });
  for (const e of [0, 1, 2, 3, 4]) await run(`close asset 0, extra ${e}`, GV86, 0, -100000n, { extra: e });
}
if (mode === "observe") {
  for (const n of [1, 2, 3, 4, 5]) await run(`increase asset 0, observe ${n}`, GV86, 0, 1000n, { observe: Array.from({ length: n }, (_, i) => i) });
}
if (mode === "flat") {
  await run("flat taker B1xC opens asset 0 vs 4-leg LP", B1XC, 0, 1000n);
}
writeFileSync(`/tmp/macu-${mode}.json`, JSON.stringify(rows, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
