// Offline diff: src/solana/spl-token-lite.ts vs @solana/spl-token@0.4.14 on a recorded devnet snapshot.
// Usage: SDK_DIR=<sdk checkout> npx tsx diff.mts <outDir>/accounts.json <outDir>   [SELFTEST=1 proves the comparator flags a planted diff]
// For every recorded account it runs, under BOTH programId=Token and programId=Token-2022, and with the default programId:
//   unpackAccount(address, info, programId)  and  getAccount(stubConnection(info), address, commitment, programId)
// in each implementation, and compares every returned field (or the error name + message + class).
import { PublicKey } from "@solana/web3.js";
import { readFileSync, writeFileSync } from "node:fs";
import * as spl from "@solana/spl-token";
const S = (process.env.SDK_DIR ?? "/Users/khubair/agent-work/wt/J-20261210-SDK-DIFF-REPORT-SPLTOKENLITEDEVNETACCTS") + "/src";
const lite = await import(`${S}/solana/spl-token-lite.ts`);

const [inFile, outDir] = [process.argv[2] ?? "out/accounts.json", process.argv[3] ?? "out"];
const snap = JSON.parse(readFileSync(inFile, "utf8"));
const TOKEN = spl.TOKEN_PROGRAM_ID, T22 = spl.TOKEN_2022_PROGRAM_ID;
const progName = (o: string | null) => o === null ? "missing" : o === TOKEN.toBase58() ? "spl-token" : o === T22.toBase58() ? "token-2022" : `other:${o.slice(0, 8)}`;

const norm = (a: any) => ({
  address: a.address.toBase58(), mint: a.mint.toBase58(), owner: a.owner.toBase58(), amount: a.amount.toString(),
  delegate: a.delegate?.toBase58() ?? null, delegatedAmount: a.delegatedAmount.toString(),
  isInitialized: a.isInitialized, isFrozen: a.isFrozen, isNative: a.isNative,
  rentExemptReserve: a.rentExemptReserve === null ? null : a.rentExemptReserve.toString(),
  closeAuthority: a.closeAuthority?.toBase58() ?? null, tlvData: Buffer.from(a.tlvData).toString("hex"),
  // type-level checks: same field set, same JS types
  keys: Object.keys(a).sort().join(","),
  types: Object.keys(a).sort().map((k) => `${k}:${a[k] === null ? "null" : a[k] instanceof PublicKey ? "PublicKey" : Buffer.isBuffer(a[k]) ? "Buffer" : typeof a[k]}`).join(","),
});
const run = (f: () => any) => { try { return { ok: norm(f()) }; } catch (e: any) { return { err: { name: e?.name, message: e?.message ?? "", cls: e?.constructor?.name, isTokenError: e instanceof Error && typeof e.name === "string" && /^Token/.test(e.name) } }; } };
const runAsync = async (f: () => Promise<any>) => { try { return { ok: norm(await f()) }; } catch (e: any) { return { err: { name: e?.name, message: e?.message ?? "", cls: e?.constructor?.name, isTokenError: e instanceof Error && typeof e.name === "string" && /^Token/.test(e.name) } }; } };
const stub = (info: any) => ({ getAccountInfo: async (_k: PublicKey, _c?: any) => info }) as any;

let liteUnpack = lite.unpackAccount;
if (process.env.SELFTEST === "1") {
  // planted diff: flip isFrozen on initialized accounts — the comparator must report these
  liteUnpack = (a: any, i: any, p?: any) => { const r = lite.unpackAccount(a, i, p); return r.isInitialized ? { ...r, isFrozen: !r.isFrozen } : r; };
}

const mismatches: any[] = [];
const perProgram: Record<string, any> = {};
const extCounts: Record<string, number> = {};
const errCounts: Record<string, number> = {};
const reasonCounts: Record<string, number> = {};
let comparisons = 0, decodedAsAccount = 0;
const decodedAccts = new Set<string>();
const sizeCounts: Record<string, number> = {};

for (const row of snap.rows) {
  const address = new PublicKey(row.address);
  const data = row.dataB64 === null ? null : Buffer.from(row.dataB64, "base64");
  const info = data === null ? null : { data, owner: new PublicKey(row.owner), lamports: row.lamports, executable: row.executable, rentEpoch: row.rentEpoch };
  const pn = progName(row.owner);
  const P = (perProgram[pn] ??= { accounts: 0, decodedOk: 0, tokenAccounts: 0, withTlv: 0, frozen: 0, delegated: 0, native: 0, closeAuth: 0, nonzeroAmount: 0 });
  P.accounts++;
  sizeCounts[`${pn}:${data?.length ?? "null"}`] = (sizeCounts[`${pn}:${data?.length ?? "null"}`] ?? 0) + 1;
  for (const r of row.reasons) { const k = r.replace(/\(.*$/, ""); reasonCounts[k] = (reasonCounts[k] ?? 0) + 1; }
  const cases: [string, PublicKey | undefined][] = [["spl", TOKEN], ["t22", T22], ["default", undefined]];
  for (const [cn, pid] of cases) {
    const pair: [string, any, any][] = [
      ["unpackAccount", run(() => liteUnpack(address, info as any, pid)), run(() => spl.unpackAccount(address, info as any, pid))],
      ["getAccount", await runAsync(() => lite.getAccount(stub(info), address, "confirmed", pid)), await runAsync(() => spl.getAccount(stub(info), address, "confirmed", pid))],
    ];
    if (process.env.SELFTEST === "1") pair[1][1] = await runAsync(async () => liteUnpack(address, (await stub(info).getAccountInfo(address)) as any, pid));
    for (const [fn, a, b] of pair) {
      comparisons++;
      const ja = JSON.stringify(a), jb = JSON.stringify(b);
      if (ja !== jb) {
        const fields = a.ok && b.ok ? Object.keys(a.ok).filter((k) => a.ok[k] !== b.ok[k]) : ["<outcome>"];
        mismatches.push({ address: row.address, owner: row.owner, slot: row.slot, programIdCase: cn, fn, fields, lite: a, splToken: b, rawB64: row.dataB64 });
      }
      const outcome = b.ok ? "ok" : b.err.name;
      errCounts[`${fn}/${cn}/${pn}:${outcome}`] = (errCounts[`${fn}/${cn}/${pn}:${outcome}`] ?? 0) + 1;
    }
    // stats from the reference decode under the account's own program
    const own = (pn === "spl-token" && cn === "spl") || (pn === "token-2022" && cn === "t22");
    const ref = pair[0][2];
    if (own && ref.ok) {
      decodedAsAccount++; decodedAccts.add(row.address);
      P.decodedOk++;
      if (data!.length === 165 || data![165] === 2) P.tokenAccounts++;
      if (ref.ok.isFrozen) P.frozen++;
      if (ref.ok.delegate) P.delegated++;
      if (ref.ok.isNative) P.native++;
      if (ref.ok.closeAuthority) P.closeAuth++;
      if (ref.ok.amount !== "0") P.nonzeroAmount++;
      if (ref.ok.tlvData.length) {
        P.withTlv++;
        let types: string[];
        try { types = spl.getExtensionTypes(Buffer.from(ref.ok.tlvData, "hex")).map((t: number) => spl.ExtensionType[t] ?? `type${t}`); }
        catch (e: any) { types = [`<tlv-parse-error ${e?.name}>`]; }
        for (const t of types.length ? types : ["<tlv-no-extensions>"]) extCounts[t] = (extCounts[t] ?? 0) + 1;
      }
    }
  }
}

const report = {
  snapshot: { file: inFile, rpcHost: snap.rpcHost, at: snap.at, minSlot: snap.minSlot, maxSlot: snap.maxSlot, counts: snap.counts },
  selftest: process.env.SELFTEST === "1",
  rows: snap.rows.length, comparisons, decodedAsTokenAccount: decodedAccts.size, mismatches: mismatches.length,
  perProgram, extensionTypes: extCounts, reasons: reasonCounts, sizes: sizeCounts, outcomes: errCounts,
};
writeFileSync(`${outDir}/diff${process.env.SELFTEST === "1" ? "-selftest" : ""}.json`, JSON.stringify({ ...report, mismatchList: mismatches }, null, 1));
console.log(JSON.stringify(report, null, 1));
for (const m of mismatches.slice(0, 5)) console.log("MISMATCH", JSON.stringify(m).slice(0, 600));
