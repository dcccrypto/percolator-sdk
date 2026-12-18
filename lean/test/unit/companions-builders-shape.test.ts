import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { CompanionClient, companionDeploymentFromJson, COMPANION_OPS, COMPANION_BOUND_FNS, classifyCompanionInstruction, companions, describeCompanionError } from "../../src/index.js";

/**
 * Instruction shapes of the re-vendored builders (account count, opcode byte, data length, signer/writable flags of the accounts the
 * worklist names), built through the SDK's bound CompanionClient so the program-id binding is part of what is tested.
 * Expected numbers come from the client source (cited per row), not from this file's own builders.
 */
const k = () => Keypair.generate().publicKey;
const P = { launcher: k(), feedRelay: k(), custody: k(), risk: k(), earn: k(), bt: k(), ltv: k(), gate: k() };
const client = new CompanionClient({} as never, companionDeploymentFromJson({
  launcher: P.launcher.toBase58(), feedRelay: P.feedRelay.toBase58(), positionCustody: P.custody.toBase58(), riskController: P.risk.toBase58(),
  earnTranche: P.earn.toBase58(), bufferTranche: P.bt.toBase58(), longTailVault: P.ltv.toBase58(), betaGate: P.gate.toBase58(),
}));
const shape = (i: TransactionInstruction) => ({ n: i.keys.length, len: i.data.length, op: i.data[0], program: i.programId });
const flags = (i: TransactionInstruction) => i.keys.map((x) => `${x.isSigner ? "S" : "-"}${x.isWritable ? "W" : "-"}`);

describe("Launcher (v10)", () => {
  const base = { cfg: k(), percolator: k(), dex: k(), protocolOwner: k(), insuranceModule: k(), oracleAdapter: k(), percolatorVault: k(),
    protocolBps: 1000n, bufferBps: 1000n, lpBps: 1000n, minTradeFeeBps: 1n, bufCooldown: 1n, bufDelay: 1n, feedOwners: [k()], authority: k() };
  it("initLauncher with a registry is the v7 form: 11 accounts, 264 B (lpDripSlots@224, pythPushProg@232); without, the v6 form 10 / 232 B", () => {
    const pyth = k(), reg = k();
    const v7 = client.launcher.initLauncher({ ...base, registry: reg, pythPushProg: pyth, lpDripSlots: 9000n });
    expect(shape(v7)).toEqual({ n: 11, len: 264, op: 0, program: P.launcher });
    expect(v7.data.readBigUInt64LE(224)).toBe(9000n);
    expect(new PublicKey(v7.data.subarray(232, 264)).equals(pyth)).toBe(true);
    expect(v7.keys[10].pubkey.equals(reg) && v7.keys[10].isSigner && v7.keys[10].isWritable).toBe(true);
    expect(shape(client.launcher.initLauncher(base))).toEqual({ n: 10, len: 232, op: 0, program: P.launcher });
  });
  it("registerFeed 4 accounts / 5 B op 5, retireFeed 3 / 2 B op 6, refreshFeed 4 / 3 B op 8, unverify 4+legs / 3 B op 7, unverifyMark op 9", () => {
    const a = { cfg: k(), registry: k(), protocolOwner: k() };
    expect(shape(client.launcher.registerFeed({ ...a, feed: k(), feedType: companions.launcher.FEED_TYPE.pyth, shard: 7, bump: 254 }))).toMatchObject({ n: 4, len: 5, op: 5 });
    expect(shape(client.launcher.retireFeed({ ...a, idx: 3 }))).toMatchObject({ n: 3, len: 2, op: 6 });
    expect(shape(client.launcher.refreshFeed({ ...a, feed: k(), idx: 0, bump: 1 }))).toMatchObject({ n: 4, len: 3, op: 8 });
    const u2 = client.launcher.unverify({ cfg: a.cfg, registry: a.registry, record: k(), oracleCfg: k(), legs: [{ feed: k(), idx: 0 }, { feed: k(), idx: 1 }] });
    expect(shape(u2)).toMatchObject({ n: 6, len: 3, op: 7 }); expect([...u2.data]).toEqual([7, 0, 1]);
    expect(shape(client.launcher.unverifyMark({ cfg: a.cfg, record: k(), market: k() })).op).toBe(9);
    expect(client.launcher.unverifyMarkDeviation({ cfg: a.cfg, record: k(), market: k(), oracleCfg: k(), feeds: [k()] }).data[0]).toBe(9);
    // protocolOwner signs registerFeed / retireFeed / refreshFeed (read-only signer)
    expect(flags(client.launcher.registerFeed({ ...a, feed: k(), feedType: 1 }))[2]).toBe("S-");
  });
  it("distribute has 14 accounts (+ lpVault); activate with a registry is 6 + legs accounts and 3 B data; bindVault with a seedReceipt has 7", () => {
    const d = client.launcher.distribute({ cfg: k(), record: k(), percolator: k(), dex: k(), market: k(), splitPda: k(), mint: k(), dexVault: k(), protocolTok: k(), creatorTok: k(),
      tokenProgram: TOKEN_PROGRAM_ID, bufTok: k(), lpPortfolio: k(), lpVault: k() });
    expect(shape(d)).toMatchObject({ n: 14, len: 1, op: 2 });
    const act = { cfg: k(), record: k(), market: k(), adapterCfg: k(), bufPool: k() };
    expect(shape(client.launcher.activate(act))).toMatchObject({ n: 5, len: 1 });
    const a1 = client.launcher.activate({ ...act, registry: k(), legs: [{ feed: k(), idx: 2 }] }), a2 = client.launcher.activate({ ...act, registry: k(), legs: [{ feed: k(), idx: 2 }, { feed: k(), idx: 5 }] });
    expect(shape(a1)).toMatchObject({ n: 7, len: 3, op: 3 }); expect(shape(a2).n).toBe(8); expect([...a2.data]).toEqual([3, 2, 5]);
    expect(() => client.launcher.activate({ ...act, registry: k(), legs: [] })).toThrow(/1 or 2 legs/);
    expect(shape(client.launcher.bindVault({ cfg: k(), record: k(), market: k(), vault: k(), vaultPortfolio: k(), protocolOwner: k(), seedReceipt: k() })).n).toBe(7);
  });
});

describe("FeedRelay (v3)", () => {
  it("initRelay 6 accounts / 96 B (rootIdx@88), push 4, crank 6 (last = the relay root PDA [\"frrt\"])", () => {
    const [root] = companions.feedRelay.deriveRelayRoot(P.feedRelay);
    const init = client.feedRelay.initRelay({ cfg: k(), percolator: k(), source: k(), guardian: k(), feedOrMarket: k(), params: { sourceType: 1, mode: 1, maxSourceAge: 60n, maxConfBps: 200n, rootIdx: 3 } });
    expect(shape(init)).toMatchObject({ n: 6, len: 96, op: 0 }); expect(init.data[88]).toBe(3); expect(init.keys[5].pubkey.equals(root)).toBe(true);
    expect(shape(client.feedRelay.push({ cfg: k(), feed: k(), source: k() }))).toMatchObject({ n: 4, op: 1 });
    const c = client.feedRelay.crank({ cfg: k(), market: k(), source: k(), relayPda: k(), percolator: k() });
    expect(shape(c)).toMatchObject({ n: 6, len: 1, op: 3 }); expect(c.keys[5].pubkey.equals(root)).toBe(true);
  });
  it("initRoot 5 accounts / 168 B op 4, registerSource 3 / 5 B op 5, retireSource 2 / 2 B op 6", () => {
    expect(shape(client.feedRelay.initRoot({ authority: k(), registrar: k() }))).toMatchObject({ n: 5, len: 168, op: 4 });
    expect(shape(client.feedRelay.registerSource({ registrar: k(), source: k(), sourceType: 1, shard: 7, bump: 255 }))).toMatchObject({ n: 3, len: 5, op: 5 });
    expect(shape(client.feedRelay.retireSource({ registrar: k(), idx: 4 }))).toMatchObject({ n: 2, len: 2, op: 6 });
  });
});

describe("RiskController (v8e)", () => {
  const t = { cfg: k(), percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rxLong: k(), rxShort: k(), rcPda: k() };
  it("trade has 12 + m accounts (rxLong/rxShort @5,6, takerRec @10 (W), SystemProgram @11) and data[3] is the flags byte (bit 0 reduce-only)", () => {
    const tk = { ...t, takerPortfolio: k(), takerOwner: k(), takerBuys: true, qty: 5n };
    const i0 = client.riskController.trade(tk), i2 = client.riskController.trade({ ...tk, markets: [k(), k()], reduceOnly: true });
    expect(shape(i0)).toMatchObject({ n: 12, len: 24, op: 1 }); expect(shape(i2).n).toBe(14);
    expect(i0.data[3]).toBe(0); expect(i2.data[3]).toBe(1);
    expect(i0.keys[5].pubkey.equals(t.rxLong) && i0.keys[6].pubkey.equals(t.rxShort)).toBe(true);
    expect(i0.keys[8].pubkey.equals(tk.takerPortfolio)).toBe(true);
    expect(flags(i0)[9]).toBe("SW");               // takerOwner signs and is writable (promoted)
    expect(i0.keys[10].pubkey.equals(client.riskController.deriveTakerRec(t.cfg, tk.takerPortfolio)[0])).toBe(true);
    expect(i0.keys[11].pubkey.equals(SystemProgram.programId)).toBe(true);
  });
  it("syncRec 4 / op 6, initRec 5 / op 7, initRx 5 / [12, side], split 11 (15 with topUp) / op 13, drain 8 / [14, side], lpWithdraw 13 / 16 B with src byte", () => {
    const tp = k();
    expect(shape(client.riskController.syncRec({ cfg: t.cfg, takerPortfolio: tp, market: t.market }))).toMatchObject({ n: 4, op: 6 });
    expect(shape(client.riskController.initRec({ cfg: t.cfg, payer: k(), takerPortfolio: tp }))).toMatchObject({ n: 5, op: 7 });
    expect([...client.riskController.initRx({ cfg: t.cfg, percolator: t.percolator, dex: t.dex, rx: k(), rcPda: t.rcPda, long: true }).data]).toEqual([12, 1]);
    expect(shape(client.riskController.initRx({ cfg: t.cfg, percolator: t.percolator, dex: t.dex, rx: k(), rcPda: t.rcPda, long: false }))).toMatchObject({ n: 5, len: 2 });
    const sp = { ...t, holderPortfolio: k(), holderOwner: k() };
    expect(shape(client.riskController.split(sp))).toMatchObject({ n: 11, len: 1, op: 13 });
    expect(shape(client.riskController.split({ ...sp, topUp: { holderTok: k(), mint: k(), vault: k(), tokenProgram: TOKEN_PROGRAM_ID } })).n).toBe(15);
    const dr = client.riskController.drain({ ...t, long: false });
    expect(shape(dr)).toMatchObject({ n: 8, op: 14 }); expect([...dr.data]).toEqual([14, 2]);
    const lw = client.riskController.lpWithdraw({ cfg: t.cfg, percolator: t.percolator, dex: t.dex, lpPortfolio: t.lpPortfolio, rxLong: t.rxLong, rxShort: t.rxShort, rcPda: t.rcPda,
      lpAuth: k(), destTok: k(), mint: k(), vault: k(), tokenProgram: TOKEN_PROGRAM_ID, market: t.market, amount: 9n, src: 2 });
    expect(shape(lw)).toMatchObject({ n: 13, len: 16, op: 5 }); expect(lw.data[1]).toBe(2);
  });
  it("initRisk v8c: 7 accounts without a record, 8 with the Launcher MarketRecord as a READ-ONLY 8th account; the payer slot is a signer; 1039 decodes as notAuthority", () => {
    const dials = { lambdaBps: 1n, kinkBps: 2n, utilMaxBps: 3n, spreadBps: 4n, lLaunch: 5n, thr: [1n, 2n, 3n] as [bigint, bigint, bigint], lev: [1n, 2n, 3n] as [bigint, bigint, bigint],
      epochSlots: 1n, minAgeSlots: 0n, reportTtl: 1n, nFloorAtoms: 1n, venueMode: 0, attMaxTier: 1, riskAuth: k(), lpAuth: k(), riskKey: k() };
    const a = { cfg: t.cfg, payer: k(), percolator: t.percolator, dex: t.dex, market: t.market, lpPortfolio: t.lpPortfolio, rcPda: t.rcPda, bump: 254, dials };
    const plain = client.riskController.initRisk(a), rec = k(), withRec = client.riskController.initRisk({ ...a, launcherRecord: rec });
    expect(shape(plain)).toEqual({ n: 7, len: 232, op: 0, program: P.risk });
    expect(shape(withRec)).toEqual({ n: 8, len: 232, op: 0, program: P.risk });
    expect(flags(plain)).toEqual(["SW", "S-", "--", "-W", "--", "-W", "--"]);
    expect(flags(withRec)).toEqual([...flags(plain), "--"]); expect(withRec.keys[7].pubkey.equals(rec)).toBe(true);
    expect(companions.riskController.RERR.notAuthority).toBe(1039);
    expect(describeCompanionError(1039, "riskController")?.name).toBe("notAuthority");
  });
  it("setDials is 80 B, 88 B with padBps (@80); initRisk is 232 B (padBps@224)", () => {
    const d = { cfg: t.cfg, riskAuth: k(), market: t.market, lambdaBps: 1n, kinkBps: 2n, utilMaxBps: 3n, thr: [1n, 2n, 3n] as [bigint, bigint, bigint], lev: [1n, 2n, 3n] as [bigint, bigint, bigint] };
    expect(client.riskController.setDials(d).data.length).toBe(80);
    const p = client.riskController.setDials({ ...d, padBps: 7n }); expect(p.data.length).toBe(88); expect(p.data.readBigUInt64LE(80)).toBe(7n);
  });
});

describe("EarnTranche (v6e)", () => {
  it("initTranche 13 accounts / 56 B (exitWindow@32, launchEvery@40, launchWindow@48), initPins 7 accounts / [8, bump], sync [2] or [2,1] with spot", () => {
    const it = client.earnTranche.initTranche({ cfg: k(), percolator: k(), dex: k(), quoteMint: k(), pvProgram: k(), pvVault: k(), pvReceipt: k(), seniorMint: k(), juniorMint: k(), pda: k(), pvPortfolio: k(), bump: 250,
      seniorTargetBps: 1n, juniorMinBps: 2n, withdrawDelay: 3n, exitWindow: 4n, launchEvery: 5n, launchWindow: 6n, cashTok: k() });
    expect(shape(it)).toMatchObject({ n: 13, len: 56, op: 0 }); expect([it.data.readBigUInt64LE(32), it.data.readBigUInt64LE(40), it.data.readBigUInt64LE(48)]).toEqual([4n, 5n, 6n]);
    const pins = client.earnTranche.initPins({ authority: k(), percolator: k(), pvProgram: k() });
    expect(shape(pins)).toMatchObject({ n: 7, len: 2, op: 8 }); expect(pins.keys[0].pubkey.equals(companions.earnTranche.derivePins(P.earn)[0])).toBe(true);
    const sy = { cfg: k(), vault: k(), receipt: k(), vaultPfl: k(), percolator: k(), markets: [k()], seniorMint: k(), juniorMint: k() };
    expect(shape(client.earnTranche.sync(sy))).toMatchObject({ n: 8, len: 1 });
    const sp = client.earnTranche.sync({ ...sy, spot: { ammCtx: k(), feeds: [k()] } });
    expect([...sp.data]).toEqual([2, 1]); expect(sp.keys.length).toBe(10);
  });
  it("deposit returns [SPL Approve, Deposit]; materialize op 11, claimSettled op 9 (8 accounts), sweep op 10 (7), closeBatch op 7 (6)", () => {
    const pvIx = new TransactionInstruction({ programId: k(), keys: [{ pubkey: k(), isSigner: false, isWritable: true }], data: Buffer.alloc(1) });
    const dep = client.earnTranche.deposit({ cfg: k(), user: k(), userTok: k(), shareMint: k(), userShareTok: k(), pvProgram: pvIx.programId, pvIx, pda: k(), cls: 0, amount: 10n });
    expect(Array.isArray(dep) && dep.length).toBe(2);
    expect(dep[0].programId.equals(TOKEN_PROGRAM_ID)).toBe(true); expect(dep[1].programId.equals(P.earn)).toBe(true); expect(dep[1].data[0]).toBe(1);
    expect(client.earnTranche.materialize({ cfg: k(), ticket: k(), ownerWallet: k() }).data[0]).toBe(11);
    expect(shape(client.earnTranche.claimSettled({ cfg: k(), ticket: k(), ownerWallet: k(), destTok: k(), cashTok: k(), pda: k(), quoteMint: k() }))).toMatchObject({ n: 8, op: 9 });
    expect(shape(client.earnTranche.sweep({ cfg: k(), receipt: k(), srcTok: k(), cashTok: k(), pda: k(), quoteMint: k() }))).toMatchObject({ n: 7, op: 10 });
    expect(shape(client.earnTranche.closeBatch({ cfg: k(), pvProgram: k(), vault: k(), receipt: k(), pda: k(), vaultPfl: k() }))).toMatchObject({ n: 6, op: 7 });
  });
});

describe("BufferTranche (v6) and LongTailVault (v6)", () => {
  it("juniorNotice (op 8) is 9 B / 2 accounts and is bound; the removed juniorCancel is not bound; BIX has 7 JuniorWithdraw and 8 JuniorNotice only", () => {
    const n = client.bufferTranche.juniorNotice(k(), { owner: k(), amount: 5n });
    expect(shape(n)).toMatchObject({ n: 2, len: 9, op: 8 }); expect(n.data.readBigUInt64LE(1)).toBe(5n);
    expect("juniorCancel" in client.bufferTranche).toBe(false);
    expect(companions.bufferTranche.BIX.JuniorWithdraw).toBe(7); expect(companions.bufferTranche.BIX.JuniorNotice).toBe(8);
    expect(Object.values(companions.bufferTranche.BIX)).not.toContain(9);
  });
  it("LTV initRoot is 176 B / 7 accounts / op 7, with exitLane byte @168 = 0", () => {
    const i = client.longTailVault.initRoot({ root: k(), authority: k(), programData: k(), percolator: k(), riskProgram: k(), feedRelay: k(), oracleGuardian: k(), dialAuth: k(), feedOwners: [k()] });
    expect(shape(i)).toMatchObject({ n: 7, len: 176, op: 7 }); expect(i.data[168]).toBe(0);
    expect(flags(i)[0]).toBe("SW"); expect(flags(i)[1]).toBe("S-");
  });
});

describe("tables", () => {
  it("every name of a *_FNS list is a function of its vendored client whose first parameter is the program id (bind would silently drop others)", () => {
    const mods = { launcher: companions.launcher, betaGate: companions.betaGate, feedRelay: companions.feedRelay, positionCustody: companions.positionCustody, riskController: companions.riskController,
      earnTranche: companions.earnTranche, bufferTranche: companions.bufferTranche, longTailVault: companions.longTailVault } as Record<string, Record<string, unknown>>;
    for (const [c, names] of Object.entries(COMPANION_BOUND_FNS)) for (const n of names) {
      expect(typeof mods[c][n], `${c}.${n}`).toBe("function");
      // a conn-first helper (verifyPosition, snapshotPosition, ...) must never be bound as if its first argument were the program id
      expect(String(mods[c][n]), `${c}.${n}`).not.toMatch(/^(async\s+)?(function\s*\w*\s*)?\(?\s*(conn|connection)\b/);
    }
    expect(Object.keys(COMPANION_BOUND_FNS).sort()).toEqual(Object.keys(COMPANION_OPS).sort());
  });
  it("classifyCompanionInstruction names the new ops by program id and opcode", () => {
    const programs = { launcher: P.launcher, feedRelay: P.feedRelay, riskController: P.risk };
    const reg = client.launcher.registerFeed({ cfg: k(), registry: k(), protocolOwner: k(), feed: k(), feedType: 1 });
    expect(classifyCompanionInstruction(reg, programs)).toEqual({ companion: "launcher", op: 5, name: "RegisterFeed" });
    const crank = client.feedRelay.crank({ cfg: k(), market: k(), source: k(), relayPda: k(), percolator: k() });
    expect(classifyCompanionInstruction(crank, programs)).toMatchObject({ companion: "feedRelay", op: 3, name: "Crank" });
    const dr = client.riskController.drain({ cfg: k(), percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rxLong: k(), rxShort: k(), rcPda: k(), long: true });
    expect(classifyCompanionInstruction(dr, programs)).toMatchObject({ companion: "riskController", op: 14, name: "Drain" });
  });
});
