import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { CompanionClient, companionDeploymentFromJson, companions, COMPANION_LAYOUTS } from "../../src/index.js";
import { CompanionFixtureConnection } from "../helpers/companions.js";

const k = () => Keypair.generate().publicKey;
const magic = (kind: string) => COMPANION_LAYOUTS.find((l) => l.kind === kind)!.magic;
const acct = (kind: string, size: number) => { const b = Buffer.alloc(size); b.writeUInt32LE(magic(kind), 0); return b; };
const P = { launcher: k(), feedRelay: k(), riskController: k(), earnTranche: k(), bufferTranche: k(), longTailVault: k() };
const A = { reg: k(), root: k(), rec: k(), ltvRoot: k(), foreign: k() };
const { launcher, feedRelay, riskController: risk, longTailVault: ltv, earnTranche: earn, bufferTranche: bt } = companions;
const [relayRootPda] = feedRelay.deriveRelayRoot(P.feedRelay), [earnPins] = earn.derivePins(P.earnTranche), [btPins] = bt.derivePinsPda(P.bufferTranche);
const put = (o: Record<string, { owner: PublicKey; data: Buffer }>, a: PublicKey, owner: PublicKey, data: Buffer) => { o[a.toBase58()] = { owner, data }; };
const accounts: Record<string, { owner: PublicKey; data: Buffer }> = {};
put(accounts, A.reg, P.launcher, acct("feedRegistry", launcher.FEED_REGISTRY_SIZE));
put(accounts, relayRootPda, P.feedRelay, acct("relayRoot", feedRelay.ROOT_SIZE));
put(accounts, A.rec, P.riskController, acct("takerRec", risk.REC_SIZE));
put(accounts, earnPins, P.earnTranche, acct("earnTranchePins", earn.PINS_SIZE));
put(accounts, btPins, P.bufferTranche, acct("bufferTranchePins", bt.BT_PINS_SIZE));
put(accounts, A.ltvRoot, P.longTailVault, acct("ltvRoot", ltv.ROOT_SIZE));
put(accounts, A.foreign, k(), acct("ltvRoot", ltv.ROOT_SIZE));
const fx = { accounts: Object.fromEntries(Object.entries(accounts).map(([a, v]) => [a, { owner: v.owner.toBase58(), data: v.data.toString("base64") }])) } as never;
const conn = new CompanionFixtureConnection(fx).asConnection() as Connection;
const mk = (extra: object = {}) => new CompanionClient(conn, companionDeploymentFromJson({ ...Object.fromEntries(Object.entries(P).map(([n, v]) => [n, v.toBase58()])), ...extra }));

describe("typed readers of the new accounts", () => {
  it("getFeedRegistry / getRelayRoot (default PDA [\"frrt\"]) / getTakerRec / getEarnTranchePins (default PDA) / getBufferTranchePins (default PDA) / getLtvRoot", async () => {
    const c = mk({ ltvRoots: [A.ltvRoot.toBase58()] });
    expect((await c.getFeedRegistry(A.reg)).count).toBe(0);
    expect(await c.getRelayRoot()).toBeTruthy();
    expect((await c.getTakerRec(A.rec)).mag).toBe(0n);
    expect(await c.getEarnTranchePins()).toBeTruthy();
    expect(await c.getBufferTranchePins()).toBeTruthy();
    expect(await c.getLtvRoot()).toBeTruthy();
  });
  it("a root/registry owned by another program, or of another kind, is refused", async () => {
    const c = mk({ ltvRoots: [A.foreign.toBase58()] });
    await expect(c.getLtvRoot()).rejects.toThrow(/not a ltvRoot of this deployment/);
    await expect(c.getFeedRegistry(A.rec)).rejects.toThrow(/not a feedRegistry/);
    await expect(c.getTakerRec(A.reg)).rejects.toThrow(/not a takerRec/);
  });
  it("deployment: ltvRoots parse from JSON, are optional, must be an array of keys, and unknown fields are still rejected", () => {
    expect(companionDeploymentFromJson({ ltvRoots: [A.ltvRoot.toBase58()] }).ltvRoots?.[0].toBase58()).toBe(A.ltvRoot.toBase58());
    expect(companionDeploymentFromJson({}).ltvRoots).toEqual([]);
    expect(() => companionDeploymentFromJson({ ltvRoots: "x" })).toThrow(/ltvRoots: expected an array/);
    expect(() => companionDeploymentFromJson({ ltvRoots: ["nope"] })).toThrow(/ltvRoots\[0\]/);
    expect(() => companionDeploymentFromJson({ ltvRoot: [] })).toThrow(/unknown field "ltvRoot"/);
  });
  it("the RC v8 exit / keeper helpers are exported as namespaces", () => {
    expect(typeof companions.riskExit.buildFullExit).toBe("function");
    expect(typeof companions.riskExit.buildSplit).toBe("function");
    expect(typeof companions.riskKeeper.keeperTick).toBe("function");
    expect(typeof companions.riskPlan.closeAllPlan).toBe("function");
    expect(typeof companions.riskPlan.exitCase).toBe("function");
    expect(typeof companions.riskPlan.splitJ).toBe("function");
    expect(typeof companions.riskExit.EXIT_WINDOW_TEXT).toBe("string");
    expect(typeof mk().buildRiskFullExit).toBe("function");
  });
});
