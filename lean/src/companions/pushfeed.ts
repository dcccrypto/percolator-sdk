/**
 * Client for Companions.PushFeed (push_feed.so): instruction builders, account parsers and the aggregation mirror.
 * Account orders and data layouts mirror Companions/PushFeed.lean (RootOff, SetOff, KeyOff, FeedOff, PostOff, PostIx, ParOff).
 */
import { PublicKey, TransactionInstruction, AccountMeta, SystemProgram } from "@solana/web3.js";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

export const ROOT_SIZE = 192;
export const SET_SIZE = 640;
export const FEED_SIZE = 576;
export const KEYS_MAX = 8;
export const BATCH_MAX = 28;
export const MAX_PRICE = 1_000_000_000_000n;
export const ROOT_SEED = Buffer.from("pfrt");
export const BPF_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

/** Canon (Lean `paramsCanon`, `DELAY_MIN..DELAY_MAX`, `N_MIN`, `K_MIN`). */
export const CANON = {
  kMin: 2n, nMin: 3, ageSlots: [50n, 100n], ageSecs: [20n, 60n], futureSecsMax: 30n, band: [10n, 100n], confCap: [10n, 100n],
  delay: [216_000n, 2_160_000n], ttlMult: 7n,
} as const;

export const PFERR = {
  badRoot: 1300, badSet: 1301, badFeed: 1302, setMismatch: 1303, notAdmin: 1304, notGuardian: 1305, notPusher: 1306, badParams: 1307,
  badKeys: 1308, pendingBusy: 1309, noPending: 1310, tooEarly: 1311, expired: 1312, notTighter: 1313, notPauser: 1314, alreadyInit: 1315,
  notUpgradeAuth: 1316, badBatch: 1317, badRecipient: 1318,
} as const;
/** Post per-entry skip codes (logged, the batch continues). */
export const SKIP = { price: 1, conf: 2, future: 3, old: 4, replay: 5, sameSlot: 6, policy: 7 } as const;
export const KIND = { addKey: 1, setParams: 2, setPolicy: 3, closeFeed: 4 } as const;

export const deriveRoot = (prog: PublicKey): [PublicKey, number] => PublicKey.findProgramAddressSync([ROOT_SEED], prog);
export const programDataOf = (prog: PublicKey): PublicKey => PublicKey.findProgramAddressSync([prog.toBuffer()], BPF_UPGRADEABLE)[0];

export interface Params { k: bigint; maxAgeSlots: bigint; maxAgeSecs: bigint; maxFutureSecs: bigint; bandBps: bigint; confCapBps: bigint }
export const DEFAULT_PARAMS: Params = { k: 2n, maxAgeSlots: 75n, maxAgeSecs: 30n, maxFutureSecs: 10n, bandBps: 50n, confCapBps: 50n };

/** a number that does not fit is an error, not its last 64 bits */
const u64 = (b: Buffer, off: number, v: bigint) => b.writeBigUInt64LE(v, off);
const u8 = (b: Buffer, off: number, v: number) => b.writeUInt8(v, off);
const hash = (h: Buffer): Buffer => { if (h.length !== 32) throw new Error(`a policy hash has 32 bytes, got ${h.length}`); return h; };
function writeParams(b: Buffer, off: number, p: Params) {
  u64(b, off, p.k); u64(b, off + 8, p.maxAgeSlots); u64(b, off + 16, p.maxAgeSecs); u64(b, off + 24, p.maxFutureSecs);
  u64(b, off + 32, p.bandBps); u64(b, off + 40, p.confCapBps);
}
function readParams(b: Buffer, off: number): Params {
  return {
    k: b.readBigUInt64LE(off), maxAgeSlots: b.readBigUInt64LE(off + 8), maxAgeSecs: b.readBigUInt64LE(off + 16),
    maxFutureSecs: b.readBigUInt64LE(off + 24), bandBps: b.readBigUInt64LE(off + 32), confCapBps: b.readBigUInt64LE(off + 40),
  };
}
export const paramsCanon = (p: Params): boolean =>
  p.k >= CANON.kMin && p.k <= BigInt(KEYS_MAX) && p.maxAgeSlots >= CANON.ageSlots[0] && p.maxAgeSlots <= CANON.ageSlots[1] &&
  p.maxAgeSecs >= CANON.ageSecs[0] && p.maxAgeSecs <= CANON.ageSecs[1] && p.maxFutureSecs <= CANON.futureSecsMax &&
  p.bandBps >= CANON.band[0] && p.bandBps <= CANON.band[1] && p.confCapBps >= CANON.confCap[0] && p.confCapBps <= CANON.confCap[1];

/** Op 0 InitRoot: accounts root (W), upgrade authority (S, W), system, program, programData. */
export function initRoot(prog: PublicKey, a: { authority: PublicKey; admin: PublicKey; guardian: PublicKey; pauser0: PublicKey; pauser1: PublicKey; addDelaySlots: bigint }) {
  const d = Buffer.alloc(152); d[0] = 0;
  a.admin.toBuffer().copy(d, 8); a.guardian.toBuffer().copy(d, 40); a.pauser0.toBuffer().copy(d, 72); a.pauser1.toBuffer().copy(d, 104);
  u64(d, 136, a.addDelaySlots);
  const [root] = deriveRoot(prog);
  return new TransactionInstruction({ programId: prog, data: d, keys: [
    w(root), w(a.authority, true), r(SystemProgram.programId), r(prog), r(programDataOf(prog)),
  ] });
}

/** Op 1 InitSet: accounts set (W), root (W), admin (S). The set account (SET_SIZE, owner = prog) must be created first. */
export function initSet(prog: PublicKey, a: { set: PublicKey; admin: PublicKey; params: Params; keys: PublicKey[] }) {
  if (a.keys.length > KEYS_MAX) throw new RangeError(`initSet: at most ${KEYS_MAX} keys, got ${a.keys.length}`);
  const d = Buffer.alloc(8 + 48 + 32 * a.keys.length); d[0] = 1; d[1] = a.keys.length;
  writeParams(d, 8, a.params);
  a.keys.forEach((k, i) => k.toBuffer().copy(d, 56 + 32 * i));
  return new TransactionInstruction({ programId: prog, data: d, keys: [w(a.set), w(deriveRoot(prog)[0]), r(a.admin, true)] });
}

/** Op 2 InitFeed: `capUsd` = the most open interest, in units of the quote token, in which a pool takes new positions (two wallets that trade in Core alone can go past it). accounts feed (W), set, root (W), admin (S). The feed account (FEED_SIZE, owner = prog) must be created first. */
export function initFeed(prog: PublicKey, a: { feed: PublicKey; set: PublicKey; admin: PublicKey; unitExp: number; policyHash: Buffer; capUsd: bigint }) {
  const d = Buffer.alloc(48); d[0] = 2; d.writeInt8(a.unitExp, 1); hash(a.policyHash).copy(d, 8, 0, 32); u64(d, 40, a.capUsd);
  return new TransactionInstruction({ programId: prog, data: d, keys: [w(a.feed), r(a.set), w(deriveRoot(prog)[0]), r(a.admin, true)] });
}

export interface PostEntry { feed: PublicKey; price: bigint; conf: bigint; pubTime: bigint; policyTag: number }
/** Op 12 LowerCap (admin or guardian), at once, only down; raising is a SetPolicy. Accounts feed (W), set, root, signer (S). */
export function lowerCap(prog: PublicKey, a: { feed: PublicKey; set: PublicKey; signer: PublicKey; capUsd: bigint }) {
  const d = Buffer.alloc(16); d[0] = 12; u64(d, 8, a.capUsd);
  return new TransactionInstruction({ programId: prog, data: d, keys: [w(a.feed), r(a.set), r(deriveRoot(prog)[0]), r(a.signer, true)] });
}

/** `policyTag` = first 4 bytes of the policy hash, little-endian u32. */
export const policyTagOf = (policyHash: Buffer): number => policyHash.readUInt32LE(0);

/** Op 3 Post: accounts pusher (S), set, feed_1..feed_B (W). */
export function post(prog: PublicKey, a: { pusher: PublicKey; set: PublicKey; keyIdx: number; digest?: Buffer; entries: PostEntry[] }) {
  const B = a.entries.length;
  if (B < 1 || B > BATCH_MAX) throw new RangeError(`post: 1 to ${BATCH_MAX} feeds, got ${B}`);
  const d = Buffer.alloc(40 + 32 * B); d[0] = 3; u8(d, 1, a.keyIdx); d[2] = B;
  (a.digest ?? Buffer.alloc(32)).copy(d, 8, 0, 32);
  a.entries.forEach((e, i) => {
    const o = 40 + 32 * i; u64(d, o, e.price); u64(d, o + 8, e.conf); u64(d, o + 16, e.pubTime); d.writeUInt32LE(e.policyTag, o + 24);
  });
  return new TransactionInstruction({ programId: prog, data: d, keys: [r(a.pusher, true), r(a.set), ...a.entries.map((e) => w(e.feed))] });
}

/** Op 4 Propose (set): AddKey or SetParams. Accounts set (W), root, admin (S). */
export function proposeAddKey(prog: PublicKey, a: { set: PublicKey; admin: PublicKey; idx: number; newKey: PublicKey }) {
  const d = Buffer.alloc(56); d[0] = 4; d[1] = KIND.addKey; u8(d, 2, a.idx); a.newKey.toBuffer().copy(d, 8);
  return new TransactionInstruction({ programId: prog, data: d, keys: [w(a.set), r(deriveRoot(prog)[0]), r(a.admin, true)] });
}
export function proposeSetParams(prog: PublicKey, a: { set: PublicKey; admin: PublicKey; params: Params }) {
  const d = Buffer.alloc(56); d[0] = 4; d[1] = KIND.setParams; writeParams(d, 8, a.params);
  return new TransactionInstruction({ programId: prog, data: d, keys: [w(a.set), r(deriveRoot(prog)[0]), r(a.admin, true)] });
}
/** Op 4 Propose (feed): SetPolicy (policy hash and cap, both after the delay) or CloseFeed. Accounts feed (W), set, root, admin (S). */
export function proposeSetPolicy(prog: PublicKey, a: { feed: PublicKey; set: PublicKey; admin: PublicKey; policyHash: Buffer; capUsd: bigint }) {
  const d = Buffer.alloc(48); d[0] = 4; d[1] = KIND.setPolicy; hash(a.policyHash).copy(d, 8, 0, 32); u64(d, 40, a.capUsd);
  return new TransactionInstruction({ programId: prog, data: d, keys: [w(a.feed), r(a.set), r(deriveRoot(prog)[0]), r(a.admin, true)] });
}
export function proposeCloseFeed(prog: PublicKey, a: { feed: PublicKey; set: PublicKey; admin: PublicKey }) {
  const d = Buffer.alloc(8); d[0] = 4; d[1] = KIND.closeFeed;
  return new TransactionInstruction({ programId: prog, data: d, keys: [w(a.feed), r(a.set), r(deriveRoot(prog)[0]), r(a.admin, true)] });
}

/** Op 5 Apply (anyone). Set: set (W), root. Feed: feed (W), set, root, recipient (W; = admin, only used by CloseFeed). */
export function applySet(prog: PublicKey, a: { set: PublicKey }) {
  return new TransactionInstruction({ programId: prog, data: Buffer.from([5, 0]), keys: [w(a.set), r(deriveRoot(prog)[0])] });
}
export function applyFeed(prog: PublicKey, a: { feed: PublicKey; set: PublicKey; recipient: PublicKey }) {
  return new TransactionInstruction({ programId: prog, data: Buffer.from([5, 1]), keys: [w(a.feed), r(a.set), r(deriveRoot(prog)[0]), w(a.recipient)] });
}

/** Op 6 Cancel (admin or guardian). */
export function cancelSet(prog: PublicKey, a: { set: PublicKey; signer: PublicKey }) {
  return new TransactionInstruction({ programId: prog, data: Buffer.from([6, 0]), keys: [w(a.set), r(deriveRoot(prog)[0]), r(a.signer, true)] });
}
export function cancelFeed(prog: PublicKey, a: { feed: PublicKey; set: PublicKey; signer: PublicKey }) {
  return new TransactionInstruction({ programId: prog, data: Buffer.from([6, 1]), keys: [w(a.feed), r(a.set), r(deriveRoot(prog)[0]), r(a.signer, true)] });
}

/** Op 7 RemoveKey (admin or guardian), immediate. */
export function removeKey(prog: PublicKey, a: { set: PublicKey; signer: PublicKey; idx: number }) {
  const d = Buffer.from([7, 0]); u8(d, 1, a.idx);
  return new TransactionInstruction({ programId: prog, data: d, keys: [w(a.set), r(deriveRoot(prog)[0]), r(a.signer, true)] });
}

/** Op 8 Tighten (admin), immediate. */
export function tighten(prog: PublicKey, a: { set: PublicKey; admin: PublicKey; params: Params }) {
  const d = Buffer.alloc(56); d[0] = 8; writeParams(d, 8, a.params);
  return new TransactionInstruction({ programId: prog, data: d, keys: [w(a.set), r(deriveRoot(prog)[0]), r(a.admin, true)] });
}

/** Op 9 RevertTighten (guardian). */
export function revertTighten(prog: PublicKey, a: { set: PublicKey; guardian: PublicKey }) {
  return new TransactionInstruction({ programId: prog, data: Buffer.from([9]), keys: [w(a.set), r(deriveRoot(prog)[0]), r(a.guardian, true)] });
}

/** Op 10 SetPause: accounts root (W), signer (S), feeds (W). Guardian/admin: on/off. Armed pauser: on only, and once: then disarmed until SetPausers. */
export function setPause(prog: PublicKey, a: { signer: PublicKey; feeds: PublicKey[]; on: boolean }) {
  return new TransactionInstruction({ programId: prog, data: Buffer.from([10, a.on ? 1 : 0]),
    keys: [w(deriveRoot(prog)[0]), r(a.signer, true), ...a.feeds.map((f) => w(f))] });
}

/** Op 11 SetPausers (guardian): replace and re-arm both pausers. */
export function setPausers(prog: PublicKey, a: { guardian: PublicKey; pauser0: PublicKey; pauser1: PublicKey }) {
  const d = Buffer.alloc(72); d[0] = 11; a.pauser0.toBuffer().copy(d, 8); a.pauser1.toBuffer().copy(d, 40);
  return new TransactionInstruction({ programId: prog, data: d, keys: [w(deriveRoot(prog)[0]), r(a.guardian, true)] });
}

/* ------------------------------------------------------------------ parsers */

const pk = (b: Buffer, off: number) => new PublicKey(b.subarray(off, off + 32));

/** account markers (first word; a feed has a second one at 32). A feed that was closed has another first word */
const MARK = { root: 0x54524650, set: 0x54455350, feed: 0x32524650, feed2: 0x41444650 } as const;
const expect = (ok: boolean, what: string) => { if (!ok) throw new Error(`not a PushFeed ${what}`); };
export function parseRoot(b: Buffer) {
  expect(b.length === ROOT_SIZE && b.readUInt32LE(0) === MARK.root, "root");
  return {
    magic: b.readUInt32LE(0), version: b[4], bump: b[5], admin: pk(b, 8), guardian: pk(b, 40), pauser0: pk(b, 72), pauser1: pk(b, 104),
    armed0: b[136] === 1, armed1: b[137] === 1, addDelaySlots: b.readBigUInt64LE(144), setCount: b.readBigUInt64LE(152), feedCount: b.readBigUInt64LE(160),
  };
}

export interface KeyEnt { key: PublicKey; activeFrom: bigint; gen: number; live: boolean }
export function parseSet(b: Buffer) {
  expect(b.length === SET_SIZE && b.readUInt32LE(0) === MARK.set, "pusher set");
  const keys: KeyEnt[] = [];
  for (let i = 0; i < KEYS_MAX; i++) {
    const o = 200 + 48 * i;
    keys.push({ key: pk(b, o), activeFrom: b.readBigUInt64LE(o + 32), gen: b.readUInt32LE(o + 40), live: b[o + 44] === 1 });
  }
  return {
    magic: b.readUInt32LE(0), version: b[4], nLive: b[5], params: readParams(b, 8), prev: readParams(b, 56),
    pending: { kind: b[104], idx: b[105], proposeSlot: b.readBigUInt64LE(112), effectiveSlot: b.readBigUInt64LE(120), payload: Buffer.from(b.subarray(128, 176)) },
    keys,
  };
}

export interface PostRec { price: bigint; conf: bigint; pubTime: bigint; postSlot: bigint; gen: number }
export function parseFeed(b: Buffer) {
  expect(b.length === FEED_SIZE && b.readUInt32LE(0) === MARK.feed && b.readUInt32LE(32) === MARK.feed2, "feed");
  const posts: PostRec[] = [];
  for (let i = 0; i < KEYS_MAX; i++) {
    const o = 120 + 40 * i;
    posts.push({ price: b.readBigUInt64LE(o), conf: b.readBigUInt64LE(o + 8), pubTime: b.readBigUInt64LE(o + 16), postSlot: b.readBigUInt64LE(o + 24), gen: b.readUInt32LE(o + 32) });
  }
  return {
    magic: b.readUInt32LE(0), price: b.readBigUInt64LE(8), conf: b.readBigUInt64LE(16), publishSlot: b.readBigUInt64LE(24),
    magic2: b.readUInt32LE(32), version: b[36], paused: b[37] === 1, unitExp: b.readInt8(38), set: pk(b, 40),
    policyHash: Buffer.from(b.subarray(72, 104)), lastAggSlot: b.readBigUInt64LE(104), aggCount: b.readBigUInt64LE(112), posts,
    pending: { kind: b[440], proposeSlot: b.readBigUInt64LE(448), effectiveSlot: b.readBigUInt64LE(456), policy: Buffer.from(b.subarray(464, 496)), capUsd: b.readBigUInt64LE(496) },
    /** the price that the mark follows (0 = none yet), the slot its limit counts from, the cap */ limPrice: b.readBigUInt64LE(512), limSlot: b.readBigUInt64LE(520), capUsd: b.readBigUInt64LE(528), /** the clock (unix s) when the pushers last agreed */ aggTime: b.readBigUInt64LE(536),
  };
}

/* ------------------------------------------------------------------ aggregation mirror (Lean `aggregateFeed` / model `aggregate`) */

export function countsPost(p: Params, nowSlot: bigint, nowTs: bigint, k: KeyEnt, s: PostRec): boolean {
  return k.live && k.activeFrom <= nowSlot && s.gen === k.gen && s.postSlot <= nowSlot && nowSlot - s.postSlot <= p.maxAgeSlots &&
    (nowTs <= s.pubTime || nowTs - s.pubTime <= p.maxAgeSecs) && s.price > 0n && s.price <= MAX_PRICE && s.conf <= (s.price * p.confCapBps) / 10_000n;
}
/** The limited price after an aggregate `raw`, `dt` slots after the last (Lean `limitU`): at most 10 % per 150 slots and update; many small steps add up to 10.5 %.
 *  Below `least` it does not follow: a tenth of less than 10 is nothing, and it could never move again (Lean `limRaw`). */
export const LIMIT = { bps: 1000n, slots: 150n, div: 1500n, firstMin: 10_000n, least: 10n } as const;
export function limitPrice(lim: bigint, raw: bigint, dt: bigint): bigint {
  if (raw < LIMIT.least) raw = LIMIT.least;
  if (lim === 0n) return raw >= LIMIT.firstMin ? raw : 0n;
  const room = (lim * (dt < LIMIT.slots ? dt : LIMIT.slots)) / LIMIT.div;
  return raw >= lim ? (raw - lim > room ? lim + room : raw) : lim - raw > room ? lim - room : raw;
}
export function lowerMedian(xs: bigint[]): bigint {
  const need = Math.floor((xs.length - 1) / 2) + 1;
  let best = (1n << 64n) - 1n;
  for (const v of xs) if (xs.filter((x) => x <= v).length >= need && v < best) best = v;
  return best;
}
export const within = (band: bigint, m: bigint, x: bigint) => (x <= m ? m - x : x - m) * 10_000n <= band * m;
/** `null` = no write; else the FEED record the program writes. */
export function aggregate(p: Params, nowSlot: bigint, nowTs: bigint, keys: KeyEnt[], posts: PostRec[], prevSlot: bigint) {
  const F = posts.filter((s, i) => countsPost(p, nowSlot, nowTs, keys[i], s));
  if (p.k === 0n || BigInt(F.length) < p.k) return null;
  const m = lowerMedian(F.map((s) => s.price));
  const A = F.filter((s) => within(p.bandBps, m, s.price));
  if (BigInt(A.length) < p.k) return null;
  const minS = A.map((s) => s.postSlot).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))[Number(p.k) - 1]; // the k-th newest: a quorum is as new
  return { price: m, conf: lowerMedian(A.map((s) => s.conf)), publishSlot: minS < prevSlot ? prevSlot : minS };
}
