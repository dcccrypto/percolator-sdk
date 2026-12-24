import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import {
  COMPANION_BOUND_FNS, COMPANION_OPS, CompanionClient, classifyCompanionInstruction, companionDeploymentFromJson,
  companions, decodeCompanionAccount, describeCompanionError, freshMintNftAccounts, planMintNft,
} from "../../src/index.js";

import * as sdk from "../../src/index.js";
import * as custodyAll from "../../src/companions/custody.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const key = (n: number) => new PublicKey(Uint8Array.from({ length: 32 }, () => n));
const modules = {
  launcher: companions.launcher, betaGate: companions.betaGate, feedRelay: companions.feedRelay,
  positionCustody: companions.positionCustody, riskController: companions.riskController, bufferTranche: companions.bufferTranche,
  longTailVault: companions.longTailVault,
} as const;

describe("add-on clients", () => {
  it("are the pinned copies", () => {
    expect(execFileSync("node", ["scripts/sync-companions.mjs"], { cwd: root, encoding: "utf8" })).toContain("match PINS.json");
  });
  it("every op row and every bound name is a builder of its client", () => {
    for (const [name, rows] of Object.entries(COMPANION_OPS)) {
      const mod = modules[name as keyof typeof modules] as Record<string, unknown>;
      for (const r of rows) if (r.builder !== null) expect(typeof mod[r.builder], `${name}.${r.builder}`).toBe("function");
      for (const f of COMPANION_BOUND_FNS[name as keyof typeof modules]) expect(typeof mod[f], `${name}.${f}`).toBe("function");
      expect(new Set(rows.map((r) => r.op)).size).toBe(rows.length);
    }
  });
  it("a tranche check reads the launcher cfg of the launcher this package speaks to", async () => {
    // version 10 was pinned here while the launcher wrote 11: every tranche was refused as "launcher cfg is missing or does not parse"
    const [cfgKey, market, core] = [key(4), key(5), key(6)], record = Buffer.alloc(272), cfg = Buffer.alloc(544);
    record.writeUInt32LE(0x524d4c50, 0); record[6] = 1; cfgKey.toBuffer().copy(record, 8); market.toBuffer().copy(record, 40);
    cfg.writeUInt32LE(0x46434c50, 0); cfg[4] = companions.launcher.LAUNCHER_VERSION; core.toBuffer().copy(cfg, 8);
    const accounts = new Map([[market.toBase58(), { owner: key(7), data: Buffer.alloc(424) }], [key(8).toBase58(), { owner: key(7), data: record }], [cfgKey.toBase58(), { owner: key(7), data: cfg }]]);
    const conn = { getAccountInfo: async (k: PublicKey) => accounts.get(k.toBase58()) ?? null } as never;
    const problems = await companions.bufferTranche.trancheIdentityProblems(conn, { market, record: key(8), pool: key(9), imProg: key(10) } as never);
    expect(problems.join("; ")).toContain("the market account's owner is not the launcher's Core"); // the clause after the cfg was read
    expect(problems.join("; ")).not.toContain("does not parse");
  });
  it("a tranche view counts the tranche's own InsuranceModule receipt and nothing else at that key", async () => {
    // until the first deposit the creator holds the receipt's key: a receipt of the creator's own there was shown as a first-loss junior that the program does not count
    const C = sdk.core2, BT = companions.bufferTranche, [prog, cfgKey, im, core, pool, market, dex, rec] = [11, 12, 13, 14, 15, 16, 17, 18].map(key), pda = BT.deriveTranchePda(prog, cfgKey)[0];
    const cfg = Buffer.alloc(BT.BT_CFG_SIZE), p = Buffer.alloc(C.INS_POOL_SIZE), m = Buffer.alloc(C.MARKET_SIZE);
    cfg.writeUInt32LE(0x46435442, 0); cfg[5] = BT.BT_VERSION; [core, im, pool, market, dex, key(1), key(1), key(1), key(1), key(1), rec].forEach((x, i) => x.toBuffer().copy(cfg, 8 + 32 * i));
    p.writeUInt32LE(C.MAGIC.INS_POOL, 0); p.writeBigUInt64LE(2_000n, 16); core.toBuffer().copy(p, 24); dex.toBuffer().copy(p, 56); p.writeBigUInt64LE(7n, 160);
    m.writeUInt32LE(C.MAGIC.MARKET, 0); m.writeBigUInt64LE(7n, C.MktOff.marketId); dex.toBuffer().copy(m, C.MktOff.dex); m.writeBigUInt64LE(2_000n, C.MktOff.buffer);
    const view = (owner: PublicKey, o: { by?: PublicKey; cfgOf?: PublicKey } = {}) => {
      const r = Buffer.alloc(C.MODULE_INS_RECEIPT_SIZE); r.writeUInt32LE(C.MAGIC.INS_RECEIPT, 0); r.writeBigUInt64LE(1_000n, 8); pool.toBuffer().copy(r, 16); owner.toBuffer().copy(r, 48);
      const at = new Map([[cfgKey, o.cfgOf ?? prog, cfg], [pool, im, p], [market, core, m], [rec, o.by ?? im, r]].map(([k, owner, data]) => [String(k), { owner, data }])), get = (k: PublicKey) => at.get(String(k)) ?? null;
      const conn = { getAccountInfo: async (k: PublicKey) => get(k), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(get), getSlot: async () => 1 };
      return new CompanionClient(conn as never, companionDeploymentFromJson({ bufferTranche: prog.toBase58() })).readBufferTranche(cfgKey);
    };
    expect(await view(pda)).toMatchObject({ V: 1_000n, poolState: { imShares: 1_000n } });
    for (const t of [await view(key(20)), await view(pda, { by: key(21) })]) expect(t).toMatchObject({ V: 0n, juniorKept: 0n, juniorWithdrawable: 0n, imReceipt: null, poolState: { imShares: 0n } });
    await expect(view(pda, { cfgOf: key(22) })).rejects.toThrow("not an account of the tranche program");
  });
  it("a deployment from the flat form and from a stack manifest; the client binds the program id", () => {
    const flat = companionDeploymentFromJson({ riskController: key(1).toBase58(), launcher: key(2).toBase58(), launcherCfgs: [key(3).toBase58()] });
    const stack = companionDeploymentFromJson({ schema: "percolator-lean-stack/1", programs: { risk_controller: { id: key(1).toBase58() }, launcher: { id: key(2).toBase58() } }, singletons: { launcherCfg: key(3).toBase58() } });
    expect(stack).toEqual(flat);
    expect(() => companionDeploymentFromJson({ earnTranche: key(1).toBase58() })).toThrow("unknown field");
    const client = new CompanionClient({} as never, flat);
    const ix = client.riskController.crank({ cfg: key(4), market: key(5), lpPortfolio: key(6) });
    expect(ix.programId).toEqual(key(1));
    expect(classifyCompanionInstruction(ix, flat.programs)).toEqual({ companion: "riskController", op: 2, name: "Crank" });
    expect(() => client.feedRelay).toThrow("not part of this deployment");
  });
  it("RiskController Trade: the other markets ascending, pos = how many come before", () => {
    const rc = companions.riskController;
    const ix = rc.trade(key(1), { cfg: key(2), percolator: key(3), dex: key(4), market: key(5), marketId: 7n, lpPortfolio: key(6), rcPda: key(7), takerPortfolio: key(8), takerOwner: key(9), takerBuys: true, qty: 1n, limitPx: rc.NO_LIMIT, held: [{ market: key(11), marketId: 9n }, { market: key(5), marketId: 7n }, { market: key(10), marketId: 3n }] });
    expect(ix.data[2]).toBe(1);
    expect(ix.keys.slice(10).map((k) => k.pubkey)).toEqual([key(10), key(11)]);
    expect(rc.deriveRiskCfg(key(1), key(5), key(9))[0]).not.toEqual(rc.deriveRiskCfg(key(1), key(5), key(8))[0]);
  });
  it("errors by band; unknown bytes are no account", () => {
    expect(describeCompanionError(1035)).toMatchObject({ companion: "riskController", name: "lpLock" });
    expect(describeCompanionError(980)?.companion).toBeNull();
    expect(decodeCompanionAccount(new Uint8Array(472))).toBeNull();
  });
});

describe("browser safety", () => {
  it("nothing outside node.ts imports a node module", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
    for (const f of files(`${root}src`).filter((f) => f.endsWith(".ts") && !f.endsWith("/node.ts"))) {
      expect(readFileSync(f, "utf8"), f).not.toMatch(/from "(node:|fs"|path"|crypto"|os"|child_process")/);
    }
  });
});

describe("position NFT", () => {
  const custody = companions.positionCustody;
  it("nothing that hands a position to another wallet, or judges one for its buyer, is offered", () => {
    expect(Object.keys(custody).sort()).toEqual(["BPF_LOADER_UPGRADEABLE", "CERR", "CFG_SEED", "CUSTODY_CFG_SIZE", "CUSTODY_REC_SIZE", "CUSTODY_SEED", "MAX_TRADE_MARKETS", "MAX_WITHDRAW_MARKETS",
      "PORTFOLIO_BYTES", "SIDE", "activeLegs", "close", "deriveCfgPda", "deriveCustodyPda", "deriveProgramData", "initConfig", "open", "parseCustodyCfg", "parseCustodyRec", "setMatcher", "trade", "twm", "withdraw"]);
    const names = [...Object.keys(sdk), ...Object.getOwnPropertyNames(CompanionClient.prototype), ...COMPANION_BOUND_FNS.positionCustody];
    expect(names.filter((n) => /sale|offer|gift|trustedMarket|verifyPosition|snapshotPosition|transferNow|transferPinned/i.test(n))).toEqual([]);
    // by the function itself, so also under another name: whatever custody.ts has and `positionCustody` does not offer is nowhere in the package
    const offered = new Set<unknown>(Object.values(custody)), withheld = new Set<unknown>(Object.values(custodyAll).filter((f) => typeof f === "function" && !offered.has(f)));
    const reach = (o: object, at: string, seen = new Set<object>()): string[] => (seen.has(o) ? [] : (seen.add(o), Object.entries(o).flatMap(([n, x]) =>
      withheld.has(x) ? [`${at}${n}`] : x !== null && (typeof x === "object" || typeof x === "function") ? reach(x, `${at}${n}.`, seen) : [])));
    expect(withheld.size).toBeGreaterThan(15);
    expect(withheld).toContain(custodyAll.transfer);
    expect(reach(sdk, "")).toEqual([]);
    expect(COMPANION_OPS.positionCustody.filter((r) => r.builder === null).map((r) => r.name)).toEqual(["Transfer"]);
  });
  it("minting creates a 904 byte portfolio that signs", () => {
    const accounts = freshMintNftAccounts();
    const plan = planMintNft({ program: key(1), core: key(2), dex: key(3), owner: key(4), accounts, rent: { rec: 1, portfolio: 1, mint: 1, token: 1 } });
    expect(plan.open.signers.map((k) => k.publicKey)).toContainEqual(accounts.portfolio.publicKey);
    expect(plan.open.instructions[0].data.readBigUInt64LE(12)).toBe(904n);
  });
});
