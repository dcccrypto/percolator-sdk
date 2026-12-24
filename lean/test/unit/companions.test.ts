import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import {
  COMPANION_BOUND_FNS, COMPANION_OPS, CompanionClient, classifyCompanionInstruction, companionDeploymentFromJson,
  companions, decodeCompanionAccount, describeCompanionError, freshMintNftAccounts, planMintNft,
} from "../../src/index.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const key = (n: number) => new PublicKey(Uint8Array.from({ length: 32 }, () => n));
const modules = {
  launcher: companions.launcher, betaGate: companions.betaGate, feedRelay: companions.feedRelay, pushFeed: companions.pushFeed,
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
      for (const r of rows) expect(typeof mod[r.builder], `${name}.${r.builder}`).toBe("function");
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
  it("an order that can open brings the check of the price, and the texts are the program's", () => {
    const rc = companions.riskController, feedProof = { relayCfg: key(10), feed: key(11) };
    const pool = { program: key(1), cfg: key(2), percolator: key(3), dex: key(4), market: key(5), lpPortfolio: key(6), rcPda: key(7) };
    const order = (o: object) => companions.riskExit.orderIxs({ ...pool, marketId: 7n, taker: { legs: [] } as never, takerPortfolio: key(8), takerOwner: key(9), buys: true, qty: 1n, limitPx: 5n, ...o });
    expect(order({ feedProof }).map((ix) => ix.data[0])).toEqual([9, 1]); // FeedCheck, Trade
    expect(order({}).map((ix) => ix.data[0])).toEqual([1]);
    expect(order({ feedProof })[0].keys.map((k) => [k.pubkey, k.isWritable, k.isSigner])).toEqual([[key(2), true, false], [key(5), false, false], [key(10), false, false], [key(11), false, false]]);
    expect(order({ feedProof: rc.NO_GATE }).map((ix) => ix.data[0])).toEqual([1]); // a program from before the open gate
    // the band: the pool's spread, at most 30 bps of the mark, both sides
    const says = (price: bigint, mark: bigint, spread = 20n, o: object = {}, oi = 0n) => rc.openRefusal({ price, old: false, halted: false, ...o }, mark, spread, oi);
    expect([says(1_002_000n, 1_000_000n), says(1_002_001n, 1_000_000n), says(998_000n, 1_000_000n), says(997_999n, 1_000_000n)]).toEqual([null, "far", null, "far"]);
    expect([says(1_003_000n, 1_000_000n, 100n), says(1_003_001n, 1_000_000n, 100n), says(1_000_001n, 1_000_000n, 0n)]).toEqual([null, "far", "far"]);
    expect([says(0n, 1_000_000n), says(1_000_000n, 1_000_000n, 20n, { old: true }), says(1_000_000n, 1_000_000n, 20n, { halted: true })]).toEqual(["no-price", "old", "halted"]);
    expect([5_000_000_000n, 5_000_000_001n].map((oi) => says(1_000_000n, 1_000_000n, 20n, { capUsd: 5_000_000_000n }, oi))).toEqual([null, "cap"]);
    expect(rc.parseTicket((((100n << 1n) | 1n) << 27n) | 5_000n)).toEqual({ slot: 100n, stepped: true, capUsd: 5_000_000_000n }); expect(rc.parseTicket(10_000n)).toBeNull();
    expect(companionDeploymentFromJson({ schema: "percolator-lean-stack/1", programs: { push_feed: { id: key(1).toBase58() } } }).programs.pushFeed).toEqual(key(1));
    expect(describeCompanionError(1034)).toMatchObject({ companion: "riskController", name: "feedGate" });
    expect(describeCompanionError(982, "feedRelay")).toMatchObject({ name: "userTerms" });
    expect(describeCompanionError(1306)).toMatchObject({ companion: "pushFeed", name: "notPusher" });
    const b = Buffer.alloc(576); b.writeUInt32LE(0x32524650, 0); b.writeBigUInt64LE(3n, 8);
    expect(decodeCompanionAccount(b)).toMatchObject({ kind: "pushFeed", data: { price: 3n } });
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
  it("the leg markets of a Transfer start at account 12 (what inspectSaleOffer reads)", () => {
    const commit = { snapshot: Buffer.alloc(32, 1), deadlineSlot: 5n, maxValueDrop: 1n, maxMarkMove: 1n, legs: [{ market: key(20), k: 1n, status: 0, mark: 2n }] };
    const ix = custody.transfer(key(1), { rec: key(2), holder: key(3), holderTok: key(4), percolator: key(5), custodyPda: key(6) }, { portfolio: key(7), nftMint: key(8), destTok: key(9), destOwner: key(10), commit });
    expect(ix.keys.slice(12).map((k) => k.pubkey)).toEqual([key(20)]);
    expect(custody.parseTransfer(ix.data, ix.keys.slice(12).map((k) => k.pubkey))).toEqual(commit);
  });
  it("minting creates a 904 byte portfolio that signs", () => {
    const accounts = freshMintNftAccounts();
    const plan = planMintNft({ program: key(1), core: key(2), dex: key(3), owner: key(4), accounts, rent: { rec: 1, portfolio: 1, mint: 1, token: 1 } });
    expect(plan.open.signers.map((k) => k.publicKey)).toContainEqual(accounts.portfolio.publicKey);
    expect(plan.open.instructions[0].data.readBigUInt64LE(12)).toBe(904n);
  });
});
