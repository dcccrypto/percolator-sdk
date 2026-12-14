/**
 * Offline differential test: `isClosedMarketTombstone` (src/solana/market-lifecycle.ts) vs the bytes the v2.2
 * program really leaves behind on every close path. No cargo, no sibling repo, no RPC.
 *
 * Source, read with `git show` (no checkout, no build):
 *   dcccrypto/percolator-prog `feat/v22-rc23-2026-10-22` @ a901ab01f1b01c4dacc0483d3628f3d7ca812c16
 *   (2026-12-11 tip, "Merge pull request #837"). All line numbers are in src/v16_program.rs.
 *
 * Header (`pub mod constants`): MAGIC 0x5045_5243_5631_3600 LE (:113), VERSION 19 (:152), KIND_* (:153..),
 * HEADER_LEN 16 (:158), KIND_CLOSED_MARKET 8 (:1297), CLOSED_MARKET_TOMBSTONE_RENT_LAMPORTS (:1331).
 * `write_header` (:4267) writes magic [0..8], version [8..10], kind [10] and zeroes [11..16].
 *
 * Every place the program closes or tombstones an account:
 *
 *  | path                                   | file:line            | account left behind                                    |
 *  |----------------------------------------|----------------------|--------------------------------------------------------|
 *  | CloseSlab (tag 13) retire, market      | :28043 realloc(16), :28044 write_closed_market_tombstone (:4325 fill(0) + write_header), :28049 lamports = 1,002,240 | 16 B: MAGIC, VERSION 19, kind 8, [11..16] = 0; program-owned, rent-exempt forever |
 *  | CloseSlab Ok WITHOUT close (rebook)    | :27861               | same length, kind 1 (fee legs re-booked)               |
 *  | CloseSlab Ok WITHOUT close (scan step) | :27892               | same length, kind 1 (scan progress stored)             |
 *  | CloseSlab vault token accounts         | :27966, :27997       | SPL close_account (token program; not a wrapper acct)  |
 *  | CloseSlab aux PDAs (ins_units 13, lp_vault registry 5, creator-fee payee 19) | :28306 close_slab_close_aux_pdas -> :28413 close_slab_drain_aux_pda | data fill(0) at its own length, 0 lamports (runtime purges -> gone) |
 *  | pool claim release (kind 18)           | :43514, :43546-:43548 | fill(0), realloc(0), assign(system), 0 lamports        |
 *  | ClosePortfolio (kind 2)                | :51322, :51333       | fill(0), realloc(0) on SBF, 0 lamports                 |
 *  | beta-gate market record (kind 23)      | :54920, :55002       | fill(0), 0 lamports                                    |
 *  | LP redemption execute / cancel (kind 6)| :36637-:36639, :37168-:37170 | consume_lp_redemption (:9157) zeroes magic only, 0 lamports |
 *  | LP vault registry close, tag 80 (kind 5)| :38325-:38331       | fill(0), 0 lamports                                    |
 *
 * Market geometry does not change the tombstone: CloseSlab reallocs to HEADER_LEN from any length, so a 1-slot
 * 4107 B market and an N-slot market (`market_account_len_for_capacity`, :5507; grown by :30255) end as the same
 * 16 bytes. An unmigrated 4059 B-family market (`migrate_market_4107`: old 1398 + N*2661 vs new 1382 + N*2725)
 * cannot be closed: `market_view_mut` (:5649) rejects its length until tag 126 migrates it (:47490), so it stays
 * open. Only market accounts are ever tombstoned; every other close zeroes data (or only the magic) or empties it.
 *
 * The program's own "closed" test (`beta_release_evidence`, :54623) is looser than the SDK's: not
 * program-owned, `data_len <= HEADER_LEN`, or 0 lamports. No program path leaves a market address at
 * <= 16 bytes other than the kind-8 tombstone, so the SDK's exact check (16 B and kind 8, or gone) agrees on
 * every reachable state. A gone account (null) is closed for both.
 */
import { describe, expect, it } from "vitest";
import { isClosedMarketTombstone, V17_KIND_CLOSED_MARKET } from "../src/solana/market-lifecycle.js";
import { V17_HEADER_LEN, V17_KIND_OFF, V17_MAGIC } from "../src/solana/slab.js";

const PROG = {
  sha: "a901ab01f1b01c4dacc0483d3628f3d7ca812c16",
  MAGIC: 0x5045_5243_5631_3600n, // :113
  VERSION: 19, // :152
  HEADER_LEN: 16, // :158
  KIND_CLOSED_MARKET: 8, // :1297
  KIND_MARKET: 1, // :153
  // :1331 (16 + 128) * 3480 * 2
  TOMBSTONE_RENT: (16 + 128) * 3_480 * 2,
  // migrate_market_4107.rs :28-37
  OLD_MIN_MARKET_LEN: 1398,
  OLD_SLOT_LEN: 2661,
  NEW_MIN_MARKET_LEN: 1382,
  NEW_SLOT_LEN: 2725,
} as const;

/** Every wrapper KIND_* the program names (src/v16_program.rs constants), closed-market excluded. */
const OTHER_KINDS: ReadonlyArray<[number, string]> = [
  [0, "zeroed"], [1, "MARKET"], [2, "PORTFOLIO"], [3, "BACKING_DOMAIN_LEDGER"], [4, "INSURANCE_LEDGER"],
  [5, "LP_VAULT_REGISTRY"], [6, "LP_REDEMPTION"], [7, "NFT_REGISTRY"], [9, "VAULT_LP_STATE"],
  [10, "VAULT_LP_EXT"], [11, "BOND_TRANCHE"], [12, "BOND_POSITION"], [13, "INSURANCE_UNITS"],
  [15, "G9_FEED_ALLOWLIST"], [16, "DEPTH_SOURCE"], [17, "LEV_GUARD"], [18, "POOL_CLAIM"], [19, "CREATOR_FEE_PAYEE"],
  [20, "BETA_GATE"], [21, "BETA_ALLOWLIST"], [22, "BETA_CREATOR"], [23, "BETA_MARKET"],
];

/** `write_header` (:4267) on a buffer of `len` bytes. */
function writeHeader(data: Uint8Array, kind: number, version: number = PROG.VERSION): void {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  dv.setBigUint64(0, PROG.MAGIC, true);
  dv.setUint16(8, version, true);
  data[10] = kind;
  data.fill(0, 11, PROG.HEADER_LEN);
}

/** A live market of `len` bytes: header kind 1, non-zero body (incl. the matcher nonce at [11..16]). */
function liveMarket(len: number, seed: number): Uint8Array {
  const d = new Uint8Array(len);
  for (let i = 0; i < len; i++) d[i] = (i * 31 + seed * 7 + 1) & 0xff;
  writeHeader(d, PROG.KIND_MARKET);
  d.fill(0xa5, 11, 16); // matcher nonce (:4333) is live data
  return d;
}

/** handle_close_slab tail: realloc(HEADER_LEN, false) (:28043) + write_closed_market_tombstone (:4325). */
function progCloseSlab(market: Uint8Array): Uint8Array {
  const out = market.slice(0, PROG.HEADER_LEN); // realloc shrink keeps the prefix
  if (out.length !== PROG.HEADER_LEN) throw new Error("InvalidAccountLen");
  out.fill(0);
  writeHeader(out, PROG.KIND_CLOSED_MARKET);
  return out;
}

/** Closable geometries: rc23 layout (4107 B at 1 slot), 1..4 slots. */
const GEOMETRIES: ReadonlyArray<{ name: string; len: number }> = [1, 2, 3, 4].map((n) => ({
  name: `new layout ${n} slot(s)`,
  len: PROG.NEW_MIN_MARKET_LEN + n * PROG.NEW_SLOT_LEN,
}));
/** Pre-migration 4059 B family, 1..4 slots: CloseSlab refuses (:5649) until migrated, so always open. */
const OLD_GEOMETRIES: ReadonlyArray<{ name: string; len: number }> = [1, 2, 3, 4].map((n) => ({
  name: `old layout ${n} slot(s)`,
  len: PROG.OLD_MIN_MARKET_LEN + n * PROG.OLD_SLOT_LEN,
}));
const ALL_LIVE = [...GEOMETRIES, ...OLD_GEOMETRIES];

describe(`isClosedMarketTombstone vs percolator-prog ${PROG.sha.slice(0, 8)} close paths`, () => {
  it("SDK constants match the program header", () => {
    expect(V17_MAGIC).toBe(PROG.MAGIC);
    expect(V17_HEADER_LEN).toBe(PROG.HEADER_LEN);
    expect(V17_KIND_OFF).toBe(10);
    expect(V17_KIND_CLOSED_MARKET).toBe(PROG.KIND_CLOSED_MARKET);
    expect(GEOMETRIES[0]!.len).toBe(4107);
    expect(OLD_GEOMETRIES[0]!.len).toBe(4059);
    expect(PROG.TOMBSTONE_RENT).toBe(1_002_240);
  });

  it("CloseSlab tombstone is exactly these 16 bytes and the SDK says closed", () => {
    const tomb = progCloseSlab(liveMarket(GEOMETRIES[0]!.len, 1));
    expect(Array.from(tomb)).toEqual([
      0x00, 0x36, 0x31, 0x56, 0x43, 0x52, 0x45, 0x50, // MAGIC "PERCV16\0" as u64 LE
      19, 0, // VERSION
      8, // KIND_CLOSED_MARKET
      0, 0, 0, 0, 0, // [11..16] zeroed (matcher nonce wiped)
    ]);
    expect(isClosedMarketTombstone(tomb)).toBe(true);
  });

  it.each(GEOMETRIES)("$name ($len B): before CloseSlab = open, after = the same 16 B tombstone = closed", ({ len }) => {
    const live = liveMarket(len, len);
    // CloseSlab Ok-without-close (:27861 rebook, :27892 scan step) leaves this account as is.
    expect(isClosedMarketTombstone(live)).toBe(false);
    const tomb = progCloseSlab(live);
    expect(tomb.length).toBe(16);
    expect(Array.from(tomb)).toEqual(Array.from(progCloseSlab(liveMarket(4107, 0))));
    expect(isClosedMarketTombstone(tomb)).toBe(true);
  });

  it.each(OLD_GEOMETRIES)("$name ($len B): unmigrated, CloseSlab refuses, stays open", ({ len }) => {
    expect(isClosedMarketTombstone(liveMarket(len, len))).toBe(false);
  });

  it("tombstone verdict does not depend on VERSION (older v2.2 builds stamp their own)", () => {
    for (const v of [17, 18, 19, 20]) {
      const t = new Uint8Array(16);
      writeHeader(t, PROG.KIND_CLOSED_MARKET, v);
      expect(isClosedMarketTombstone(t)).toBe(true);
    }
  });

  it("gone account (null) = closed, matching the program's own `beta_release_evidence` (:54623)", () => {
    expect(isClosedMarketTombstone(null)).toBe(true);
  });

  describe("near-misses must say NOT closed", () => {
    it.each(ALL_LIVE)("kind 8 at live length $len ($name)", ({ len }) => {
      const d = liveMarket(len, 3);
      d[10] = PROG.KIND_CLOSED_MARKET;
      expect(isClosedMarketTombstone(d)).toBe(false);
    });

    it.each(OTHER_KINDS)("kind %i (%s) at 16 bytes", (kind) => {
      const d = new Uint8Array(16);
      writeHeader(d, kind);
      expect(isClosedMarketTombstone(d)).toBe(false);
    });

    it("every non-8 kind byte 0..255 at 16 bytes", () => {
      for (let k = 0; k < 256; k++) {
        if (k === 8) continue;
        const d = progCloseSlab(liveMarket(4107, k));
        d[10] = k;
        expect(isClosedMarketTombstone(d), `kind ${k}`).toBe(false);
      }
    });

    it("empty data (0 B, e.g. realloc(0) closes at :43547 / :51333 before purge)", () => {
      expect(isClosedMarketTombstone(new Uint8Array(0))).toBe(false);
    });

    it("kind 8 at 15 and 17 bytes, and an all-zero 16 B account", () => {
      for (const len of [1, 11, 15, 17, 32]) {
        const d = new Uint8Array(len);
        if (len > 10) d[10] = 8;
        expect(isClosedMarketTombstone(d), `len ${len}`).toBe(false);
      }
      expect(isClosedMarketTombstone(new Uint8Array(16))).toBe(false);
    });

    it("aux closes (:28413 drain) leave zeroed data at full length, never a tombstone", () => {
      for (const len of [16 + 64, 4107, 10_607]) {
        expect(isClosedMarketTombstone(new Uint8Array(len))).toBe(false);
      }
    });
  });
});
