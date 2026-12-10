// Attribution pass on top of harness.mts output (read-only; unsigned simulateTransaction only).
//  A. disc-19 (variant B, 10,603 B) portfolios that parsePortfolioV17 refuses: rebuild the account at the 10,607 B
//     shape (4 zero bytes inserted before the matcher config = engine #299 loss_provenance), parse it, and simulate the
//     tag-44 plan planReduceOnlyExit would build, so we see whether the program would act.
//  B. CloseSlab plans that failed InvalidTokenAccount with the closer ATA missing: same plan with an idempotent
//     closer-ATA create in front.
//  C. markets where planCloseSlabAttempt threw (AdminSigned creator pot): bare CloseSlab (creatorFees omitted), to see
//     the program's actual refusal.
// Run: PERCOLATOR_RPC_URL=https://api.devnet.solana.com npx tsx reports/close-plans-devnet/supplement.mts reports/close-plans-devnet/out2
import {
  ComputeBudgetProgram, Connection, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { readFileSync, writeFileSync } from "node:fs";
import { LAYOUT_V22_VARIANT_B, resolveMarketGeometry } from "../../src/abi/layout.js";
import { parseWrapperConfigV17, parseAssetControlSequencesV17, parseProtocolFeeAuthorityEpoch } from "../../src/solana/slab.js";
import { planReduceOnlyExit, planCloseSlabAttempt } from "../../src/solana/market-lifecycle.js";
import { deriveVaultAuthority } from "../../src/solana/pda.js";
import { decodeError } from "../../src/abi/errors.js";

const rpc = process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com";
if (!/devnet/.test(rpc)) throw new Error("devnet-only");
const dir = process.argv[2] ?? "reports/close-plans-devnet/out2";
const res = JSON.parse(readFileSync(`${dir}/result.json`, "utf8"));
const conn = new Connection(rpc, { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const J = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 1);
async function retry<T>(f: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i >= 8) throw e; await sleep(15_000); } }
}
const funded = new PublicKey(res.feePayer);
async function sim(ixs: TransactionInstruction[], watch?: PublicKey) {
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: funded, recentBlockhash: "11111111111111111111111111111111",
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs] }).compileToV0Message());
  const r = await retry(() => conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", ...(watch ? { accounts: { addresses: [watch.toBase58()], encoding: "base64" } } : {}) } as any));
  await sleep(3000);
  const post = watch ? (r.value as any).accounts?.[0] : undefined;
  const err = r.value.err as any;
  let ixTag = null, code = null, name = null;
  if (err?.InstructionError) {
    ixTag = ixs[err.InstructionError[0] - 1]?.data[0] ?? null;
    const inner = err.InstructionError[1];
    if (inner?.Custom !== undefined) { code = inner.Custom; name = decodeError(code)?.name ?? null; } else name = String(inner);
  } else if (err) name = J(err);
  return { ok: !err, ixTag, code, name, cu: r.value.unitsConsumed ?? null, postLen: post ? Buffer.from(post.data[0], "base64").length : post === null ? "closed (null)" : undefined, postKind: post ? Buffer.from(post.data[0], "base64")[10] : undefined, logs: (r.value.logs ?? []).filter((l) => /Program log:|failed|consumed/.test(l)).slice(-6) };
}

const P = res.programs.find((p: any) => p.pid.startsWith("6kpg"));
const pid = new PublicKey(P.pid);
const out: any = { startSlot: await retry(() => conn.getSlot("confirmed")), A: [], B: [], C: [] };

// A
let flat: any[] = [];
if (!process.env.ONLY_B) {
const pfKeys = P.portfolioRows.map((r: any) => new PublicKey(r.portfolio));
const pfInfos: any[] = [];
for (let i = 0; i < pfKeys.length; i += 100) { pfInfos.push(...(await retry(() => conn.getMultipleAccountsInfo(pfKeys.slice(i, i + 100))))); await sleep(2000); }
const cut = LAYOUT_V22_VARIANT_B.portfolio.matcherConfigOff - 4;
for (let i = 0; i < pfKeys.length; i++) {
  const row = P.portfolioRows[i], info = pfInfos[i];
  const a: any = { portfolio: row.portfolio, market: row.market };
  out.A.push(a);
  if (!info) { a.result = "account gone"; continue; }
  const d = new Uint8Array(info.data);
  a.len = d.length;
  if (d.length !== 10603) { a.result = "not 10603"; continue; }
  const w = new Uint8Array(10607);
  w.set(d.subarray(0, cut), 0); w.set(d.subarray(cut), cut + 4); w[114] = 20; w[115] = 0;
  try {
    const plan = planReduceOnlyExit(pid, new PublicKey(d.subarray(116, 148)), new PublicKey(row.market), pfKeys[i], w, 0);
    if (!plan) {
      a.plan = "nothing to do";
      continue; // no active leg: tag 44 would need reduceQ>0 on a flat leg; harness run already probed reduceQ=1
    }
    a.plan = { reduceQ: plan.reduceQ, side: plan.side };
    a.sim = await sim([plan.ix]);
  } catch (e) { a.result = "rebuild/parse failed: " + (e as Error).message.slice(0, 120); }
}
// Flat ones: one reduceQ=1 probe to confirm the identity CAS now passes and see the program's flat-leg answer.
flat = out.A.filter((a: any) => a.plan === "nothing to do").slice(0, 3);
for (const a of flat) {
  const i = P.portfolioRows.findIndex((r: any) => r.portfolio === a.portfolio);
  const d = new Uint8Array(pfInfos[i].data);
  const w = new Uint8Array(10607); w.set(d.subarray(0, cut), 0); w.set(d.subarray(cut), cut + 4); w[114] = 20;
  const { parsePortfolioV17 } = await import("../../src/solana/slab.js");
  const p = parsePortfolioV17(w);
  const { buildRebalanceReduceIx } = await import("../../src/solana/market-lifecycle.js");
  a.flatProbe = await sim([buildRebalanceReduceIx({ programId: pid, owner: p.owner, market: new PublicKey(a.market), portfolio: pfKeys[i], portfolioId: p.portfolioId, positionEpoch: p.matcherPositionEpoch, assetIndex: 0, reduceQ: 1n })]);
}

}
// B + C
for (const m of P.markets) {
  const wantB = m.close?.code === 11 && m.tokenAccts && !m.tokenAccts.closerDest;
  const wantC = m.planKind === "SDK threw";
  if (!wantB && !wantC) continue;
  const mk = new PublicKey(m.market);
  const info = await retry(() => conn.getAccountInfo(mk)); await sleep(1500);
  const data = new Uint8Array(info!.data);
  const g = resolveMarketGeometry(data, { parser: "supplement", strictLength: false });
  const cfg = parseWrapperConfigV17(data);
  const [va] = deriveVaultAuthority(pid, mk);
  const mint = cfg.collateralMint;
  const closerDest = getAssociatedTokenAddressSync(mint, cfg.marketauth, true);
  const base = {
    programId: pid, market: mk, vaultToken: getAssociatedTokenAddressSync(mint, va, true), closer: cfg.marketauth, closerDestToken: closerDest,
    closeAuthorityEpoch: parseAssetControlSequencesV17(data, g.slotOff(0)).authorityEpoch, hasLpVault: false,
    protocolFee: { authority: cfg.protocolFeeAuthority, destToken: getAssociatedTokenAddressSync(mint, cfg.protocolFeeAuthority, true),
      authorityEpoch: parseProtocolFeeAuthorityEpoch(data, g.slotOff(0)), owed: cfg.protocolFeeAccruedAtoms - cfg.protocolFeeWithdrawnAtoms },
  };
  const ataIx = createAssociatedTokenAccountIdempotentInstruction(funded, closerDest, cfg.marketauth, mint);
  if (process.env.ONLY_B && !wantB) continue;
  if (wantB) out.B.push({ market: m.market, withAta: await sim([ataIx, ...planCloseSlabAttempt(base)], mk) });
  if (wantC) out.C.push({ market: m.market, bareClose: await sim([ataIx, ...planCloseSlabAttempt({ ...base, protocolFee: undefined })]) });
}
out.endSlot = await retry(() => conn.getSlot("confirmed"));
writeFileSync(`${dir}/supplement${process.env.ONLY_B ? "-B" : ""}.json`, J(out));
const tally = (xs: any[], f: (x: any) => string) => xs.reduce((t: any, x) => { const k = f(x); t[k] = (t[k] ?? 0) + 1; return t; }, {});
if (!process.env.ONLY_B) console.log("A", J(tally(out.A, (a) => a.sim ? `plan ${a.sim.ok ? "OK" : `${a.sim.ixTag}:${a.sim.code} ${a.sim.name}`}` : (a.plan === "nothing to do" ? "nothing to do" : a.result))));
if (!process.env.ONLY_B) console.log("A flat probes", J(flat.map((a: any) => [a.portfolio.slice(0, 6), a.flatProbe.ok, a.flatProbe.code, a.flatProbe.name, a.flatProbe.cu])));
console.log("B", J(out.B.map((b: any) => [b.market.slice(0, 6), b.withAta.ok, b.withAta.ixTag, b.withAta.code, b.withAta.name, b.withAta.cu, b.withAta.postLen, b.withAta.postKind])));
console.log("C", J(tally(out.C, (c) => `${c.bareClose.ok ? "OK" : `${c.bareClose.ixTag}:${c.bareClose.code} ${c.bareClose.name}`}`)));
console.log("slots", out.startSlot, out.endSlot);
