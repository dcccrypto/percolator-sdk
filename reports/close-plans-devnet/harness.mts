// Read-only devnet run of the SDK market-lifecycle plans (planReduceOnlyExit, planCloseSlabAttempt,
// planPayeeGraceCloseSequenceV22) against every resolved / closing v2.2 market.
// No key is read, nothing is signed, nothing is sent: simulateTransaction(sigVerify:false, replaceRecentBlockhash).
// Run from the SDK worktree root:
//   PERCOLATOR_RPC_URL=https://api.devnet.solana.com npx tsx reports/close-plans-devnet/harness.mts reports/close-plans-devnet/out
import {
  ComputeBudgetProgram, Connection, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { mkdirSync, writeFileSync } from "node:fs";
import { PROGRAM_IDS_DEVNET_V22 } from "../../src/config/program-id-strings.js";
import { WRAPPER_ACCOUNT_MAGIC, resolveMarketGeometry, LAYOUT_V22_VARIANT_B } from "../../src/abi/layout.js";
import { parseBackingBucketsV17 } from "../../src/solana/backing-bucket.js";
import {
  parsePortfolioV17, parseWrapperConfigV17, parseAssetControlSequencesV17, parseProtocolFeeAuthorityEpoch,
} from "../../src/solana/slab.js";
import {
  planReduceOnlyExit, planCloseSlabAttempt, planPayeeGraceCloseSequenceV22, isClosedMarketTombstone, buildRebalanceReduceIx,
  type CloseSlabCreatorFeeLegV22,
} from "../../src/solana/market-lifecycle.js";
import { readCreatorFeeClaimStateV22 } from "../../src/solana/creator-fee-payee-v22.js";
import { deriveCreatorFeePayeeV22, decodeCreatorFeePayeeV22 } from "../../src/abi/creator-fee-payee-v22.js";
import { fetchCloseSlabAuxTailV22, readAuxRentMarkerV22 } from "../../src/solana/close-slab-aux-v22.js";
import { deriveVaultAuthority } from "../../src/solana/pda.js";
import { parseErrorFromLogs, decodeError } from "../../src/abi/errors.js";

const rpc = process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com";
if (!/devnet/.test(rpc)) throw new Error("harness is devnet-only");
const outDir = process.argv[2] ?? "reports/close-plans-devnet/out";
mkdirSync(outDir, { recursive: true });
const CAP = Number(process.env.PF_CAP ?? 200);
const PACE = Number(process.env.PACE_MS ?? 3000);
const conn = new Connection(rpc, { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const J = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 1);

async function retry<T>(f: () => Promise<T>, what: string): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await f(); } catch (e) {
      if (i >= 6) throw new Error(`${what}: ${(e as Error).message}`);
      await sleep(15_000);
    }
  }
}

const A58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(b: Uint8Array): string { let n = 0n; for (const x of b) n = n * 256n + BigInt(x); let s = ""; while (n > 0n) { s = A58[Number(n % 58n)] + s; n /= 58n; } for (const x of b) { if (x !== 0) break; s = "1" + s; } return s; }
const magic = Buffer.alloc(8); magic.writeBigUInt64LE(WRAPPER_ACCOUNT_MAGIC);
const hdr = (kind: number) => b58(Buffer.concat([magic, Buffer.from([19, 0, kind])]));

const PROGRAMS: [string, string][] = [
  ["6kpg (src/config PROGRAM_IDS_DEVNET_V22)", PROGRAM_IDS_DEVNET_V22.percolator],
  ["5NGg (live devnet wrapper, prog 30081c90)", "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe"],
];

let funded: PublicKey;
let simCount = 0;
async function sim(ixs: TransactionInstruction[]) {
  const msg = new TransactionMessage({
    payerKey: funded, recentBlockhash: "11111111111111111111111111111111",
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  const r = await retry(() => conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }), "simulate");
  simCount++;
  await sleep(PACE);
  const logs = r.value.logs ?? [];
  const err = r.value.err as any;
  let code: number | null = null, ixIndex: number | null = null, name: string | null = null;
  if (err && typeof err === "object" && "InstructionError" in err) {
    ixIndex = err.InstructionError[0] - 1; // minus the compute-budget ix
    const inner = err.InstructionError[1];
    if (inner && typeof inner === "object" && "Custom" in inner) { code = inner.Custom; name = decodeError(code!)?.name ?? null; }
    else name = String(inner);
  } else if (err) name = J(err);
  const parsed = parseErrorFromLogs(logs);
  const progLogs = logs.filter((l) => /Program log:|failed|consumed/.test(l)).slice(-8);
  return { ok: !err, err, ixIndex, ixTag: ixIndex !== null && ixIndex >= 0 ? ixs[ixIndex]?.data[0] ?? null : null, code, name: name ?? (parsed ? parsed.name : null), cu: r.value.unitsConsumed ?? null, logs: progLogs };
}

async function main() {
  const startSlot = await retry(() => conn.getSlot("confirmed"), "slot");
  // Fee payer: fee payer of a recent landed 5NGg tx, used as a pubkey only (never signed; no key exists here).
  const sigs = await retry(() => conn.getSignaturesForAddress(new PublicKey(PROGRAMS[1][1]), { limit: 20 }), "sigs");
  for (const s of sigs.filter((x) => !x.err)) {
    const t = await retry(() => conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }), "tx");
    if (t) { funded = t.transaction.message.staticAccountKeys[0]; break; }
  }
  if (!funded) throw new Error("no funded payer");
  const out: any = { rpcHost: new URL(rpc).host, startedAt: new Date().toISOString(), startSlot, feePayer: funded.toBase58(), programs: [] };
  let pfBudget = CAP;

  for (const [label, pidStr] of PROGRAMS) {
    if (process.env.ONLY && !label.startsWith(process.env.ONLY)) continue;
    const pid = new PublicKey(pidStr);
    const P: any = { label, pid: pidStr, counts: {}, markets: [], tombstones: [], portfolioRows: [] };
    out.programs.push(P);
    const gpa = async (kind: number) => retry(() => conn.getProgramAccounts(pid, { commitment: "confirmed", filters: [{ memcmp: { offset: 0, bytes: hdr(kind) } }] }), `gpa ${kind}`);
    const markets = await gpa(1); await sleep(2500);
    const portfolios = await gpa(2); await sleep(2500);
    const tombs = await gpa(8); await sleep(2500);
    const nowSlot = BigInt(await retry(() => conn.getSlot("confirmed"), "slot"));
    P.counts = { markets: markets.length, portfolios: portfolios.length, tombstones: tombs.length, nowSlot };
    const byMarket = new Map<string, typeof portfolios>();
    for (const p of portfolios) {
      const m = new PublicKey(p.account.data.subarray(16, 48)).toBase58();
      (byMarket.get(m) ?? byMarket.set(m, []).get(m)!).push(p);
    }
    let resolvedN = 0, liveN = 0, unreadable = 0;
    for (const m of markets) {
      const data = new Uint8Array(m.account.data);
      const mk = m.pubkey;
      let s0;
      try { s0 = readCreatorFeeClaimStateV22(data, 0, nowSlot); } catch (e) { unreadable++; P.markets.push({ market: mk.toBase58(), len: data.length, readError: (e as Error).message.slice(0, 160) }); continue; }
      if (!s0.resolved) { liveN++; continue; }
      resolvedN++;
      const g = resolveMarketGeometry(data, { parser: "close-plans-devnet", strictLength: false });
      const cfg = parseWrapperConfigV17(data);
      const marker = readAuxRentMarkerV22(data);
      const row: any = {
        market: mk.toBase58(), len: data.length, slots: g.slotCount, resolvedSlot: s0.resolvedSlot, payeeGraceOver: s0.payeeGraceOver,
        marketauth: cfg.marketauth.toBase58(), marketauthOnCurve: PublicKey.isOnCurve(cfg.marketauth.toBytes()),
        protocolFeeOwed: cfg.protocolFeeAccruedAtoms - cfg.protocolFeeWithdrawnAtoms, marker,
        portfolios: (byMarket.get(mk.toBase58()) ?? []).length,
      };
      P.markets.push(row);
      {
        const G = g.groupOff, Lg = g.layout.group, dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const u128 = (o: number) => dv.getBigUint64(o, true) + (dv.getBigUint64(o + 8, true) << 64n);
        const insurance = u128(G + Lg.insurance), credit = u128(G + Lg.sourceInsuranceCreditReservedTotalAtoms), budget = u128(G + Lg.insuranceDomainBudgetRemainingTotal);
        const sat = (a: bigint, b: bigint) => (a > b ? a - b : 0n);
        let lpFloor: boolean | string = false;
        try { lpFloor = parseBackingBucketsV17(data, { chainSlot: nowSlot }).buckets.some((b: any) => (b.status !== 0 || b.freshUnlienedBackingNum > 0n || b.validLienedBackingNum > 0n || b.consumedLienedBackingNum > 0n || b.impairedLienedBackingNum > 0n) && b.expirySlot === 9223372036854775807n); } catch (e) { lpFloor = "read error " + (e as Error).message.slice(0, 80); }
        row.state = { cTot: u128(G + Lg.cTot), materializedPortfolios: dv.getBigUint64(G + Lg.materializedPortfolioCount, true), insurance, credit, budget, poolExRent: sat(sat(insurance, credit), budget), lpFloor };
      }
      // ---- close plan ----
      try {
        const mint = cfg.collateralMint;
        const [va] = deriveVaultAuthority(pid, mk);
        const vaultToken = getAssociatedTokenAddressSync(mint, va, true);
        const creatorFees: CloseSlabCreatorFeeLegV22[] = [];
        for (let i = 0; i < g.slotCount; i++) {
          const s = readCreatorFeeClaimStateV22(data, i, nowSlot);
          const leg: CloseSlabCreatorFeeLegV22 = { assetIndex: i, route: s.route, owed: s.owed, authorityEpoch: s.authorityEpoch };
          if (s.route === "Payee" && s.owed > 0n) {
            const rec = await retry(() => conn.getAccountInfo(deriveCreatorFeePayeeV22(pid, mk, i)[0]), "payee"); await sleep(1500);
            if (rec) { leg.payee = decodeCreatorFeePayeeV22(new Uint8Array(rec.data)).payee; leg.vaultMint = mint; }
          }
          creatorFees.push(leg);
        }
        row.creatorFees = creatorFees.map((l) => ({ a: l.assetIndex, route: l.route, owed: l.owed }));
        const aux = await retry(() => fetchCloseSlabAuxTailV22(conn, pid, mk, { marketData: data }), "aux"); await sleep(1500);
        row.auxMetas = aux.metas.length;
        const args = {
          programId: pid, market: mk, vaultToken, closer: cfg.marketauth,
          closerDestToken: getAssociatedTokenAddressSync(mint, cfg.marketauth, true),
          closeAuthorityEpoch: parseAssetControlSequencesV17(data, g.slotOff(0)).authorityEpoch,
          protocolFee: { authority: cfg.protocolFeeAuthority, destToken: getAssociatedTokenAddressSync(mint, cfg.protocolFeeAuthority, true), authorityEpoch: parseProtocolFeeAuthorityEpoch(data, g.slotOff(0)), owed: row.protocolFeeOwed },
          hasLpVault: marker.lpVaultRegistryOpen,
          creatorFees,
          payeeGraceOver: s0.payeeGraceOver,
          auxAccounts: aux.metas,
        };
        const accts = await retry(() => conn.getMultipleAccountsInfo([vaultToken, args.closerDestToken, args.protocolFee.destToken]), "accts"); await sleep(1500);
        row.tokenAccts = { vault: !!accts[0], closerDest: !!accts[1], protocolDest: !!accts[2] };
        const payeeUnpaid = creatorFees.some((l) => l.route === "Payee" && l.owed > 0n);
        if (s0.payeeGraceOver && payeeUnpaid) {
          const [tx1] = planPayeeGraceCloseSequenceV22(args);
          row.planKind = "payeeGraceSequence.tx1"; row.planTags = tx1.map((i) => i.data[0]);
          row.close = await sim(tx1);
        } else {
          const ixs = planCloseSlabAttempt(args);
          row.planKind = "closeSlabAttempt"; row.planTags = ixs.map((i) => i.data[0]);
          row.close = await sim(ixs);
          // Same plan with the program's fee-backing pool passed (excluding rent_unrouted, which no SDK reader exposes).
          try {
            const inf = planCloseSlabAttempt({ ...args, feeBackingAtoms: row.state.poolExRent });
            row.informedTags = inf.map((i) => i.data[0]);
            if (row.informedTags.join() !== row.planTags.join()) row.closeInformed = await sim(inf);
          } catch (e) { row.informedError = (e as Error).message.slice(0, 160); }
        }
      } catch (e) { row.planKind = "SDK threw"; row.planError = (e as Error).message.slice(0, 200); }
      // ---- reduce-only exit plan per portfolio ----
      for (const p of byMarket.get(mk.toBase58()) ?? []) {
        if (pfBudget <= 0) { P.capped = true; break; }
        pfBudget--;
        const pd = new Uint8Array(p.account.data);
        const pr: any = { market: mk.toBase58(), portfolio: p.pubkey.toBase58() };
        P.portfolioRows.push(pr);
        let parsed;
        try { parsed = parsePortfolioV17(pd); } catch (e) {
          pr.planKind = "SDK threw (parse)"; pr.planError = (e as Error).message.slice(0, 160);
          // Reverse check: would the program act? Read the disc-19 (variant B) account with the variant-B row:
          // ids/epoch from a disc-patched copy, legs at the variant-B stride.
          try {
            const c = Uint8Array.from(pd); c[114] = 20; c[115] = 0;
            const ids = parsePortfolioV17(c);
            const Gp = LAYOUT_V22_VARIANT_B.portfolio, o = Gp.leg, dvp = new DataView(pd.buffer, pd.byteOffset, pd.byteLength);
            const legs = [];
            for (let i = 0; i < Gp.legCount; i++) {
              const b = Gp.legsOff + i * Gp.legStride;
              const q = dvp.getBigUint64(b + o.basisPosQ, true) + (dvp.getBigInt64(b + o.basisPosQ + 8, true) << 64n);
              if (pd[b + o.active] !== 0 && q !== 0n) legs.push({ a: dvp.getUint32(b + o.assetIndex, true), q });
            }
            pr.fallbackLegs = legs;
            const l = legs[0];
            const ix = buildRebalanceReduceIx({ programId: pid, owner: ids.owner, market: mk, portfolio: p.pubkey, portfolioId: ids.portfolioId, positionEpoch: ids.matcherPositionEpoch, assetIndex: l ? l.a : 0, reduceQ: l ? (l.q < 0n ? -l.q : l.q) : 1n });
            pr.probe = await sim([ix]);
          } catch (e2) { pr.probeError = (e2 as Error).message.slice(0, 160); }
          continue;
        }
        pr.activeLegs = parsed.legs.filter((l) => l.active && l.basisPosQ !== 0n).map((l) => ({ a: l.assetIndex, q: l.basisPosQ }));
        let any = false;
        for (let a = 0; a < g.slotCount; a++) {
          const plan = planReduceOnlyExit(pid, parsed.owner, mk, p.pubkey, pd, a);
          if (!plan) continue;
          any = true;
          (pr.plans ??= []).push({ asset: a, kind: "reduceOnlyExit", reduceQ: plan.reduceQ, side: plan.side, sim: await sim([plan.ix]) });
        }
        if (!any) {
          pr.planKind = "nothing to do";
          // Reverse check: would the program act on a minimal tag 44 (reduceQ 1, asset 0)?
          const probe = buildRebalanceReduceIx({ programId: pid, owner: parsed.owner, market: mk, portfolio: p.pubkey, portfolioId: parsed.portfolioId, positionEpoch: parsed.matcherPositionEpoch, assetIndex: 0, reduceQ: 1n });
          pr.probe = await sim([probe]);
        } else pr.planKind = "reduceOnlyExit";
      }
    }
    // Reverse check on retired markets: SDK says "nothing to do"; does CloseSlab still act?
    for (const t of tombs.slice(0, 3)) {
      const d = new Uint8Array(t.account.data);
      const tr: any = { market: t.pubkey.toBase58(), len: d.length, sdkTombstone: isClosedMarketTombstone(d) };
      const [va] = deriveVaultAuthority(pid, t.pubkey);
      const ixs = planCloseSlabAttempt({ programId: pid, market: t.pubkey, vaultToken: va, closer: funded, closerDestToken: funded, closeAuthorityEpoch: 0n, hasLpVault: false });
      tr.probe = await sim(ixs);
      P.tombstones.push(tr);
    }
    Object.assign(P.counts, { resolved: resolvedN, live: liveN, unreadable });
    console.log(label, J(P.counts));
    writeFileSync(`${outDir}/result.json`, J(out));
  }
  out.endSlot = await retry(() => conn.getSlot("confirmed"), "slot");
  out.sims = simCount;
  out.finishedAt = new Date().toISOString();
  writeFileSync(`${outDir}/result.json`, J(out));
  console.log("done", out.startSlot, out.endSlot, "sims", simCount);
}
main().catch((e) => { console.error("harness error:", e); process.exit(1); });
