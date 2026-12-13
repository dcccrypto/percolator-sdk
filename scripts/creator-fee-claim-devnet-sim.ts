/**
 * Read-only devnet liveness check for the v2.2 creator-fee claim builder (tag 90, `buildClaimCreatorFeeToPayeeIxsV22`).
 *
 * For every v2.2 market (v19 kind-1 accounts) of the SDK's devnet wrapper and the live 5NGg wrapper, and every asset slot
 * whose creator-fee pot is non-zero, it builds the claim with the asset's real creator (`asset_admin`) and payee (the
 * recorded payee on the Payee route, else the creator), then runs `simulateTransaction` with sigVerify:false and
 * replaceRecentBlockhash:true. Each failure is re-simulated with the legacy 6-account `ACCOUNTS_WITHDRAW_CREATOR_FEE` list
 * as a control: a failure the control repeats is not caused by the builder's account list.
 *
 * NEVER SENDS: it only calls getSlot, getProgramAccounts, getMultipleAccountsInfo, getLatestBlockhash and
 * simulateTransaction; the Connection's send methods are replaced with throwing stubs. No keys are loaded.
 *
 * Usage: node --import tsx scripts/creator-fee-claim-devnet-sim.ts --cluster devnet [--rpc <url>] [--out <file.json>]
 */
import { Connection, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { writeFileSync } from "node:fs";
import { PROGRAM_IDS_DEVNET_V22 } from "../src/config/program-id-strings.js";
import { buildClaimCreatorFeeToPayeeIxsV22, readCreatorFeeClaimStateV22 } from "../src/solana/creator-fee-payee-v22.js";
import { creatorFeePayeeDestinationV22, decodeCreatorFeePayeeV22, deriveCreatorFeePayeeV22 } from "../src/abi/creator-fee-payee-v22.js";
import { ACCOUNTS_WITHDRAW_CREATOR_FEE, buildAccountMetas } from "../src/abi/accounts.js";
import { resolveMarketGeometry } from "../src/abi/layout.js";
import { parseWrapperConfigV17 } from "../src/solana/slab.js";
import { deriveVaultAuthority } from "../src/solana/pda.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "../src/solana/spl-token-lite.js";
import { getErrorName } from "../src/abi/errors.js";

const argv = process.argv.slice(2);
const arg = (k: string): string | undefined => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
if (arg("--cluster") !== "devnet") { console.error("usage: --cluster devnet [--rpc url] [--out file.json] (devnet only)"); process.exit(2); }
const rpc = arg("--rpc") ?? "https://api.devnet.solana.com";
const out = arg("--out");

const conn = new Connection(rpc, { commitment: "confirmed", disableRetryOnRateLimit: true });
const refuse = () => { throw new Error("creator-fee-claim-devnet-sim is read-only: send is disabled"); };
Object.assign(conn, { sendTransaction: refuse, sendRawTransaction: refuse, sendEncodedTransaction: refuse });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function retry<T>(f: () => Promise<T>, what: string): Promise<T> {
  for (let t = 0; ; t++) {
    try { return await f(); } catch (e: any) {
      if (t >= 6) throw new Error(`${what}: ${String(e?.message ?? e).slice(0, 200)}`);
      await sleep(4000 * (t + 1));
    }
  }
}
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(bytes: number[]): string {
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ""; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = "1" + s; else break; }
  return s;
}
const ZERO = PublicKey.default.toBase58();
const short = (k: string) => k.slice(0, 8);

const PROGRAMS: [string, string][] = [
  ["6kpg (SDK PROGRAM_IDS_DEVNET_V22)", PROGRAM_IDS_DEVNET_V22.percolator],
  ["5NGg (live devnet wrapper)", "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe"],
];

interface SimResult { ok: boolean; err: string; ixIndex: number | null; code: number | null; name: string; logLine: string; cu: number | null }

async function simulate(payer: PublicKey, ixs: TransactionInstruction[]): Promise<SimResult> {
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: PublicKey.default.toBase58(), instructions: ixs }).compileToV0Message();
  const vt = new VersionedTransaction(msg);
  const res = await retry(() => conn.simulateTransaction(vt, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }), "simulate");
  const logs = res.value.logs ?? [];
  const e: any = res.value.err;
  let ixIndex: number | null = null; let code: number | null = null; let name = "";
  if (e && typeof e === "object" && Array.isArray(e.InstructionError)) {
    ixIndex = e.InstructionError[0];
    const inner = e.InstructionError[1];
    if (inner && typeof inner === "object" && "Custom" in inner) { code = Number(inner.Custom); name = getErrorName(code); }
    else name = typeof inner === "string" ? inner : JSON.stringify(inner);
  } else if (e) name = typeof e === "string" ? e : JSON.stringify(e);
  const logLine = e
    ? ([...logs].reverse().find((l) => /failed|Error|error|refus/.test(l) && !/consumed/.test(l)) ?? logs[logs.length - 1] ?? "")
    : (logs.find((l) => /Program log/.test(l)) ?? "");
  return { ok: !e, err: e ? JSON.stringify(e) : "", ixIndex, code, name, logLine: logLine.slice(0, 160), cu: res.value.unitsConsumed ?? null };
}

function classify(r: any): string {
  const s: SimResult = r.sim;
  if (s.ok) return "OK";
  if (r.ataIx && s.ixIndex === 0) return "expected: payer cannot fund payee ATA";
  if (s.code === 21) return "expected: engine lock (resolved market with open portfolios)";
  if (s.code === 8) return r.route === "Refused" ? "expected: burned admin, no payee (no claim route)" : "expected: wrong signer";
  if (s.code === 62) return "expected: nothing claimable (over-claim)";
  if (s.name === "InvalidAccountData" && r.control && !r.control.ok && r.control.name === s.name && r.len === 4059 && r.program.startsWith("5NGg"))
    return "expected: deployed 5NGg refuses variant-B 4059 B market (control fails same)";
  return "UNCLASSIFIED: check builder";
}

const slot = BigInt(await retry(() => conn.getSlot("confirmed"), "getSlot"));
const rows: any[] = [];
let fundedCaller: PublicKey | null = null;
const summary: any[] = [];
for (const [label, pid] of PROGRAMS) {
  const programId = new PublicKey(pid);
  const keys = await retry(() => conn.getProgramAccounts(programId, {
    commitment: "confirmed", dataSlice: { offset: 0, length: 0 },
    filters: [{ memcmp: { offset: 8, bytes: b58([19, 0, 1]) } }], // v19, kind Market
  }), `gPA ${pid}`);
  await sleep(1500);
  const pubkeys = keys.map((k) => k.pubkey);
  let decoded = 0; let undecoded = 0; let slots = 0;
  const pending: any[] = [];
  for (let i = 0; i < pubkeys.length; i += 50) {
    const page = pubkeys.slice(i, i + 50);
    const infos = await retry(() => conn.getMultipleAccountsInfo(page, "confirmed"), "market page");
    await sleep(1000);
    for (let j = 0; j < page.length; j++) {
      const info = infos[j]; const market = page[j];
      if (!info) continue;
      const d = new Uint8Array(info.data);
      let g;
      try { g = resolveMarketGeometry(d, { parser: "creator-fee-claim-devnet-sim", strictLength: false }); }
      catch { undecoded++; continue; }
      decoded++;
      const wc = parseWrapperConfigV17(d);
      const [vaultAuth] = deriveVaultAuthority(programId, market);
      const vaultToken = getAssociatedTokenAddressSync(wc.collateralMint, vaultAuth, true);
      for (let a = 0; a < g.slotCount; a++) {
        slots++;
        const s = readCreatorFeeClaimStateV22(d, a, slot);
        if (s.owed === 0n) continue;
        pending.push({ program: label, programId, market, len: d.length, asset: a, s, mint: wc.collateralMint, vaultToken, marketauth: wc.marketauth });
      }
    }
  }
  // payee records for Payee-route / flagged rows
  const need = pending.filter((p) => p.s.payeeFlag);
  for (let i = 0; i < need.length; i += 50) {
    const recs = need.slice(i, i + 50).map((p) => deriveCreatorFeePayeeV22(programId, p.market, p.asset)[0]);
    const infos = await retry(() => conn.getMultipleAccountsInfo(recs, "confirmed"), "payee records");
    infos.forEach((inf, k) => {
      const p = need[i + k];
      if (!inf) { p.payeeErr = "record missing"; return; }
      try { p.payee = decodeCreatorFeePayeeV22(new Uint8Array(inf.data)).payee; } catch (e: any) { p.payeeErr = String(e?.message ?? e).slice(0, 80); }
    });
    await sleep(1000);
  }
  summary.push({ label, pid, gpa: keys.length, decoded, undecoded, slots, owedRows: pending.length });

  // Refused rows (burned admin, no payee) have no real creator or payee; run them last with a fee payer that already
  // passed a sim (any signer may call tag 90), so the program, not the fee payer's balance, decides the outcome.
  pending.sort((x, y) => Number(x.s.route === "Refused") - Number(y.s.route === "Refused"));
  for (const p of pending) {
    const creator: PublicKey = p.s.assetAdmin;
    const route = p.s.route;
    // Real creator and payee: Payee route = recorded payee pays + receives (permissionless caller); live admin = the
    // admin signs and receives (to its recorded payee if one exists); Refused = a funded stand-in calls and receives.
    const standIn: PublicKey = fundedCaller ?? p.marketauth;
    const payee: PublicKey = p.payee ?? (route === "Refused" ? standIn : creator);
    const caller: PublicKey = route === "Payee" ? payee : route === "AdminSigned" ? creator : standIn;
    const r: any = {
      program: p.program, market: p.market.toBase58(), len: p.len, asset: p.asset, route, owed: p.s.owed.toString(),
      resolved: p.s.resolved, creator: creator.toBase58(), payee: payee.toBase58(), caller: caller.toBase58(),
      payeeErr: p.payeeErr ?? null, ataIx: true,
    };
    const ixs = buildClaimCreatorFeeToPayeeIxsV22({
      programId: p.programId, market: p.market, caller, assetIndex: p.asset, payee, vaultMint: p.mint,
      vaultToken: p.vaultToken, amount: p.s.owed, authorityEpoch: p.s.authorityEpoch,
    });
    r.sim = await simulate(caller, ixs);
    if (r.sim.ok && !fundedCaller) fundedCaller = caller;
    await sleep(2500);
    if (!r.sim.ok) {
      // Control: the legacy 6-account tag 90 list (authority signer+writable, no payee record), same data, same ATA create.
      const [vaultAuthority] = deriveVaultAuthority(p.programId, p.market);
      const tag90 = ixs[ixs.length - 1];
      const legacy = new TransactionInstruction({
        programId: p.programId, data: tag90.data,
        keys: buildAccountMetas(ACCOUNTS_WITHDRAW_CREATOR_FEE, {
          authority: caller, market: p.market, destToken: creatorFeePayeeDestinationV22(payee, p.mint), vaultToken: p.vaultToken,
          vaultAuthority, tokenProgram: TOKEN_PROGRAM_ID,
        }),
      });
      r.control = await simulate(caller, [...ixs.slice(0, -1), legacy]);
      await sleep(2500);
    }
    r.class = classify(r);
    rows.push(r);
  }
}

const builderBugs = rows.filter((r) => r.class.startsWith("UNCLASSIFIED")).length;
const report = { at: new Date().toISOString(), slot: slot.toString(), rpcHost: new URL(rpc).host, summary, rows, builderBugs };
if (out) writeFileSync(out, JSON.stringify(report, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1));

console.log(`slot ${report.slot} at ${report.at} rpc ${report.rpcHost}`);
for (const s of summary) console.log(`${s.label} ${s.pid}: gPA ${s.gpa}, decoded ${s.decoded}, undecoded ${s.undecoded}, asset slots ${s.slots}, owed>0 ${s.owedRows}`);
console.log("\n| prog | market | B | asset | route | owed | caller | payee | result | code/name | CU | log | control | class |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows) {
  const res = r.sim.ok ? "OK" : `fail ix${r.sim.ixIndex}`;
  const ctl = r.control ? (r.control.ok ? "OK" : `${r.control.code ?? ""} ${r.control.name}`.trim()) : "-";
  console.log(`| ${r.program.slice(0, 4)} | ${short(r.market)} | ${r.len} | ${r.asset} | ${r.route} | ${r.owed} | ${short(r.caller)} | ${short(r.payee)} | ${res} | ${r.sim.ok ? "-" : `${r.sim.code ?? ""} ${r.sim.name}`.trim()} | ${r.sim.cu ?? "-"} | ${r.sim.ok ? "-" : r.sim.logLine.replace(/\|/g, "/")} | ${ctl} | ${r.class} |`);
}
const counts: Record<string, number> = {};
for (const r of rows) counts[r.class] = (counts[r.class] ?? 0) + 1;
console.log(`\nrows ${rows.length}; classes ${JSON.stringify(counts)}; builder-caused failures ${builderBugs}`);
if (rows.some((r) => r.payee === ZERO)) console.log("note: some rows have a zero payee");
