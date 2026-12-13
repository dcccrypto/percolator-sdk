/**
 * Read-only devnet census of the non-bound Earn vault exit haircut (entry NAV at PAR vs exit NAV at E3,
 * the R3-M1 par - E3 gap) on every v2.2 market that has an LP vault registry.
 *
 * Usage: node --import tsx scripts/p2b-earn-nav-gap-devnet.ts --cluster devnet [--out <dir>] [--program <id>]...
 *
 * Per registry, ONE getMultipleAccountsInfoAndContext reads [market, registry, own ledger, sibling ledger] at
 * one slot. It then:
 *   1. prices the vault with the SDK (`nonboundVaultPricingFromAccountsP2b`, `entryVsExitP2b` for 1% of shares);
 *   2. re-reads every input from raw bytes with the offsets `src/abi/p2b-earn.ts` exports
 *      (BACKING_DOMAIN_LEDGER_FIELD_OFF_P2B, BACKING_BUCKET_FIELD_OFF_P2B, SOURCE_CREDIT_FIELD_OFF_P2B) and
 *      compares;
 *   3. re-prices with a port of the program's `read_or_new_backing_domain_ledger` gates (W-GEN-L generation
 *      re-seed, GH#453 authority, market/domain identity) that the SDK helper does not model, and flags any
 *      market where the two disagree;
 *   4. records every throw (e.g. earnings < withdrawn, the program's Custom 25) with its cause.
 *
 * Bound vaults (registry byte 160 = 1) are priced by the program on the P3 path (`bound_vault_nav`, the same
 * reading for entry and exit), so their gap is 0 on chain. They are listed with the non-bound reading for
 * information only and kept out of the gap statistics.
 *
 * Read-only: getProgramAccounts / getMultipleAccountsInfo only. Nothing is signed or sent.
 */
import { Connection, PublicKey } from "@solana/web3.js";
import { mkdirSync, writeFileSync } from "node:fs";
import {
  BACKING_BUCKET_FIELD_OFF_P2B, BACKING_DOMAIN_LEDGER_FIELD_OFF_P2B, BOUND_SCALE_P2B, SOURCE_CREDIT_FIELD_OFF_P2B,
  SOURCE_CREDIT_REL_P2B, entryVsExitP2b, insuranceCoverNumP2b, nonboundPotAvailableE3P2b, nonboundVaultPricingP2b,
  potPhysicalNetAtomsP2b, type NonboundPotP2b, type NonboundVaultPricingP2b,
} from "../src/abi/p2b-earn.js";
import { WRAPPER_ACCOUNT_MAGIC, resolveMarketGeometry } from "../src/abi/layout.js";
import {
  decodeBackingDomainLedgerP2b, nonboundPotFromRecordsP2b, nonboundVaultPricingFromAccountsP2b, readPotEngineRecordsP2b,
  type BackingDomainLedgerP2b,
} from "../src/solana/p2b-earn.js";
import { boundVaultNavFlooredP3, isLpVaultRegistryBoundP3, vaultPotHeldAtomsP3 } from "../src/solana/p3-vault-lp.js";
import { deriveLpBackingLedger, deriveLpVaultRegistry } from "../src/solana/pda.js";
import { parseLpVaultRegistry } from "../src/solana/slab.js";
import { PROGRAM_IDS_DEVNET_V22 } from "../src/config/program-id-strings.js";

// ---------------------------------------------------------------- args
const argv = process.argv.slice(2);
const arg = (k: string): string | undefined => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
if (arg("--cluster") !== "devnet") { console.error("usage: --cluster devnet [--out dir] [--program id]... (devnet only)"); process.exit(2); }
const outDir = arg("--out") ?? "out/p2b-earn-nav-gap";
const programArgs = argv.flatMap((a, i) => (a === "--program" ? [argv[i + 1]] : []));
const PROGRAMS: [string, string][] = programArgs.length
  ? programArgs.map((p) => [p.slice(0, 4), p])
  : [
    ["6kpg", PROGRAM_IDS_DEVNET_V22.percolator],
    // Live v2.2 devnet wrapper (prog 30081c90); not in the SDK config (see program-id-strings.ts).
    ["5NGg", "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe"],
  ];
const rpc = process.env.PERCOLATOR_DEVNET_RPC_URL ?? "https://api.devnet.solana.com";
if (!/devnet/i.test(new URL(rpc).host)) { console.error("refusing: RPC host is not a devnet host"); process.exit(2); }
const conn = new Connection(rpc, { commitment: "confirmed", disableRetryOnRateLimit: true });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function retry<T>(f: () => Promise<T>, n = 8): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await f(); } catch (e) { if (i >= n) throw e; await sleep(/429/.test(String((e as Error)?.message)) ? 12_000 : 2_500); }
  }
}
const err = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 200);

// ---------------------------------------------------------------- raw readers (module offsets only, no SDK decoders)
const u128 = (d: Uint8Array, o: number): bigint => { let r = 0n; for (let i = 15; i >= 0; i--) r = (r << 8n) | BigInt(d[o + i]); return r; };
const u64 = (d: Uint8Array, o: number): bigint => { let r = 0n; for (let i = 7; i >= 0; i--) r = (r << 8n) | BigInt(d[o + i]); return r; };
const u16 = (d: Uint8Array, o: number): number => d[o] | (d[o + 1] << 8);

function rawLedger(d: Uint8Array) {
  const F = BACKING_DOMAIN_LEDGER_FIELD_OFF_P2B, B = 16;
  return {
    kind: d[10], hdrVersion: u16(d, 8), magicOk: u64(d, 0) === WRAPPER_ACCOUNT_MAGIC,
    marketGroup: new PublicKey(d.subarray(B + F.marketGroup, B + F.marketGroup + 32)).toBase58(),
    authority: new PublicKey(d.subarray(B + F.authority, B + F.authority + 32)).toBase58(),
    totalPrincipalAtoms: u128(d, B + F.totalPrincipalAtoms), totalDepositedAtoms: u128(d, B + F.totalDepositedAtoms),
    totalPrincipalWithdrawnAtoms: u128(d, B + F.totalPrincipalWithdrawnAtoms), totalEarningsAtoms: u128(d, B + F.totalEarningsAtoms),
    totalEarningsWithdrawnAtoms: u128(d, B + F.totalEarningsWithdrawnAtoms), lastObservedBucketEarningsAtoms: u128(d, B + F.lastObservedBucketEarningsAtoms),
    cumulativeLossAtoms: u128(d, B + F.cumulativeLossAtoms), cumulativeRecoveryAtoms: u128(d, B + F.cumulativeRecoveryAtoms),
    lastObservedUnavailablePrincipalAtoms: u128(d, B + F.lastObservedUnavailablePrincipalAtoms),
    domain: u16(d, B + F.domain), marketId: u64(d, B + F.marketId),
  };
}

function rawPot(m: Uint8Array, domain: number) {
  const g = resolveMarketGeometry(m, { parser: "nav-gap-census", strictLength: false });
  const asset = domain >> 1, short = (domain & 1) === 1;
  const base = g.engineOff(asset);
  const bk = base + (short ? g.layout.engineSlot.backingShort : g.layout.engineSlot.backingLong);
  const sc = base + (short ? g.layout.engineSlot.sourceCreditShort : g.layout.engineSlot.sourceCreditLong);
  const K = BACKING_BUCKET_FIELD_OFF_P2B, S = SOURCE_CREDIT_FIELD_OFF_P2B;
  return {
    layout: g.layout.name, slotCount: g.slotCount, engineBase: base,
    bucketRel: bk - base, sourceRel: sc - base,
    bucket: {
      marketId: u64(m, bk + K.marketId), freshUnlienedBackingNum: u128(m, bk + K.freshUnlienedBackingNum),
      validLienedBackingNum: u128(m, bk + K.validLienedBackingNum), consumedLienedBackingNum: u128(m, bk + K.consumedLienedBackingNum),
      impairedLienedBackingNum: u128(m, bk + K.impairedLienedBackingNum), utilizationFeeEarnings: u128(m, bk + K.utilizationFeeEarnings),
      expirySlot: u64(m, bk + K.expirySlot), status: m[bk + K.status],
    },
    source: {
      positiveClaimBoundNum: u128(m, sc + S.positiveClaimBoundNum), exactPositiveClaimNum: u128(m, sc + S.exactPositiveClaimNum),
      insuranceCreditReservedNum: u128(m, sc + S.insuranceCreditReservedNum), validLienedInsuranceNum: u128(m, sc + S.validLienedInsuranceNum),
      impairedLienedInsuranceNum: u128(m, sc + S.impairedLienedInsuranceNum),
    },
  };
}
type RawPot = ReturnType<typeof rawPot>;
type RawLedger = ReturnType<typeof rawLedger>;

// ---------------------------------------------------------------- program-faithful pot (read_or_new + sync gates)
/**
 * Port of `read_or_new_backing_domain_ledger` + `sync_backing_domain_ledger` + `lp_vault_domain_nav_atoms`'s inputs
 * (percolator-prog 30081c90 v16_program.rs:22341 / :22772; aca02ba6 has the same gates). Returns the pot as the
 * program prices it, or the error the program would raise.
 */
function programPot(p: RawPot, l: RawLedger | null, market: string, authority: string, domain: number): { pot?: NonboundPotP2b; note: string; programError?: string } {
  const unavailable = (p.bucket.consumedLienedBackingNum + p.bucket.impairedLienedBackingNum) / BOUND_SCALE_P2B;
  const fresh = (): RawLedger => ({
    kind: 3, hdrVersion: 19, magicOk: true, marketGroup: market, authority, totalPrincipalAtoms: 0n, totalDepositedAtoms: 0n,
    totalPrincipalWithdrawnAtoms: 0n, totalEarningsAtoms: 0n, totalEarningsWithdrawnAtoms: 0n,
    lastObservedBucketEarningsAtoms: p.bucket.utilizationFeeEarnings, cumulativeLossAtoms: 0n, cumulativeRecoveryAtoms: 0n,
    lastObservedUnavailablePrincipalAtoms: unavailable, domain, marketId: p.bucket.marketId,
  });
  let led: RawLedger;
  let note = "ok";
  if (!l) { led = fresh(); note = "absent (contributes 0)"; } else {
    if (l.marketGroup !== market || l.domain !== domain) return { note: "identity mismatch", programError: "Unauthorized (market_group/domain)" };
    if (l.marketId !== 0n && l.marketId !== p.bucket.marketId) { led = fresh(); note = `W-GEN-L re-seed (ledger gen ${l.marketId} != bucket gen ${p.bucket.marketId})`; } else if (l.authority !== authority) {
      const spent = l.totalPrincipalAtoms === 0n && !(l.totalEarningsAtoms > l.totalEarningsWithdrawnAtoms)
        && p.bucket.freshUnlienedBackingNum === 0n && p.bucket.validLienedBackingNum === 0n
        && p.bucket.consumedLienedBackingNum === 0n && p.bucket.impairedLienedBackingNum === 0n;
      if (!spent) return { note: `authority ${l.authority.slice(0, 8)} != registry`, programError: "Unauthorized (GH#453 funded ledger, other authority)" };
      led = fresh(); note = "GH#453 adopt (spent ledger, other authority)";
    } else { led = l; if (l.marketId === 0n) note = "legacy unstamped (stamped, counters kept)"; }
  }
  let earnings = led.totalEarningsAtoms;
  if (p.bucket.utilizationFeeEarnings >= led.lastObservedBucketEarningsAtoms) earnings += p.bucket.utilizationFeeEarnings - led.lastObservedBucketEarningsAtoms;
  const cover = insuranceCoverNumP2b(p.source.insuranceCreditReservedNum, p.source.validLienedInsuranceNum, p.source.impairedLienedInsuranceNum);
  return {
    note,
    pot: {
      totalPrincipalAtoms: led.totalPrincipalAtoms, totalEarningsAtoms: earnings, totalEarningsWithdrawnAtoms: led.totalEarningsWithdrawnAtoms,
      physicalNetAtoms: potPhysicalNetAtomsP2b(p.bucket.freshUnlienedBackingNum, p.bucket.validLienedBackingNum, p.source.positiveClaimBoundNum, cover, BOUND_SCALE_P2B),
    },
  };
}

// ---------------------------------------------------------------- discovery
const A58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(b: Uint8Array): string { let n = 0n; for (const x of b) n = n * 256n + BigInt(x); let s = ""; while (n > 0n) { s = A58[Number(n % 58n)] + s; n /= 58n; } for (const x of b) { if (x !== 0) break; s = "1" + s; } return s; }
const magic = new Uint8Array(8); new DataView(magic.buffer).setBigUint64(0, WRAPPER_ACCOUNT_MAGIC, true);
const KIND_LP_VAULT_REGISTRY = 5;
const hdr = (kind: number) => b58(new Uint8Array([...magic, 19, 0, kind]));

const ser = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : v)));
const bpsOf = (num: bigint, den: bigint) => (den === 0n ? 0 : Number((num * 10_000_000n) / den) / 1000); // 3 dp

type Row = Record<string, unknown> & { program: string; market: string; bound: boolean | null; slot: number; throws: string[]; flags: string[] };
const rows: Row[] = [];
const startedAt = new Date().toISOString();

for (const [label, pid] of PROGRAMS) {
  const program = new PublicKey(pid);
  const regs = await retry(() => conn.getProgramAccounts(program, { commitment: "confirmed", filters: [{ memcmp: { offset: 0, bytes: hdr(KIND_LP_VAULT_REGISTRY) } }] }));
  await sleep(1500);
  const sorted = [...regs].sort((a, b) => a.pubkey.toBase58().localeCompare(b.pubkey.toBase58()));
  console.error(`${label}: ${sorted.length} LP vault registries`);
  for (const r of sorted) {
    const row: Row = { program: label, registry: r.pubkey.toBase58(), market: "?", bound: null, slot: 0, throws: [], flags: [] };
    rows.push(row);
    let reg;
    try { reg = parseLpVaultRegistry(new Uint8Array(r.account.data)); } catch (e) { row.throws.push(`parseLpVaultRegistry: ${err(e)}`); continue; }
    const market = reg.marketGroup;
    row.market = market.toBase58();
    if (!deriveLpVaultRegistry(program, market)[0].equals(r.pubkey)) row.flags.push("registry is not the PDA of its market_group");
    const domain = reg.domain;
    const keys = [market, r.pubkey, deriveLpBackingLedger(program, market, domain)[0], deriveLpBackingLedger(program, market, domain ^ 1)[0]];
    const res = await retry(() => conn.getMultipleAccountsInfoAndContext(keys, "confirmed"));
    await sleep(700);
    row.slot = res.context.slot;
    const [mi, ri, oi, si] = res.value;
    if (!mi) { row.throws.push("market account missing (closed)"); continue; }
    if (!ri) { row.throws.push("registry vanished between discovery and read"); continue; }
    const md = new Uint8Array(mi.data), rd = new Uint8Array(ri.data);
    const reg2 = parseLpVaultRegistry(rd);
    if (reg2.domain !== domain) row.flags.push(`registry domain moved ${domain} -> ${reg2.domain}`);
    row.marketLen = md.length;
    row.domain = domain;
    row.feeShareBps = reg2.feeShareBps;
    row.totalShares = reg2.totalLpSharesOutstanding;
    row.paused = reg2.paused;
    try { row.bound = isLpVaultRegistryBoundP3(rd); } catch (e) { row.throws.push(`bound flag: ${err(e)}`); }
    const ledgers: [string, Uint8Array | null, number][] = [["own", oi ? new Uint8Array(oi.data) : null, domain], ["sib", si ? new Uint8Array(si.data) : null, domain ^ 1]];

    // (2) raw vs SDK cross-check
    const raws: Record<string, { p?: RawPot; l?: RawLedger | null }> = {};
    const mismatches: string[] = [];
    for (const [tag, ld, dom] of ledgers) {
      raws[tag] = {};
      try {
        const p = rawPot(md, dom);
        raws[tag].p = p;
        row.layout = p.layout;
        const sdk = readPotEngineRecordsP2b(md, dom);
        const pairs: [string, bigint, bigint][] = [
          ["fresh", sdk.freshUnlienedBackingNum, p.bucket.freshUnlienedBackingNum], ["valid", sdk.validLienedBackingNum, p.bucket.validLienedBackingNum],
          ["utilFee", sdk.utilizationFeeEarnings, p.bucket.utilizationFeeEarnings], ["claim", sdk.positiveClaimBoundNum, p.source.positiveClaimBoundNum],
          ["insRes", sdk.insuranceCreditReservedNum, p.source.insuranceCreditReservedNum], ["insValid", sdk.validLienedInsuranceNum, p.source.validLienedInsuranceNum],
          ["insImp", sdk.impairedLienedInsuranceNum, p.source.impairedLienedInsuranceNum],
        ];
        for (const [k, a, b] of pairs) if (a !== b) mismatches.push(`${tag}.${k}`);
        // the exported v2.1 relative offsets vs the resolved layout (informational: v2.2 slots are wider)
        const relConst = (dom & 1) ? SOURCE_CREDIT_REL_P2B.short : SOURCE_CREDIT_REL_P2B.long;
        if (relConst !== p.sourceRel) row[`${tag}SourceRelNote`] = `SOURCE_CREDIT_REL_P2B ${relConst} vs layout ${p.sourceRel} (${p.layout})`;
        if (p.bucket.status > 8) row.flags.push(`${tag} bucket status byte ${p.bucket.status} (out of range?)`);
      } catch (e) { row.throws.push(`${tag} engine records (domain ${dom}): ${err(e)}`); }
      if (ld && ld.length > 0) {
        const l = rawLedger(ld);
        raws[tag].l = l;
        try {
          const s: BackingDomainLedgerP2b = decodeBackingDomainLedgerP2b(ld);
          for (const k of ["totalPrincipalAtoms", "totalDepositedAtoms", "totalPrincipalWithdrawnAtoms", "totalEarningsAtoms", "totalEarningsWithdrawnAtoms",
            "lastObservedBucketEarningsAtoms", "cumulativeLossAtoms", "cumulativeRecoveryAtoms", "lastObservedUnavailablePrincipalAtoms", "domain", "marketId"] as const)
            if (String(s[k]) !== String(l[k])) mismatches.push(`${tag}.ledger.${k}`);
          if (s.marketGroup.toBase58() !== l.marketGroup) mismatches.push(`${tag}.ledger.marketGroup`);
          if (s.authority.toBase58() !== l.authority) mismatches.push(`${tag}.ledger.authority`);
        } catch (e) { row.throws.push(`${tag} decodeBackingDomainLedgerP2b (len ${ld.length}): ${err(e)}`); }
        if (l.totalEarningsWithdrawnAtoms > l.totalEarningsAtoms) row.flags.push(`${tag} ledger earnings_withdrawn ${l.totalEarningsWithdrawnAtoms} > earnings ${l.totalEarningsAtoms}`);
        // Expected, not a flag: principal also moves without a deposit (tag 91 rebalance `to += amount`, tag 77
        // cross-pot netting, tag 78 terminal stray absorb; 30081c90 v16_program.rs:33741 / :33372 / :35412).
        if (l.totalDepositedAtoms - l.totalPrincipalWithdrawnAtoms !== l.totalPrincipalAtoms && l.totalDepositedAtoms >= l.totalPrincipalWithdrawnAtoms)
          row[`${tag}PrincipalIdentity`] = `deposited-withdrawn=${l.totalDepositedAtoms - l.totalPrincipalWithdrawnAtoms} principal=${l.totalPrincipalAtoms}`;
      } else raws[tag].l = null;
    }
    row.rawVsSdkMismatches = mismatches;

    // (1) SDK pricing
    let sdkPricing: NonboundVaultPricingP2b | null = null;
    try {
      sdkPricing = nonboundVaultPricingFromAccountsP2b({ marketData: md, registryDomain: domain, feeShareBps: reg2.feeShareBps, ownLedgerData: ledgers[0][1], siblingLedgerData: ledgers[1][1] });
    } catch (e) { row.throws.push(`nonboundVaultPricingFromAccountsP2b: ${err(e)}`); }

    // per-pot detail (SDK helper path)
    for (const [tag, ld, dom] of ledgers) {
      try {
        const rec = readPotEngineRecordsP2b(md, dom);
        const pot = nonboundPotFromRecordsP2b(rec, ld && ld.length > 0 ? decodeBackingDomainLedgerP2b(ld) : null);
        row[`${tag}Principal`] = pot.totalPrincipalAtoms;
        row[`${tag}PhysNet`] = pot.physicalNetAtoms;
        row[`${tag}E3`] = nonboundPotAvailableE3P2b(pot.totalPrincipalAtoms, pot.physicalNetAtoms);
        row[`${tag}NetEarn`] = pot.totalEarningsAtoms - pot.totalEarningsWithdrawnAtoms;
        row[`${tag}Held`] = (rec.freshUnlienedBackingNum + rec.validLienedBackingNum) / BOUND_SCALE_P2B;
        row[`${tag}Claim`] = rec.positiveClaimBoundNum;
      } catch { /* recorded above */ }
    }

    // (3) program-faithful pricing
    const authority = r.pubkey.toBase58();
    let progPricing: NonboundVaultPricingP2b | null = null;
    const pp: NonboundPotP2b[] = [];
    for (const [tag, , dom] of ledgers) {
      const x = raws[tag];
      if (!x.p) break;
      const q = programPot(x.p, x.l ?? null, row.market, authority, dom);
      row[`${tag}ProgNote`] = q.note;
      if (q.programError) { row.throws.push(`program would fail (${tag}): ${q.programError}`); break; }
      pp.push(q.pot!);
    }
    if (pp.length === 2) {
      try { progPricing = nonboundVaultPricingP2b(pp[0], pp[1], reg2.feeShareBps); } catch (e) { row.programPricingErr = err(e); }
      // Bound vaults: the program prices entry AND exit on `lp_vault_combined_nav_parts_p3` (min(P, held) per pot).
      if (row.bound === true && raws.own.p && raws.sib.p) {
        const t = (p: NonboundPotP2b) => ({ ...p, cumulativeLossAtoms: 0n, cumulativeRecoveryAtoms: 0n });
        const held = (x: RawPot) => vaultPotHeldAtomsP3(x.bucket);
        try { row.p3Nav = boundVaultNavFlooredP3(t(pp[0]), t(pp[1]), reg2.feeShareBps, { own: held(raws.own.p), sibling: held(raws.sib.p) }).nav; } catch (e) { row.p3NavErr = err(e); }
      }
    }
    if (sdkPricing && progPricing && (sdkPricing.entryNavAtoms !== progPricing.entryNavAtoms || sdkPricing.exitNavAtoms !== progPricing.exitNavAtoms))
      row.flags.push(`SDK vs program-faithful pricing differ: sdk ${sdkPricing.entryNavAtoms}/${sdkPricing.exitNavAtoms} prog ${progPricing.entryNavAtoms}/${progPricing.exitNavAtoms}`);
    if (!sdkPricing && progPricing) row.flags.push("SDK throws where the program prices");
    if (sdkPricing && !progPricing && pp.length === 2) row.flags.push("SDK prices where the program throws");

    if (sdkPricing) {
      row.entryNav = sdkPricing.entryNavAtoms;
      row.exitNav = sdkPricing.exitNavAtoms;
      row.gapAtoms = sdkPricing.parMinusE3Atoms;
      row.gapBps = sdkPricing.parMinusE3Bps;
      row.gapBpsExact = bpsOf(sdkPricing.parMinusE3Atoms, sdkPricing.entryNavAtoms);
      if (sdkPricing.exitNavAtoms > sdkPricing.entryNavAtoms) row.flags.push("exit > entry (impossible by construction)");
      const total = reg2.totalLpSharesOutstanding;
      if (total > 0n) {
        const one = total / 100n;
        try {
          const ev = entryVsExitP2b(one, total, sdkPricing);
          row.onePctShares = one; row.onePctEntry = ev.entryValueAtoms; row.onePctExit = ev.exitValueAtoms;
          row.onePctHaircut = ev.haircutAtoms; row.onePctHaircutBps = ev.haircutBps;
        } catch (e) { row.throws.push(`entryVsExitP2b: ${err(e)}`); }
      } else if (sdkPricing.entryNavAtoms > 0n) row.flags.push("NAV > 0 with 0 shares outstanding");
    }
  }
}

// ---------------------------------------------------------------- output
mkdirSync(outDir, { recursive: true });
const stamp = startedAt.replace(/[:.]/g, "-");
const json = { startedAt, rpcHost: new URL(rpc).host, programs: PROGRAMS, rows: ser(rows) };
writeFileSync(`${outDir}/nav-gap-${stamp}.json`, JSON.stringify(json, null, 1));

const s = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const lines: string[] = [];
lines.push(`# Non-bound Earn entry vs exit NAV, devnet (${startedAt}, slots ${Math.min(...rows.map((r) => r.slot).filter(Boolean))}..${Math.max(...rows.map((r) => r.slot))})`);
lines.push("");
lines.push("| prog | market | len | bound | dom | fee bps | shares | own P / physNet / E3 | sib P / physNet / E3 | entry NAV | exit NAV | gap atoms | gap bps | 1% haircut atoms (bps) | bound P3 NAV (program reading) | notes |");
lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows) {
  const notes = [...r.throws.map((t) => `THROW ${t}`), ...r.flags, ...(r.rawVsSdkMismatches as string[] | undefined ?? []).map((m) => `raw!=sdk ${m}`),
    r.ownProgNote && r.ownProgNote !== "ok" ? `own: ${r.ownProgNote}` : "", r.sibProgNote && r.sibProgNote !== "ok" ? `sib: ${r.sibProgNote}` : ""].filter(Boolean).join("; ");
  lines.push(`| ${r.program} | ${r.market.slice(0, 8)} | ${s(r.marketLen)} | ${r.bound === null ? "?" : r.bound ? "B" : "nb"} | ${s(r.domain)} | ${s(r.feeShareBps)} | ${s(r.totalShares)} | ${s(r.ownPrincipal)} / ${s(r.ownPhysNet)} / ${s(r.ownE3)} | ${s(r.sibPrincipal)} / ${s(r.sibPhysNet)} / ${s(r.sibE3)} | ${s(r.entryNav)} | ${s(r.exitNav)} | ${s(r.gapAtoms)} | ${s(r.gapBpsExact)} | ${s(r.onePctHaircut)} (${s(r.onePctHaircutBps)}) | ${s(r.p3Nav)}${r.p3NavErr ? ` ERR ${r.p3NavErr}` : ""} | ${notes} |`);
}
const stat = (xs: number[]) => {
  if (!xs.length) return { n: 0, max: null, median: null };
  const a = [...xs].sort((x, y) => x - y);
  const med = a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
  return { n: a.length, max: a[a.length - 1], median: med };
};
const priced = rows.filter((r) => typeof r.gapBpsExact === "number" && (r.entryNav as bigint) > 0n);
const nb = priced.filter((r) => r.bound === false);
const summary = {
  registries: rows.length,
  byProgram: Object.fromEntries(PROGRAMS.map(([l]) => [l, rows.filter((r) => r.program === l).length])),
  bound: rows.filter((r) => r.bound === true).length, nonBound: rows.filter((r) => r.bound === false).length,
  pricedEntryPositive: priced.length,
  nonBoundGapBps: stat(nb.map((r) => r.gapBpsExact as number)),
  allGapBpsInclBoundInfo: stat(priced.map((r) => r.gapBpsExact as number)),
  withThrows: rows.filter((r) => r.throws.length).length,
  withFlags: rows.filter((r) => r.flags.length).length,
  rawVsSdkMismatchRows: rows.filter((r) => (r.rawVsSdkMismatches as string[] | undefined)?.length).length,
  sdkVsProgramPricingDiffers: rows.filter((r) => r.flags.some((f) => f.startsWith("SDK"))).length,
};
lines.push("");
lines.push("```json");
lines.push(JSON.stringify(summary, null, 1));
lines.push("```");
writeFileSync(`${outDir}/nav-gap-${stamp}.md`, lines.join("\n") + "\n");
console.log(lines.join("\n"));
console.error(`wrote ${outDir}/nav-gap-${stamp}.{json,md}`);
