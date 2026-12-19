/**
 * Client for Companions.PositionCustody (position_custody.so): instruction builders + record parser.
 * Account orders and data layouts mirror Companions/PositionCustody.lean (RecOff, op table in the file header).
 * Core instructions are NOT rebuilt here: `twm` wraps an instruction produced by Toly's `tradeWithMatcher` /
 * `oracleAmmTradeFresh` builders, so the market list and extra accounts stay his.
 */
import { Connection, PublicKey, TransactionInstruction, AccountMeta, SystemProgram, Transaction, SYSVAR_INSTRUCTIONS_PUBKEY, ComputeBudgetProgram,
  VersionedTransaction, VersionedMessage, Message, MessageV0, Keypair } from "@solana/web3.js";
import { sha256 } from "@noble/hashes/sha256";
/** browser-safe little-endian u64 read (no Buffer BigInt method; keeps the app's vendoring rewrite from mangling `ix.data.readBigUInt64LE`). */
const u64le = (b: Uint8Array, o: number): bigint => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(o, true);

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

export const CUSTODY_REC_SIZE = 144;
export const CUSTODY_SEED = Buffer.from("pcus");
/** v2: the singleton config PDA `["pccf"]` (80 B) pinning the Core program id and the canonical Dex */
export const CUSTODY_CFG_SIZE = 80;
export const CFG_SEED = Buffer.from("pccf");
export const BPF_LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
/** custody's trailing-account limit on Withdraw / Trade / TradeWithMatcher (spec: Trailing accounts); these builders throw above MAX_TRAILING */
export const MAX_TRAILING = 8;
export const CERR = {
  progMismatch: 980, dexMismatch: 981, notHolder: 982, badMint: 983, badPda: 984, pflMismatch: 985, badTokenAcct: 986,
  badParams: 987, badSide: 988, birthMismatch: 989, mintMismatch: 990, badCfg: 991, notUpgradeAuth: 992,
  snapshotMismatch: 993, saleExpired: 994, notLastIx: 995, legMarketMismatch: 996, valueDrift: 997,
} as const;
export const SIDE = { CUSTODY_LONG: 0, CUSTODY_SHORT: 1 } as const;

export function deriveCustodyPda(program: PublicKey, rec: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([CUSTODY_SEED, rec.toBuffer()], program);
}
export function deriveCfgPda(program: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([CFG_SEED], program);
}
export function deriveProgramData(program: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([program.toBuffer()], BPF_LOADER_UPGRADEABLE)[0];
}
export interface CustodyCfg { bump: number; percolator: PublicKey; dex: PublicKey; createdSlot: bigint }
export function parseCustodyCfg(b: Buffer): CustodyCfg {
  if (b.length !== CUSTODY_CFG_SIZE || b.readUInt32LE(0) !== 0x46434350) throw new Error("not a CustodyCfg");
  return { bump: b.readUInt8(4), percolator: new PublicKey(b.subarray(8, 40)), dex: new PublicKey(b.subarray(40, 72)), createdSlot: b.readBigUInt64LE(72) };
}

export interface CustodyRec { percolator: PublicKey; dex: PublicKey; portfolio: PublicKey; nftMint: PublicKey; bump: number; createdSlot: bigint }
export function parseCustodyRec(b: Buffer): CustodyRec {
  if (b.length !== CUSTODY_REC_SIZE || b.readUInt32LE(0) !== 0x53554350) throw new Error("not a CustodyRec");
  const pk = (o: number) => new PublicKey(b.subarray(o, o + 32));
  return { bump: b.readUInt8(4), percolator: pk(8), dex: pk(40), portfolio: pk(72), nftMint: pk(104), createdSlot: b.readBigUInt64LE(136) };
}

/** Accounts shared by ops 1-5 and 7: the record, the signing holder and the holder's NFT token account. */
export interface Holder { rec: PublicKey; holder: PublicKey; holderTok: PublicKey; percolator: PublicKey; custodyPda: PublicKey }
const prefix = (h: Holder, o: { recWritable?: boolean; holderWritable?: boolean; tokWritable?: boolean } = {}): AccountMeta[] => [
  o.recWritable ? w(h.rec) : r(h.rec),
  o.holderWritable ? w(h.holder, true) : r(h.holder, true),
  o.tokWritable ? w(h.holderTok) : r(h.holderTok),
  r(h.percolator), r(h.custodyPda),
];
const u64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };

export function open(program: PublicKey, a: {
  rec: PublicKey; opener: PublicKey; percolator: PublicKey; custodyPda: PublicKey; dex: PublicKey; portfolio: PublicKey;
  nftMint: PublicKey; openerTok: PublicKey; tokenProgram: PublicKey; bump: number;
  /** v2: the config PDA (`deriveCfgPda`). Omitting it targets the v1 ELF (a9e12c23, 9 accounts), for RED runs. */
  cfg?: PublicKey;
  /** test hooks: mark the opener as a non-signer / the custody PDA slot as a signer */
  openerSigns?: boolean; custodyPdaSigns?: boolean;
}) {
  return new TransactionInstruction({
    programId: program, data: Buffer.from([0, a.bump]),
    keys: [w(a.rec, true), r(a.opener, a.openerSigns ?? true), r(a.percolator), r(a.custodyPda, a.custodyPdaSigns ?? false), w(a.dex), w(a.portfolio), w(a.nftMint), w(a.openerTok), r(a.tokenProgram),
      ...(a.cfg ? [r(a.cfg)] : [])],
  });
}

/** v2 Op 6 InitConfig: pins (Core, Dex) (spec: Accounts). */
export function initConfig(program: PublicKey, a: { authority: PublicKey; percolator: PublicKey; dex: PublicKey; cfg?: PublicKey; bump?: number; programData?: PublicKey }) {
  const [cfg, bump] = a.cfg && a.bump !== undefined ? [a.cfg, a.bump] : deriveCfgPda(program);
  return new TransactionInstruction({
    programId: program, data: Buffer.from([6, bump]),
    keys: [w(cfg), w(a.authority, true), r(program), r(a.programData ?? deriveProgramData(program)), r(a.percolator), r(a.dex), r(SystemProgram.programId)],
  });
}

/** Op 7 sale commitment (v4 council lean-custody-r3, v5 r4, v6 r5). Op 7 data:
 *  `[7, snapshot:32, deadlineSlot:u64, maxValueDrop:u64, maxMarkMove:u64]` + one `(kSide:u64, status:u8, markPrice:u64)` per active
 *  leg in leg-slot order (57 + 17n B), and the accounts after the Instructions sysvar are those legs' Core markets. What the
 *  program refuses, what it does not commit to, and the rows: spec: Sale commitment checks, Sale value check, Priced sale,
 *  How `maxMarkMove` (E6 price units) applies to the legs: spec: Disclosed residuals (R-3). */
export interface LegCommit { market: PublicKey; k: bigint; status: number; mark: bigint }
export interface SaleCommit { snapshot: Buffer; deadlineSlot: bigint; maxValueDrop: bigint; maxMarkMove: bigint; legs: LegCommit[] }
export const TRANSFER_BASE_LEN = 57;
export const TRANSFER_LEG_LEN = 17;
export const PORTFOLIO_BYTES = 976;
export const U64_MAX = 0xffff_ffff_ffff_ffffn;
/** Core fixed-point scales (Percolator/Layout.lean): a leg's unrealised PnL is rawBasis * dK / (POS_SCALE * K_SCALE). */
export const POS_SCALE = 1_000_000n, K_SCALE = 10_000n;
const KDEN = POS_SCALE * K_SCALE;
/** The commitment hash of a portfolio state: sha256(portfolio pubkey || its account data). Same bytes as the on-chain check. */
export function portfolioSnapshot(portfolio: PublicKey, data: Buffer): Buffer {
  if (data.length !== PORTFOLIO_BYTES) throw new Error(`portfolio data must be ${PORTFOLIO_BYTES} bytes, got ${data.length}`); // (client check; code read)
  return Buffer.from(sha256(Buffer.concat([portfolio.toBuffer(), data])));
}
export function encodeTransfer(c: SaleCommit): Buffer {
  if (c.snapshot.length !== 32) throw new Error("snapshot must be 32 bytes"); // (client check; code read)
  if (c.legs.length > 8) throw new Error("at most 8 legs"); // (client check; code read)
  return Buffer.concat([Buffer.from([7]), c.snapshot, u64(c.deadlineSlot), u64(c.maxValueDrop), u64(c.maxMarkMove),
    ...c.legs.map((l) => Buffer.concat([u64(l.k), Buffer.from([l.status]), u64(l.mark)]))]);
}
/** Decode Op 7 data; `markets` are the instruction's accounts 11.. (the leg markets), if known. */
export function parseTransfer(data: Buffer, markets: PublicKey[] = []): SaleCommit {
  if (data[0] !== 7) throw new Error("not a custody Transfer instruction");
  const n = (data.length - TRANSFER_BASE_LEN) / TRANSFER_LEG_LEN;
  if (data.length < TRANSFER_BASE_LEN || !Number.isInteger(n) || n > 8) throw new Error(`Transfer data is ${data.length} B, want 57 + 17n (n <= 8) (the program refuses it with 987)`);
  const legs: LegCommit[] = [];
  for (let i = 0; i < n; i++) { const o = TRANSFER_BASE_LEN + TRANSFER_LEG_LEN * i;
    legs.push({ market: markets[i] ?? PublicKey.default, k: data.readBigUInt64LE(o), status: data[o + 8], mark: data.readBigUInt64LE(o + 9) }); }
  return { snapshot: Buffer.from(data.subarray(1, 33)), deadlineSlot: data.readBigUInt64LE(33), maxValueDrop: data.readBigUInt64LE(41), maxMarkMove: data.readBigUInt64LE(49), legs };
}

/** v2-v6 Op 7 Transfer: the custody op that moves the NFT (spec: Frozen NFT). Clears the portfolio's Core matcher binding, moves
 *  the NFT to `destTok` (a fresh token account of the NFT mint: amount 0, not frozen, delegate None, close authority None) and
 *  freezes it there. `destOwner` is `destTok`'s token owner and signs (v3; spec: Op 7 destination and data). `commit` is the sale
 *  commitment: `saleCommit(snapshotPosition(..), ..)` for the bytes and K the buyer priced, or `transferNow` for a gift / a move
 *  to one's own other key. Put Op 7 last in its transaction (the payment before it) and send it directly, not through another
 *  program (v5; spec: Sale commitment checks). */
export function transfer(program: PublicKey, h: Holder, a: { portfolio: PublicKey; nftMint: PublicKey; destTok: PublicKey; destOwner: PublicKey;
    commit: SaleCommit; destOwnerSigns?: boolean; tokenProgram?: PublicKey; ixSysvar?: PublicKey; markets?: PublicKey[] }) {
  return new TransactionInstruction({
    programId: program, data: encodeTransfer(a.commit),
    keys: [...prefix(h, { tokWritable: true }), w(a.portfolio), r(a.nftMint), w(a.destTok), r(a.tokenProgram ?? TOKEN_PROGRAM), r(a.destOwner, a.destOwnerSigns ?? true),
      r(a.ixSysvar ?? SYSVAR_INSTRUCTIONS_PUBKEY), ...(a.markets ?? a.commit.legs.map((l) => l.market)).map((m) => r(m))],
  });
}

/** One active leg as a buyer prices it (Core layouts: leg = 104 B at 144 + 104 i; market 464 B). */
export interface LegView { slot: number; market: PublicKey; side: number; rawBasis: bigint; entryK: bigint; posPnl: bigint; lockedMm: bigint;
  lastRefreshSlot: bigint; k: bigint; status: number; markPrice: bigint; lastOracleSlot: bigint; oracleAuth: PublicKey;
  /** lazy PnL since the leg's last settle: floor(rawBasis * (K - entryK) / 1e10) if K rose, -ceil(..) if it fell (Core settleAndRefreshLeg) */
  lazyPnl: bigint;
  /** what backs the market's PnL claims (council lean-custody-r5 finding 3; r6 #2: `marketBacking`, a line-by-line mirror of Core
   *  `realizeWinnerPnl`). The backing is not in the sale commitment (spec: Pending claims, R-4). */
  backing: MarketBacking & { claimAfterRefresh: bigint } }
/** Core's realisation rule for one market's PnL claims (Percolator/Core/Kernels.lean `realizeWinnerPnl`, pin d8dee78), from the 464 B
 *  market account, as computed here: `covered` is true when the market is active and `R_m >= P+_m`, or `maxFrontBps > 0` and
 *  `R_m + availIns >= P+_m`, where `availIns = min(I_m, capIns - insFronted)` (0 if `capIns <= insFronted`) and
 *  `capIns = floor((I_m + insFronted, saturating at 2^64-1) * maxFrontBps / 10000)`. `covered` is about claims in P+_m now (true
 *  when `P+_m = 0`); a leg's lazy gain / loss changes P+_m first, so for a leg use `LegView.backing.covered` (= `legRefreshOutcome`).
 *  A non-active market defers payouts to ResolveMarket / ClaimResolved (`deferred`). Rows and the mirror check:
 *  spec: Client coverage mirror. */
export interface MarketBacking { realizedPool: bigint; insurance: bigint; totalPosPnl: bigint; insFronted: bigint; maxFrontBps: bigint; availIns: bigint;
  covered: boolean; deferred: boolean; insuranceAuth: PublicKey; bufferAuth: PublicKey }
export function marketBacking(m: Buffer): MarketBacking {
  if (m.length !== 464) throw new Error("not a Core market (464 B)");
  const status = m[4], maxFrontBps = BigInt(m.readUInt16LE(6)), R = m.readBigUInt64LE(176), I = m.readBigUInt64LE(184), P = m.readBigUInt64LE(192), F = m.readBigUInt64LE(360);
  let availIns = 0n;
  if (maxFrontBps > 0n) {
    const nav = I > U64_MAX - F ? U64_MAX : I + F;
    const capIns = maxFrontBps === 10_000n ? nav : (nav * maxFrontBps) / 10_000n;
    availIns = capIns > F ? (capIns - F < I ? capIns - F : I) : 0n;
  }
  const deferred = status !== 0;
  // Core: `R >= P && P > 0` pays 1:1; else `maxFrontBps > 0 && P > 0` and checkedAdd64(R, availIns) >= P (an overflowing add errors: not paid)
  const covered = !deferred && (P === 0n || R >= P || (maxFrontBps > 0n && R + availIns <= U64_MAX && R + availIns >= P));
  return { realizedPool: R, insurance: I, totalPosPnl: P, insFronted: F, maxFrontBps, availIns, covered, deferred,
    insuranceAuth: new PublicKey(m.subarray(368, 400)), bufferAuth: new PublicKey(m.subarray(408, 440)) };
}
/** What one refresh of this leg does in Core (Kernels.lean `settleAndRefreshLeg`, pin d8dee78), from the current bytes, as
 *  mirrored here: a lazy GAIN is credited first (`mulDiv64Sat`, capped by `satAddGain` at 2^64-1 for posPnl and P+; Core code read)
 *  to posPnl and to the market's P+; a lazy LOSS burns posPnl (and P+) first (capital / lockedMm debits come after posPnl reaches 0);
 *  then `realizeWinnerPnl` decides on the new posPnl and P+ (council lean-custody-r6 self-attack). `paidNow`: the refresh moves the
 *  leg's posPnl into capital (true when posPnl is 0 after the refresh), in the market state read now. What can change it before
 *  the buyer's first refresh: spec: Pending claims. */
export function legRefreshOutcome(side: number, rawBasis: bigint, entryK: bigint, k: bigint, posPnl: bigint, m: Buffer): { claim: bigint; totalPosPnl: bigint; paidNow: boolean } {
  const bk = marketBacking(m);
  let pp = posPnl, P = bk.totalPosPnl;
  if (side !== 0 && rawBasis > 0n) {
    if (k > entryK) { let raw = (rawBasis * (k - entryK)) / KDEN; if (raw > U64_MAX) raw = U64_MAX;
      const roomPos = U64_MAX - pp, roomTot = U64_MAX - P, room = roomPos < roomTot ? roomPos : roomTot; const gain = raw < room ? raw : room; pp += gain; P += gain; }
    else if (entryK > k) { let loss = (rawBasis * (entryK - k) + KDEN - 1n) / KDEN; if (loss > U64_MAX) loss = U64_MAX;
      const burned = loss < pp ? loss : pp; pp -= burned; P -= burned; }
  }
  if (pp === 0n) return { claim: 0n, totalPosPnl: P, paidNow: true };
  return { claim: pp, totalPosPnl: P, paidNow: corePaysNow(bk, P, pp) };
}
/** Core `realizeWinnerPnl`'s decision for a winner with `posPnl` when the market's P+ is `P` (the other inputs from `bk`). */
function corePaysNow(bk: MarketBacking, P: bigint, posPnl: bigint): boolean {
  if (bk.deferred) return false;
  if (bk.realizedPool >= P && P > 0n) return true;
  if (bk.maxFrontBps > 0n && P > 0n) { const tot = bk.realizedPool + bk.availIns; return tot <= U64_MAX && tot >= P && posPnl <= P; }
  return false;
}
const legsOf = (d: Buffer) => { const out: { slot: number; o: number }[] = [];
  for (let i = 0; i < 8; i++) { const o = 144 + 104 * i; if (d.length >= o + 104 && d[o] !== 0) out.push({ slot: i, o }); } return out; };
/** Lazy K-delta PnL of one leg as Core settles it (gain floored, loss ceiled; mirror check logs/custody-coverage-diff-head.log). */
export function lazyLegPnl(rawBasis: bigint, entryK: bigint, k: bigint): bigint {
  if (rawBasis === 0n) return 0n;
  if (k > entryK) return (rawBasis * (k - entryK)) / KDEN;
  if (entryK > k) return -((rawBasis * (entryK - k) + KDEN - 1n) / KDEN);
  return 0n;
}
/** Decode the active legs of portfolio bytes `d` against their market accounts (`markets` keyed by base58). */
export function legViews(d: Buffer, markets: Map<string, Buffer>): LegView[] {
  return legsOf(d).map(({ slot, o }) => {
    const market = new PublicKey(d.subarray(o + 16, o + 48)); const m = markets.get(market.toBase58());
    if (!m || m.length !== 464) throw new Error(`leg ${slot}: market ${market.toBase58()} not supplied`);
    const side = d[o + 1], rawBasis = d.readBigUInt64LE(o + 48), entryK = d.readBigUInt64LE(o + 56);
    const k = m.readBigUInt64LE(side === 1 ? 256 : 264);
    return { slot, market, side, rawBasis, entryK, posPnl: d.readBigUInt64LE(o + 64), lockedMm: d.readBigUInt64LE(o + 96), lastRefreshSlot: d.readBigUInt64LE(o + 88),
      k, status: m[4], markPrice: m.readBigUInt64LE(80), lastOracleSlot: m.readBigUInt64LE(88), oracleAuth: new PublicKey(m.subarray(48, 80)),
      lazyPnl: side === 0 ? 0n : lazyLegPnl(rawBasis, entryK, k),
      backing: (() => { const lo = legRefreshOutcome(side, rawBasis, entryK, k, d.readBigUInt64LE(o + 64), m);
        return { ...marketBacking(m), covered: lo.paidNow, claimAfterRefresh: lo.claim }; })() };
  });
}
/** Position value (council lean-custody-r4 finding 4): free capital + totalLockedMm + the legs' stored posPnl + the legs' LAZY
 *  K-delta PnL since their last settle (lastRefreshSlot), floored at 0. An estimate of what a refresh of the legs would settle the
 *  book to (rounding aside). A PnL claim is counted at face: how Core pays it is in spec: Claim payout (see `unbackedClaims`). */
export function positionValue(d: Buffer, legs: LegView[]): bigint {
  const v = d.readBigUInt64LE(88) + d.readBigUInt64LE(16) + legs.reduce((a, l) => a + l.posPnl + l.lazyPnl, 0n);
  return v > 0n ? v : 0n;
}

/** The part of `positionValue` that is a PnL claim Core would not pay on a refresh of the leg now: the leg's posPnl after Core credits
 *  its lazy gain / burns its lazy loss (`legRefreshOutcome`), on legs where `LegView.backing.covered` is false (maxFrontBps cap on
 *  insurance, R_m vs the new P+, market status). The sum is at face. How Core pays such a claim (pin d8dee78), with the Core line
 *  cites and the row: spec: Claim payout. */
export function unbackedClaims(legs: LegView[]): bigint {
  return legs.reduce((a, l) => (l.backing.covered ? a : a + l.backing.claimAfterRefresh), 0n);
}

/** The position state right now, at `confirmed`, read in ONE RPC call (the portfolio and its leg markets, same slot): the raw 976
 *  portfolio bytes (decode them with Toly's `parsePortfolio`), their commitment hash, the context slot, the legs with their market
 *  K / status / mark / oracle authority, and `value` (`positionValue`, including the lazy K-delta PnL). */
export async function snapshotPosition(conn: Connection, program: PublicKey, rec: PublicKey) {
  const ri = await conn.getAccountInfo(rec, "confirmed");
  if (!ri || !ri.owner.equals(program)) throw new Error("record is not owned by the custody program");
  const cr = parseCustodyRec(ri.data as Buffer);
  const p0 = await conn.getAccountInfo(cr.portfolio, "confirmed");
  if (!p0 || p0.data.length !== PORTFOLIO_BYTES) throw new Error("portfolio account missing");
  const mkts = legsOf(p0.data as Buffer).map(({ o }) => new PublicKey((p0.data as Buffer).subarray(o + 16, o + 48)));
  const all = await conn.getMultipleAccountsInfoAndContext([cr.portfolio, ...mkts], "confirmed");
  const pi = all.value[0]; if (!pi || pi.data.length !== PORTFOLIO_BYTES) throw new Error("portfolio account missing");
  const data = Buffer.from(pi.data as Buffer);
  const mm = new Map<string, Buffer>(); mkts.forEach((m, i) => { const a = all.value[i + 1]; if (a) mm.set(m.toBase58(), Buffer.from(a.data as Buffer)); });
  const legs = legViews(data, mm);   // throws if the legs changed between the two reads (re-run)
  const capital = data.readBigUInt64LE(88), totalLockedMm = data.readBigUInt64LE(16);
  return { rec: cr, portfolio: cr.portfolio, data, snapshot: portfolioSnapshot(cr.portfolio, data), slot: BigInt(all.context.slot),
    capital, totalLockedMm, bookCollateral: capital + totalLockedMm, totalMm: data.readBigUInt64LE(96), totalIm: data.readBigUInt64LE(104),
    activeLegs: legs.length, legs, value: positionValue(data, legs), unbackedClaims: unbackedClaims(legs) };
}
export type PositionSnapshot = Awaited<ReturnType<typeof snapshotPosition>>;
/** Default sale window: ~60 s of slots, to co-sign and land while keeping the seller's free option short. */
export const SALE_WINDOW_SLOTS = 150n;
/** The buyer's commitment for a snapshot: its bytes, the legs' current K, status and mark price, a deadline (default snapshot slot +
 *  150), `maxValueDrop` and `maxMarkMove` (v6). `maxValueDrop` is the largest summed K-drop cost the buyer accepts, in quote units
 *  (per leg ceil(rawBasis * dK / 1e10); a K rise counts 0); a gift uses U64_MAX. `maxMarkMove` is the largest move of a leg
 *  market's mark price from the priced one, either direction, in price units (E6); a gift uses U64_MAX. Both are required
 *  arguments: neither has a default. Rows: spec: Sale value check. */
export function saleCommit(sn: { snapshot: Buffer; slot: bigint; legs: LegView[] }, o: { maxValueDrop: bigint; maxMarkMove: bigint; deadlineSlot?: bigint; window?: bigint }): SaleCommit {
  return { snapshot: sn.snapshot, deadlineSlot: o.deadlineSlot ?? sn.slot + (o.window ?? SALE_WINDOW_SLOTS), maxValueDrop: o.maxValueDrop, maxMarkMove: o.maxMarkMove,
    legs: sn.legs.map((l) => ({ market: l.market, k: l.k, status: l.status, mark: l.markPrice })) };
}
/** v7 (council lean-custody-r6 #4) GIFT MODE: 32 zero bytes as the snapshot, both bounds 2^64-1, zero leg commitments (57 B). For it
 *  the program skips the snapshot and value checks (`checkSaleCommit_ok`, gift case). The receiver takes the position as it is at
 *  landing. Do not use it for a priced sale (`checkSaleTransaction` flags it against a buyer's real commitment). Rows and which
 *  checks still apply: spec: Gift. */
export const GIFT_SNAPSHOT = Buffer.alloc(32);
export function giftCommit(deadlineSlot: bigint): SaleCommit {
  return { snapshot: Buffer.from(GIFT_SNAPSHOT), deadlineSlot, maxValueDrop: U64_MAX, maxMarkMove: U64_MAX, legs: [] };
}
export const isGiftCommit = (c: SaleCommit) => c.snapshot.equals(GIFT_SNAPSHOT) && c.maxValueDrop === U64_MAX && c.maxMarkMove === U64_MAX && c.legs.length === 0;
/** Op 7 committed to the portfolio bytes as they are now, with both bounds 2^64-1 (the v6 `transferNow`). For a gift prefer
 *  `transferNow` (spec: Gift). */
export async function transferPinnedNow(conn: Connection, program: PublicKey, h: Holder, a: { portfolio: PublicKey; nftMint: PublicKey; destTok: PublicKey; destOwner: PublicKey;
    destOwnerSigns?: boolean; tokenProgram?: PublicKey; window?: bigint }) {
  const snap = await snapshotPosition(conn, program, h.rec);
  return transfer(program, h, { ...a, commit: saleCommit(snap, { maxValueDrop: U64_MAX, maxMarkMove: U64_MAX, window: a.window }) });
}
/** Op 7 as a GIFT (v7): a gift or a move to one's own other key; deadline = current slot + `window` (default SALE_WINDOW_SLOTS). */
export async function transferNow(conn: Connection, program: PublicKey, h: Holder, a: { portfolio: PublicKey; nftMint: PublicKey; destTok: PublicKey; destOwner: PublicKey;
    destOwnerSigns?: boolean; tokenProgram?: PublicKey; window?: bigint }) {
  const slot = BigInt(await conn.getSlot("confirmed"));
  return transfer(program, h, { ...a, commit: giftCommit(slot + (a.window ?? SALE_WINDOW_SLOTS)), markets: [] });
}

const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
type SaleTx = Transaction | VersionedTransaction | VersionedMessage | Buffer | Uint8Array;
/** The message the buyer will actually sign. A `Transaction` is compiled the way web3.js serialises it; bytes are a serialised
 *  message (legacy or v0). */
function messageOf(tx: SaleTx): VersionedMessage {
  if (tx instanceof Transaction) return tx.compileMessage();   // checkSaleTransaction flags a Transaction without fee payer / blockhash first
  if (tx instanceof VersionedTransaction) return tx.message;
  if (tx instanceof Message || tx instanceof MessageV0) return tx;
  return VersionedMessage.deserialize(Uint8Array.from(tx as Uint8Array));
}
/** Base fee per signature (lamports) used to bound what the buyer pays as fee payer. It assumes the cluster's lamports_per_signature is 5000 (the value
 *  of Agave v4.4.2 and of the simnet the fee rows ran on); on a cluster with another value the signature-fee part of `agaveFee` and the default fee cap are off. */
export const LAMPORTS_PER_SIGNATURE = 5000n;
/** Programs Agave counts as builtin for the default compute budget (agave v4.4.2, builtins-default-costs/src/lib.rs:108-121,
 *  NON_MIGRATING_BUILTINS_COSTS): System, ComputeBudget, the three BPF loaders, Loader v4, secp256k1, ed25519. */
const AGAVE_BUILTINS = ["11111111111111111111111111111111", "ComputeBudget111111111111111111111111111111", "BPFLoaderUpgradeab1e11111111111111111111111",
  "BPFLoader1111111111111111111111111111111111", "BPFLoader2111111111111111111111111111111111", "LoaderV411111111111111111111111111111111111",
  "KeccakSecp256k11111111111111111111111111111", "Ed25519SigVerify111111111111111111111111111"].map((x) => new PublicKey(x));
/** the Vote program is a "migrating builtin" (builtins-default-costs/src/lib.rs:94-106): its default cost depends on a feature gate that the message does not show */
const AGAVE_VOTE = new PublicKey("Vote111111111111111111111111111111111111111");
/** Precompile programs whose signatures Agave adds to the signature fee (agave v4.4.2, fee/src/lib.rs:42-54 calculate_signature_fee:
 *  transaction signatures + ed25519 + secp256k1 + secp256r1 instruction signatures, each x lamports_per_signature, saturating).
 *  The count is the FIRST DATA BYTE of each instruction whose program id is one of these three (runtime-transaction/src/signature_details.rs:
 *  :30-52 process_instruction, :71-74 get_num_signatures_in_instruction = data.first() or 0 if the data is empty, :112-122 check_program_id).
 *  It is counted whether or not the precompile feature is active (secp256r1 included) and whether or not the instruction would verify. */
const AGAVE_PRECOMPILES = ["Ed25519SigVerify111111111111111111111111111", "KeccakSecp256k11111111111111111111111111111", "Secp256r1SigVerify1111111111111111111111111"].map((x) => new PublicKey(x));
/** The fee Agave charges a transaction (v4.4.2; same text in v4.3.2). It holds for legacy and v0 messages: a v1 message takes its priority
 *  fee from the message config (transaction_meta.rs:158-173), which this function does not read; `checkSaleTransaction` refuses v1 message bytes
 *  (unit6:V1). It covers two parts: (a) signature fee = LAMPORTS_PER_SIGNATURE x
 *  (`nSig` transaction signatures + the precompile signatures: data[0] of each ed25519 / secp256k1 / secp256r1 instruction, 0 if empty;
 *  fee/src/lib.rs:42-54, signature_details.rs as above), and (b) priority fee ceil(price x compute_unit_limit / 1e6)
 *  (compute-budget/src/compute_budget_limits.rs:56-69, saturating to u64::MAX), the total saturating at u64::MAX. The limit is the
 *  SetComputeUnitLimit value, else (compute_budget_instruction_details.rs:69-93, 196-218) 3000 CU per builtin instruction
 *  (ComputeBudget instructions included) + 200000 CU per other instruction (Token-2022 and secp256r1 are NOT builtins), both capped at
 *  1_400_000 (:128; MAX_COMPUTE_UNIT_LIMIT, program-runtime/src/execution_budget.rs:26, :31, :34). It does not cover rent or loaded-accounts
 *  data fees, which are not part of the fee payer's fee. `progs` lists the program id of each
 *  instruction; `datas` (parallel to `progs`) the instruction data. Returns null (the caller flags it: "unsure") when the fee is not
 *  fixed by the message: a Vote-program instruction without SetComputeUnitLimit, or an ed25519 / secp256k1 / secp256r1 instruction while
 *  `datas` is not given or has another length than `progs` (the count is read from the data, not guessed). */
export function agaveFee(progs: PublicKey[], cbLimit: bigint | null, cbPrice: bigint | null, nSig: number, datas?: ArrayLike<number>[]): { limit: bigint; prio: bigint; fee: bigint; preSigs: bigint } | null {
  let pre = 0n;
  for (let i = 0; i < progs.length; i++) {
    if (!AGAVE_PRECOMPILES.some((b) => b.equals(progs[i]))) continue;
    if (!datas || datas.length !== progs.length) return null;
    pre += BigInt(datas[i].length > 0 ? datas[i][0] : 0);
  }
  let limit: bigint;
  if (cbLimit !== null) limit = cbLimit;
  else {
    if (progs.some((p) => p.equals(AGAVE_VOTE))) return null;
    limit = BigInt(progs.reduce((a, p) => a + (AGAVE_BUILTINS.some((b) => b.equals(p)) ? 3_000 : 200_000), 0));
  }
  if (limit > 1_400_000n) limit = 1_400_000n;
  let prio = cbPrice === null ? 0n : (cbPrice * limit + 999_999n) / 1_000_000n;
  if (prio > U64_MAX) prio = U64_MAX;
  let fee = LAMPORTS_PER_SIGNATURE * (BigInt(nSig) + pre) + prio;
  if (fee > U64_MAX) fee = U64_MAX;
  return { limit, prio, fee, preSigs: pre };
}
/** Buyer side (council lean-custody-r3 #2, r4 #3, r5 veto): what in this seller-built sale should the buyer not co-sign? Returns a
 *  list of problems; an empty list means these checks found no problem. It reads the COMPILED MESSAGE (what the buyer's signature
 *  covers): signers come from the message header, so an instruction that names the buyer without marking it a signer still counts
 *  (the runtime gives it the buyer's signature).
 *  If the seller adds "create the buyer's own NFT ATA", the buyer pays that account's rent (~0.002 SOL; the account holds the NFT
 *  and its rent returns when the buyer closes it). It does NOT revoke delegations the buyer granted EARLIER on other token
 *  accounts (residual R5-3); check your approvals. It makes no chain reads, so it checks no oracle or other authority: run
 *  `verifyPosition` with `seller` and `trustedOracleAuths` for that (spec: Disclosed residuals, R-4 and R-7).
 *  It accepts a listed set of instruction kinds (the deny-lists of r3-r5 each missed a route) and flags: a `Transaction` object
 *  without its fee payer and blockhash, address lookup tables, a durable nonce; a signer other than the holder, the buyer and
 *  `extraSigners`; a buyer fee above `maxFeeLamports` (base fee incl. precompile signatures + priority fee as `agaveFee` computes it; a Vote-program instruction without a limit is flagged); ComputeBudget instructions other than the four known ones; a custody
 *  instruction count other than 1, an Op 7 that is not last, for another `rec` or `destTok`, with destOwner other than the buyer,
 *  without the Instructions sysvar or the committed leg markets, or with data that differs from the buyer's `commit`; a payment other
 *  than the agreed `payment`; an ATA instruction naming the buyer other than the buyer's own NFT ATA create; another instruction
 *  that references the buyer's key, the buyer's payment source token account or `destTok`, an unknown program. Rows by topic: spec:
 *  Client sale check.
 *  (On chain: Op 7 last and top-level, else 995.) */
export function checkSaleTransaction(tx: SaleTx, expect: { program: PublicKey; rec: PublicKey; buyer: PublicKey; destTok: PublicKey; commit: SaleCommit;
    payment?: { kind: "spl"; source: PublicKey; dest: PublicKey; amount: bigint } | { kind: "sol"; to: PublicKey; lamports: bigint };
    /** the largest fee the buyer accepts when they are the fee payer (default: LAMPORTS_PER_SIGNATURE x the EXPECTED signers in
     *  the message, not the seller-chosen signature count: council lean-custody-r6 #1) */
    maxFeeLamports?: bigint;
    /** signers the buyer agreed to besides the holder (Op 7 account 1) and the buyer (e.g. a fee-paying relayer). Other signers are flagged. */
    extraSigners?: PublicKey[] }): string[] {
  const bad: string[] = [];
  if (tx instanceof Transaction && (!tx.feePayer || !(tx.recentBlockhash || tx.nonceInfo)))
    return ["the transaction has no fee payer / recent blockhash set: who pays the fee, and how much, is unknown (set both to what you will sign)"];
  let msg: VersionedMessage; try { msg = messageOf(tx); } catch (e: any) { return [`the message did not compile: ${e?.message ?? e}`]; }
  if (msg.version !== "legacy" && (msg as MessageV0).addressTableLookups.length) return ["message uses address lookup tables: this check does not resolve them, so the accounts it touches are not checked"];
  const keys = msg.staticAccountKeys, nSig = msg.header.numRequiredSignatures;
  const signer = (i: number) => i < nSig, key = (i: number) => keys[i];
  const ixs = msg.compiledInstructions.map((c) => ({ prog: keys[c.programIdIndex], acc: c.accountKeyIndexes, data: Buffer.from(c.data) }));
  const bi = keys.findIndex((k) => k.equals(expect.buyer));
  if (bi < 0 || !signer(bi)) bad.push("the buyer is not a signer of this message");
  if (ixs.length && ixs[0].prog.equals(SystemProgram.programId) && ixs[0].data.length >= 4 && ixs[0].data.readUInt32LE(0) === 4)
    bad.push("transaction starts with AdvanceNonceAccount (durable nonce): the seller could hold it and land it much later");
  const cust = ixs.map((ix, i) => ({ ix, i })).filter((x) => x.ix.prog.equals(expect.program));
  if (cust.length !== 1) bad.push(`expected 1 custody instruction, found ${cust.length}`);
  const op7 = cust.find((x) => x.ix.data[0] === 7);
  if (!op7) { bad.push("no custody Transfer (Op 7) in the transaction"); return bad; }
  if (op7.i !== ixs.length - 1) bad.push(`custody Transfer is instruction ${op7.i} of ${ixs.length}: it must be the last one`);
  const k = op7.ix.acc, want = expect.commit;
  let c: SaleCommit | null = null; try { c = parseTransfer(op7.ix.data, k.slice(11).map(key)); } catch (e: any) { bad.push(String(e.message ?? e)); }
  if (k.length !== 11 + want.legs.length) bad.push(`custody Transfer has ${k.length} accounts, want ${11 + want.legs.length} (11 + one per committed leg)`);
  if (k.length >= 11) {
    if (!key(k[0]).equals(expect.rec)) bad.push("custody Transfer is for another position record");
    if (!key(k[7]).equals(expect.destTok)) bad.push("custody Transfer sends the NFT to another token account");
    if (!key(k[9]).equals(expect.buyer) || !signer(k[9])) bad.push("custody Transfer destOwner is not the buyer (signing)");
    if (!key(k[10]).equals(SYSVAR_INSTRUCTIONS_PUBKEY)) bad.push("custody Transfer account 10 is not the Instructions sysvar");
  }
  if (c) {
    if (!c.snapshot.equals(want.snapshot)) bad.push("custody Transfer commits to a different portfolio state than the one the buyer checked");
    if (c.deadlineSlot > want.deadlineSlot) bad.push(`deadline slot ${c.deadlineSlot} > agreed ${want.deadlineSlot}`);
    if (c.maxValueDrop > want.maxValueDrop) bad.push(`maxValueDrop ${c.maxValueDrop} > agreed ${want.maxValueDrop}`);
    if (c.maxMarkMove > want.maxMarkMove) bad.push(`maxMarkMove ${c.maxMarkMove} > agreed ${want.maxMarkMove}`);
    if (c.legs.length !== want.legs.length) bad.push(`custody Transfer commits ${c.legs.length} legs, the buyer priced ${want.legs.length}`);
    else c.legs.forEach((l, i) => { const w0 = want.legs[i];
      if (l.k !== w0.k || l.status !== w0.status) bad.push(`leg ${i}: committed K/status ${l.k}/${l.status} != the buyer's ${w0.k}/${w0.status}`);
      if (l.mark !== w0.mark) bad.push(`leg ${i}: committed mark ${l.mark} != the buyer's ${w0.mark}`);
      if (!l.market.equals(w0.market)) bad.push(`leg ${i}: market account ${l.market.toBase58()} != ${w0.market.toBase58()}`); });
  }
  // council lean-custody-r6 #1: signers are checked against a list too. Each signature costs the fee payer LAMPORTS_PER_SIGNATURE,
  // and the seller chooses the header, so the expected set is the holder (Op 7 account 1), the buyer and the declared extras.
  const expected = [expect.buyer, ...(k.length > 1 ? [key(k[1])] : []), ...(expect.extraSigners ?? [])];
  let nExpected = 0;
  for (let i = 0; i < nSig; i++) {
    if (expected.some((e) => e.equals(keys[i]))) nExpected++;
    else bad.push(`signer ${keys[i].toBase58()} is not the holder, the buyer or a declared extra signer (an unexpected signature costs the fee payer ${LAMPORTS_PER_SIGNATURE} lamports and gets its own instructions)`);
  }
  let paid = false, ataCreates = 0, cbLimit: bigint | null = null, cbPrice: bigint | null = null;
  const payer = keys[0];
  const buyerAccts = [expect.buyer, expect.destTok, ...(expect.payment?.kind === "spl" ? [expect.payment.source] : [])];
  const nftMintKey = op7 && op7.ix.acc.length > 6 ? key(op7.ix.acc[6]) : null;
  // CreateIdempotent [funder, ata, wallet, mint, system, token]: the buyer's own ATA of the NFT mint (council r5 R4-7 / A1)
  const ownAtaIx = (ix: { acc: number[]; data: Buffer }) => { const a = ix.acc;
    return ix.data.length === 1 && ix.data[0] === 1 && a.length === 6 && nftMintKey !== null && key(a[2]).equals(expect.buyer) && key(a[3]).equals(nftMintKey) &&
      key(a[4]).equals(SystemProgram.programId) && key(a[5]).equals(TOKEN_PROGRAM) &&
      key(a[1]).equals(PublicKey.findProgramAddressSync([expect.buyer.toBuffer(), TOKEN_PROGRAM.toBuffer(), nftMintKey.toBuffer()], ATA_PROGRAM)[0]); };
  ixs.forEach((ix, i) => {
    if (i === op7.i) return;
    const p = ix.prog, a = ix.acc;
    const touchesBuyer = a.some((j) => buyerAccts.some((b) => key(j).equals(b)));
    if (p.equals(ComputeBudgetProgram.programId)) {
      const d = ix.data, disc = d[0];
      if (a.length !== 0) { bad.push(`instruction ${i}: a ComputeBudget instruction with accounts`); return; }
      if (disc === 2 && d.length === 5) { if (cbLimit !== null) bad.push(`instruction ${i}: a second SetComputeUnitLimit`); cbLimit = BigInt(d.readUInt32LE(1)); return; }
      if (disc === 3 && d.length === 9) { if (cbPrice !== null) bad.push(`instruction ${i}: a second SetComputeUnitPrice`); cbPrice = d.readBigUInt64LE(1); return; }
      if ((disc === 1 || disc === 4) && d.length === 5) return;   // RequestHeapFrame / SetLoadedAccountsDataSizeLimit: no lamport cost
      bad.push(`instruction ${i}: ComputeBudget instruction ${disc} (${d.length} B) is not one of the four known ones`); return;
    }
    const pay = expect.payment;
    if (pay?.kind === "spl" && (p.equals(TOKEN_PROGRAM) || p.equals(TOKEN_2022)) && !paid) {
      const op = ix.data[0];
      const [src, dst, auth]: number[] = op === 3 && a.length === 3 ? [a[0], a[1], a[2]] : op === 12 && a.length === 4 ? [a[0], a[2], a[3]] : [-1, -1, -1];
      if (src >= 0 && key(src).equals(pay.source) && key(dst).equals(pay.dest) && key(auth).equals(expect.buyer) &&
          ix.data.length >= 9 && u64le(ix.data, 1) === pay.amount && ix.data.length === (op === 3 ? 9 : 10)) { paid = true; return; }
    }
    if (pay?.kind === "sol" && p.equals(SystemProgram.programId) && !paid && ix.data.length === 12 && ix.data.readUInt32LE(0) === 2 && a.length === 2 &&
        key(a[0]).equals(expect.buyer) && key(a[1]).equals(pay.to) && u64le(ix.data, 4) === pay.lamports) { paid = true; return; }
    if (p.equals(ATA_PROGRAM)) {
      if (ownAtaIx(ix)) { if (++ataCreates > 1) bad.push(`instruction ${i} is a second ATA create`); return; }
      if (touchesBuyer) bad.push(`instruction ${i} is an associated-token-account instruction that names the buyer (as funder, wallet or account) and is not "create the buyer's own ATA of the NFT mint" (wallet, mint, derived address, System and SPL Token programs)`);
      return;   // an ATA instruction funded and owned by others
    }
    if (p.equals(expect.program)) { bad.push(`instruction ${i} is a second custody instruction (op ${ix.data[0]})`); return; }
    if (touchesBuyer) { bad.push(`instruction ${i} (${p.toBase58()}) references the buyer's key or token accounts (the buyer signs the message, so it gets the buyer's signature; a delegate can spend without naming the buyer) and is not the agreed payment`); return; }
    if (!p.equals(SystemProgram.programId) && !p.equals(TOKEN_PROGRAM) && !p.equals(TOKEN_2022)) bad.push(`instruction ${i} calls an unknown program ${p.toBase58()}`);
  });
  // fee (council lean-custody-r5 veto A2): if the buyer is the fee payer, base fee + priority fee is compared with what they accept
  if (payer.equals(expect.buyer)) {
    const cap = expect.maxFeeLamports ?? LAMPORTS_PER_SIGNATURE * BigInt(nExpected);
    const af = agaveFee(ixs.map((x) => x.prog), cbLimit, cbPrice, nSig, ixs.map((x) => x.data));
    if (!af) bad.push("the buyer is the fee payer and the fee is not known from the message (a Vote-program instruction without SetComputeUnitLimit: its default compute cost depends on a feature gate; or an unreadable precompile signature count)");
    else if (af.fee > cap) bad.push(`the buyer is the fee payer and the fee can reach ${af.fee} lamports (${nSig} transaction signatures + ${af.preSigs} precompile signatures + priority ${af.prio} = compute unit price ${cbPrice ?? 0n} micro-lamports x ${af.limit} CU), more than the ${cap} accepted`);
  }
  if (expect.payment && !paid) bad.push("the agreed payment is not in the transaction");
  // council lean-custody-r6 self-attack (runs 1 and 2): the program skips the snapshot and value checks for a gift-mode Op 7, so
  // the rest of the transaction (a payment by the buyer, a declared extra signer or a relayer; a Withdraw before the Op 7) is
  // outside its commitment. For a gift, instructions other than ComputeBudget, the receiver's own NFT ATA create and the Op 7 are
  // flagged (spec: Client sale check).
  if (c && isGiftCommit(c)) {
    const others = ixs.map((ix, i) => ({ ix, i })).filter(({ ix, i }) => i !== op7.i && !ix.prog.equals(ComputeBudgetProgram.programId) && !(ix.prog.equals(ATA_PROGRAM) && ownAtaIx(ix))).map((x) => x.i);
    if (expect.payment || others.length) bad.push(`custody Transfer is a GIFT (no snapshot, no value check) but the transaction also ${expect.payment ? "pays" : `runs instruction(s) ${others.join(", ")}`}: a gift transaction may hold only ComputeBudget, the receiver's own NFT ATA create and the Op 7; a paid sale must commit to the position's bytes (saleCommit), not giftCommit`);
  }
  return bad;
}

/** active leg slots of a Core portfolio account (976 B: 144 B header + 8 x 104 B legs, `active` is the first byte of a leg) */
export const activeLegs = (d: Buffer): number => { let n = 0; for (let i = 0; i < 8; i++) if (d.length >= 144 + 104 * (i + 1) && d[144 + 104 * i] !== 0) n++; return n; };
/** Header totals of the position (informational; the sale checks are the snapshot + value commitment, not these fields, and the commitment has limits: spec: Disclosed residuals, Pending claims). */
export async function readPositionState(conn: Connection, program: PublicKey, rec: PublicKey): Promise<{ capital: bigint; totalLockedMm: bigint; totalIm: bigint; legCount: number }> {
  const s = await snapshotPosition(conn, program, rec);
  return { capital: s.capital, totalLockedMm: s.totalLockedMm, totalIm: s.totalIm, legCount: s.activeLegs };
}

/** Buyer-side check before paying for a position NFT (council lean-custody-r1 finding 2). Returns the problems found. It checks:
 *  record owned by this custody program; its Core program id and Dex equal the custody config pins and the caller's own expected
 *  values; the portfolio is that Core's, owned by the custody PDA, with a zero matcher binding; the NFT mint has supply 1, mint
 *  authority None, freeze authority = custody PDA; the seller's token account (if given) holds it frozen; and (v4) if `snapshot`
 *  is given, the portfolio bytes still hash to it. v5: with `seller` / `trustedOracleAuths`, it flags leg markets whose oracle
 *  authority is the seller or an untrusted key. v6: the same for each market's insurance / buffer authority, and a leg PnL claim
 *  that is not in capital yet. Rows: spec: Client sale check, Pending claims, Disclosed residuals. The face value of the position (what that means:
 *  spec: Claim payout, R-6) is `snapshotPosition(..).value` (incl. lazy K-delta PnL). */
export async function verifyPosition(conn: Connection, program: PublicKey, rec: PublicKey,
    expect: { percolator: PublicKey; dex: PublicKey; sellerTok?: PublicKey; snapshot?: Buffer; seller?: PublicKey; trustedOracleAuths?: PublicKey[] }): Promise<string[]> {
  const bad: string[] = [];
  const ri = await conn.getAccountInfo(rec, "confirmed");
  if (!ri || !ri.owner.equals(program)) return ["record is not owned by the custody program"];
  let cr: CustodyRec; try { cr = parseCustodyRec(ri.data as Buffer); } catch { return ["not a live custody record"]; }
  const ci = await conn.getAccountInfo(deriveCfgPda(program)[0], "confirmed");
  if (!ci || !ci.owner.equals(program)) bad.push("custody config is not initialised");
  else { const cfg = parseCustodyCfg(ci.data as Buffer);
    if (!cfg.percolator.equals(cr.percolator) || !cfg.dex.equals(cr.dex)) bad.push("record Core/Dex differ from the custody config pins"); }
  if (!cr.percolator.equals(expect.percolator)) bad.push(`record Core ${cr.percolator.toBase58()} is not the expected Core`);
  if (!cr.dex.equals(expect.dex)) bad.push(`record Dex ${cr.dex.toBase58()} is not the expected Dex`);
  const [pda] = deriveCustodyPda(program, rec);
  const pi = await conn.getAccountInfo(cr.portfolio, "confirmed");
  if (!pi || !pi.owner.equals(cr.percolator)) bad.push("portfolio is not owned by the record's Core");
  else { const d = pi.data as Buffer;
    if (!new PublicKey(d.subarray(24, 56)).equals(cr.dex)) bad.push("portfolio Dex differs");
    if (!new PublicKey(d.subarray(56, 88)).equals(pda)) bad.push("portfolio owner is not the custody PDA");
    if (!d.subarray(112, 144).every((x) => x === 0)) bad.push("portfolio has a matcher binding (an LP matcher can trade it)");
    if (expect.snapshot && (d.length !== PORTFOLIO_BYTES || !portfolioSnapshot(cr.portfolio, d).equals(expect.snapshot))) bad.push("portfolio bytes changed since the snapshot");
    // v5 (council lean-custody-r4 finding 2): who can move each leg's price. During the sale window the commitment's mark and
    // K-drop bounds apply; for what happens after the sale see spec: R-7.
    for (const { slot, o } of legsOf(d)) {
      const mk = new PublicKey(d.subarray(o + 16, o + 48)); const m = (await conn.getAccountInfo(mk, "confirmed"))?.data as Buffer | undefined;
      if (!m || m.length !== 464) { bad.push(`leg ${slot}: market ${mk.toBase58()} missing`); continue; }
      const auth = new PublicKey(m.subarray(48, 80));
      if (expect.seller && auth.equals(expect.seller)) bad.push(`leg ${slot}: the seller is market ${mk.toBase58()}'s oracle authority (spec: R-7)`);
      if (expect.trustedOracleAuths && !expect.trustedOracleAuths.some((t) => t.equals(auth))) bad.push(`leg ${slot}: market ${mk.toBase58()} oracle authority ${auth.toBase58()} is not trusted`);
      if (m[4] !== 0) bad.push(`leg ${slot}: market ${mk.toBase58()} is not active (status ${m[4]})`);
      // council lean-custody-r5 finding 3: the insurance / buffer authorities (spec: R-4); a zero key is not flagged.
      const zero = (k: PublicKey) => k.equals(PublicKey.default);
      for (const [nm, off] of [["insurance", 368], ["buffer", 408]] as const) {
        const au = new PublicKey(m.subarray(off, off + 32)); if (zero(au)) continue;
        if (expect.seller && au.equals(expect.seller)) bad.push(`leg ${slot}: the seller is market ${mk.toBase58()}'s ${nm} authority (spec: R-4)`);
        else if (expect.trustedOracleAuths && !expect.trustedOracleAuths.some((t) => t.equals(au))) bad.push(`leg ${slot}: market ${mk.toBase58()} ${nm} authority ${au.toBase58()} is not trusted`);
      }
      // council lean-custody-r6 #2: Core's own rule (marketBacking), not R_m + I_m: with maxFrontBps = 0 insurance is not counted
      const bk = marketBacking(m);
      const side = d[o + 1], kNow = m.readBigUInt64LE(side === 1 ? 256 : 264);
      const lo = legRefreshOutcome(side, d.readBigUInt64LE(o + 48), d.readBigUInt64LE(o + 56), kNow, d.readBigUInt64LE(o + 64), m);
      if (!lo.paidNow && !bk.deferred) bad.push(`leg ${slot}: market ${mk.toBase58()} would not pay this leg's PnL claim ${lo.claim} now (R_m ${bk.realizedPool} + insurance Core may front ${bk.availIns} (maxFrontBps ${bk.maxFrontBps}) < claims ${lo.totalPosPnl} after this leg's refresh); how Core pays it from here: spec: Claim payout`);
      // self-attack run 2 (BROKE-A; council lean-custody-r7 #2, r8 #4): "paid now" is about the market state read here (spec: Pending claims).
      else if (lo.paidNow && lo.claim > 0n && !bk.deferred) bad.push(`leg ${slot}: PnL claim ${lo.claim} is not in capital yet; Core would pay it on a refresh of this leg now (spec: Pending claims). Ask the seller to refresh this leg (Core RefreshLeg) BEFORE you take the snapshot`);
    } }
  const mi = await conn.getAccountInfo(cr.nftMint, "confirmed");
  if (!mi || !mi.owner.equals(TOKEN_PROGRAM) || mi.data.length !== 82) bad.push("NFT mint is not a classic SPL mint");
  else { const m = mi.data as Buffer;
    if (m.readUInt32LE(0) !== 0) bad.push("NFT mint still has a mint authority");
    if (m.readBigUInt64LE(36) !== 1n) bad.push(`NFT supply ${m.readBigUInt64LE(36)} != 1`);
    if (m.readUInt32LE(46) !== 1 || !new PublicKey(m.subarray(50, 82)).equals(pda)) bad.push("NFT freeze authority is not the custody PDA"); }
  if (expect.sellerTok) { const ti = await conn.getAccountInfo(expect.sellerTok, "confirmed"); const t = ti?.data as Buffer | undefined;
    if (!t || t.length !== 165 || !new PublicKey(t.subarray(0, 32)).equals(cr.nftMint) || t.readBigUInt64LE(64) !== 1n || t[108] !== 2) bad.push("seller's token account does not hold the NFT frozen"); }
  return bad;
}

export function withdraw(program: PublicKey, h: Holder, a: {
  dex: PublicKey; portfolio: PublicKey; destTok: PublicKey; mint: PublicKey; vault: PublicKey; tokenProgram: PublicKey; amount: bigint; markets?: PublicKey[];
}) {
  const m = a.markets ?? [];
  if (m.length > MAX_TRAILING) throw new Error(`withdraw: at most ${MAX_TRAILING} trailing markets`); // (client check; code read)
  return new TransactionInstruction({
    programId: program, data: Buffer.concat([Buffer.from([1]), u64(a.amount)]),
    keys: [...prefix(h), w(a.dex), w(a.portfolio), w(a.destTok), r(a.mint), w(a.vault), r(a.tokenProgram), ...m.map((k) => r(k))],
  });
}

export function trade(program: PublicKey, h: Holder, a: {
  dex: PublicKey; market: PublicKey; custodyPortfolio: PublicKey; otherPortfolio: PublicKey; otherOwner: PublicKey;
  side: 0 | 1; mode: number; qty: bigint; execPrice?: bigint; markets?: PublicKey[];
}) {
  const m = a.markets ?? [];
  if (m.length > MAX_TRAILING) throw new Error(`trade: at most ${MAX_TRAILING} trailing markets`); // (client check; code read)
  return new TransactionInstruction({
    programId: program, data: Buffer.concat([Buffer.from([2, a.side, a.mode]), u64(a.qty), u64(a.execPrice ?? 0n)]),
    keys: [...prefix(h), w(a.dex), w(a.market), w(a.custodyPortfolio), w(a.otherPortfolio), r(a.otherOwner, true), ...m.map((k) => r(k))],
  });
}

/** Wrap a Core `TradeWithMatcher` instruction (built by Toly's `tradeWithMatcher`) so that the custody portfolio is the taker:
 *  Core keys `[dex, takerPfl, taker(S), lpPfl, matcherProg, matcherCtx, ...rest]` -> `[prefix, dex, takerPfl, lpPfl, matcherProg, matcherCtx, ...rest]`. */
export function twm(program: PublicKey, h: Holder, core: TransactionInstruction) {
  const k = core.keys;
  if (core.data[0] !== 23 || k.length < 6) throw new Error("twm: expected a Core TradeWithMatcher instruction");
  const rest = k.slice(6);
  if (rest.length > MAX_TRAILING) throw new Error(`twm: at most ${MAX_TRAILING} trailing accounts`); // (client check; code read)
  return new TransactionInstruction({
    programId: program, data: Buffer.concat([Buffer.from([3]), core.data.subarray(1)]),
    keys: [...prefix(h), k[0], k[1], k[3], k[4], k[5], ...rest],
  });
}

export function setMatcher(program: PublicKey, h: Holder, a: { portfolio: PublicKey; matcherCtx?: PublicKey }) {
  return new TransactionInstruction({
    programId: program, data: Buffer.from([4]),
    keys: [...prefix(h), w(a.portfolio), ...(a.matcherCtx ? [r(a.matcherCtx)] : [])],
  });
}

/** Op 5 Close. Core CloseAccount needs capital == 0, and Core Deposit takes no owner signature, so an outsider's 1-unit deposit
 *  before the holder's [withdraw(capital), close] makes Close fail 119 (council lean-custody-r7 #1). What was measured, the cost
 *  and the residual: spec: Close. */
export function close(program: PublicKey, h: Holder, a: { portfolio: PublicKey; nftMint: PublicKey; tokenProgram: PublicKey }) {
  return new TransactionInstruction({
    programId: program, data: Buffer.from([5]),
    keys: [...prefix(h, { recWritable: true, holderWritable: true, tokWritable: true }), w(a.portfolio), w(a.nftMint), r(a.tokenProgram)],
  });
}
