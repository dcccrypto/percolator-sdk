/**
 * Differential test: market close liveness (tombstone detection, rent reclaim, CloseSlab plan and the payee-grace
 * close order) against percolator-prog c7442467, read with `git show` (no cargo, no program build).
 *
 * Rust references (c7442467):
 *   src/v16_program.rs
 *     :104  MAGIC = 0x5045_5243_5631_3600            :143  VERSION = 19
 *     :144  KIND_MARKET = 1                          :149  HEADER_LEN = 16
 *     :1056 KIND_LP_VAULT_REGISTRY = 5               :1211-1221 upstream KIND_CLOSED_MARKET = 5 re-numbered to 8
 *     :1255 CLOSED_MARKET_TOMBSTONE_RENT_LAMPORTS = (HEADER_LEN + 128) * 3_480 * 2
 *     :4061 write_header (magic u64 LE @0, version u16 LE @8, kind @10, zero 11..16)
 *     :4075 check_header                              :4119 write_closed_market_tombstone (len == HEADER_LEN)
 *     :10522 decode 13 CloseSlab { authority_epoch u64 }
 *     :10726 decode 41 WithdrawInsurance { amount u128 }
 *     :10868 decode 84 WithdrawProtocolFee { amount u128, authority_epoch u64 }
 *     :10951 decode 90 WithdrawCreatorFee { amount u128, asset_index u16, authority_epoch u64 }
 *     :24284 handle_withdraw_insurance ([0] authority NOT signer-gated, [1..3] w, [4] vault auth, [5] token, [6] ledger)
 *     :24787 handle_withdraw_protocol_fee ([0] s, [1] w, [2] w, [3] w, [4] vault auth, [5] token)
 *     :24962 handle_withdraw_creator_fee ([0] s, [1] w, [2] w, [3] w, [4] vault auth, [5] token; payee route [6] = record :25046)
 *     :25184 read_bound_creator_fee_payee (record key == derive_creator_fee_payee :8139)
 *     :26655 terminal_empty_resolved_view (mode == 1)
 *     :26749 handle_close_slab ([0] s+w, [1] w, [2] w, [3] vault auth, [4] w, [5] token)
 *     :26857 re-book orphaned fee legs first => Ok WITHOUT closing
 *     :26873 LP-vault dead-share floor => EngineLockActive
 *     :26906 residue mint at 8 (secondary) else 6        :26919 native escheat dest at mint index + 1
 *     :27045 close aux PDAs (accounts[6..], any order)   :27046 realloc to HEADER_LEN + tombstone, rent kept
 *     :27096 mode != 1 (not Resolved) => EngineLockActive
 *     :27127 close_refused_for_fees(outstanding, unbudgeted pool) => CloseSlabFeesOutstanding (71)
 *     :27138-27139 secondary vault / dest at 6, 7 (writable)
 *     :41170 ins_units_find / :41191 ins_units_split_tail (ledger at [6])
 *     :52341 derive_vault_authority ["vault", market]
 *   src/creator_fee_payee_v22.rs
 *     :19  CREATOR_FEE_PAYEE_SEED = "creator_fee_payee"  :91 claim_route
 *     :133 CREATOR_PAYEE_GRACE_SLOTS = 7 * 216_000       :142 payee_grace_elapsed
 *     :155 creator_pot_orphaned (Refused => true; Payee => grace over; AdminSigned => false)
 *
 * The program side is a small executable model of those handlers (account checks + the fee-leg state machine). Each
 * plan the SDK produces is run through it, transaction by transaction (atomic), across resolved / not resolved, grace
 * over / not over, fees owed / none and pool full / partial / empty.
 * Not modelled: the aux-PDA tail check at :27045 (error 137; covered by test/close-slab-aux-v22.test.ts). A real
 * payee-route market has a CreatorFeePayee record, so its final CloseSlab also needs `auxAccounts`.
 */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  planCloseSlabAttempt,
  planPayeeGraceCloseSequenceV22,
  isClosedMarketTombstone,
  V17_KIND_CLOSED_MARKET,
  type CloseSlabAttemptArgs,
  type CloseSlabCreatorFeeLegV22,
} from "../src/solana/market-lifecycle.js";
import { V17_HEADER_LEN, V17_KIND_OFF } from "../src/solana/slab.js";
import { payeeGraceElapsedV22, CREATOR_PAYEE_GRACE_SLOTS_V22 } from "../src/abi/creator-fee-payee-v22.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../src/solana/spl-token-lite.js";

// ---------------------------------------------------------------------------------------------------------------
// Rust constants (v16_program.rs / creator_fee_payee_v22.rs @ c7442467)
// ---------------------------------------------------------------------------------------------------------------
const RS_MAGIC = 0x5045_5243_5631_3600n; // :104
const RS_VERSION = 19; // :143
const RS_KIND_MARKET = 1; // :144
const RS_HEADER_LEN = 16; // :149
const RS_KIND_LP_VAULT_REGISTRY = 5; // :1056 (also upstream's literal KIND_CLOSED_MARKET, :1211)
const RS_KIND_CLOSED_MARKET = 8; // :1221
const RS_TOMBSTONE_RENT = BigInt((RS_HEADER_LEN + 128) * 3_480 * 2); // :1255
const RS_GRACE_SLOTS = 7n * 216_000n; // creator_fee_payee_v22.rs:133
const U64_MAX = 0xffff_ffff_ffff_ffffn;

/** write_header (:4061) into a buffer of `len` bytes (len >= HEADER_LEN). */
function rsHeader(len: number, kind: number): Uint8Array {
  const d = new Uint8Array(len);
  const dv = new DataView(d.buffer);
  dv.setBigUint64(0, RS_MAGIC, true);
  dv.setUint16(8, RS_VERSION, true);
  d[10] = kind;
  return d;
}
/** write_closed_market_tombstone (:4119): only an exactly HEADER_LEN account, zero-filled, then write_header. */
function rsTombstone(): Uint8Array {
  return rsHeader(RS_HEADER_LEN, RS_KIND_CLOSED_MARKET);
}
/** "The market is retired" in Rust terms: the account is gone, or it is exactly the tombstone written at :27046. */
function rsIsTombstone(d: Uint8Array | null): boolean {
  if (d === null) return true;
  if (d.length !== RS_HEADER_LEN) return false; // :4119 / :27046 realloc(HEADER_LEN)
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  return dv.getBigUint64(0, true) === RS_MAGIC && dv.getUint16(8, true) === RS_VERSION && d[10] === RS_KIND_CLOSED_MARKET; // :4075
}
/** payee_grace_elapsed (creator_fee_payee_v22.rs:142). */
function rsGraceElapsed(resolved: boolean, resolvedSlot: bigint, now: bigint | null): boolean {
  if (now === null) return false;
  const end = resolvedSlot + RS_GRACE_SLOTS;
  if (end > U64_MAX) return false; // checked_add overflow
  return resolved && now >= end;
}

// ---------------------------------------------------------------------------------------------------------------
// Tombstone detection
// ---------------------------------------------------------------------------------------------------------------
describe("isClosedMarketTombstone vs write_closed_market_tombstone (:4119) / write_header (:4061)", () => {
  it("SDK constants equal the Rust layout", () => {
    expect([V17_KIND_CLOSED_MARKET, V17_HEADER_LEN, V17_KIND_OFF]).toEqual([RS_KIND_CLOSED_MARKET, RS_HEADER_LEN, 10]);
    expect(V17_KIND_CLOSED_MARKET).not.toBe(RS_KIND_LP_VAULT_REGISTRY); // the :1211 collision the re-number avoids
  });

  it("right kind, wrong kind, short, long, live market, upstream kind 5, gone", () => {
    const liveMarket = rsHeader(4096, RS_KIND_MARKET);
    const fullLenKind8 = rsHeader(4096, RS_KIND_CLOSED_MARKET); // CloseSlab Ok but not shrunk = not retired
    const cases: [string, Uint8Array | null, boolean][] = [
      ["tombstone (16 B, kind 8)", rsTombstone(), true],
      ["16 B header kind 1 (market)", rsHeader(16, RS_KIND_MARKET), false],
      ["16 B header kind 5 (upstream KIND_CLOSED_MARKET literal = our LP registry)", rsHeader(16, 5), false],
      ["16 B header kind 2 (portfolio)", rsHeader(16, 2), false],
      ["short: 15 B with kind 8 at byte 10", rsTombstone().slice(0, 15), false],
      ["short: 11 B with kind 8 at byte 10", rsTombstone().slice(0, 11), false],
      ["short: 10 B (no kind byte)", rsTombstone().slice(0, 10), false],
      ["empty account data", new Uint8Array(0), false],
      ["17 B with kind 8", rsHeader(17, RS_KIND_CLOSED_MARKET), false],
      ["live market (full layout, kind 1)", liveMarket, false],
      ["full layout with kind 8 (not realloc'd)", fullLenKind8, false],
      ["account gone (null)", null, true],
    ];
    const got = cases.map(([n, d]) => [n, isClosedMarketTombstone(d)]);
    expect(got).toEqual(cases.map(([n, , want]) => [n, want]));
    expect(cases.map(([n, d]) => [n, rsIsTombstone(d)])).toEqual(cases.map(([n, , want]) => [n, want]));
  });

  it("known divergence (unreachable): the SDK does not check MAGIC / VERSION (:4075)", () => {
    // A program-owned market account is only ever written through write_header, so a 16 B kind-8 image without the
    // magic cannot exist on chain; the SDK's length + kind check is enough for the caller's re-read.
    const noMagic = new Uint8Array(16);
    noMagic[10] = RS_KIND_CLOSED_MARKET;
    expect([isClosedMarketTombstone(noMagic), rsIsTombstone(noMagic)]).toEqual([true, false]);
  });

  it("tombstone in a subarray of a larger buffer (RPC Buffer views) is still detected", () => {
    const big = new Uint8Array(64);
    big.set(rsTombstone(), 24);
    expect(isClosedMarketTombstone(big.subarray(24, 40))).toBe(true);
  });

  it("rent reclaim: CloseSlab keeps exactly the 16 B rent floor (:1255) and refunds the rest to [0]", () => {
    expect(RS_TOMBSTONE_RENT).toBe(1_002_240n);
    // The kept balance is sized for HEADER_LEN, the length isClosedMarketTombstone requires.
    expect(BigInt((V17_HEADER_LEN + 128) * 3_480 * 2)).toBe(RS_TOMBSTONE_RENT);
    const marketLamports = 1_000_000_000n;
    expect(marketLamports - RS_TOMBSTONE_RENT).toBe(998_997_760n);
  });

  it("payeeGraceElapsedV22 == payee_grace_elapsed (:142), incl. boundary, unresolved, no clock, overflow", () => {
    expect(CREATOR_PAYEE_GRACE_SLOTS_V22).toBe(RS_GRACE_SLOTS);
    const rs = 1_000n;
    const rows: [boolean, bigint, bigint | null][] = [];
    for (const resolved of [true, false]) {
      for (const now of [null, 0n, rs, rs + RS_GRACE_SLOTS - 1n, rs + RS_GRACE_SLOTS, rs + RS_GRACE_SLOTS + 1n, U64_MAX]) {
        rows.push([resolved, rs, now]);
      }
      rows.push([resolved, U64_MAX - RS_GRACE_SLOTS, U64_MAX]);
      rows.push([resolved, U64_MAX - RS_GRACE_SLOTS + 1n, U64_MAX]);
    }
    expect(rows.map((r) => payeeGraceElapsedV22(...r))).toEqual(rows.map((r) => rsGraceElapsed(...r)));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Handler account / wire requirements
// ---------------------------------------------------------------------------------------------------------------
const W = new PublicKey("ETDLAdiAyWnEUngspYczTXUceT6X8f92eZQvr8nmSkWB");
const pk = (): PublicKey => Keypair.generate().publicKey;

interface Ctx {
  market: PublicKey;
  vault: PublicKey;
  closer: PublicKey;
  closerDest: PublicKey;
  protoAuth: PublicKey;
  protoDest: PublicKey;
  payee: PublicKey;
  mint: PublicKey;
  closeEpoch: bigint;
  protoEpoch: bigint;
  assetEpoch: bigint;
}
function ctx(): Ctx {
  return {
    market: pk(), vault: pk(), closer: pk(), closerDest: pk(), protoAuth: pk(), protoDest: pk(), payee: pk(), mint: pk(),
    closeEpoch: 4n, protoEpoch: 9n, assetEpoch: 2n,
  };
}
const vaultAuth = (m: PublicKey): PublicKey => PublicKey.findProgramAddressSync([Buffer.from("vault"), m.toBuffer()], W)[0]; // :52341
function payeeRecord(m: PublicKey, asset: number): PublicKey { // :8139
  const idx = Buffer.alloc(2);
  idx.writeUInt16LE(asset);
  return PublicKey.findProgramAddressSync([Buffer.from("creator_fee_payee"), m.toBuffer(), idx], W)[0];
}
const canonicalAta = (owner: PublicKey, mint: PublicKey): PublicKey => // canonical_vault_address(owner, mint)
  PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID)[0];

type Req = { key?: PublicKey; signer?: true; writable?: true };
/** Fails the test (not the tx) if an instruction does not meet what the handler's account parsing requires. */
function checkAccounts(tag: number, ix: TransactionInstruction, reqs: Req[]): void {
  expect(ix.programId.equals(W), `tag ${tag} program id`).toBe(true);
  expect(ix.keys.length, `tag ${tag} account count`).toBeGreaterThanOrEqual(reqs.length);
  reqs.forEach((r, i) => {
    const k = ix.keys[i]!;
    if (r.key) expect(k.pubkey.toBase58(), `tag ${tag} [${i}] key`).toBe(r.key.toBase58());
    if (r.signer) expect(k.isSigner, `tag ${tag} [${i}] signer`).toBe(true);
    if (r.writable) expect(k.isWritable, `tag ${tag} [${i}] writable`).toBe(true);
  });
}
function u128(d: Buffer, o: number): bigint {
  return d.readBigUInt64LE(o) + (d.readBigUInt64LE(o + 8) << 64n);
}

// ---------------------------------------------------------------------------------------------------------------
// Executable model of the close-relevant handlers
// ---------------------------------------------------------------------------------------------------------------
interface Mkt {
  resolved: boolean;
  graceOver: boolean; // Clock-side payee_grace_elapsed result
  protocolOwed: bigint;
  payeePot: bigint; // asset 1: burned admin + payee recorded (route Payee)
  refusedPot: bigint; // asset 2: burned admin, no payee (route Refused)
  pool: bigint; // unbudgeted insurance pool backing the fee legs
  closed: boolean;
}
class TxErr extends Error {}

function applyIx(c: Ctx, s: Mkt, ix: TransactionInstruction): void {
  if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
    // CreateIdempotent for the payee's canonical ATA, paid by the closer.
    expect(ix.data.length === 1 && ix.data[0] === 1, "ATA CreateIdempotent").toBe(true);
    expect(ix.keys[0]!.pubkey.equals(c.closer) && ix.keys[0]!.isSigner).toBe(true);
    expect(ix.keys[1]!.pubkey.equals(canonicalAta(c.payee, c.mint))).toBe(true);
    expect(ix.keys[2]!.pubkey.equals(c.payee) && ix.keys[3]!.pubkey.equals(c.mint)).toBe(true);
    return;
  }
  const d = Buffer.from(ix.data);
  const va = vaultAuth(c.market);
  switch (d[0]) {
    case 84: { // :10868 / :24787
      expect(d.length).toBe(25);
      checkAccounts(84, ix, [
        { key: c.protoAuth, signer: true }, { key: c.market, writable: true }, { key: c.protoDest, writable: true },
        { key: c.vault, writable: true }, { key: va }, { key: TOKEN_PROGRAM_ID },
      ]);
      expect(u128(d, 1), "tag 84 amount 0 = all").toBe(0n);
      expect(d.readBigUInt64LE(17), "tag 84 protocol-fee epoch").toBe(c.protoEpoch);
      const t = s.protocolOwed < s.pool ? s.protocolOwed : s.pool;
      if (t === 0n) throw new TxErr("84: nothing to transfer (EngineLockActive)");
      s.protocolOwed -= t;
      s.pool -= t;
      return;
    }
    case 90: { // :10951 / :24962, payee route :25046
      expect(d.length).toBe(27);
      const amount = u128(d, 1);
      const asset = d.readUInt16LE(17);
      expect(asset).toBe(1);
      expect(d.readBigUInt64LE(19)).toBe(c.assetEpoch);
      checkAccounts(90, ix, [
        { key: c.closer, signer: true }, { key: c.market, writable: true }, { key: canonicalAta(c.payee, c.mint), writable: true },
        { key: c.vault, writable: true }, { key: va }, { key: TOKEN_PROGRAM_ID }, { key: payeeRecord(c.market, 1) },
      ]);
      if (amount === 0n || amount > s.payeePot) throw new TxErr("90: over-claim (62)");
      if (amount > s.pool) throw new TxErr("90: no surplus");
      s.payeePot -= amount;
      s.pool -= amount;
      return;
    }
    case 13: { // :10522 / :26749
      expect(d.length).toBe(9);
      expect(d.readBigUInt64LE(1)).toBe(c.closeEpoch);
      checkAccounts(13, ix, [
        { key: c.closer, signer: true, writable: true }, { key: c.market, writable: true }, { key: c.vault, writable: true },
        { key: va }, { key: c.closerDest, writable: true }, { key: TOKEN_PROGRAM_ID },
      ]);
      // :26857 re-book (terminal-empty Resolved only, :26655): creator_pot_orphaned (:155)
      if (s.resolved) {
        const moveRefused = s.refusedPot;
        const movePayee = s.graceOver ? s.payeePot : 0n;
        if (moveRefused + movePayee > 0n) {
          s.protocolOwed += moveRefused + movePayee;
          s.refusedPot -= moveRefused;
          s.payeePot -= movePayee;
          return; // Ok, not closed
        }
      }
      if (!s.resolved) throw new TxErr("13: EngineLockActive (mode != 1, :27096)");
      const outstanding = s.protocolOwed + s.payeePot + s.refusedPot;
      if ((outstanding < s.pool ? outstanding : s.pool) > 0n) throw new TxErr("13: CloseSlabFeesOutstanding (71)");
      s.closed = true;
      return;
    }
    default:
      throw new Error(`unexpected tag ${d[0]}`);
  }
}
/** Atomic transaction: all-or-nothing. Returns the error message, or null on success. */
function sendTx(c: Ctx, s: Mkt, ixs: TransactionInstruction[]): string | null {
  const draft = { ...s };
  try {
    for (const ix of ixs) applyIx(c, draft, ix);
  } catch (e) {
    if (e instanceof TxErr) return e.message;
    throw e;
  }
  Object.assign(s, draft);
  return null;
}

const FULL_POOL = 1_000_000_000n;
/** What a caller reads off chain before planning the next attempt. */
function argsFromState(c: Ctx, s: Mkt, poolTracked: boolean): CloseSlabAttemptArgs {
  const creatorFees: CloseSlabCreatorFeeLegV22[] = [
    { assetIndex: 1, route: "Payee", owed: s.payeePot, authorityEpoch: c.assetEpoch, payee: c.payee, vaultMint: c.mint },
    { assetIndex: 2, route: "Refused", owed: s.refusedPot, authorityEpoch: 0n },
  ];
  return {
    programId: W, market: c.market, vaultToken: c.vault, closer: c.closer, closerDestToken: c.closerDest,
    closeAuthorityEpoch: c.closeEpoch, hasLpVault: false,
    protocolFee: { authority: c.protoAuth, destToken: c.protoDest, authorityEpoch: c.protoEpoch, owed: s.protocolOwed },
    creatorFees,
    payeeGraceOver: payeeGraceElapsedV22(s.resolved, 100n, s.resolved && s.graceOver ? 100n + RS_GRACE_SLOTS : 99n),
    feeBackingAtoms: poolTracked ? s.pool : undefined,
  };
}

/** Drive the documented retry loop until the market is a tombstone or `maxTx` transactions were sent. */
function driveClose(c: Ctx, s: Mkt, poolTracked: boolean, maxTx = 4): { txs: number; failures: string[]; tags: number[][] } {
  const failures: string[] = [];
  const tags: number[][] = [];
  let txs = 0;
  const send = (ixs: TransactionInstruction[]): void => {
    txs++;
    tags.push(ixs.map((ix) => (ix.programId.equals(W) ? ix.data[0]! : -1)));
    const e = sendTx(c, s, ixs);
    if (e) failures.push(e);
  };
  while (!s.closed && txs < maxTx) {
    const a = argsFromState(c, s, poolTracked);
    if (a.payeeGraceOver && s.payeePot > 0n) {
      const [tx1, tx2] = planPayeeGraceCloseSequenceV22(a);
      send(tx1);
      if (!s.closed && txs < maxTx) send(tx2);
    } else {
      send(planCloseSlabAttempt(a));
    }
    if (failures.length) break;
  }
  return { txs, failures, tags };
}

describe("close plans executed against the handler model (resolved x grace x fees x pool)", () => {
  const rows: { resolved: boolean; graceOver: boolean; protocolOwed: bigint; payeePot: bigint; refusedPot: bigint; pool: bigint }[] = [];
  for (const resolved of [true, false])
    for (const graceOver of [false, true])
      for (const protocolOwed of [0n, 7n])
        for (const payeePot of [0n, 11n])
          for (const refusedPot of [0n, 5n])
            for (const pool of [FULL_POOL, 0n, 3n, 8n, 18n]) rows.push({ resolved, graceOver, protocolOwed, payeePot, refusedPot, pool });

  it(`resolved: every case closes within 3 tx with no failing tx (${rows.filter((r) => r.resolved).length} cases)`, () => {
    const out: string[] = [];
    for (const r of rows.filter((x) => x.resolved)) {
      for (const poolTracked of r.pool === FULL_POOL ? [false, true] : [true]) {
        const c = ctx();
        const s: Mkt = { ...r, closed: false };
        const res = driveClose(c, s, poolTracked);
        const bad = !s.closed || res.failures.length > 0 || res.txs > 3;
        if (bad) out.push(`${JSON.stringify({ ...r, poolTracked }, (_, v) => (typeof v === "bigint" ? `${v}` : v))} -> ${JSON.stringify(res)}`);
      }
    }
    expect(out).toEqual([]);
  }, 60_000);

  it("expected sequences (tags per tx) for the named cases", () => {
    const run = (r: Partial<Mkt>, poolTracked = false): number[][] => {
      const c = ctx();
      const s: Mkt = { resolved: true, graceOver: false, protocolOwed: 0n, payeePot: 0n, refusedPot: 0n, pool: FULL_POOL, closed: false, ...r };
      const res = driveClose(c, s, poolTracked);
      expect(res.failures).toEqual([]);
      expect(s.closed).toBe(true);
      return res.tags;
    };
    const ATA = -1;
    expect({
      none: run({}),
      protoOnly: run({ protocolOwed: 7n }),
      payeeInGrace: run({ payeePot: 11n }),
      payeeInGraceAndProto: run({ payeePot: 11n, protocolOwed: 7n }),
      payeeAfterGrace: run({ payeePot: 11n, graceOver: true }),
      payeeAfterGraceAndProto: run({ payeePot: 11n, graceOver: true, protocolOwed: 7n }),
      refusedOnly: run({ refusedPot: 5n }),
      payeeAfterGraceAndRefused: run({ payeePot: 11n, graceOver: true, refusedPot: 5n }),
      emptyPoolProtoOwed: run({ protocolOwed: 7n, pool: 0n }, true),
    }).toEqual({
      none: [[13]],
      protoOnly: [[84, 13]],
      payeeInGrace: [[ATA, 90, 13]],
      payeeInGraceAndProto: [[84, ATA, 90, 13]],
      // :26857 re-book returns Ok without closing, then tag 84 claims the re-booked atoms (planPayeeGraceCloseSequenceV22)
      payeeAfterGrace: [[13], [84, 13]],
      payeeAfterGraceAndProto: [[84, 13], [84, 13]],
      refusedOnly: [[13], [84, 13]],
      payeeAfterGraceAndRefused: [[13], [84, 13]],
      // empty pool: :27127 no longer refuses, and tag 84 would fail (transfer 0), so CloseSlab alone
      emptyPoolProtoOwed: [[13]],
    });
  });

  it("not resolved: CloseSlab refuses (:27096) and the grace is never over (:142), so no plan re-books", () => {
    const out: string[] = [];
    for (const r of rows.filter((x) => !x.resolved && x.pool === FULL_POOL)) {
      const c = ctx();
      const s: Mkt = { ...r, pool: FULL_POOL, closed: false };
      const a = argsFromState(c, s, false);
      expect(a.payeeGraceOver).toBe(false);
      const ixs = planCloseSlabAttempt(a);
      const before = { ...s };
      const e = sendTx(c, s, ixs);
      if (e !== "13: EngineLockActive (mode != 1, :27096)" || JSON.stringify(s, (_, v) => `${v}`) !== JSON.stringify(before, (_, v) => `${v}`)) {
        out.push(`${JSON.stringify(r, (_, v) => `${v}`)} -> ${e}`);
      }
      // a payee pot in grace is still planned as a tag 90 (it is claimable while Live too)
      expect(ixs.some((ix) => ix.programId.equals(W) && ix.data[0] === 90)).toBe(r.payeePot > 0n);
    }
    expect(out).toEqual([]);
  }, 30_000);

  it("planPayeeGraceCloseSequenceV22: tx1 re-books without closing, tx2 = [84 (amount 0), 13] closes", () => {
    const c = ctx();
    const s: Mkt = { resolved: true, graceOver: true, protocolOwed: 0n, payeePot: 11n, refusedPot: 0n, pool: FULL_POOL, closed: false };
    const [tx1, tx2] = planPayeeGraceCloseSequenceV22(argsFromState(c, s, true));
    expect(tx1.map((i) => i.data[0])).toEqual([13]);
    expect(sendTx(c, s, tx1)).toBeNull();
    expect([s.closed, s.payeePot, s.protocolOwed]).toEqual([false, 0n, 11n]);
    expect(tx2.map((i) => i.data[0])).toEqual([84, 13]);
    expect(sendTx(c, s, tx2)).toBeNull();
    expect(s.closed).toBe(true);
    // Sending tx2 again (already closed in reality) would fail at tag 84: the caller must check the tombstone first.
    expect(sendTx(c, { ...s, closed: false }, tx2)).toMatch(/^84:/);
  });
});

describe("CloseSlab optional accounts vs handler positions", () => {
  it("secondary pair at 6,7 (:27138), residue mint at 8 (:26906), escheat at 9 (:26919), aux after (:27045), all writable", () => {
    const c = ctx();
    const sv = pk(), sd = pk(), mint = pk(), esc = pk(), aux1 = pk(), aux2 = pk();
    const ixs = planCloseSlabAttempt({
      programId: W, market: c.market, vaultToken: c.vault, closer: c.closer, closerDestToken: c.closerDest,
      closeAuthorityEpoch: c.closeEpoch, hasLpVault: false,
      secondaryCollateral: { vault: sv, destAta: sd }, residueMint: mint, residueEscheatDest: esc,
      auxAccounts: [aux1, { pubkey: aux2, isSigner: false, isWritable: false }],
    });
    expect(ixs.length).toBe(1);
    const close = ixs[0]!;
    checkAccounts(13, close, [
      { key: c.closer, signer: true, writable: true }, { key: c.market, writable: true }, { key: c.vault, writable: true },
      { key: vaultAuth(c.market) }, { key: c.closerDest, writable: true }, { key: TOKEN_PROGRAM_ID },
      { key: sv, writable: true }, { key: sd, writable: true }, { key: mint, writable: true }, { key: esc, writable: true },
      { key: aux1, writable: true }, { key: aux2, writable: true },
    ]);
    expect(close.keys.length).toBe(12);
  });

  it("single collateral: residue mint at 6 (:26906), escheat at 7 (:26919)", () => {
    const c = ctx();
    const mint = pk(), esc = pk();
    const [close] = planCloseSlabAttempt({
      programId: W, market: c.market, vaultToken: c.vault, closer: c.closer, closerDestToken: c.closerDest,
      closeAuthorityEpoch: c.closeEpoch, hasLpVault: false, residueMint: mint, residueEscheatDest: esc,
    });
    expect(close!.keys.slice(6).map((k) => [k.pubkey.toBase58(), k.isWritable])).toEqual([[mint.toBase58(), true], [esc.toBase58(), true]]);
  });

  it("tag 41 (:24284): wire 17 B, [1..3] writable, [4] vault auth, [5] token, ledger at [6] writable (:41191)", () => {
    const c = ctx();
    const insAuth = pk(), insDest = pk(), ledger = pk();
    const ixs = planCloseSlabAttempt({
      programId: W, market: c.market, vaultToken: c.vault, closer: c.closer, closerDestToken: c.closerDest,
      closeAuthorityEpoch: c.closeEpoch, hasLpVault: false,
      insuranceRecredit: { authority: insAuth, destToken: insDest, amount: 33n, ledger },
    });
    expect(ixs.map((i) => i.data[0])).toEqual([41, 13]);
    const t41 = ixs[0]!;
    expect(t41.data.length).toBe(17);
    expect(u128(Buffer.from(t41.data), 1)).toBe(33n);
    checkAccounts(41, t41, [
      { key: insAuth }, { key: c.market, writable: true }, { key: insDest, writable: true }, { key: c.vault, writable: true },
      { key: vaultAuth(c.market) }, { key: TOKEN_PROGRAM_ID }, { key: ledger, writable: true },
    ]);
    // SDK marks [0] signer; the handler does not require it (W4-PAYOUT, permissionless). A superset: the tx still
    // lands when the authority signs, so it is not a mismatch for this plan (the planner documents the stake-PDA case).
    expect(t41.keys[0]!.isSigner).toBe(true);
  });

  it("LP-vault market: planner refuses (handler :26873 always EngineLockActive)", () => {
    const c = ctx();
    expect(() => planCloseSlabAttempt({
      programId: W, market: c.market, vaultToken: c.vault, closer: c.closer, closerDestToken: c.closerDest,
      closeAuthorityEpoch: c.closeEpoch, hasLpVault: true,
    })).toThrow(/LP vault/);
  });
});
