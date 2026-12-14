/**
 * isClosedMarketTombstone vs the v2.2 program (percolator-prog feat/v22-rc23-2026-10-22 7ac98e29).
 *
 * handle_close_slab (src/v16_program.rs:28274-28280) reallocs the market to HEADER_LEN (16),
 * writes write_header(KIND_CLOSED_MARKET = 8) (:4332, header kind at byte 10 per :4280) and keeps
 * CLOSED_MARKET_TOMBSTONE_RENT_LAMPORTS in the account, never 0. No other v2.2 path zeroes the
 * market's lamports or reallocs it to 0, so a retired market always reads back as 16 bytes, kind 8.
 * A null read (account missing: wrong cluster, wrong address, lagging RPC node) is therefore NOT
 * proof of retirement and must not stop a CloseSlab retry loop.
 */
import { describe, expect, it } from "vitest";
import { isClosedMarketTombstone, V17_KIND_CLOSED_MARKET } from "../src/solana/market-lifecycle.js";
import { V17_HEADER_LEN, V17_KIND_OFF, V17_MAGIC } from "../src/solana/slab.js";

/** Program write_header: MAGIC u64 LE [0..8], VERSION u16 LE [8..10], kind [10], zeros [11..16]. */
function header(len: number, kind: number): Uint8Array {
  const d = new Uint8Array(len);
  new DataView(d.buffer).setBigUint64(0, V17_MAGIC, true);
  d[8] = 19; // VERSION (prog :152)
  d[V17_KIND_OFF] = kind;
  return d;
}

describe("isClosedMarketTombstone", () => {
  it("program constants: 16-byte header, kind byte 10, closed kind 8", () => {
    expect(V17_HEADER_LEN).toBe(16);
    expect(V17_KIND_OFF).toBe(10);
    expect(V17_KIND_CLOSED_MARKET).toBe(8);
  });

  it("16-byte kind-8 header (what CloseSlab leaves) = retired", () => {
    expect(isClosedMarketTombstone(header(16, 8))).toBe(true);
  });

  it("null (account missing) is NOT retired: v2.2 CloseSlab never deletes the market", () => {
    expect(isClosedMarketTombstone(null)).toBe(false);
  });

  it("full-size live market (kind 1) = not retired, even if CloseSlab returned Ok", () => {
    expect(isClosedMarketTombstone(header(24600, 1))).toBe(false);
  });

  it("full-size account whose kind byte reads 8 = not retired (not shrunk)", () => {
    expect(isClosedMarketTombstone(header(24600, 8))).toBe(false);
  });

  it("16-byte account with a non-8 kind = not retired", () => {
    for (const kind of [0, 1, 2, 5, 7, 9, 255]) {
      expect(isClosedMarketTombstone(header(16, kind))).toBe(false);
    }
  });

  it("zero-length data (not reachable from v2.2 CloseSlab; defensive) = not retired", () => {
    expect(isClosedMarketTombstone(new Uint8Array(0))).toBe(false);
  });
});
