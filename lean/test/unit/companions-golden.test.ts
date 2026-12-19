/**
 * Golden test over the companion e2e fixtures (test/fixtures/companions/*.json, captured by scripts/companions-capture from each
 * companion's own GREEN e2e on a local validator): every builder call the e2e made is replayed through the VENDORED client with
 * the recorded arguments and must reproduce the recorded instruction byte for byte (program id, account list with signer/writable
 * flags, data). The opcode byte of every instruction must equal the row in COMPANION_OPS, and each row's chain outcome is reported.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { COMPANION_OPS, STAKE_OPS, type CompanionName } from "../../src/index.js";
import { FIXTURE_NAMES, FIXTURE_OF, COMPANION_OF, MODULES, fixtureIsStale, loadCompanionFixture, revive, ixShape, ReplayConnection, type Call, type IxJson } from "../helpers/companions.js";

const fixtures = Object.fromEntries(FIXTURE_NAMES.map((n) => [n, loadCompanionFixture(n)]));
/** captured builder name -> COMPANION_OPS builder: the e2es send Transfer through the async transferPinnedNow (it reads the position, then builds `transfer`) and DepositSenior through stakerDeposit(quote).ix */
const BUILDER_ALIAS: Record<string, string> = { transferPinnedNow: "transfer", transferNow: "transfer", stakerDeposit: "depositSenior" };
const asList = (r: IxJson | IxJson[]) => (Array.isArray(r) ? r : [r]);

describe.each(FIXTURE_NAMES)("golden: %s", (name) => {
  const fx = fixtures[name];
  it("the fixture comes from a GREEN e2e run of the pinned companions commit", () => {
    expect(fx.source.companionsCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(fx.e2e.failed === null || fx.e2e.failed === 0).toBe(true);
    expect(fx.calls.length).toBeGreaterThan(10);
  });
  // stale fixtures (captured against an older client revision) are listed by companions-stale-fixtures.test.ts and recaptured by the journey lane
  it.skipIf(fixtureIsStale(name))("every recorded builder call is reproduced byte-identical by the vendored client", async () => {
    let n = 0;
    for (const c of fx.calls) {
      const f = MODULES[c.mod][c.fn];
      expect(typeof f, `${c.mod}.${c.fn} is exported by the vendored client`).toBe("function");
      // async builders get a connection that serves the RPC reads recorded during the capture; builders returning `{ ix, ... }` are compared on `ix`
      const args = c.args.map(revive);
      let got = await (f as (...a: unknown[]) => unknown)(...args);
      // an async builder must have made exactly the RPC reads recorded at capture (a builder that silently reads less would otherwise still replay)
      for (const a of args) if (a instanceof ReplayConnection) expect(a.left, `${c.mod}.${c.fn} #${n}: recorded reads not consumed`).toBe(0);
      if (got && typeof got === "object" && !Array.isArray(got) && "ix" in got) got = (got as { ix: unknown }).ix;
      const gotList = (Array.isArray(got) ? got : [got]).map((i) => ixShape(i as never));
      expect(gotList, `${c.mod}.${c.fn} #${n}`).toEqual(asList(c.result));
      n++;
    }
    expect(n).toBe(fx.calls.length);
  });
  it("the program ids in the fixture are the ones the instructions target", () => {
    const id = fx.programs[FIXTURE_OF[name]];
    expect(id).toBeTruthy();
    expect(fx.calls.some((c) => asList(c.result).some((i) => i.programId === id))).toBe(true);
  });
});

/** rows of COMPANION_OPS by (companion, builder) and what the fixtures prove about each */
const proof: Record<string, { built: number; accepted: number; refused: number; opByte: Set<number> }> = {};
for (const name of FIXTURE_NAMES) {
  for (const c of fixtures[name].calls) {
    const companion = COMPANION_OF[c.mod];
    if (!companion) continue;
    const id = fixtures[name].programs[c.mod];
    const row = COMPANION_OPS[companion].find((r) => r.builder === (BUILDER_ALIAS[c.fn] ?? c.fn));
    if (!row) continue;
    for (const ix of asList(c.result).filter((i) => i.programId === id)) {
      const p = (proof[`${companion}.${row.name}`] ??= { built: 0, accepted: 0, refused: 0, opByte: new Set() });
      p.built++; p.opByte.add(Buffer.from(ix.data, "hex")[0]);
      if (c.chain.ok === true) p.accepted++; else if (c.chain.ok === false) p.refused++;
    }
  }
}

describe("COMPANION_OPS vs the captured instructions", () => {
  it("every captured instruction of a table builder carries exactly the table's opcode byte", () => {
    for (const [companion, rows] of Object.entries(COMPANION_OPS) as [CompanionName, (typeof COMPANION_OPS)[CompanionName]][])
      for (const r of rows) { const p = proof[`${companion}.${r.name}`]; if (p) expect([...p.opByte], `${companion}.${r.name}`).toEqual([r.op]); }
  });
  it("every row is built in at least one fixture except the documented gaps", () => {
    const missing = Object.entries(COMPANION_OPS).flatMap(([c, rows]) => rows.filter((r) => !proof[`${c}.${r.name}`]).map((r) => `${c}.${r.name}`));
    // RecordLaunch is sent by the launcher by CPI; the client builder exists for the forged-caller refusal rows only
    expect(missing).toEqual(KNOWN_UNBUILT);
  });
  it("every row that a fixture built was accepted by the validator at least once, except the documented refusal-only rows", () => {
    const never = Object.entries(proof).filter(([, p]) => p.accepted === 0).map(([k]) => k).sort();
    expect(never).toEqual(KNOWN_NEVER_ACCEPTED);
  });
  it("stake: every InsuranceModule op of the stake client was built and the opcode is the IM's", () => {
    const calls = fixtures.stake.calls;
    const imOps: Record<string, number> = { stakeInitPool: 0, stake: 1, unstake: 2, closeStakeReceipt: 3, requestUnstake: 4, cancelUnstake: 5 };
    for (const o of STAKE_OPS) {
      const hits = calls.filter((c) => c.fn === o.builder);
      if (STAKE_NOT_IN_E2E.includes(o.builder)) { expect(hits.length).toBe(0); continue; }
      expect(hits.length, `stake.${o.builder} built`).toBeGreaterThan(0);
      for (const h of hits) for (const i of asList(h.result)) expect(Buffer.from(i.data, "hex")[0]).toBe(imOps[o.builder]);
      expect(hits.some((h: Call) => h.chain.ok === true), `stake.${o.builder} accepted at least once`).toBe(true);
    }
  });
});
/** The coverage table (companion x opcode x what the captured e2e runs prove). Committed as test/fixtures/companions/COVERAGE.md; `WRITE_COVERAGE=1 pnpm test` rewrites it. */
function coverageMarkdown(): string {
  const out = ["| companion | op | instruction | vendored builder | built (fixtures) | accepted by validator | refused (negative rows) |", "|---|---|---|---|---|---|---|"];
  for (const [c, rows] of Object.entries(COMPANION_OPS)) for (const r of rows) {
    const p = proof[`${c}.${r.name}`];
    out.push(`| ${c} | ${r.op} | ${r.name} | \`${r.builder}\` | ${p?.built ?? 0} | ${p?.accepted ?? 0} | ${p?.refused ?? 0} |`);
  }
  const stake = fixtures.stake.calls;
  for (const o of STAKE_OPS) {
    const h = stake.filter((x) => x.fn === o.builder);
    out.push(`| stake (Toly IM kind 1) | ${o.imOp} | ${o.name} | \`${o.builder}\` | ${h.length} | ${h.filter((x) => x.chain.ok === true).length} | ${h.filter((x) => x.chain.ok === false).length} |`);
  }
  return out.join("\n") + "\n";
}
const COVERAGE_FILE = new URL("../fixtures/companions/COVERAGE.md", import.meta.url);
describe("coverage table", () => {
  it("test/fixtures/companions/COVERAGE.md is the table of the committed fixtures (WRITE_COVERAGE=1 rewrites it)", () => {
    const now = coverageMarkdown();
    if (process.env.WRITE_COVERAGE) writeFileSync(COVERAGE_FILE, now);
    expect(readFileSync(COVERAGE_FILE, "utf8")).toBe(now);
  });
});

/** rows no fixture built. Each fixture is ONE e2e suite of the companions repo (one program id per module), captured at 6d01bec8 (lane lean-ship-r2). None of these five instructions is sent on chain in any packed run
 *  (checked against each run's txs.jsonl, every companion op byte), so the capture is not what hides them:
 *  - launcher.UnverifyMark: called only by btranche-findings6/7/8-e2e.ts (and legacy clients); none of those was run.
 *  - riskController.InitRec: called only by the legacy e2e/risk-exits-e2e.ts; that default suite is RED at this pin (FATAL "rc.initBook is not a function": it predates the v8 client) and was not packed; the packed v8 suites
 *    (risk-v8-e2e.ts "exits", risk-main-v8.ts "main") do not send it.
 *  - earnTranche.ClaimSettled / Sweep: called through flat6.ts claimIx / sweepIx by tranche-r5 / r6x / selfattack / selfattack2-e2e.ts; none was run. The earn property suite that was packed (earn2: tranche-prop-e2e.ts, 38/0 at ELF 1798d50e) covers
 *    Materialize but sends neither.
 *  - longTailVault.CancelRedeem: called only by e2e/ltv-e2e.ts (main suite), which is RED at this pin (ci/ltv-evidence.txt M6 lists 4 pre-existing failures of that suite; a default-setup run here also ended red, 16 ok / 4 failed, fatal, with no cancelRedeem call). The packed suite is ltv-findings4-e2e.ts.
 *  Rows built through a differently named builder are mapped by BUILDER_ALIAS (async transferPinnedNow / transferNow, stakerDeposit(...).ix). */
const KNOWN_UNBUILT: string[] = ["launcher.UnverifyMark", "riskController.InitRec", "earnTranche.ClaimSettled", "earnTranche.Sweep", "longTailVault.CancelRedeem"];
/** rows built but never accepted by the validator in any captured e2e: RecordLaunch is a launcher-only CPI (the e2e sends it directly only to show the forged-caller refusals) */
const KNOWN_NEVER_ACCEPTED: string[] = ["betaGate.RecordLaunch"];
/** InsuranceModule ops the stake e2e does not exercise (the live test test/integration/companions-live.test.ts does) */
const STAKE_NOT_IN_E2E = ["cancelUnstake"];
