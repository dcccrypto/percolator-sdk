// Attribution pass over out/census.json: refetch each simulated market and scan its bytes for the LP-vault
// never-expire sentinel (u64::MAX/2 = 0x7fffffffffffffff LE), which CloseSlab's dead-share-floor check keys on.
// Then classify every simulated refusal as TAIL vs STATE. Prints a markdown table.
// Usage: ./node_modules/.bin/tsx analyze.mts out/census.json > out/table.md
import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync, writeFileSync } from "node:fs";
const r = JSON.parse(readFileSync(process.argv[2] ?? "out/census.json", "utf8"));
const conn = new Connection(process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com", { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((s) => setTimeout(s, ms));
const SENT = Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f]);
const simmed = r.markets.filter((m: any) => m.simA);
for (let i = 0; i < simmed.length; i += 100) {
  const keys = simmed.slice(i, i + 100).map((m: any) => new PublicKey(m.market));
  let infos: any[] | null = null;
  for (let t = 0; !infos; t++) { try { infos = await conn.getMultipleAccountsInfo(keys, "confirmed"); } catch (e) { if (t > 6) throw e; await sleep(15000); } }
  infos.forEach((info, j) => {
    const m = simmed[i + j]; const d = Buffer.from(info?.data ?? []);
    let n = 0; for (let o = d.indexOf(SENT); o >= 0; o = d.indexOf(SENT, o + 1)) n++;
    m.sentinelHits = n;
  });
}
const TAIL_CODES = new Set([137]);
const TAIL_NAMES = /NotEnoughAccountKeys|InvalidAccountData|MissingRequiredSignature/;
function cls(m: any): string {
  const a = m.simA;
  if (!a || a.skipped || m.simError) return "not simulated";
  if (a.ok) return "OK (closes)";
  const tailCaused = TAIL_CODES.has(a.code) || (!m.tailIndependent);
  if (tailCaused) return `TAIL? (A=${a.name} B=${m.simB?.name} C=${m.simC?.name ?? "-"})`;
  if (a.name && TAIL_NAMES.test(a.name)) return `STATE/layout (${a.name} with full tail too)`;
  return "STATE";
}
const rows: string[] = [];
rows.push("| prog | market | closable | why not | marker | regLive | insLive | tail (SDK) | rounds | full tail | sim A (SDK tail) | CU | sim B (all aux) | sentinel | attribution |");
rows.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const m of simmed) {
  const A = m.simA, B = m.simB;
  const res = (x: any) => !x ? "-" : x.ok ? "OK" : `${x.name}${x.code != null ? ` (${x.code})` : ""}${x.errAtClose ? "" : ` @ix${x.ixIndex ?? "?"}`}`;
  rows.push(`| ${m.program} | ${m.market} | ${m.stateClosable ? "yes" : "no"} | ${(m.notClosableBecause ?? []).join("; ") || "-"} | ${m.markerRaw?.join(",")} | ${m.registryLive ? "Y" : "n"} | ${m.insUnitsLive ? "Y" : "n"} | ${m.tail?.length ?? "err"}${m.tail?.length ? " " + m.tail.join("+") : ""} | ${m.fetchRounds} | ${m.fullTailLen ?? "-"} | ${res(A)} | ${A?.units ?? "-"} | ${res(B)} | ${m.sentinelHits} | ${cls(m)} |`);
  m.attribution = cls(m);
}
const all = r.markets.filter((m: any) => !m.error);
const summary = {
  slotStart: r.slotStart, slotEnd: r.slotEnd, counts: r.counts, discovery: r.programs.map((p: any) => `${p.pid.slice(0, 4)}: ${p.discovery}`),
  decodeErrors: r.markets.filter((m: any) => m.error).map((m: any) => `${m.program} ${m.market} ${m.error}`),
  markersNonZero: all.filter((m: any) => m.markerRaw?.some((b: number) => b !== 0)).length,
  tailNonEmpty: all.filter((m: any) => m.tail?.length).length,
  tailErrors: all.filter((m: any) => m.tailError).map((m: any) => `${m.market}: ${m.tailError}`),
  roundsHist: all.reduce((h: any, m: any) => { h[m.fetchRounds] = (h[m.fetchRounds] ?? 0) + 1; return h; }, {}),
  multiRound: all.filter((m: any) => m.fetchRounds > 1).map((m: any) => m.market),
  registryLive: all.filter((m: any) => m.registryLive).length, insUnitsLive: all.filter((m: any) => m.insUnitsLive).length,
  tailWritableAll: all.every((m: any) => m.tailWritable !== false),
  attribution: simmed.reduce((h: any, m: any) => { const k = `${m.stateClosable ? "closable" : "control"}: ${m.attribution.replace(/\(.*/, "").trim()} / A=${m.simA?.ok ? "OK" : m.simA?.name}`; h[k] = (h[k] ?? 0) + 1; return h; }, {}),
  tailIndependentAll: simmed.every((m: any) => m.tailIndependent),
};
writeFileSync((process.argv[3] ?? "out") + "/summary.json", JSON.stringify(summary, null, 2));
writeFileSync((process.argv[3] ?? "out") + "/census-attributed.json", JSON.stringify(r, null, 2));
console.log(rows.join("\n"));
console.error(JSON.stringify(summary, null, 2));
