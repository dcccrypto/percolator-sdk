import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  companions, priceClasses, depositState, listTranches, readTrancheView, readUserEarn, ticketRow, earnCtxOf, planEarnDeposit, planRequestExit, planCancelExit, planLaunchBatch,
  planCompleteExit, planCloseBatch, planClaimSettled, minSharesFor, slotsToText, EarnClass,
  payUntilClosable,
  readUnplacedTickets, planMaterialize, planCollectSettled, planSweep, recordSettle, settledCash, depositRefusal, exitRefusal, depositAccountRefusal, SHARE_ACCOUNT_GIVEN, USDC_ACCOUNT_GIVEN, DEPOSIT_CLOSED_IMPAIRED, EXITS_OPEN_TRADES, depositOutcome, minSharesNow, planGather, reachOf, directCollect, COLLECT_HELD_FOR_COVER, STARTED_BEFORE_UPDATE, isDirect, TOO_SPREAD, readOpenTickets, planPayOwners, planSettleQueue, type OwnAccount, describeError, describeCompanionError, PROGRAM_SETS, type CoreRules,
} from "../../src/index.js";
import { PvOff, PvRecOff } from "../../vendor/percolator-cli/lean/percolator-vault.js";

/** EarnTranche v6 at app level, on exact byte layouts (cfg 768 B, ticket 128 B, pins 72 B, PV vault 304 B, receipt 152 B). Expected numbers are worked by hand in the comments. */
const { earnTranche: earn } = companions;
const k = () => Keypair.generate().publicKey;
const PROGRAM = k(), CORE = k(), DEX = k(), PV = k(), QUOTE = k();
const [PINS] = earn.derivePins(PROGRAM);
const u64 = (b: Buffer, o: number, v: bigint) => b.writeBigUInt64LE(v, o);

interface CfgOpts { pv?: PublicKey; core?: PublicKey; dex?: PublicKey; seniorShares?: bigint; seniorDead?: bigint; juniorDead?: bigint; seniorClaim?: bigint; hw?: bigint; bps?: bigint;
  batchActive?: bigint; batchUnlock?: bigint; batchEligible?: bigint; exitWindow?: bigint; every?: bigint; window?: bigint; pendS?: bigint; pendJ?: bigint; grpSeqS?: bigint; grpSeqJ?: bigint;
  grpS?: { sh: bigint; pv: bigint; val: bigint }; batchPv?: bigint; tktPv?: bigint; seq?: bigint; skip?: bigint; grpJ?: { sh: bigint; pv: bigint; val: bigint }; extActive?: bigint; vault?: PublicKey; receipt?: PublicKey; pfl?: PublicKey; sMint?: PublicKey; jMint?: PublicKey }
function cfgBytes(o: CfgOpts = {}): Buffer {
  const b = Buffer.alloc(768); b.writeUInt32LE(0x4e525445, 0); b[4] = 6;
  (o.core ?? CORE).toBuffer().copy(b, 8); (o.dex ?? DEX).toBuffer().copy(b, 40); QUOTE.toBuffer().copy(b, 72); (o.pv ?? PV).toBuffer().copy(b, 104);
  (o.vault ?? VAULT).toBuffer().copy(b, 136); (o.receipt ?? RECEIPT).toBuffer().copy(b, 168); (o.pfl ?? PFL).toBuffer().copy(b, 200); (o.sMint ?? SMINT).toBuffer().copy(b, 232); (o.jMint ?? JMINT).toBuffer().copy(b, 264);
  u64(b, 296, o.bps ?? 3000n); u64(b, 304, 1000n); u64(b, 312, 6n); u64(b, 320, o.seniorShares ?? 600_000n); u64(b, 336, o.seniorDead ?? 1000n); u64(b, 344, o.juniorDead ?? 1000n);
  u64(b, 352, o.seniorClaim ?? 600_000n); u64(b, 360, o.hw ?? 2_000_000n);
  u64(b, 384, o.batchActive ?? 0n); u64(b, 400, o.batchUnlock ?? 0n); u64(b, 408, o.batchEligible ?? 0n); u64(b, 416, o.exitWindow ?? 6n); u64(b, 440, o.batchPv ?? 0n);
  u64(b, 480, o.every ?? 16n); u64(b, 488, o.window ?? 8n);
  u64(b, 496, o.pendS ?? 0n); u64(b, 504, o.pendJ ?? 0n); u64(b, 528, o.grpSeqS ?? 0n); u64(b, 536, o.grpSeqJ ?? 0n);
  if (o.grpS) { u64(b, 544, o.grpS.sh); u64(b, 552, o.grpS.pv); u64(b, 560, o.grpS.val); }
  u64(b, 624, o.extActive ?? 0n);
  u64(b, 432, o.tktPv ?? 0n); u64(b, 424, o.seq ?? 9n); u64(b, 680, o.skip ?? 0n);
  if (o.grpJ) { u64(b, 568, o.grpJ.sh); u64(b, 576, o.grpJ.pv); u64(b, 584, o.grpJ.val); }
  return b;
}
const VAULT = k(), RECEIPT = k(), PFL = k(), SMINT = k(), JMINT = k();
const pinsBytes = (pv = PV, core = CORE) => { const b = Buffer.alloc(72); b.writeUInt32LE(0x4e505445, 0); core.toBuffer().copy(b, 8); pv.toBuffer().copy(b, 40); return b; };
function vaultBytes(o: { total: bigint; delay?: bigint; lockup?: bigint }): Buffer {
  const b = Buffer.alloc(304); b.writeUInt32LE(0x544c5650, 0); b[5] = 1; u64(b, PvOff.totalShares, o.total); u64(b, PvOff.withdrawDelaySlots, o.delay ?? 6n); u64(b, PvOff.lockupSlots, o.lockup ?? 0n); u64(b, PvOff.minDeposit, 1_000_000n);
  return b;
}
function receiptBytes(o: { shares: bigint; pend?: bigint; cap?: bigint }): Buffer {
  const b = Buffer.alloc(152); b.writeUInt32LE(0x524c5650, 0); u64(b, PvRecOff.shares, o.shares); u64(b, PvRecOff.pendingWithdrawShares, o.pend ?? 0n); u64(b, PvRecOff.exitCapPayout, o.cap ?? 0n);
  return b;
}
function pflBytes(capital: bigint, locked = 0n, legs = 0): Buffer { const b = Buffer.alloc(976); u64(b, 88, capital); u64(b, 16, locked); for (let i = 0; i < legs; i++) b[144 + 104 * i] = 1; return b; }
const mintBytes = (supply: bigint) => { const b = Buffer.alloc(82); u64(b, 36, supply); return b; };
function ticketBytes(o: { cls: number; state?: number; cfg: PublicKey; owner: PublicKey; shares: bigint; no: bigint; pv?: bigint; back?: bigint }): Buffer {
  const b = Buffer.alloc(128); b.writeUInt32LE(0x544b5445, 0); b[4] = o.cls; b[5] = o.state ?? 0; o.cfg.toBuffer().copy(b, 8); o.owner.toBuffer().copy(b, 40); u64(b, 72, o.shares); u64(b, 104, o.pv ?? 0n); u64(b, 112, o.no); u64(b, 120, o.back ?? 0n);
  return b;
}

class Chain {
  accts = new Map<string, { owner: PublicKey; data: Buffer }>(); slot = 1000n;
  put(key: PublicKey, owner: PublicKey, data: Buffer) { this.accts.set(key.toBase58(), { owner, data }); }
  private info(k: PublicKey) { const a = this.accts.get(k.toBase58()); return a ? { owner: a.owner, data: Buffer.from(a.data), lamports: 1, executable: false } : null; }
  async getAccountInfo(k: PublicKey) { return this.info(k); }
  async getMultipleAccountsInfo(ks: PublicKey[]) { return ks.map((x) => this.info(x)); }
  async getMultipleAccountsInfoAndContext(ks: PublicKey[]) { return { context: { slot: Number(this.slot) }, value: ks.map((x) => this.info(x)) }; }
  async getTokenAccountsByOwner(owner: PublicKey, f: { mint?: PublicKey; programId?: PublicKey }) {
    return { value: [...this.accts].filter(([, v]) => v.owner.equals(TOKEN_PROGRAM_ID) && v.data.length === 165 && v.data.subarray(32, 64).equals(owner.toBuffer()) && (!f.mint || v.data.subarray(0, 32).equals(f.mint.toBuffer())))
      .map(([a, v]) => ({ pubkey: new PublicKey(a), account: { owner: v.owner, data: v.data } })) };
  }
  async getProgramAccounts(program: PublicKey, cfg: { filters?: any[] }) {
    return [...this.accts].filter(([, v]) => v.owner.equals(program)).filter(([, v]) => (cfg.filters ?? []).every((f) => f.dataSize !== undefined ? v.data.length === f.dataSize
      : new PublicKey(v.data.subarray(f.memcmp.offset, f.memcmp.offset + 32)).toBase58() === f.memcmp.bytes)).map(([a, v]) => ({ pubkey: new PublicKey(a), account: { owner: v.owner, data: v.data } }));
  }
}
const CFG = k();
function chain(o: { cfg?: CfgOpts; total?: bigint; delay?: bigint; capital?: bigint; legs?: number; receipt?: Parameters<typeof receiptBytes>[0] | null; pins?: boolean } = {}) {
  const c = new Chain();
  c.put(CFG, PROGRAM, cfgBytes(o.cfg));
  if (o.pins !== false) c.put(PINS, PROGRAM, pinsBytes());
  c.put(VAULT, PV, vaultBytes({ total: o.total ?? 2_000n, delay: o.delay }));
  if (o.receipt !== null) c.put(RECEIPT, PV, receiptBytes(o.receipt ?? { shares: o.total ?? 2_000n }));
  c.put(PFL, CORE, pflBytes(o.capital ?? 2_000_000n, 0n, o.legs ?? 0));
  c.put(SMINT, TOKEN_PROGRAM_ID, mintBytes(599_000n)); c.put(JMINT, TOKEN_PROGRAM_ID, mintBytes(1_399_000n));
  return c;
}
const expectPins = { percolator: CORE, pvProgram: PV, dex: DEX };

describe("priceClasses (the program's own model)", () => {
  // PV vault: 2000 PV shares, capital 2,000,000 atoms (1000 atoms per PV share); the tranche owns all 2000 (receipt). NAV = 2,000,000.
  // senior claim C = 600,000 -> senior value min(NAV, C) = 600,000 over S = supply 599,000 + dead 1,000 = 600,000 shares: price 1.000000.
  // junior value NAV - C = 1,400,000 over Sj = 1,399,000 + 1,000 = 1,400,000: price 1.000000.
  const base = { cfg: earn.parseCfg(cfgBytes()), totalShares: 2_000n, withdrawDelay: 6n, vaultCapital: 2_000_000n, receipt: { shares: 2_000n, pendingWithdrawShares: 0n, exitCapPayout: 0n }, seniorSupply: 599_000n, juniorSupply: 1_399_000n };
  it("at the high-water mark both classes are at 1.000000", () => {
    const p = priceClasses(base);
    expect([p.nav, p.claim, p.senior.value, p.senior.shares, p.senior.priceE6, p.junior.value, p.junior.shares, p.junior.priceE6]).toEqual([2_000_000n, 600_000n, 600_000n, 600_000n, 1_000_000n, 1_400_000n, 1_400_000n, 1_000_000n]);
  });
  it("a gain of 10 % (capital 2,200,000): senior claim is bumped by 3000 bps of its pro-rata part of the gain, junior takes the rest", () => {
    // gain 200,000; senior's pro-rata part 200,000 * 600,000 / 2,000,000 = 60,000; bump 60,000 * 3000 / 10,000 = 18,000 -> C 618,000
    // senior 618,000 / 600,000 = 1.030000; junior (2,200,000 - 618,000) / 1,400,000 = 1,582,000 / 1,400,000 = 1.130000
    const p = priceClasses({ ...base, vaultCapital: 2_200_000n });
    expect([p.claim, p.senior.value, p.senior.priceE6, p.junior.value, p.junior.priceE6]).toEqual([618_000n, 618_000n, 1_030_000n, 1_582_000n, 1_130_000n]);
  });
  it("a loss hits the junior first: capital 1,500,000 -> NAV 1,500,000, senior still whole at 600,000, junior 900,000 (0.642857)", () => {
    const p = priceClasses({ ...base, vaultCapital: 1_500_000n });
    expect([p.senior.value, p.senior.priceE6, p.junior.value, p.junior.priceE6]).toEqual([600_000n, 1_000_000n, 900_000n, 642_857n]);
  });
  it("no receipt (tranche not opened): NAV 0, prices at the empty-class default 1.000000 only when the class has no shares", () => {
    const p = priceClasses({ ...base, receipt: null, seniorSupply: 0n, juniorSupply: 0n, cfg: earn.parseCfg(cfgBytes({ seniorDead: 0n, juniorDead: 0n })) });
    expect([p.nav, p.senior.priceE6, p.junior.priceE6]).toEqual([0n, 1_000_000n, 1_000_000n]);
  });
  it("shares escrowed by open exit requests still count in the class share total (pendS)", () => {
    const p = priceClasses({ ...base, cfg: earn.parseCfg(cfgBytes({ pendS: 100_000n })) });
    expect(p.senior.shares).toBe(700_000n);
    expect(p.senior.priceE6).toBe(857_142n); // 600,000 / 700,000: the escrowed shares are part of the class until the launch
  });
});

describe("depositState", () => {
  const cfg = earn.parseCfg(cfgBytes());
  const ok = { problems: [], receiptReady: true, vaultLegs: 0, cfg, lockup: 0n, slot: 1000n };
  it("open for a verified tranche with a receipt and a flat vault", () => expect(depositState(ok)).toEqual({ open: true, reason: null }));
  it("each refusal names its reason", () => {
    expect(depositState({ ...ok, problems: ["pinned PV x != expected"] }).reason).toMatch(/does not match this deployment/);
    expect(depositState({ ...ok, receiptReady: false }).reason).toMatch(/creator/);
    expect(depositState({ ...ok, vaultLegs: 2 }).reason).toMatch(/open trades/);
    const busy = earn.parseCfg(cfgBytes({ batchActive: 1n, batchUnlock: 1100n }));
    expect(depositState({ ...ok, cfg: busy }).open).toBe(true);                        // slot 1000 + lockup 0 < unlock 1100: still allowed
    const s = depositState({ ...ok, cfg: busy, slot: 1100n });
    expect([s.open, s.reason]).toEqual([false, "A withdrawal batch is being paid out; deposits reopen once it is closed."]);
    expect(depositState({ ...ok, cfg: busy, slot: 1050n, lockup: 50n }).open).toBe(false); // slot + lockup >= unlock
  });
  it("slotsToText", () => expect([slotsToText(100n), slotsToText(1000n), slotsToText(20000n), slotsToText(-5n)]).toEqual(["40 s", "7 min", "2.2 h", "0 s"]));
});

describe("listTranches / readTrancheView", () => {
  it("lists the cfg that matches the pins first and keeps a foreign one with its problem", async () => {
    const c = chain(); const foreign = k(); c.put(foreign, PROGRAM, cfgBytes({ pv: k() }));
    const rows = await listTranches(c as never, PROGRAM, expectPins);
    expect(rows.map((r) => r.address.toBase58())).toEqual([CFG.toBase58(), foreign.toBase58()]);
    expect(rows[0].problems).toEqual([]);
    expect(rows[1].problems.join("|")).toMatch(/PV/);
  });
  it("without the pins singleton nothing verifies", async () => {
    const rows = await listTranches(chain({ pins: false }) as never, PROGRAM, expectPins);
    expect(rows[0].problems.join("|")).toMatch(/no InitPins/);
  });
  it("a cfg of another Dex is a problem", async () => {
    const c = chain(); const other = k(); c.put(other, PROGRAM, cfgBytes({ dex: k() }));
    expect((await listTranches(c as never, PROGRAM, expectPins)).find((r) => r.address.equals(other))!.problems.join("|")).toMatch(/not this deployment's Dex/);
  });
  it("readTrancheView: one batched read prices both classes, deposit open, launch window from the slot", async () => {
    const v = await readTrancheView(chain() as never, PROGRAM, CFG, expectPins);
    expect([v.problems, v.deposit.open, v.nav, v.senior.priceE6, v.junior.priceE6, v.vaultLegs, v.vaultCapital]).toEqual([[], true, 2_000_000n, 1_000_000n, 1_000_000n, 0, 2_000_000n]);
    // slot 1000 % 16 = 8: window is slots 0..7 -> closed, opens in 8 slots
    expect([v.launch.windowOpen, v.launch.opensInSlots]).toEqual([false, 8n]);
    expect(v.pda.equals(earn.deriveTranchePda(PROGRAM, CFG)[0])).toBe(true);
  });
  it("a vault with an open leg closes deposits with the reason; a missing receipt too", async () => {
    expect((await readTrancheView(chain({ legs: 1 }) as never, PROGRAM, CFG, expectPins)).deposit.reason).toMatch(/open trades/);
    const v = await readTrancheView(chain({ receipt: null }) as never, PROGRAM, CFG, expectPins);
    expect([v.deposit.open, v.nav]).toEqual([false, 0n]);
  });
  it("closable: only when a batch is active and every launched ticket is done, or the exit window after the unlock has passed", async () => {
    const at = async (cfg: CfgOpts) => (await readTrancheView(chain({ cfg }) as never, PROGRAM, CFG, expectPins)).closable;
    expect(await at({ batchActive: 0n })).toBe(false);
    expect(await at({ batchActive: 1n, batchEligible: 2n, batchUnlock: 1000n })).toBe(false); // tickets still open, window (6 slots after the unlock) not over
    expect(await at({ batchActive: 1n, batchEligible: 0n, batchUnlock: 1000n })).toBe(true);  // every launched ticket is done
    expect(await at({ batchActive: 1n, batchEligible: 2n, batchUnlock: 990n })).toBe(true);   // slot 1000 > 990 + exitWindow 6
  });
  it("not a tranche of this deployment: refused", async () => { await expect(readTrancheView(chain() as never, PROGRAM, k(), expectPins)).rejects.toThrow(/not a tranche/); });
});

describe("tickets", () => {
  const user = k();
  const view = async (cfg: CfgOpts, extra?: (c: Chain) => void) => { const c = chain({ cfg }); extra?.(c); return { c, v: await readTrancheView(c as never, PROGRAM, CFG, expectPins) }; };
  it("waiting -> queued (launched, PV delay running) -> ready (slot >= unlock), values from the class price / PV price", async () => {
    // senior ticket of 60,000 shares at price 1.0 is worth 60,000 while waiting
    let { v } = await view({});
    const t = earn.parseTicket(ticketBytes({ cls: 0, cfg: CFG, owner: user, shares: 60_000n, no: 1n }))!;
    let r = ticketRow(k(), t, v);
    expect([r.status.kind, r.launched, r.estimate]).toEqual(["waiting", false, 60_000n]);
    // launched: group (60,000 sh, 120 pv shares, value 60,000), batch unlocks at slot 1010, queued 120 PV shares, receipt exit cap 120,000; PV live 120 * 1000 = 120,000 -> pays min(live, cap)
    const cfg = { batchActive: 1n, batchUnlock: 1010n, grpSeqS: 1n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, batchPv: 120n };
    ({ v } = await view(cfg, (c) => c.put(RECEIPT, PV, receiptBytes({ shares: 2_000n, pend: 120n, cap: 100_000n }))));
    r = ticketRow(k(), t, v);
    expect([r.status.kind, r.launched, (r.status as { slotsLeft?: bigint }).slotsLeft, r.estimate]).toEqual(["queued", true, 10n, 100_000n]);
    ({ v } = await view({ ...cfg, batchUnlock: 990n }, (c) => c.put(RECEIPT, PV, receiptBytes({ shares: 2_000n, pend: 120n, cap: 100_000n }))));
    expect(ticketRow(k(), t, v).status.kind).toBe("ready");
  });
  it("a batch settled by others is a claim on the settled cash", async () => {
    const { v } = await view({ grpSeqS: 1n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, extActive: 1n });
    expect(ticketRow(k(), earn.parseTicket(ticketBytes({ cls: 0, cfg: CFG, owner: user, shares: 60_000n, no: 1n }))!, v).status.kind).toBe("settled");
  });
  it("readUserEarn: share balances from the ATAs, value at the class price, only this wallet's tickets of this tranche", async () => {
    const { c, v } = await view({});
    const sAta = getAssociatedTokenAddressSync(SMINT, user), jAta = getAssociatedTokenAddressSync(JMINT, user), qAta = getAssociatedTokenAddressSync(QUOTE, user);
    const tok = (mint: PublicKey, amt: bigint, owner = user) => { const b = Buffer.alloc(165); mint.toBuffer().copy(b, 0); owner.toBuffer().copy(b, 32); u64(b, 64, amt); b[108] = 1; return b; };
    c.put(sAta, TOKEN_PROGRAM_ID, tok(SMINT, 120_000n)); c.put(jAta, TOKEN_PROGRAM_ID, tok(JMINT, 700_000n)); c.put(qAta, TOKEN_PROGRAM_ID, tok(QUOTE, 5_000_000n));
    c.put(k(), PROGRAM, ticketBytes({ cls: 0, cfg: CFG, owner: user, shares: 1_000n, no: 1n }));
    c.put(k(), PROGRAM, ticketBytes({ cls: 1, cfg: CFG, owner: k(), shares: 1_000n, no: 2n })); // someone else's
    c.put(k(), PROGRAM, ticketBytes({ cls: 1, cfg: k(), owner: user, shares: 1_000n, no: 3n })); // another tranche's
    const u = await readUserEarn(c as never, PROGRAM, v, user, QUOTE);
    expect([u.seniorShares, u.juniorShares, u.seniorValue, u.juniorValue, u.quoteBalance, u.tickets.length, u.tickets[0].ticket.ticketNo]).toEqual([120_000n, 700_000n, 120_000n, 700_000n, 5_000_000n, 1, 1n]);
    expect(u.given).toEqual({ quote: false, senior: false, junior: false }); expect([u.tickets[0].blocked, u.tickets[0].cancelable]).toEqual([null, true]);
    // the lower-risk account was given to another wallet: what is in it is not the user's, a deposit would need it, the higher-risk one is untouched; a cancel goes into a new account
    c.put(sAta, TOKEN_PROGRAM_ID, tok(SMINT, 120_000n, k())); const g = await readUserEarn(c as never, PROGRAM, v, user, QUOTE);
    expect([g.seniorShares, g.seniorValue, g.juniorShares, g.given]).toEqual([0n, 0n, 700_000n, { quote: false, senior: true, junior: false }]);
    expect([g.tickets[0].blocked, g.tickets[0].cancelable, g.into.senior.make, g.into.junior.make]).toEqual([null, true, "fresh", "ata"]); expect([depositAccountRefusal(g.given, 0), depositAccountRefusal(g.given, 1)]).toEqual([SHARE_ACCOUNT_GIVEN, null]);
    c.put(qAta, TOKEN_PROGRAM_ID, tok(QUOTE, 5_000_000n, k())); const q = await readUserEarn(c as never, PROGRAM, v, user, QUOTE); expect([q.quoteBalance, depositAccountRefusal(q.given, 1)]).toEqual([0n, USDC_ACCOUNT_GIVEN]);
  });
});

describe("plans", () => {
  const user = k(), CTX = earnCtxOf(PROGRAM, { address: CFG, cfg: earn.parseCfg(cfgBytes()), pda: earn.deriveTranchePda(PROGRAM, CFG)[0] }, QUOTE);
  it("deposit = [share ATA (idempotent), Approve(quote ATA -> tranche PDA, amount), Deposit with PV's DepositVault tail]; one signer (the user)", () => {
    const p = planEarnDeposit(CTX, { user, cls: EarnClass.junior, amount: 5_000_000n, minSharesOut: 4_900_000n });
    expect(p.signers).toEqual([]);
    expect(p.instructions).toHaveLength(3);
    const [ata, approve, dep] = p.instructions;
    expect(ata.keys[1].pubkey.equals(getAssociatedTokenAddressSync(JMINT, user))).toBe(true);
    expect([approve.programId.equals(TOKEN_PROGRAM_ID), approve.data[0], approve.data.readBigUInt64LE(1), approve.keys[1].pubkey.equals(CTX.pda)]).toEqual([true, 4, 5_000_000n, true]);
    expect(dep.programId.equals(PROGRAM)).toBe(true);
    expect([dep.data[0], dep.data[1], dep.data.readBigUInt64LE(8), dep.data.readBigUInt64LE(16)]).toEqual([1, 1, 5_000_000n, 4_900_000n]);
    expect(dep.keys.filter((x) => x.isSigner).map((x) => x.pubkey.toBase58())).toEqual([user.toBase58()]); // the tranche PDA does not sign the outer tx
    expect(() => planEarnDeposit(CTX, { user, cls: 0, amount: 0n })).toThrow();
  });
  it("request exit: senior has no PV accounts, junior carries them; the ticket key signs and is created 128 B under the earn program", () => {
    const tk = Keypair.generate();
    const s = planRequestExit(CTX, { user, cls: EarnClass.senior, shares: 1_000n, ticket: tk, ticketRent: 7 }), j = planRequestExit(CTX, { user, cls: EarnClass.junior, shares: 1_000n, ticket: tk, ticketRent: 7 });
    expect(s.signers).toEqual([tk]);
    const cr = s.instructions[0];
    expect([cr.programId.equals(SystemProgram.programId), cr.data.readBigUInt64LE(12), new PublicKey(cr.data.subarray(20, 52)).equals(PROGRAM)]).toEqual([true, 128n, true]);
    expect(s.instructions[1].keys).toHaveLength(6);
    expect(j.instructions[1].keys.length).toBe(6 + 4);
    expect(() => planRequestExit(CTX, { user, cls: 0, shares: 0n, ticket: tk, ticketRent: 1 })).toThrow();
  });
  it("cancel, launch (Sync spot + LaunchBatch, nobody signs), close batch", () => {
    const tk = k();
    const cx = planCancelExit(CTX, { user, ticket: tk, cls: 0 }).instructions; // the share account may have been closed after all shares were set aside: made again
    expect([cx.map((i) => i.programId.equals(PROGRAM)), cx[1].data[0], cx[0].keys[1].pubkey.equals(cx[1].keys[4].pubkey)]).toEqual([[false, true], 5, true]);
    const l = planLaunchBatch(CTX);
    expect(l.instructions.map((i) => i.data[0])).toEqual([2, 6]);
    expect([...l.instructions[0].data]).toEqual([2, 1]);
    expect(l.instructions.flatMap((i) => i.keys).filter((x) => x.isSigner)).toEqual([]);
    expect(planCloseBatch(CTX).instructions[0].data[0]).toBe(7);
  });
  it("collect: a senior ticket = CompleteExit with the owner signing; a junior ticket that launched only part of its group first gets Materialize (+ junior ATA)", async () => {
    const cfgOf = (o: CfgOpts) => earn.parseCfg(cfgBytes(o));
    const v = async (o: CfgOpts) => readTrancheView(chain({ cfg: o }) as never, PROGRAM, CFG, expectPins);
    const row = async (o: CfgOpts, t: Parameters<typeof ticketBytes>[0]) => ticketRow(k(), earn.parseTicket(ticketBytes(t))!, await v(o));
    const so = { batchActive: 1n, grpSeqS: 1n, grpS: { sh: 1_000n, pv: 2n, val: 1_000n } };
    const sRow = await row(so, { cls: 0, cfg: CFG, owner: user, shares: 1_000n, no: 1n });
    const sp = planCompleteExit({ ...CTX, cfg: cfgOf(so) }, { owner: user, ticket: sRow });
    // the owner's quote account is always made first (idempotent): SOL sent to its address by anybody must not decide it. Not for a destination the caller names
    const quote = getAssociatedTokenAddressSync(QUOTE, user);
    expect(sp.instructions.map((i) => i.data[0])).toEqual([1, 4]); expect([sp.instructions[0].keys[1].pubkey.equals(quote), sp.instructions[0].keys[2].pubkey.equals(user)]).toEqual([true, true]);
    expect(planCompleteExit({ ...CTX, cfg: cfgOf(so) }, { owner: user, ticket: sRow, destTok: k() }).instructions.map((i) => i.data[0])).toEqual([4]);
    expect(sp.instructions[1].keys.find((x) => x.pubkey.equals(user))!.isSigner).toBe(true);
    // junior group of 1,000 shares of which only 600 launched (grpJFill 600): the ticket owns back 400
    const jcfg = Buffer.from(cfgBytes({ batchActive: 1n, grpSeqJ: 1n })); u64(jcfg, 568, 1_000n); u64(jcfg, 576, 2n); u64(jcfg, 584, 1_000n); u64(jcfg, 728, 600n);
    const parsed = earn.parseCfg(jcfg);
    const c = chain(); c.put(CFG, PROGRAM, jcfg);
    const jv = await readTrancheView(c as never, PROGRAM, CFG, expectPins);
    const jRow = ticketRow(k(), earn.parseTicket(ticketBytes({ cls: 1, cfg: CFG, owner: user, shares: 1_000n, no: 1n }))!, jv);
    const jp = planCompleteExit({ ...CTX, cfg: parsed }, { owner: user, ticket: jRow });
    expect(jp.instructions.map((i) => i.data[0])).toEqual([1, 11, 1, 4]); // share ATA, Materialize, quote ATA, CompleteExit
    // the whole group launched (fill == group shares): nothing owed back, no Materialize
    const full = Buffer.from(jcfg); u64(full, 728, 1_000n);
    c.put(CFG, PROGRAM, full);
    const fv = await readTrancheView(c as never, PROGRAM, CFG, expectPins);
    const fRow = ticketRow(k(), earn.parseTicket(ticketBytes({ cls: 1, cfg: CFG, owner: user, shares: 1_000n, no: 1n }))!, fv);
    expect(planCompleteExit({ ...CTX, cfg: earn.parseCfg(full) }, { owner: user, ticket: fRow }).instructions.map((i) => i.data[0])).toEqual([1, 4]);
  });
  it("claim settled pays into the owner's quote ATA", () => {
    const ix = planClaimSettled(CTX, { owner: user, ticket: k() }).instructions[0];
    expect([ix.data[0], ix.keys[3].pubkey.equals(getAssociatedTokenAddressSync(QUOTE, user))]).toEqual([9, true]);
  });
  describe("deposit floor quoted from the read (share-inflation griefing: a donation or burn raises the share price, floor rounding then mints ~1 share for a deposit)", () => {
    const user = k();
    // senior price 1.03 (see minSharesFor below), junior price 0.9 x 1e6 / 1e6
    const pr = priceClasses({ cfg: earn.parseCfg(cfgBytes({ seniorClaim: 600_000n })), totalShares: 2_000n, withdrawDelay: 6n, vaultCapital: 2_200_000n, receipt: { shares: 2_000n, pendingWithdrawShares: 0n, exitCapPayout: 0n }, seniorSupply: 599_000n, juniorSupply: 1_399_000n });
    const cfgOnly = { address: CFG, cfg: earn.parseCfg(cfgBytes({ seniorClaim: 600_000n })), pda: earn.deriveTranchePda(PROGRAM, CFG)[0] };
    const quoted = earnCtxOf(PROGRAM, { ...cfgOnly, senior: pr.senior, junior: pr.junior }, QUOTE);
    const minOf = (ctx: typeof quoted, o: { cls: number; amount: bigint; minSharesOut?: bigint; slippageBps?: bigint }) => planEarnDeposit(ctx, { user, ...o }).instructions[2].data.readBigUInt64LE(16);
    it("no minSharesOut: the floor is minSharesFor(the ctx's class price) for the class deposited into, never 0", () => {
      expect(pr.senior.priceE6).toBeGreaterThan(1_000_000n);
      expect(minOf(quoted, { cls: EarnClass.senior, amount: 1_030_000n })).toBe(minSharesFor(pr.senior, 1_030_000n));
      expect(minOf(quoted, { cls: EarnClass.senior, amount: 1_030_000n })).toBe(990_000n);
      expect(minOf(quoted, { cls: EarnClass.junior, amount: 5_000_000n })).toBe(minSharesFor(pr.junior, 5_000_000n));
      expect(minOf(quoted, { cls: EarnClass.junior, amount: 5_000_000n })).toBeGreaterThan(0n);
    });
    it("slippageBps tunes the quoted floor; out-of-range is refused", () => {
      expect(minOf(quoted, { cls: EarnClass.senior, amount: 1_030_000n, slippageBps: 0n })).toBe(1_000_000n);
      expect(minOf(quoted, { cls: EarnClass.senior, amount: 1_030_000n, slippageBps: 500n })).toBe(950_000n);
      expect(() => planEarnDeposit(quoted, { user, cls: 0, amount: 1n, slippageBps: 10_001n })).toThrow(RangeError);
    });
    it("an explicit minSharesOut wins, including 0n (a deliberate 'no floor')", () => {
      expect(minOf(quoted, { cls: EarnClass.senior, amount: 1_030_000n, minSharesOut: 7n })).toBe(7n);
      expect(minOf(quoted, { cls: EarnClass.senior, amount: 1_030_000n, minSharesOut: 0n })).toBe(0n);
    });
    it("an empty class (no shares yet) is quoted from the genesis mint amount - DEAD, so a front-runner's first deposit + donation cannot leave the user ~1 share", () => {
      const empty = { ...pr.senior, shares: 0n, value: 0n };
      // the program's first deposit into a class mints exactly aPay - 1000 (EarnTranche.lean applyDeposit, ss == 0 / sj == 0)
      expect(minSharesFor(empty, 1_030_000n)).toBe(1_018_710n); // (1,030,000 - 1,000) less 1 %
      expect(minSharesFor(empty, 1_030_000n, 0n)).toBe(1_029_000n);
      expect(minSharesFor(empty, 1_000n)).toBe(0n); // the program refuses aPay <= DEAD anyway (sharesZero)
      const q = earnCtxOf(PROGRAM, { ...cfgOnly, senior: empty, junior: { ...pr.junior, shares: 0n, value: 0n } }, QUOTE);
      expect(minOf(q, { cls: EarnClass.senior, amount: 1_030_000n })).toBe(1_018_710n);
      expect(minOf(q, { cls: EarnClass.junior, amount: 1_030_000n })).toBe(1_018_710n);
    });
    it("a ctx with no prices and no minSharesOut throws instead of silently sending 0", () => {
      const bare = earnCtxOf(PROGRAM, cfgOnly, QUOTE);
      expect(() => planEarnDeposit(bare, { user, cls: 0, amount: 1_000_000n })).toThrow(/minSharesOut/);
      expect(minOf(bare, { cls: 0, amount: 1_000_000n, minSharesOut: 0n })).toBe(0n);
    });
  });
  it("minSharesFor: today's price minus the slippage (1 % default); an empty class is quoted from amount - DEAD (0 when amount <= DEAD); slippage out of range throws", () => {
    const p = priceClasses({ cfg: earn.parseCfg(cfgBytes({ seniorClaim: 600_000n })), totalShares: 2_000n, withdrawDelay: 6n, vaultCapital: 2_200_000n, receipt: { shares: 2_000n, pendingWithdrawShares: 0n, exitCapPayout: 0n }, seniorSupply: 599_000n, juniorSupply: 1_399_000n });
    // senior price 1.03: 1,030,000 atoms buy 1,000,000 shares, minus 1 % = 990,000
    expect(minSharesFor(p.senior, 1_030_000n)).toBe(990_000n);
    expect(minSharesFor({ ...p.senior, shares: 0n }, 5n)).toBe(0n); // empty class, amount <= DEAD: the program refuses it
    expect(() => minSharesFor(p.senior, 1n, 10_001n)).toThrow(RangeError);
    expect(() => minSharesFor(p.senior, 1n, -1n)).toThrow(RangeError);
  });
});

// ------------------------------------------------------------------------------------------------ program v8: the two kinds of vault
const QUEUED = 6n, DIRECT = 0n; // the PV vault's withdraw delay
describe("program v8", () => {
  const user = k();
  const read = (o: Parameters<typeof chain>[0], coreRules?: CoreRules) => readTrancheView(chain(o) as never, PROGRAM, CFG, { ...expectPins, coreRules });
  const open = { batchActive: 1n, batchUnlock: 990n, batchEligible: 1n, grpSeqS: 1n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, tktPv: 120n };
  const senior = (no = 1n) => earn.parseTicket(ticketBytes({ cls: 0, cfg: CFG, owner: user, shares: 60_000n, no }))!;
  const queuedReceipt = (cap: bigint) => ({ shares: 2_000n, pend: 120n, cap });

  it("1116 is in the earn range with its name; the track set carries the v8 build", () => {
    expect(describeCompanionError(1116)?.companion).toBe("earnTranche");
    expect(describeError(1116, "earnTranche")).toBe("earnTranche.queuedVault");
    expect(PROGRAM_SETS.track.earn_tranche).toEqual({ len: 90040, sha256: "51aae865cd7ace784c330edd6aea408b1110d7525624899d49c8ec2e690253f3" });
  });

  it.each([
    ["leg-v1", QUEUED, true], ["leg-v1", DIRECT, true], [undefined, QUEUED, true], ["portfolio-v1", DIRECT, true], ["portfolio-v1", QUEUED, false],
  ] as const)("deposits under %s on a vault with delay %s: open = %s", async (rules, delay, isOpen) => {
    const d = (await read({ delay, cfg: { window: 9n } }, rules)).deposit; // slot 1000 % 16 = 8: inside the v10 deposit window
    expect(d.open).toBe(isOpen);
    expect(d.reason).toBe(isOpen ? null : "This vault no longer takes deposits. You can still withdraw what you hold.");
  });

  it("a vault without a delay is priced with no queue: NAV is the live value of the PV shares no ticket owns", async () => {
    // 2000 PV shares at 1000 atoms; 120 belong to tickets -> (2000 - 120) * 1000
    expect((await read({ delay: DIRECT, cfg: open })).nav).toBe(1_880_000n);
  });

  it("an open batch: queued then ready on both kinds; the estimate is capped by the snapshot only with a delay", async () => {
    for (const [delay, receipt, want] of [[DIRECT, undefined, 120_000n], [QUEUED, queuedReceipt(100_000n), 100_000n]] as const) {
      const queued = ticketRow(k(), senior(), await read({ delay, receipt, cfg: { ...open, batchUnlock: 1010n } }));
      expect([queued.status.kind, queued.estimate, queued.pvShares, queued.collectBySlot, queued.closableEmpty]).toEqual(["queued", want, 120n, 1016n, false]);
      expect(ticketRow(k(), senior(), await read({ delay, receipt, cfg: open })).status.kind).toBe("ready");
    }
  });

  it("a batch closed before the ticket was collected: it waits for the next batch, which can be started for it alone", async () => {
    for (const delay of [DIRECT, QUEUED]) {
      const v = await read({ delay, cfg: { ...open, batchActive: 0n, batchEligible: 0n } });
      const r = ticketRow(k(), senior(), v);
      expect([r.status.kind, r.collectBySlot, r.estimate]).toEqual(["next-batch", null, 120_000n]);
      expect([v.launch.ticketsWaiting, v.closable]).toEqual([true, false]);
    }
    expect((await read({ delay: DIRECT, cfg: { batchActive: 0n } })).launch.ticketsWaiting).toBe(false);
  });

  it("a ticket worth 0 is ready and closable on an open batch; with a delay only when its snapshot cap is 0", async () => {
    // a direct ticket (v10) is never launched; the others are
    const at = async (delay: bigint, capital: bigint, cap?: bigint, rules: CoreRules = "portfolio-v1") =>
      ticketRow(k(), senior(), await read({ delay, capital, receipt: cap === undefined ? undefined : queuedReceipt(cap), cfg: delay === DIRECT && rules === "portfolio-v1" ? {} : open }, rules));
    const direct = await at(DIRECT, 1n);
    expect([direct.status.kind, direct.estimate, direct.closableEmpty]).toEqual(["ready", 0n, true]);
    expect((await at(DIRECT, 10n, undefined, "leg-v1")).closableEmpty).toBe(false); // the program before v8 refuses it
    expect((await at(DIRECT, 0n)).closableEmpty).toBe(false); // no capital at all: CompleteExit refuses (1003)
    expect((await at(QUEUED, 2_000_000n, 0n)).closableEmpty).toBe(true);
    expect((await at(QUEUED, 0n, 100_000n)).closableEmpty).toBe(false); // live 0 but cap > 0: the program refuses it (1016)
    expect((await at(DIRECT, 2_000_000n)).closableEmpty).toBe(false);
  });

  it("a ticket with no PV shares is ready even without a batch (the program closes it first)", async () => {
    const r = ticketRow(k(), senior(), await read({ delay: DIRECT, cfg: { grpSeqS: 1n, grpS: { sh: 60_000n, pv: 0n, val: 0n } } }));
    expect([r.status.kind, r.pvShares, r.closableEmpty]).toEqual(["ready", 0n, true]);
  });

  it("close batch at expiry: refused only on a queued vault whose queue pays less than live (1115)", async () => {
    const cfg = { ...open, batchUnlock: 900n };
    expect((await read({ delay: QUEUED, receipt: queuedReceipt(100_000n), cfg })).closable).toBe(false);
    expect((await read({ delay: QUEUED, receipt: queuedReceipt(120_000n), cfg })).closable).toBe(true);
    expect((await read({ delay: DIRECT, cfg })).closable).toBe(true);
  });

  it("close batch: refused (515) while the vault's exit was armed after our request and other such requests wait; every refusal has its reason", async () => {
    // 320 B vault: ammExitEpoch at 304, armedPendingShares at 312; the request's epoch in receipt bytes 4..7 (PercolatorVault `pvCancelHeld`)
    const at = async (epoch: bigint, armed: bigint, stamp: number, cfg: CfgOpts = { ...open, batchUnlock: 900n }) => {
      const c = chain({ delay: QUEUED, receipt: queuedReceipt(120_000n), cfg }), v = Buffer.alloc(320); c.accts.get(VAULT.toBase58())!.data.copy(v); u64(v, 304, epoch); u64(v, 312, armed); c.put(VAULT, PV, v); c.accts.get(RECEIPT.toBase58())!.data.writeUInt32LE(stamp, 4);
      const x = await readTrancheView(c as never, PROGRAM, CFG, { ...expectPins, coreRules: "portfolio-v1" }); return [x.closable, x.closeReason];
    };
    expect(await at(1n, 121n, 0)).toEqual([false, "The batch cannot be closed now: another withdrawal from the vault behind it has to be paid first."]);
    expect(await at(1n, 120n, 0)).toEqual([true, null]); // ours is the only one left
    expect(await at(1n, 121n, 1)).toEqual([true, null]); // asked for after the arm
    expect(await at(0n, 0n, 0)).toEqual([true, null]);
    expect(await at(0n, 0n, 0, { ...open, batchUnlock: 999n })).toEqual([false, expect.stringMatching(/^The batch can be closed once all of it is collected, or in about \d+ s\.$/)]);
    expect(await at(0n, 0n, 0, { batchActive: 0n })).toEqual([false, null]);
  });

  it("collect: optional minimum payout and optional part, in the program's [4, maxShares, minOut] form", async () => {
    for (const delay of [DIRECT, QUEUED]) {
      const v = await read({ delay, cfg: open });
      const row = ticketRow(k(), senior(), v), ctx = earnCtxOf(PROGRAM, v, QUOTE);
      const data = (a: { minOut?: bigint; maxShares?: bigint }) => planCompleteExit(ctx, { owner: user, ticket: row, ...a }).instructions.at(-1)!.data;
      expect([...data({})]).toEqual([4]);
      const both = data({ minOut: 59_400n, maxShares: 60n });
      expect([both.length, both[0], both.readBigUInt64LE(1), both.readBigUInt64LE(9)]).toEqual([17, 4, 60n, 59_400n]);
      const min = data({ minOut: 118_800n });
      expect([min.length, min.readBigUInt64LE(1), min.readBigUInt64LE(9)]).toEqual([17, 0n, 118_800n]);
      const part = data({ maxShares: 60n });
      expect([part.length, part.readBigUInt64LE(1)]).toEqual([9, 60n]);
      expect(() => data({ minOut: -1n })).toThrow(RangeError);
      expect(() => data({ maxShares: -1n })).toThrow(RangeError);
    }
  });

  it("a part-launched junior ticket worth no PV shares: Materialize closes it, no CompleteExit after", async () => {
    const cfg = Buffer.from(cfgBytes({ grpSeqJ: 1n, grpJ: { sh: 1_000n, pv: 0n, val: 0n } })); u64(cfg, 728, 600n);
    const c = chain({ delay: DIRECT }); c.put(CFG, PROGRAM, cfg);
    const v = await readTrancheView(c as never, PROGRAM, CFG, expectPins);
    const row = ticketRow(k(), earn.parseTicket(ticketBytes({ cls: 1, cfg: CFG, owner: user, shares: 1_000n, no: 1n }))!, v);
    expect(planCompleteExit(earnCtxOf(PROGRAM, v, QUOTE), { owner: user, ticket: row }).instructions.map((i) => i.data[0])).toEqual([1, 11]); // ATA (idempotent), Materialize
  });

  it("launched tickets that were never materialised are found and materialised (LaunchBatch refuses 1111 until then)", async () => {
    const c = chain({ delay: DIRECT, cfg: { grpSeqS: 2n, grpSeqJ: 2n, grpS: { sh: 1n, pv: 1n, val: 1n } } });
    const s = k(), j = k();
    c.put(s, PROGRAM, ticketBytes({ cls: 0, cfg: CFG, owner: user, shares: 1n, no: 1n }));
    c.put(j, PROGRAM, ticketBytes({ cls: 1, cfg: CFG, owner: user, shares: 1n, no: 2n }));
    c.put(k(), PROGRAM, ticketBytes({ cls: 0, cfg: CFG, owner: user, shares: 1n, no: 3n })); // not launched
    c.put(k(), PROGRAM, ticketBytes({ cls: 0, state: 1, cfg: CFG, owner: user, shares: 1n, no: 1n })); // done already
    const v = await readTrancheView(c as never, PROGRAM, CFG, expectPins);
    const found = await readUnplacedTickets(c as never, PROGRAM, v);
    expect(found.map((t) => t.address.toBase58()).sort()).toEqual([s, j].map((x) => x.toBase58()).sort());
    const p = planMaterialize(earnCtxOf(PROGRAM, v, QUOTE), { payer: k(), tickets: found });
    const mats = p.instructions.filter((i) => i.programId.equals(PROGRAM));
    expect(mats.map((i) => [i.data[0], i.keys.length]).sort()).toEqual([[11, 3], [11, 3]]); // no group was launched in part: no share account is needed
    expect(p.instructions).toHaveLength(2);
    expect(p.instructions.flatMap((i) => i.keys).filter((x) => x.isSigner)).toEqual([]);
    const none = await read({ delay: DIRECT });
    expect(await readUnplacedTickets({} as never, PROGRAM, none)).toEqual([]); // no read when the cfg has none
  });
  it("a higher-risk group launched in part owes shares back: into the owner's share account if it still is theirs, else into one that is made", async () => {
    const share = (mint: PublicKey, owner: PublicKey, state = 1) => { const b = Buffer.alloc(165); mint.toBuffer().copy(b, 0); owner.toBuffer().copy(b, 32); b[108] = state; return b; };
    const cases = { theirs: null, gone: "ata", given: "fresh", frozen: "fresh" } as const;
    const plan = async (jFill: bigint) => {
      const cfg = Buffer.from(cfgBytes({ grpSeqJ: 9n, grpJ: { sh: 1_000n, pv: 4n, val: 4_000n } })); u64(cfg, 728, jFill);
      const c = chain({ delay: DIRECT }); c.put(CFG, PROGRAM, cfg); const who = new Map<string, { name: string; owner: PublicKey }>();
      for (const [i, name] of Object.keys(cases).entries()) {
        const owner = k(), t = k(), a = getAssociatedTokenAddressSync(JMINT, owner); who.set(t.toBase58(), { name, owner }); c.put(t, PROGRAM, ticketBytes({ cls: 1, cfg: CFG, owner, shares: 250n, no: BigInt(i + 1) }));
        if (name !== "gone") c.put(a, TOKEN_PROGRAM_ID, share(JMINT, name === "given" ? k() : owner, name === "frozen" ? 2 : 1));
      }
      const v = await readTrancheView(c as never, PROGRAM, CFG, expectPins), found = await readUnplacedTickets(c as never, PROGRAM, v);
      return { v, found, who };
    };
    const all = await plan(1_000n); expect(all.found.map((t) => t.back)).toEqual([undefined, undefined, undefined, undefined]); // launched in full
    const { v, found, who } = await plan(600n), payer = k(), ctx = earnCtxOf(PROGRAM, v, QUOTE);
    for (const t of found) {
      const { name, owner } = who.get(t.address.toBase58())!, a = getAssociatedTokenAddressSync(JMINT, owner);
      expect([name, t.back!.make]).toEqual([name, cases[name as keyof typeof cases]]);
      const p = planMaterialize(ctx, { payer, tickets: [t], shareRent: 2_039_280 }), m = p.instructions.at(-1)!;
      expect([p.instructions.length, p.signers.length]).toEqual({ theirs: [1, 0], gone: [2, 0], given: [3, 1], frozen: [3, 1] }[name]);
      const tok = cases[name as keyof typeof cases] === "fresh" ? p.signers[0].publicKey : a; expect(m.keys.map((x) => x.pubkey.toBase58())).toContain(tok.toBase58());
      if (p.signers.length) { // [create the account, make it the ticket owner's]
        const [mk, init] = p.instructions; expect([mk.programId.equals(SystemProgram.programId), mk.keys[0].pubkey.equals(payer), mk.keys[1].pubkey.equals(tok)]).toEqual([true, true, true]);
        expect([init.programId.equals(TOKEN_PROGRAM_ID), init.keys[1].pubkey.equals(JMINT), new PublicKey(init.data.subarray(1, 33)).equals(owner)]).toEqual([true, true, true]);
        expect(() => planMaterialize(ctx, { payer, tickets: [t] })).toThrow(RangeError);
        const two = planMaterialize(ctx, { payer, tickets: [t, { ...t, address: k() }], shareRent: 2_039_280 }); // one new account for all tickets of an owner
        expect([two.instructions.length, two.signers.length]).toEqual([4, 1]); for (const n of [2, 3]) expect(two.instructions[n].keys.map((x) => x.pubkey.toBase58())).toContain(two.signers[0].publicKey.toBase58());
      }
    }
  });
});

describe("a batch that someone else settled (PV Op 9)", () => {
  // one ticket: 60,000 senior shares of a group of 60,000 = 120 PV shares, owed 120,000 atoms. cfg offsets: EarnTranche.lean CfgOff
  const DELAY = 6n, WIN = 6n, CASH = k(), PDA = earn.deriveTranchePda(PROGRAM, CFG)[0], user = k(), T = k();
  const tok = (amount: bigint) => { const b = Buffer.alloc(165); QUOTE.toBuffer().copy(b, 0); PDA.toBuffer().copy(b, 32); u64(b, 64, amount); return b; };
  interface S { recorded?: boolean; ext?: bigint; cash?: bigint; stray?: bigint[]; rem?: bigint; slot?: bigint; seen?: bigint; owed?: bigint; recShares?: bigint; rules?: CoreRules; got?: bigint }
  async function world(o: S = {}) {
    const rules = o.rules ?? "portfolio-v1";
    const rec = o.recorded ?? true, owed = o.owed ?? 120_000n, c = chain({ delay: DELAY, capital: 1_880_000n, total: 1_880n, receipt: { shares: o.recShares ?? 1_880n }, cfg: { grpSeqS: 1n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, exitWindow: WIN,
      ...(rec ? { extActive: o.ext ?? 1n } : { batchActive: 1n, batchUnlock: 900n, tktPv: 120n }) } });
    const b = c.accts.get(CFG.toBase58())!.data; CASH.toBuffer().copy(b, 688);
    if (rec) { u64(b, 600, 1_880n); u64(b, 632, 1n); u64(b, 640, 120n); u64(b, 648, o.got ?? 0n); u64(b, 656, o.rem ?? 0n); u64(b, 664, owed); u64(b, 672, o.seen ?? 990n); } else { u64(b, 592, 1n); u64(b, 600, 2_000n); u64(b, 608, 120n); u64(b, 616, owed); }
    c.put(CASH, TOKEN_PROGRAM_ID, tok(o.cash ?? 0n)); const strays = (o.stray ?? []).map((x) => { const a = k(); c.put(a, TOKEN_PROGRAM_ID, tok(x)); return a; });
    c.put(T, PROGRAM, ticketBytes({ cls: 0, cfg: CFG, owner: user, shares: 60_000n, no: 1n })); c.slot = o.slot ?? 1000n;
    const v = await readTrancheView(c as never, PROGRAM, CFG, { ...expectPins, coreRules: rules }), row = (await readUserEarn(c as never, PROGRAM, v, user, QUOTE)).tickets[0];
    return { v, row, strays };
  }
  const st = (r: { status: unknown }) => { const { kind, owed, full, final } = r.status as { kind: string; owed: bigint; full: boolean; final: boolean }; return [kind, owed, full, final]; };

  it("all of the money is in the cash account: full and final, worth what is owed", async () => {
    const { v, row } = await world({ cash: 120_000n });
    expect([...st(row), row.estimate, row.closableEmpty]).toEqual(["settled", 120_000n, true, true, 120_000n, false]); expect(v.settled!.strays).toEqual([]);
  });
  it("paid to a stray account: worth all of it, because the sweep is part of the collect, before and after a day", async () => {
    for (const slot of [1000n, 990n + 216_001n]) {
      const { v, row, strays } = await world({ stray: [120_000n], slot });
      expect([...st(row), row.estimate, row.closableEmpty]).toEqual(["settled", 120_000n, true, true, 120_000n, false]);
      expect(v.settled!.strays.map((x) => x.key.toBase58())).toEqual([strays[0].toBase58()]);
    }
  });
  it("a dip: less than owed is there. Not full; final only when a week has passed (slot > seen + 1,512,000); a day is not enough (v10)", async () => {
    for (const [slot, final] of [[1000n, false], [990n + 216_001n, false], [990n + 1_512_000n, false], [990n + 1_512_001n, true]] as const)
      expect(st((await world({ cash: 114_000n, slot })).row)).toEqual(["settled", 120_000n, false, final]);
    expect((await world({ cash: 114_000n })).row.estimate).toBe(114_000n);
  });
  it("1/10,000 short is still full and final, one atom more is not", async () => {
    expect(st((await world({ cash: 120_000n - 12n })).row).slice(2)).toEqual([true, true]); expect(st((await world({ cash: 120_000n - 13n })).row).slice(2)).toEqual([false, false]);
  });
  it("nothing there: not closable for nothing until it is final", async () => {
    expect((await world({})).row.closableEmpty).toBe(false); const { row } = await world({ slot: 990n + 1_512_001n }); expect([row.estimate, row.closableEmpty]).toEqual([0n, true]);
  });
  it("more money than owed is not promised, crumbs are not swept, the largest stray goes first", async () => {
    const { v, row, strays } = await world({ cash: 1n, stray: [50_000n, 90_000n, 3n, 4n] });
    expect(row.estimate).toBe(120_000n); expect(v.settled!.strays.map((x) => x.key.toBase58())).toEqual([strays[1].toBase58(), strays[0].toBase58()]);
    // no more accounts than needed: none when the cash account has it all, one when the largest is enough; all of them when even that falls short
    const n = async (o: S) => { const w = await world(o); return [w.v.settled!.strays.length, w.row.estimate]; }, many = [20_000n, 20_000n, 20_000n, 20_000n, 20_000n];
    expect(await n({ cash: 120_000n, stray: many })).toEqual([0, 120_000n]); expect(await n({ cash: 1n, stray: [...many, 119_999n] })).toEqual([1, 120_000n]);
    expect(await n({ cash: 60_000n, stray: many })).toEqual([3, 120_000n]); expect(await n({ cash: 0n, stray: many })).toEqual([5, 100_000n]);
  });
  it("after a loss of 99.99 % what is left is still offered: crumbs are measured against what is there", async () => {
    for (const slot of [1000n, 990n + 216_001n]) {
      const { v, row, strays } = await world({ stray: [11n], slot }); expect([row.estimate, row.closableEmpty, v.settled!.strays.map((x) => x.key.toBase58())]).toEqual([11n, false, [strays[0].toBase58()]]);
      const more = await world({ cash: 0n, stray: [1n, 20_000n, 1n], slot }); expect([more.row.estimate, more.v.settled!.strays.length]).toEqual([20_000n, 1]); // 2 atoms of 20,002: under 1/10,000
    }
  });
  it("settled at the vault but not recorded by the tranche: shown as settled, with the numbers the program will record; no batch can be started meanwhile, and closing takes note of it", async () => {
    const { v, row } = await world({ recorded: false, stray: [120_000n] });
    expect([...st(row), row.estimate]).toEqual(["settled", 120_000n, true, true, 120_000n]); expect([v.settled!.recorded, v.cfg.extSharesRem, v.cfg.batchActive, v.closable, v.closeReason, v.launch.ticketsWaiting]).toEqual([false, 120n, 0n, true, null, false]); // Close batch only takes note of it: the day after which it is final starts then
    // a receipt the program would refuse (1109) is not taken for a settle
    expect((await world({ recorded: false, recShares: 1_881n })).row.status.kind).toBe("ready");
  });
  it("the program before v8 (leg-v1): nobody collects before all of it is in or delay + window has passed (1112); then as it is; nothing is swept after that (1113)", async () => {
    const at = async (o: S) => { const { v, row, strays } = await world({ rules: "leg-v1", ...o }), s = row.status as { full: boolean; final: boolean; payable: boolean; finalAfter: bigint; owed: bigint }; return { s: [s.full, s.final, s.payable], est: row.estimate, owed: s.owed, after: s.finalAfter, empty: row.closableEmpty, sweeps: v.settled!.strays.map((x) => strays.findIndex((y) => y.equals(x.key))) }; };
    expect(await at({ cash: 114_000n })).toEqual({ s: [false, false, false], est: 114_000n, owed: 120_000n, after: 1002n, empty: false, sweeps: [] }); // seen 990 + 6 + 6
    expect(await at({ cash: 114_000n, slot: 1002n })).toMatchObject({ s: [false, false, false] }); expect(await at({ cash: 114_000n, slot: 1003n })).toMatchObject({ s: [false, true, true], est: 114_000n });
    expect(await at({ cash: 120_000n - 1n })).toMatchObject({ s: [true, false, false] }); // no 1/10,000 tolerance
    expect(await at({ slot: 1003n })).toMatchObject({ est: 0n, empty: true }); expect(await at({})).toMatchObject({ est: 0n, empty: false });
    expect(await at({ stray: [50_000n, 70_000n, 9n] })).toMatchObject({ s: [true, true, true], est: 120_000n, sweeps: [1, 0] }); // the third sweep would be refused
    expect(await at({ stray: [50_000n, 40_000n], slot: 1003n })).toMatchObject({ s: [false, true, true], est: 50_000n, sweeps: [0] });
    expect(await at({ ext: 2n, cash: 70_000n, rem: 70_000n, got: 114_000n, stray: [50_000n] })).toMatchObject({ s: [true, true, true], est: 70_000n, sweeps: [] });
    expect(await at({ cash: 130_000n })).toMatchObject({ s: [true, true, true], est: 130_000n }); // it shares out all that is there
    expect((await world({ cash: 114_000n })).row.status).toMatchObject({ full: false, final: false, payable: true, finalAfter: 990n + 1_512_000n });
  });
  it("recordSettle: nothing to record without a receipt, without a queue, while it is still queued, or when it is recorded", () => {
    const c = { extActive: 0n, pvQueued: 5n, recExp: 9n, tktPv: 5n, exitCapExp: 7n, launchedOpen: 2n } as never, q = { shares: 4n, pendingWithdrawShares: 0n } as never;
    expect(recordSettle(c, q, 3n)).toMatchObject({ extActive: 1n, extOpen: 2n, extSharesRem: 5n, extCap: 7n, extSlot: 3n, recExp: 4n, tktPv: 0n, pvQueued: 0n });
    expect([recordSettle(c, null, 3n), recordSettle({ ...(c as object), pvQueued: 0n } as never, q, 3n), recordSettle(c, { shares: 9n, pendingWithdrawShares: 5n } as never, 3n), recordSettle({ ...(c as object), extActive: 1n } as never, q, 3n)]).toEqual([null, null, null, null]);
  });
  it("the short window counts too: final after the later of a week and delay + exit window", () => {
    const c = { extCap: 100n, extCashRem: 0n, extActive: 1n, extSlot: 10n, withdrawDelay: 2_000_000n, exitWindow: 5n, cashTok: CASH } as never;
    expect(settledCash(c, true, [], 2_000_015n)).toMatchObject({ final: false, finalAfter: 2_000_015n }); expect(settledCash(c, true, [], 2_000_016n).final).toBe(true);
  });
  it("collect = [sweep the strays, or record the settle; claim signed by the owner with a minimum]", async () => {
    const plan = async (o: S) => { const { v, row } = await world(o); return planCollectSettled(earnCtxOf(PROGRAM, v, QUOTE), { owner: user, ticket: row, settled: v.settled!, minOut: 118_800n }).instructions; }, ops = async (o: S) => (await plan(o)).filter((i) => i.programId.equals(PROGRAM)).map((i) => i.data[0]);
    expect(await ops({ cash: 120_000n })).toEqual([9]); expect(await ops({ stray: [60_000n, 60_000n] })).toEqual([10, 10, 9]);
    expect(await ops({ recorded: false, cash: 120_000n })).toEqual([7, 9]); expect(await ops({ recorded: false, stray: [120_000n] })).toEqual([10, 9]);
    expect((await plan({ cash: 120_000n })).map((i) => i.programId.equals(PROGRAM))).toEqual([false, true]); // the quote account is made if it is gone
    const claim = (await plan({ stray: [120_000n] })).at(-1)!; expect([claim.data.length, claim.data.readBigUInt64LE(1), claim.keys[2].isSigner, claim.keys[2].pubkey.toBase58()]).toEqual([9, 118_800n, true, user.toBase58()]);
    const { v } = await world({ stray: [5n] }); expect(planSweep(earnCtxOf(PROGRAM, v, QUOTE), [{ key: CASH }]).instructions).toHaveLength(1);
  });
});

describe("what the vault takes now", () => {
  // seniorShares 600,000 worth C = 600,000; juniorShares (cfg 328) 1,400,000 worth 1,400,000; cover 10 % of C
  const view = async (o: Parameters<typeof chain>[0] & { edit?: (b: Buffer) => void } = {}) => { const c = chain({ delay: 0n, ...o }), b = c.accts.get(CFG.toBase58())!.data; u64(b, 328, 1_400_000n); o.edit?.(b); c.slot = 1008n; /* 1008 % 16 = 0: inside the deposit window */ return readTrancheView(c as never, PROGRAM, CFG, { ...expectPins, coreRules: "portfolio-v1" }); };
  it("open trades: no deposit, no request, no collect, with the reason; a flat vault: all of it", async () => {
    const v = await view({ legs: 1 }), ok = await view();
    expect([v.deposit.open, v.exits, exitRefusal(v, 0, 1n)]).toEqual([false, { open: false, reason: EXITS_OPEN_TRADES }, EXITS_OPEN_TRADES]);
    expect([ok.deposit.open, ok.exits, exitRefusal(ok, 0, 1n)]).toEqual([true, { open: true, reason: null }, null]);
  });
  it("worth less than the lower-risk claim: no deposit into either class (1006); at the claim the higher-risk shares are worth 0 (1008)", async () => {
    const low = await view({ capital: 599_999n }), at = await view({ capital: 600_000n });
    expect([depositRefusal(low, 0, 20_000n), depositRefusal(low, 1, 20_000n)]).toEqual([DEPOSIT_CLOSED_IMPAIRED, DEPOSIT_CLOSED_IMPAIRED]);
    expect([at.deposit.open, depositRefusal(at, 1, 20_000n)]).toEqual([true, "These shares are worth nothing now, so none can be bought."]);
  });
  it("a lower-risk deposit has to stay covered (1007), a tiny one buys nothing, the vault's cap counts", async () => {
    const v = await view({ capital: 700_000n }); // junior 100,000 covers a claim of 1,000,000: room for 400,000
    expect([depositRefusal(v, 0, 400_000n), depositRefusal(v, 1, 9_000_000n)]).toEqual([null, null]); expect(depositRefusal(v, 0, 400_001n)).toMatch(/not worth enough to protect/);
    expect(depositRefusal(v, 0, 9_999n)).toMatch(/at least \$0\.01/); expect(depositRefusal({ ...v, vaultCapital: 10n ** 12n, vaultTotalShares: 10n }, 1, 20_000n)).toMatch(/too little/);
    // shares that became coarse because most of them were burned: rounding may cost at most 1 %, in the class and in the vault
    const coarse = { ...v, junior: { ...v.junior, shares: 1_001n, value: 10_000_000_000n } };
    expect(depositRefusal(coarse, 1, 19_900_000n)).toMatch(/rounding would cost/); expect(depositRefusal(coarse, 1, 20_000_000n)).toBeNull(); expect(depositRefusal(coarse, 1, 5_000_000n)).toMatch(/too little/);
    // the vault's own rounding stays in the vault: lost when others own most of it (10 of 1,001 shares are the tranche's), not lost when the tranche owns nearly all of it (1,000 of 1,001)
    const own = (shares: bigint) => ({ ...v, vaultCapital: 10_000_000_000n, vaultTotalShares: 1_001n, receipt: { ...v.receipt!, shares } });
    expect(depositRefusal(own(10n), 1, 19_900_000n)).toMatch(/rounding would cost/); expect(depositRefusal(own(1_000n), 1, 19_900_000n)).toBeNull();
    expect(depositRefusal({ ...v, depositRoom: 19_999n }, 1, 20_000n)).toMatch(/room for less/); expect(v.depositRoom).toBeNull();
  });
  it("a higher-risk request has to leave the cover (1007), counting what is already set aside", async () => {
    const v = await view({ delay: 6n }), none = await view({ delay: 6n, capital: 600_000n }); // 1,400,000 shares worth 1,400,000, 60,000 has to stay
    expect([exitRefusal(v, 1, 1_340_000n), exitRefusal(v, 0, 5n)]).toEqual([null, null]); expect(exitRefusal(v, 1, 1_340_001n)).toMatch(/Ask for fewer/);
    const after = async (supply: bigint, pendJ: bigint) => { const c = chain({ delay: 6n }), b = c.accts.get(CFG.toBase58())!.data; u64(b, 328, 1_400_000n); u64(b, 504, pendJ); c.put(JMINT, TOKEN_PROGRAM_ID, mintBytes(supply)); return readTrancheView(c as never, PROGRAM, CFG, { ...expectPins, coreRules: "portfolio-v1" }); };
    expect(exitRefusal(await after(1_399_000n - 340_001n, 340_001n), 1, 1_000_000n)).toMatch(/Ask for fewer/); expect(exitRefusal(await after(1_399_000n - 340_000n, 340_000n), 1, 1_000_000n)).toBeNull();
    // a holder burned 400,000 of the 1,400,000 at the token program (the cfg still says 1,400,000): the 1,000,000 left are worth 1,400,000, and 1,340,000 of value may go: 957,143 shares are worth 1,340,000 (rounded down), one more is too many
    const burnt = await after(999_000n, 0n); expect([burnt.cfg.juniorShares, burnt.junior.shares]).toEqual([1_400_000n, 1_000_000n]);
    expect(exitRefusal(burnt, 1, 957_143n)).toBeNull(); expect(exitRefusal(burnt, 1, 957_144n)).toMatch(/Ask for fewer/); expect(exitRefusal(none, 1, 1n)).toMatch(/cannot be withdrawn now: they are worth too little/); expect(exitRefusal(none, 0, 1n)).toBeNull();
  });
  it("higher-risk shares that cannot leave: one start takes note of it (then they can be cancelled), after that Start is off with the reason", async () => {
    // claim 600,000, cover 1,000 bps = 60,000. The value falls to 655,000: the higher-risk shares are worth 55,000, so none may leave
    const at = async (cfg: CfgOpts, capital: bigint) => (await view({ cfg, capital, delay: 6n })).launch;
    const first = await at({ pendJ: 200_000n }, 655_000n); expect([first.ticketsWaiting, first.reason]).toEqual([true, expect.stringMatching(/would take none of the higher-risk shares.*After it they can be cancelled/)]);
    const again = await at({ pendJ: 200_000n, skip: 9n }, 655_000n); expect([again.ticketsWaiting, again.reason]).toEqual([false, expect.stringMatching(/cannot leave now.*can be cancelled/)]);
    for (const [cfg, cap] of [[{ pendJ: 200_000n, skip: 9n }, 2_000_000n], [{ pendJ: 200_000n, skip: 9n, pendS: 5_000n }, 655_000n]] as [CfgOpts, bigint][]) { const l = await at(cfg, cap); expect([l.ticketsWaiting, l.reason]).toEqual([true, null]); } // room again; a lower-risk withdrawal goes
    const ride = await at({ pendJ: 200_000n, skip: 9n, tktPv: 5n }, 655_000n); expect([ride.ticketsWaiting, ride.reason]).toEqual([true, again.reason]); // a withdrawal of the last batch goes, these stay
  });
  it("a closed trade whose gain is not paid yet counts as an open one (the program says 1114)", async () => {
    const c = chain({ delay: 0n }); u64(c.accts.get(PFL.toBase58())!.data, 144 + 104 * 3 + 64, 7n); const v = await readTrancheView(c as never, PROGRAM, CFG, expectPins); expect([v.vaultLegs, v.deposit.open, v.exits.open]).toEqual([1, false, false]);
  });
  it("deposit: what it mints and leaves, and the floor taken from it", async () => {
    // 2,000 vault shares over 2,000,000: 25,500 USDC atoms buy 25 of them, which are then worth 25 * 2,025,500 / 2,025 = 25,006 (all vault shares are the tranche's, so its value grows by all 25,500)
    const v = await view({ delay: 0n }), o = depositOutcome(v, 0, 25_500n); expect([o.shares, o.navPost]).toEqual([25_500n, 2_025_500n]); expect(minSharesNow(v, 0, 25_500n)).toBe(25_245n);
    // half of the vault is somebody else's: they get half of what the rounding loses
    const half = { ...v, receipt: { ...v.receipt!, shares: 1_000n }, nav: 1_000_000n, claim: 600_000n, junior: { ...v.junior, value: 400_000n } }; expect(depositOutcome(half, 0, 25_500n).navPost).toBe((1_025n * 2_025_500n) / 2_025n); expect(() => minSharesNow(v, 0, 1n, 10_001n)).toThrow(/slippageBps/);
  });
  it("a batch can be started only without another one open (1010), with money in the vault, and with more in it than dust (1105)", async () => {
    const w = async (cfg: CfgOpts, capital = 2_000_000n) => (await view({ cfg, capital, delay: 6n })).launch.ticketsWaiting;
    expect(await w({ pendS: 1_100n })).toBe(true); expect(await w({ pendS: 900n })).toBe(false); // one vault share is worth 1,000 atoms
    expect(await w({ pendS: 1_100n, batchActive: 1n, batchUnlock: 1100n })).toBe(false); expect(await w({ pendS: 1_100n }, 0n)).toBe(false);
    expect(await w({ pendJ: 1_100n })).toBe(true); expect(await w({ tktPv: 5n })).toBe(true); expect(await w({})).toBe(false);
  });
});

describe("tokens in any account of the wallet", () => {
  const user = k(), tok = (mint: PublicKey, amount: bigint, owner = user, state = 1) => { const b = Buffer.alloc(165); mint.toBuffer().copy(b, 0); owner.toBuffer().copy(b, 32); u64(b, 64, amount); b[108] = state; return b; };
  it("shares and USDC in other accounts of the wallet count; frozen accounts and those of others do not", async () => {
    const c = chain({ delay: 0n }), v = await readTrancheView(c as never, PROGRAM, CFG, expectPins), other = k(), main = getAssociatedTokenAddressSync(SMINT, user);
    c.put(main, TOKEN_PROGRAM_ID, tok(SMINT, 5n)); c.put(other, TOKEN_PROGRAM_ID, tok(SMINT, 100n)); c.put(k(), TOKEN_PROGRAM_ID, tok(QUOTE, 7n)); c.put(k(), TOKEN_PROGRAM_ID, tok(SMINT, 1_000n, user, 2)); c.put(k(), TOKEN_PROGRAM_ID, tok(SMINT, 1_000n, k()));
    const u = await readUserEarn(c as never, PROGRAM, v, user, QUOTE); expect([u.seniorShares, u.juniorShares, u.quoteBalance]).toEqual([105n, 0n, 7n]);
    expect(u.accounts.senior.map((a) => [a.key.toBase58(), a.amount, a.main])).toEqual([[other.toBase58(), 100n, false], [main.toBase58(), 5n, true]]);
    const ctx = earnCtxOf(PROGRAM, v, QUOTE), p = planRequestExit(ctx, { user, cls: 0, shares: 103n, ticket: Keypair.generate(), ticketRent: 1, from: u.accounts.senior });
    expect([p.instructions.length, p.instructions[0]!.keys.slice(0, 2).map((x) => x.pubkey.toBase58()), p.instructions[0]!.data.readBigUInt64LE(1)]).toEqual([3, [main.toBase58(), other.toBase58()], 3n]);
    expect(planRequestExit(ctx, { user, cls: 0, shares: 5n, ticket: Keypair.generate(), ticketRent: 1, from: u.accounts.senior }).instructions).toHaveLength(2); // the usual account has enough
  });
  it("one transaction empties at most seven accounts: more is said, not sent", () => {
    const A = (n: number): OwnAccount[] => Array.from({ length: n }, (_, i) => ({ key: k(), amount: 10n, main: i === 0 }));
    expect(reachOf(A(9))).toBe(70n); expect(planGather(user, A(9), 70n).instructions).toHaveLength(6); expect(() => planGather(user, A(9), 71n)).toThrow(TOO_SPREAD); expect(() => planGather(user, [], 1n)).toThrow(/nothing to take/);
  });
});

describe("owners who never collect", () => {
  // two lower-risk withdrawals of 30,000 shares in a batch of 60,000 = 120 vault shares
  const A = k(), B = k(), payer = k(), DELAY = 6n, CASH = k(), PDA = earn.deriveTranchePda(PROGRAM, CFG)[0];
  const tok = (mint: PublicKey, owner: PublicKey, amount: bigint) => { const b = Buffer.alloc(165); mint.toBuffer().copy(b, 0); owner.toBuffer().copy(b, 32); u64(b, 64, amount); b[108] = 1; return b; };
  async function world(o: { settled?: boolean; slot?: bigint; cash?: bigint; pendS?: bigint; cap?: bigint; rules?: CoreRules; legs?: number }) {
    const st = o.settled ?? true, c = chain({ delay: DELAY, legs: o.legs, capital: 1_880_000n, total: 1_880n, receipt: st ? { shares: 1_880n } : { shares: 1_880n, pend: 120n, cap: o.cap ?? 100_000n }, cfg: { grpSeqS: 2n, seq: 3n, pendS: o.pendS ?? 0n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, ...(st ? { extActive: 1n } : { batchActive: 1n, batchUnlock: 900n, batchEligible: 1n, tktPv: 120n }) } });
    const b = c.accts.get(CFG.toBase58())!.data; CASH.toBuffer().copy(b, 688); if (st) { u64(b, 600, 1_880n); u64(b, 632, 2n); u64(b, 640, 120n); u64(b, 664, 120_000n); u64(b, 672, 990n); }
    c.put(CASH, TOKEN_PROGRAM_ID, tok(QUOTE, PDA, o.cash ?? 120_000n)); c.slot = o.slot ?? 1_000n; [A, B].forEach((owner, i) => c.put(k(), PROGRAM, ticketBytes({ cls: 0, cfg: CFG, owner, shares: 30_000n, no: BigInt(i + 1) })));
    c.put(getAssociatedTokenAddressSync(QUOTE, A), TOKEN_PROGRAM_ID, tok(QUOTE, k(), 0n)); // A gave the USDC account away; B has none
    return { c, v: await readTrancheView(c as never, PROGRAM, CFG, { ...expectPins, coreRules: o.rules ?? "portfolio-v1" }) };
  }
  it("a settled batch stands before the next one: once it is final whoever starts pays its owners, each into an account of their own", async () => {
    const { c, v } = await world({ pendS: 50_000n }); expect(v.launch).toMatchObject({ ticketsWaiting: true, payFirst: true, reason: null });
    const open = await readOpenTickets(c as never, PROGRAM, v), by = (o: PublicKey) => open.find((x) => x.ticket.owner.equals(o))!; expect([open.length, by(A).pay.make, by(B).pay.make]).toEqual([2, "fresh", "ata"]);
    const ctx = earnCtxOf(PROGRAM, v, QUOTE), p = planPayOwners(ctx, { payer, tickets: [by(A), by(B)], settled: v.settled, shareRent: 9 }), ix = p.instructions; expect(p.signers).toHaveLength(1);
    expect(ix.map((i) => (i.programId.equals(PROGRAM) ? `earn ${i.data[0]}` : i.programId.toBase58().slice(0, 5)))).toEqual(["11111", "Token", "earn 7", "AToke", "earn 7"].map((x) => (x === "earn 7" ? `earn ${planClaimSettled(ctx, { owner: A, ticket: by(A).address }).instructions[0]!.data[0]}` : x)));
    expect(new PublicKey(ix[1]!.data.subarray(1, 33)).equals(A)).toBe(true); expect(ix[2]!.keys.some((x) => x.pubkey.equals(p.signers[0]!.publicKey))).toBe(true); expect(ix[4]!.keys.some((x) => x.pubkey.equals(getAssociatedTokenAddressSync(QUOTE, B)))).toBe(true);
    expect(ix.flatMap((i) => i.keys).filter((x) => x.isSigner).every((x) => x.pubkey.equals(payer) || x.pubkey.equals(p.signers[0]!.publicKey))).toBe(true); // no owner signs
    expect(() => planPayOwners(ctx, { payer, tickets: [by(A)], settled: v.settled })).toThrow(/shareRent/);
  });
  it("while part of its money is missing nothing can be started, and the screen gets the time; nothing waits: nothing is said; open trades: not now", async () => {
    const { v } = await world({ pendS: 50_000n, cash: 60_000n }); expect(v.launch).toMatchObject({ ticketsWaiting: false, payFirst: false, reason: expect.stringMatching(/part of its money is missing.*in about/) });
    expect((await world({ pendS: 50_000n, cash: 60_000n, slot: 990n + 1_512_001n })).v.launch.payFirst).toBe(true); expect((await world({})).v.launch).toMatchObject({ ticketsWaiting: false, payFirst: false, reason: null }); expect((await world({ pendS: 50_000n, legs: 1 })).v.launch.payFirst).toBe(false);
  });
  it("a batch past its time that cannot be closed (1115): settled as a whole on the upgraded vault, paid one by one on today's, and neither while it can still be collected", async () => {
    const late = { settled: false, slot: 907n }; for (const [rules, how] of [["portfolio-v1", "settle"], ["leg-v1", "pay"]] as const) { const { v } = await world({ ...late, rules }); expect([v.closable, v.overdue, v.closeReason]).toEqual([false, how, expect.stringMatching(/price was fixed/)]); }
    expect((await world({ ...late, slot: 906n })).v.overdue).toBeNull(); expect((await world({ ...late, legs: 1 })).v.overdue).toBeNull(); const ok = (await world({ ...late, cap: 200_000n })).v; expect([ok.closable, ok.overdue]).toEqual([true, null]);
    const { c, v } = await world({ ...late, rules: "leg-v1" }), ctx = earnCtxOf(PROGRAM, v, QUOTE), open = await readOpenTickets(c as never, PROGRAM, v), p = planPayOwners(ctx, { payer, tickets: open.filter((x) => x.ticket.owner.equals(B)), settled: null });
    const own = planCompleteExit(ctx, { owner: B, ticket: open.find((x) => x.ticket.owner.equals(B))!.row }).instructions.at(-1)!; expect([p.instructions.at(-1)!.data[0], p.instructions.at(-1)!.keys.find((x) => x.pubkey.equals(B))!.isSigner]).toEqual([own.data[0], false]);
    const s = planSettleQueue(ctx).instructions; expect([s[0]!.programId.equals(PV), s[0]!.data[0], s[0]!.keys.some((x) => x.pubkey.equals(CASH)), s[1]!.programId.equals(PROGRAM)]).toEqual([true, 9, true, true]);
  });
});

describe("paying absent owners until the batch can be closed (today's programs)", () => {
  type V = Parameters<typeof payUntilClosable>[0]; type G = { sh: bigint; pv: bigint };
  /** a batch as the program keeps it: class groups not split yet (state 0 tickets), tickets that are placed (state 1), the vault's queue */
  interface B { groups: [G, G]; pend: bigint; fixed: bigint; cap: bigint; T: bigint }
  interface K { cls: number; no: bigint; shares: bigint; state: number; pvShares: bigint }
  /** the program's own rules, written from EarnTranche.lean (`matU`, `materialize`, `strangerMayPay`, `completeGate`, the 1115 check of CloseBatch), not from the client: null = refused */
  const complete = (b: B, t: K): B | null => {
    const groups = b.groups.map((g) => ({ ...g })) as [G, G], g = groups[t.cls]!; let x = t.pvShares;
    if (t.state === 0) { if (g.sh === 0n || t.shares > g.sh) return null; x = t.shares === g.sh ? g.pv : (t.shares * g.pv) / g.sh; g.sh -= t.shares; g.pv -= x; }
    if (x === 0n) return { ...b, groups };
    if (x > b.pend) return null; const live = (x * b.cap) / b.T, lim = (x * b.fixed) / b.pend; if (lim > live) return null; // a stranger pays the fixed price in full or not at all; 0 only where the fixed price is 0
    return { groups, pend: b.pend - x, fixed: b.fixed - lim, cap: b.cap - lim, T: b.T - x };
  };
  const closes = (b: B) => b.pend === 0n || b.fixed >= (b.pend * b.cap) / b.T;
  const view = (b: B) => ({ cfg: { grpS: { ...b.groups[0], val: 0n }, grpJ: { ...b.groups[1], val: 0n } }, receipt: { shares: b.T, pendingWithdrawShares: b.pend, exitCapPayout: b.fixed }, vaultCapital: b.cap, vaultTotalShares: b.T }) as unknown as V;
  /** as `readOpenTickets` gives them: every ticket's vault shares from the group as it is now */
  const read = (b: B, t: K) => { const g = b.groups[t.cls]!; return { row: { pvShares: t.state ? t.pvShares : t.shares === g.sh ? g.pv : (t.shares * g.pv) / g.sh }, ticket: { ticketNo: t.no, shares: t.shares, cls: t.cls, state: t.state, pvShares: t.pvShares } } as never; };
  const rng = (seed: number) => { let x = seed; return (n: number) => { x = (x * 48271) % 2147483647; return x % n; }; };
  /** share requests, a start of the batch at some price of a vault share, and then a small gain */
  const batch = (rnd: (n: number) => number): { b: B; L: K[] } => {
    const size = () => BigInt(1 + [() => rnd(60), () => rnd(4_000), () => rnd(900_000), () => rnd(2_000_000_000)][rnd(4)]!()), L: K[] = Array.from({ length: 1 + rnd(6) }, (_, n) => ({ cls: rnd(4) === 0 ? 1 : 0, no: BigInt(n + 1), shares: size(), state: 0, pvShares: 0n }));
    const price = [1_000_000n, 1_000_001n, 1_030_000n, 1_300_000n, 2_600_000n, 6_860_000n, 90_000_000n][rnd(7)]!, groups = [0, 1].map((c) => { const sh = L.filter((t) => t.cls === c).reduce((n, t) => n + t.shares, 0n); return { sh, pv: (sh * 1_000_000n) / price }; }) as [G, G];
    const pend = groups[0].pv + groups[1].pv, T = pend + 1_000n + BigInt(rnd(2_000_000_000)), cap0 = (T * price) / 1_000_000n, fixed = (pend * cap0) / T, cap = cap0 + (cap0 * BigInt([1, 1, 2, 10, 100, 300][rnd(6)]!)) / 10_000n;
    let b: B = { groups, pend, fixed, cap, T }; const some = L.filter(() => rnd(4) === 0); // some are placed already
    for (const t of some) { const g = b.groups[t.cls]!; t.pvShares = t.shares === g.sh ? g.pv : (t.shares * g.pv) / g.sh; t.state = 1; b = { ...b, groups: b.groups.map((q, c) => (c === t.cls ? { sh: q.sh - t.shares, pv: q.pv - t.pvShares } : q)) as [G, G] }; }
    return { b, L };
  };
  it("every payment is one the program takes from a stranger, and the batch closes after the last: 40,000 random batches from share requests on, tiny withdrawals among them", () => {
    const rnd = rng(7); let early = 0, open = 0, snapshot = 0, naive = 0;
    for (let k = 0; k < 40_000; k++) {
      const { b, L } = batch(rnd), tickets = L.map((t) => read(b, t)) as Parameters<typeof payUntilClosable>[1], out = payUntilClosable(view(b), tickets); if (closes(b)) { expect(out).toHaveLength(0); continue; } open++;
      let s: B | null = b; const say = () => JSON.stringify({ k, b, L, out: out.map((x) => [x.ticket.ticketNo, x.row.pvShares]) }, (_q, x) => (typeof x === "bigint" ? String(x) : x));
      for (const x of out) { if (!s || closes(s)) throw new Error("one too many: " + say()); const was: B = s, t = L.find((y) => y.no === x.ticket.ticketNo)!; s = complete(was, t); if (!s) throw new Error("refused: " + say()); if (was.pend - s.pend !== x.row.pvShares) throw new Error("another share count: " + say()); }
      if (!s || !closes(s)) throw new Error("does not close: " + say());
      if (out.length < L.length) early++; if (out.some((x) => x.row.pvShares !== (tickets.find((y) => y.ticket.ticketNo === x.ticket.ticketNo)!).row.pvShares)) snapshot++;
      let q: B | null = b; for (const t of L) if (q) q = complete(q, t); if (!q) naive++;
    }
    expect([open > 10_000, early > 1_000, snapshot > 100, naive > 100]).toEqual([true, true, true, true]); // the hard cases are among them: share counts that differ from the read, and batches where paying everybody in turn is refused
  }, 120_000);
  it("a group of three: the last withdrawal holds one share more than the read said (round 8)", () => {
    const b: B = { groups: [{ sh: 100n, pv: 7n }, { sh: 0n, pv: 0n }], pend: 7n, fixed: 700n, cap: 1_005n * 7n, T: 70n }, t = (no: bigint, shares: bigint): K => ({ cls: 0, no, shares, state: 0, pvShares: 0n }), L = [t(1n, 60n), t(2n, 20n), t(3n, 20n)];
    expect(L.map((x) => (read(b, x) as { row: { pvShares: bigint } }).row.pvShares)).toEqual([4n, 1n, 1n]); // 6 of 7
    const out = payUntilClosable({ ...view(b), vaultCapital: 7_140n } as V, L.map((x) => read(b, x))); expect(out.map((x) => x.row.pvShares)).toEqual([4n, 1n, 2n]);
  });
  it("nothing to pay: a batch that can be closed, no batch; only withdrawals that look like 0 shares: the last one gets the rest", () => {
    const g0 = { sh: 0n, pv: 0n }, one: K = { cls: 0, no: 1n, shares: 9n, state: 1, pvShares: 10n }; const b: B = { groups: [g0, g0], pend: 10n, fixed: 100n, cap: 1_000n, T: 100n };
    expect(payUntilClosable(view(b), [read(b, one)])).toEqual([]); expect(payUntilClosable({ ...view({ ...b, pend: 0n }), receipt: null }, [read(b, one)])).toEqual([]);
    const d: B = { groups: [{ sh: 28n, pv: 1n }, g0], pend: 1n, fixed: 6n, cap: 700n, T: 100n }, L: K[] = [25n, 3n].map((shares, n) => ({ cls: 0, no: BigInt(n + 1), shares, state: 0, pvShares: 0n }));
    expect(payUntilClosable(view(d), L.map((t) => read(d, t))).map((x) => [x.ticket.ticketNo, x.row.pvShares])).toEqual([[1n, 0n], [2n, 1n]]);
  });
});
describe("a wallet whose usual account takes no payment", () => {
  const user = k(), tok = (mint: PublicKey, owner = user, state = 1, amount = 0n) => { const b = Buffer.alloc(165); mint.toBuffer().copy(b, 0); owner.toBuffer().copy(b, 32); u64(b, 64, amount); b[108] = state; return b; }, ata = (m: PublicKey) => getAssociatedTokenAddressSync(m, user);
  const intoOf = async (put: (c: ReturnType<typeof chain>) => void) => { const c = chain({ delay: 0n }); put(c); return (await readUserEarn(c as never, PROGRAM, await readTrancheView(c as never, PROGRAM, CFG, expectPins), user, QUOTE)).into; };
  it("given away or frozen: another account of the wallet, or a new one; gone, or only SOL on it: the usual one, made", async () => {
    const other = k(); expect((await intoOf(() => {})).quote).toEqual({ ata: ata(QUOTE), make: "ata" }); expect((await intoOf((c) => c.put(ata(QUOTE), SystemProgram.programId, Buffer.alloc(0)))).quote.make).toBe("ata");
    for (const bad of [tok(QUOTE, k()), tok(QUOTE, user, 2)]) { expect((await intoOf((c) => c.put(ata(QUOTE), TOKEN_PROGRAM_ID, bad))).quote).toEqual({ ata: ata(QUOTE), make: "fresh" }); expect((await intoOf((c) => { c.put(ata(QUOTE), TOKEN_PROGRAM_ID, bad); c.put(other, TOKEN_PROGRAM_ID, tok(QUOTE)); })).quote).toEqual({ ata: other, make: null }); }
  });
  it("cancel and collect go into them: shares and money each into an account of the wallet, new ones signed for and paid by the wallet", async () => {
    const v = await readTrancheView(chain({ delay: 0n, cfg: { grpSeqJ: 1n, grpJ: { sh: 60_000n, pv: 60n, val: 30_000n }, batchActive: 1n, batchUnlock: 900n, tktPv: 60n } }) as never, PROGRAM, CFG, expectPins), ctx = earnCtxOf(PROGRAM, v, QUOTE), fresh = { ata: ata(QUOTE), make: "fresh" as const };
    const into = { senior: fresh, junior: fresh, quote: fresh }, row = { address: k(), ticket: earn.parseTicket(ticketBytes({ cls: 1, cfg: CFG, owner: user, shares: 60_000n, no: 1n }))!, launched: true, pvShares: 30n, returning: 30_000n } as never;
    const ends = (p: { instructions: { programId: PublicKey; keys: { pubkey: PublicKey }[]; data: Buffer }[]; signers: Keypair[] }) => p.signers.map((x) => p.instructions.filter((i) => i.programId.equals(PROGRAM) && i.keys.some((y) => y.pubkey.equals(x.publicKey))).length);
    const cancel = planCancelExit(ctx, { user, ticket: k(), cls: 0, into, shareRent: 9 }); expect([cancel.instructions.length, ends(cancel)]).toEqual([3, [1]]); expect(new PublicKey(cancel.instructions[1]!.data.subarray(1, 33)).equals(user)).toBe(true);
    const st = { cash: 5n, owed: 5n, strays: [], recorded: true, final: true, finalAfter: 0n } as never, settled = planCollectSettled(ctx, { owner: user, ticket: row, settled: st, minOut: 1n, into, shareRent: 9 }); expect(ends(settled)).toEqual([1, 1]);
    expect(() => planCollectSettled(ctx, { owner: user, ticket: row, settled: st, minOut: 1n, into })).toThrow(/shareRent/);
    const have = k(), p = planCancelExit(ctx, { user, ticket: k(), cls: 1, into: { ...into, junior: { ata: have, make: null } } }); expect([p.instructions.length, p.signers.length, p.instructions[0]!.keys.some((x) => x.pubkey.equals(have))]).toEqual([1, 0, true]);
  });
  it("a request is refused when the vault's steps would eat more than 1 % and a cent of it; tiny ones and ordinary vaults are not touched", async () => {
    const v = await readTrancheView(chain({ delay: 0n }) as never, PROGRAM, CFG, expectPins), a = (value: bigint, T: bigint, cap: bigint) => exitRefusal({ ...v, exits: { open: true, reason: null }, senior: { ...v.senior, shares: 10_000_000_000n, value: 10_000_000_000n }, vaultTotalShares: T, vaultCapital: cap } as never, 0, value);
    expect(a(900_000n, 10_300n, 10_300_000_000n)).toMatch(/steps of about \$1\.00.*lose about \$0\.90/); expect(a(1_990_000n, 10_300n, 10_300_000_000n)).toMatch(/\$0\.99/); expect(a(200_000_000n, 10_300n, 10_300_000_000n)).toBeNull(); expect(a(9_000n, 10_300n, 10_300_000_000n)).toBeNull(); expect(a(900_000n, 10_300_000_000n, 11_300_000_000n)).toBeNull();
  });
});

describe("what a ticket row offers", () => {
  const at = async (o: { cfg?: CfgOpts; capital?: bigint; delay?: bigint; rules?: CoreRules; slot?: bigint; edit?: (b: Buffer) => void }, t: Buffer) => {
    const c = chain({ delay: o.delay ?? 0n, capital: o.capital, cfg: o.cfg }); o.edit?.(c.accts.get(CFG.toBase58())!.data); c.slot = o.slot ?? 1000n;
    return ticketRow(k(), earn.parseTicket(t)!, await readTrancheView(c as never, PROGRAM, CFG, { ...expectPins, coreRules: o.rules ?? "portfolio-v1" }));
  };
  const open = { grpSeqS: 1n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, batchActive: 1n, batchUnlock: 900n, tktPv: 120n }, sen = (no: bigint) => ticketBytes({ cls: 0, cfg: CFG, owner: k(), shares: 60_000n, no });
  it("closing for nothing: not from a vault with no capital (1003), and not without a delay on the program before v8", async () => {
    // direct (v10): 60,000 of 600,000 lower-risk shares of a value of 1 atom = 0; a launched one, 120 of 2,000 PV shares on 10 atoms = 0
    expect((await at({ capital: 1n }, sen(1n))).closableEmpty).toBe(true); expect((await at({ capital: 0n }, sen(1n))).closableEmpty).toBe(false);
    expect((await at({ cfg: open, capital: 10n, rules: "leg-v1" }, sen(1n))).closableEmpty).toBe(false);
  });
  it("a ready ticket is blocked while the vault holds open trades, unless there is nothing left to pay", async () => {
    const c = chain({ delay: 6n, legs: 1, cfg: open }); c.slot = 1000n; const v = await readTrancheView(c as never, PROGRAM, CFG, { ...expectPins, coreRules: "portfolio-v1" }), row = ticketRow(k(), earn.parseTicket(sen(1n))!, v);
    expect([row.status.kind, row.blocked, row.closableEmpty, ticketRow(k(), earn.parseTicket(sen(1n))!, { ...v, vaultCapital: 10n }).closableEmpty]).toEqual(["ready", EXITS_OPEN_TRADES, false, false]);
    const dust = ticketRow(k(), earn.parseTicket(ticketBytes({ cls: 0, cfg: CFG, owner: k(), shares: 1n, no: 1n }))!, v); expect([dust.pvShares, dust.blocked, dust.closableEmpty]).toEqual([0n, null, true]);
    expect((await at({ cfg: open, delay: 6n }, sen(1n))).blocked).toBeNull();
  });
  it("cancel: a waiting senior ticket, a junior one only after a batch passed it over (jSkipSeq), never in the slot of the request, never once launched", async () => {
    const jun = (no: bigint, req = 0n) => { const b = ticketBytes({ cls: 1, cfg: CFG, owner: k(), shares: 5n, no }); u64(b, 96, req); return b; }, skip = (n: bigint) => (b: Buffer) => u64(b, 680, n);
    expect((await at({}, sen(3n))).cancelable).toBe(true); expect((await at({ edit: skip(2n) }, jun(3n))).cancelable).toBe(false); expect((await at({ edit: skip(3n) }, jun(3n))).cancelable).toBe(true);
    expect((await at({ edit: skip(3n), slot: 1000n }, jun(3n, 1000n))).cancelable).toBe(false); expect((await at({ cfg: open }, sen(1n))).cancelable).toBe(false);
  });
  it("a junior group launched only in part: the rest of the shares is shown as coming back", async () => {
    const t = ticketBytes({ cls: 1, cfg: CFG, owner: k(), shares: 1_000_000n, no: 1n }), cfg = { grpSeqJ: 1n, grpJ: { sh: 1_000_000n, pv: 5n, val: 5_000n }, batchActive: 1n, batchUnlock: 900n, tktPv: 5n };
    expect((await at({ cfg, edit: (b) => u64(b, 728, 5_000n) }, t)).returning).toBe(995_000n); expect((await at({ cfg, edit: (b) => u64(b, 728, 1_000_000n) }, t)).returning).toBe(0n);
    expect((await at({ cfg }, sen(9n))).returning).toBe(0n);
  });
});

// ------------------------------------------------------------------------------------------------ program v10: a vault without a delay, no batches
describe("program v10: direct tranches", () => {
  const user = k();
  // 2,000 vault shares over 2,000,000 atoms; lower-risk 600,000 shares worth 600,000; higher-risk 1,400,000 worth 1,400,000; cover 10 % = 60,000; wait 6 slots
  interface O { capital?: bigint; delay?: bigint; rules?: CoreRules; slot?: bigint; legs?: number; cfg?: CfgOpts; lockup?: bigint; lastDeposit?: bigint }
  async function world(o: O = {}) {
    const c = chain({ delay: o.delay ?? 0n, capital: o.capital, legs: o.legs, cfg: o.cfg }); c.slot = o.slot ?? 1000n;
    u64(c.accts.get(VAULT.toBase58())!.data, PvOff.lockupSlots, o.lockup ?? 0n); u64(c.accts.get(RECEIPT.toBase58())!.data, PvRecOff.lastDepositSlot, o.lastDeposit ?? 0n);
    return readTrancheView(c as never, PROGRAM, CFG, { ...expectPins, coreRules: "rules" in o ? o.rules : "portfolio-v1" });
  }
  const tkt = (cls: number, shares: bigint, req = 900n, no = 1n) => { const b = ticketBytes({ cls, cfg: CFG, owner: user, shares, no }); u64(b, 96, req); return earn.parseTicket(b)!; };

  it("direct = portfolio-v1 and a vault without a delay, nothing else", async () => {
    expect([(await world()).direct, (await world({ delay: 6n })).direct, (await world({ rules: "leg-v1" })).direct, (await world({ rules: undefined })).direct]).toEqual([true, false, false, false]);
    expect([isDirect("portfolio-v1", 0n), isDirect("portfolio-v1", 1n), isDirect("leg-v1", 0n), isDirect(undefined, 0n)]).toEqual([true, false, false, false]);
  });
  it("no cover check when a higher-risk withdrawal is asked for; still one on a vault with a delay and on leg-v1", async () => {
    expect(exitRefusal(await world(), 1, 1_390_000n)).toBeNull();
    for (const o of [{ delay: 6n }, { rules: "leg-v1" as const }]) expect(exitRefusal(await world(o), 1, 1_390_000n)).toMatch(/Ask for fewer/);
  });
  it("set aside until the request's slot + the tranche's delay, then ready; no batch, no deadline", async () => {
    const t = tkt(0, 60_000n, 998n);
    const early = ticketRow(k(), t, await world({ slot: 1003n }));
    expect([early.status, early.estimate, early.launched, early.collectBySlot, early.pvShares, early.closableEmpty]).toEqual([{ kind: "set-aside", readySlot: 1004n, slotsLeft: 1n }, 60_000n, false, null, 0n, false]);
    expect(ticketRow(k(), t, await world({ slot: 1004n })).status).toEqual({ kind: "ready" });
  });
  it("after a deposit the vault pays nothing for its lockup (501): ready only then; a ticket worth 0 needs no payment", async () => {
    const t = tkt(0, 60_000n, 990n);
    expect(ticketRow(k(), t, await world({ lockup: 10n, lastDeposit: 995n })).status).toEqual({ kind: "set-aside", readySlot: 1005n, slotsLeft: 5n });
    expect(ticketRow(k(), t, await world({ lockup: 10n, lastDeposit: 990n })).status.kind).toBe("ready");
    expect(ticketRow(k(), t, await world({ capital: 1n, lockup: 10n, lastDeposit: 995n })).status.kind).toBe("ready");
  });
  it("pays the class value of the tranche shares in whole vault shares, at the price after the claim bump", async () => {
    const paid = async (shares: bigint, capital?: bigint) => ticketRow(k(), tkt(0, shares), await world({ capital })).direct;
    expect(await paid(60_000n)).toEqual({ collectShares: 60_000n, collectEstimate: 60_000n, held: null });
    expect((await paid(60_500n))!.collectEstimate).toBe(60_000n); // 60.5 vault shares of 1,000 atoms: 60
    // gain 200,000: claim 618,000; 60,000 shares are worth 61,800 = 56 vault shares of 1,100 atoms
    expect((await paid(60_000n, 2_200_000n))!.collectEstimate).toBe(61_600n);
  });
  it("collect data: [4, maxShares in TRANCHE shares, minOut], signed by the owner, no batch or materialize step", async () => {
    const v = await world(), row = ticketRow(k(), tkt(1, 1_390_000n), v), p = planCompleteExit(earnCtxOf(PROGRAM, v, QUOTE), { owner: user, ticket: row, maxShares: row.direct!.collectShares, minOut: 1_300_000n });
    const ix = p.instructions.filter((i) => i.programId.equals(PROGRAM));
    expect([ix.length, ix[0]!.data.length, ix[0]!.data[0], ix[0]!.data.readBigUInt64LE(1), ix[0]!.data.readBigUInt64LE(9), ix[0]!.keys[2]!.isSigner]).toEqual([1, 17, 4, 1_339_999n, 1_300_000n, true]);
  });
  it("a higher-risk ticket is collected as far as the cover lets it, with a margin; what the program would take, checked by its own rule", async () => {
    // 60,000 + margin (6 + 2) has to stay higher-risk: at most 1,339 of the 2,000 vault shares may be burned -> 1,339,999 tranche shares pay 1,339,000
    const v = await world(), row = ticketRow(k(), tkt(1, 1_390_000n), v);
    expect([row.status.kind, row.estimate, row.direct]).toEqual(["ready", 1_390_000n, { collectShares: 1_339_999n, collectEstimate: 1_339_000n, held: null }]);
    // `directExit` from EarnTranche.lean, for a claim of 600,000 and no unpaid profit: cover after the payment
    const covered = (x: bigint) => { const q = (((x * 1_400_000n) / 1_400_000n) * 2_000n) / 2_000_000n, paid = (q * 2_000_000n) / 2_000n, nav = ((2_000n - q) * (2_000_000n - paid)) / (2_000n - q); return nav - 600_000n >= 60_000n; };
    expect([covered(row.direct!.collectShares), covered(1_390_000n), covered(1_341_000n)]).toEqual([true, false, false]);
    expect(ticketRow(k(), tkt(1, 100_000n), v).direct).toEqual({ collectShares: 100_000n, collectEstimate: 100_000n, held: null }); // a small one goes whole
    expect(ticketRow(k(), tkt(0, 500_000n), v).direct!.collectShares).toBe(500_000n); // lower-risk ones have no cover to keep
  });
  it("nothing fits: held with the reason and still cancelable; a higher-risk ticket worth 0 is not closable under the cover", async () => {
    for (const capital of [655_000n, 600_000n]) {
      const row = ticketRow(k(), tkt(1, 100_000n), await world({ capital, cfg: { skip: 9n } }));
      expect([row.status.kind, row.direct, row.closableEmpty, row.cancelable, row.blocked]).toEqual(["ready", { collectShares: 0n, collectEstimate: 0n, held: COLLECT_HELD_FOR_COVER }, false, true, null]);
    }
    expect(directCollect(await world({ capital: 655_000n }), 0, 1_000n).held).toBeNull();
  });
  it("cancel: both classes, while set aside and when ready, not in the request's own slot", async () => {
    const v = await world({ cfg: { skip: 1n } });
    for (const [cls, req, ok] of [[0, 900n, true], [1, 900n, true], [0, 999n, true], [1, 999n, true], [0, 1000n, false], [1, 1000n, false]] as const) expect(ticketRow(k(), tkt(cls, 5_000n, req), v).cancelable).toBe(ok);
  });
  it("no batch is ever offered (1117): nothing waits, nothing to start or close, whatever the cfg still says", async () => {
    for (const cfg of [{ pendS: 50_000n }, { batchActive: 1n, batchUnlock: 900n }, { tktPv: 5n }] as CfgOpts[]) {
      const v = await world({ cfg });
      expect([v.launch.ticketsWaiting, v.launch.reason, v.launch.payFirst, v.closable, v.closeReason, v.overdue]).toEqual([false, null, false, false, null, null]);
    }
    const old = await world({ cfg: { pendS: 50_000n }, rules: "leg-v1" }); expect(old.launch.ticketsWaiting).toBe(true);
    expect((await world({ cfg: { batchActive: 1n, batchUnlock: 900n }, rules: "leg-v1" })).closable).toBe(true);
    expect([describeError(1117, "earnTranche"), describeCompanionError(1117)?.companion]).toEqual(["earnTranche.noBatch", "earnTranche"]);
  });
  it("deposits only in the first launchWindow slots of every round (1100), with the time they open again; an open batch does not matter", async () => {
    const at = async (slot: bigint, cfg?: CfgOpts, rules: CoreRules = "portfolio-v1") => (await world({ slot, cfg, rules, lockup: 100n })).deposit;
    expect([(await at(1008n)).open, (await at(1015n)).open, (await at(1016n)).open]).toEqual([true, true, false]);
    expect((await at(1000n)).reason).toBe("Deposits are taken for a short time at the start of each round. They open again in about 4 s.");
    expect((await at(1000n, { every: 9_000n, window: 100n })).reason).toMatch(/open again in about 54 min\.$/); // 1,000 % 9,000: 8,000 slots to go
    const busy = { batchActive: 1n, batchUnlock: 1010n };
    expect((await at(1008n, busy)).open).toBe(true);
    expect((await at(1000n, undefined, "leg-v1")).open).toBe(true); expect((await at(1008n, busy, "leg-v1")).reason).toMatch(/batch is being paid out/);
  });
  it("a ticket that a batch had already converted (v8/v9) is not offered for collection: the program refuses it", async () => {
    const v = await world({ cfg: { grpSeqS: 1n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, tktPv: 120n } }), r = ticketRow(k(), tkt(0, 60_000n), v);
    expect([r.launched, r.blocked, r.cancelable, r.closableEmpty, r.direct]).toEqual([true, STARTED_BEFORE_UPDATE, false, false, null]);
  });
  it("open trades: held back as before", async () => {
    const r = ticketRow(k(), tkt(0, 60_000n), await world({ legs: 1 }));
    expect([r.blocked, r.closableEmpty]).toEqual([EXITS_OPEN_TRADES, false]);
  });
  it("days from 48 h up", () => expect([slotsToText(431_999n), slotsToText(432_000n), slotsToText(1_512_000n)]).toEqual(["48.0 h", "2.0 days", "7.0 days"]));
});
