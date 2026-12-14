import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { companionDeploymentFromJson, classifyCompanionInstruction, companionCoverage, COMPANION_OPS, CompanionClient, companions } from "../../src/index.js";
import { FIXTURE_NAMES, COMPANION_OF, MODULES, loadCompanionFixture, revive, CompanionFixtureConnection } from "../helpers/companions.js";

const k = () => Keypair.generate().publicKey.toBase58();

describe("companionDeploymentFromJson", () => {
  it("parses any subset of programs plus the canonical cfgs", () => {
    const a = k(), b = k(), c = k(), g = k();
    const d = companionDeploymentFromJson({ launcher: a, betaGate: b, launcherCfgs: [c], gateCfg: g });
    expect(d.programs.launcher!.toBase58()).toBe(a); expect(d.programs.betaGate!.toBase58()).toBe(b);
    expect(d.programs.feedRelay).toBeUndefined(); expect(d.launcherCfgs.map((x) => x.toBase58())).toEqual([c]); expect(d.gateCfg!.toBase58()).toBe(g);
  });
  it("rejects typos, non-objects and bad keys loudly", () => {
    expect(() => companionDeploymentFromJson({ launchr: k() })).toThrow(/unknown field "launchr"/);
    expect(() => companionDeploymentFromJson([])).toThrow(/expected an object/);
    expect(() => companionDeploymentFromJson({ launcher: "nope" })).toThrow(/launcher: not a public key/);
    expect(() => companionDeploymentFromJson({ launcher: 5 })).toThrow(/expected a base58/);
    expect(() => companionDeploymentFromJson({ launcherCfgs: "x" })).toThrow(/array/);
  });
});

describe("classifyCompanionInstruction", () => {
  it("names every captured companion instruction by program id + opcode, and ignores other programs", () => {
    let n = 0;
    for (const name of FIXTURE_NAMES) {
      const fx = loadCompanionFixture(name);
      for (const c of fx.calls) {
        const companion = COMPANION_OF[c.mod]; if (!companion) continue;
        const programs = { [companion]: new PublicKey(fx.programs[c.mod]) };
        for (const i of (Array.isArray(c.result) ? c.result : [c.result])) {
          if (i.programId !== fx.programs[c.mod]) continue;
          const row = COMPANION_OPS[companion].find((r) => r.builder === c.fn); if (!row) continue;
          const got = classifyCompanionInstruction({ programId: new PublicKey(i.programId), data: Buffer.from(i.data, "hex") }, programs);
          expect(got).toEqual({ companion, op: row.op, name: row.name }); n++;
          expect(classifyCompanionInstruction({ programId: Keypair.generate().publicKey, data: Buffer.from(i.data, "hex") }, programs)).toBeNull();
        }
      }
    }
    expect(n).toBeGreaterThan(100);
  });
  it("an unknown opcode of one of our programs is null, not a guess", () => {
    const id = Keypair.generate().publicKey;
    expect(classifyCompanionInstruction({ programId: id, data: Buffer.from([99]) }, { launcher: id })).toBeNull();
    expect(classifyCompanionInstruction({ programId: id, data: Buffer.alloc(0) }, { launcher: id })).toBeNull();
  });
});

describe("coverage table", () => {
  it("every row names a builder that the vendored client exports; opcodes are unique per companion", () => {
    const mods = { launcher: companions.launcher, betaGate: companions.betaGate, feedRelay: companions.feedRelay, positionCustody: companions.positionCustody,
      riskController: companions.riskController, earnTranche: companions.earnTranche, bufferTranche: companions.bufferTranche, longTailVault: companions.longTailVault } as Record<string, Record<string, unknown>>;
    const rows = companionCoverage();
    expect(rows.length).toBe(Object.values(COMPANION_OPS).reduce((s, r) => s + r.length, 0));
    for (const r of rows) expect(typeof mods[r.companion][r.builder], `${r.companion}.${r.builder}`).toBe("function");
    for (const [c, rs] of Object.entries(COMPANION_OPS)) expect(new Set(rs.map((r) => r.op)).size, c).toBe(rs.length);
  });
});

describe("CompanionClient", () => {
  it("bound builders equal the vendored builders with the program id as first argument", () => {
    const fx = loadCompanionFixture("launcher"); const lp = new PublicKey(fx.programs.launcher);
    const client = new CompanionClient(new CompanionFixtureConnection(fx).asConnection(), companionDeploymentFromJson({ launcher: lp.toBase58() }));
    const act = fx.calls.find((c) => c.fn === "activate")!;
    const [, args] = [act.args[0], revive(act.args[1])];
    const viaClient = client.launcher.activate(args), direct = (MODULES.launcher.activate as Function)(lp, args);
    expect(viaClient.data.equals(direct.data)).toBe(true);
    expect(viaClient.keys.map((x: any) => x.pubkey.toBase58())).toEqual(direct.keys.map((x: any) => x.pubkey.toBase58()));
    expect(client.launcher.deriveSplitPda(args.record)[0].toBase58()).toBe((MODULES.launcher.deriveSplitPda as Function)(lp, args.record)[0].toBase58());
  });
  it("a companion that is not in the deployment fails on first use with its name", () => {
    const client = new CompanionClient(new CompanionFixtureConnection(loadCompanionFixture("launcher")).asConnection(), companionDeploymentFromJson({}));
    expect(() => client.riskController).toThrow(/"riskController" is not part of this deployment/);
    expect(() => client.longTailVault).toThrow(/"longTailVault"/);
  });
});
