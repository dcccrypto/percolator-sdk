/**
 * Differential check: SDK buildRebalanceReduceIx (src/solana/market-lifecycle.ts) vs the
 * v2.2 wrapper's tag-44 handler, percolator-prog feat/v22-rc23-2026-10-22 @ a901ab01
 * (a901ab01f1b01c4dacc0483d3628f3d7ca812c16, src/v16_program.rs). Read with git show only,
 * no build. The prog side below is a line-by-line mirror of the cited Rust.
 *
 * Data (tag 44), little-endian, 35 bytes, no trailing bytes allowed:
 *   off  0  tag            u8    = 44                 decode arm :11079
 *   off  1  portfolio_id   u64   unsigned             :11080 read_u64 :12909 (from_le_bytes)
 *   off  9  position_epoch u64   unsigned             :11081
 *   off 17  asset_index    u16   unsigned             :11082 read_u16 :12918
 *   off 19  reduce_q       u128  unsigned             :11083 read_u128 :12936
 *   short input => InvalidInstructionData (read_* length checks); extra bytes =>
 *   InvalidInstructionData (:11593). Prog encoder pushes the same order (:12255-12266).
 *   reduce_q == 0 => InvalidInstruction (handle_rebalance_reduce :28689).
 *
 * Accounts (dispatch :18094 -> with_matcher_invalidations(&[2]) -> handle_rebalance_reduce
 * :28681 -> with_one_portfolio_view(owner_must_sign = true) :51374):
 *   [0] owner      signer          :51395, :51399 expect_signer
 *   [1] market     writable        :51396, :51401 expect_writable + expect_owner(program)
 *   [2] portfolio  writable         :51397, :51402 expect_writable + expect_owner(program)
 *   [3..5] OPTIONAL NFT-holder trio (registry, PositionNft PDA, signer NFT ATA), used only
 *          when all three are present (:51440 optional_nft_holder_accounts(accounts, 3),
 *          :47940). Owner == signer exits pass exactly 3 accounts; the SDK builder sends 3.
 *   No leverage-guard tail (lev_guard_split is only in handle_trade_cpi :48971/:48986).
 *   portfolio_id / position_epoch are a live CAS binding: mismatch => EngineProvenanceMismatch
 *   (:51423).
 */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  ACCOUNTS_REBALANCE_REDUCE,
  buildRebalanceReduceIx,
  type RebalanceReduceIxArgs,
} from "../src/solana/market-lifecycle.js";
import { IX_TAG } from "../src/abi/instructions.js";

const PROG_SHA = "a901ab01f1b01c4dacc0483d3628f3d7ca812c16";
const U64_MAX = (1n << 64n) - 1n;
const I64_MAX = (1n << 63n) - 1n;
const U128_MAX = (1n << 128n) - 1n;
const U16_MAX = 0xffff;

// ---- prog mirror: Instruction::decode arm 44 + trailing check (:11079-11084, :11593) ----
type ProgDecoded = { portfolioId: bigint; positionEpoch: bigint; assetIndex: number; reduceQ: bigint };
function progDecode44(input: Uint8Array): ProgDecoded {
  if (input.length < 1) throw new Error("InvalidInstructionData");
  if (input[0] !== 44) throw new Error("not tag 44");
  let off = 1;
  const take = (n: number): bigint => {
    if (input.length - off < n) throw new Error("InvalidInstructionData");
    let v = 0n;
    for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(input[off + i]!); // from_le_bytes
    off += n;
    return v;
  };
  const portfolioId = take(8);
  const positionEpoch = take(8);
  const assetIndex = Number(take(2));
  const reduceQ = take(16);
  if (off !== input.length) throw new Error("InvalidInstructionData");
  return { portfolioId, positionEpoch, assetIndex, reduceQ };
}

// ---- prog mirror: with_one_portfolio_view account checks (:51395-51402) ----
function progAccountCheck(keys: { isSigner: boolean; isWritable: boolean }[]): string {
  if (keys.length < 3) return "NotEnoughAccountKeys";
  if (!keys[0]!.isSigner) return "ExpectedSigner";
  if (!keys[1]!.isWritable) return "ExpectedWritable";
  if (!keys[2]!.isWritable) return "ExpectedWritable";
  return "ok";
}

const pk = (): PublicKey => Keypair.generate().publicKey;
const W = new PublicKey("ETDLAdiAyWnEUngspYczTXUceT6X8f92eZQvr8nmSkWB");
// Fixed keys: key generation per sweep row (875 rows) is slow and the keys do not affect the data bytes.
const OWNER = pk();
const MARKET = pk();
const PORTFOLIO = pk();
function args(over: Partial<RebalanceReduceIxArgs> = {}): RebalanceReduceIxArgs {
  return {
    programId: W, owner: OWNER, market: MARKET, portfolio: PORTFOLIO,
    portfolioId: 7n, positionEpoch: 3n, assetIndex: 0, reduceQ: 1n, ...over,
  };
}

describe(`tag 44 RebalanceReduce vs prog ${PROG_SHA.slice(0, 8)}`, () => {
  it("tag constant is 44 (decode arm :11079)", () => {
    expect(IX_TAG.RebalanceReduce).toBe(44);
  });

  it("account table matches with_one_portfolio_view :51395-51402 (owner s, market w, portfolio w)", () => {
    expect(ACCOUNTS_REBALANCE_REDUCE.map((s) => [s.name, s.signer, s.writable])).toEqual([
      ["owner", true, false],
      ["market", false, true],
      ["portfolio", false, true],
    ]);
    const a = args();
    const ix = buildRebalanceReduceIx(a);
    expect(ix.programId.equals(W)).toBe(true);
    expect(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual([
      [a.owner.toBase58(), true, false],
      [a.market.toBase58(), false, true],
      [a.portfolio.toBase58(), false, true],
    ]);
    // Exactly 3: fewer than 3 trailing accounts => owner==signer path, no NFT trio (:47940).
    expect(ix.keys.length).toBe(3);
    expect(progAccountCheck(ix.keys)).toBe("ok");
  });

  it("prog account check fails each flag the SDK sets (mirror is not vacuous)", () => {
    const ix = buildRebalanceReduceIx(args());
    const flip = (i: number, f: "isSigner" | "isWritable") =>
      ix.keys.map((k, j) => (j === i ? { ...k, [f]: !k[f] } : k));
    expect(progAccountCheck(flip(0, "isSigner"))).toBe("ExpectedSigner");
    expect(progAccountCheck(flip(1, "isWritable"))).toBe("ExpectedWritable");
    expect(progAccountCheck(flip(2, "isWritable"))).toBe("ExpectedWritable");
    expect(progAccountCheck(ix.keys.slice(0, 2))).toBe("NotEnoughAccountKeys");
  });

  it("fixed byte vector: 35 bytes, LE, field order portfolio_id, position_epoch, asset_index, reduce_q", () => {
    const ix = buildRebalanceReduceIx(args({
      portfolioId: 0x0102030405060708n, positionEpoch: 0x1112131415161718n,
      assetIndex: 0x2122, reduceQ: 0x404142434445464748494a4b4c4d4e4fn,
    }));
    expect(Buffer.from(ix.data).toString("hex")).toBe(
      "2c" + "0807060504030201" + "1817161514131211" + "2221" + "4f4e4d4c4b4a49484746454443424140",
    );
  });

  it("edge sweep: every row decodes under the prog mirror to the SDK inputs (35 bytes, no trailing)", () => {
    const ids = [0n, 1n, I64_MAX, I64_MAX + 1n, U64_MAX];
    const assets = [0, 1, 255, 256, U16_MAX];
    const qs = [1n, 2n, I64_MAX, U64_MAX, U64_MAX + 1n, 1n << 127n, U128_MAX];
    let rows = 0;
    const bad: string[] = [];
    for (const portfolioId of ids) for (const positionEpoch of [...ids].reverse())
      for (const assetIndex of assets) for (const reduceQ of qs) {
        const ix = buildRebalanceReduceIx(args({ portfolioId, positionEpoch, assetIndex, reduceQ }));
        const d = progDecode44(ix.data);
        if (ix.data.length !== 35 || d.portfolioId !== portfolioId || d.positionEpoch !== positionEpoch
          || d.assetIndex !== assetIndex || d.reduceQ !== reduceQ) {
          bad.push(`${portfolioId}/${positionEpoch}/${assetIndex}/${reduceQ}`);
        }
        rows++;
      }
    expect(rows).toBe(5 * 5 * 5 * 7);
    expect(bad).toEqual([]);
  });

  it("prog decoder rejects short and long payloads (mirror is not vacuous)", () => {
    const ix = buildRebalanceReduceIx(args());
    expect(() => progDecode44(ix.data.subarray(0, 34))).toThrow("InvalidInstructionData");
    expect(() => progDecode44(Buffer.concat([ix.data, Buffer.from([0])]))).toThrow("InvalidInstructionData");
  });

  it("SDK refuses what the prog would refuse or cannot encode: reduceQ 0 (:28689), negatives, overflow", () => {
    expect(() => buildRebalanceReduceIx(args({ reduceQ: 0n }))).toThrow(/reduceQ must be > 0/);
    expect(() => buildRebalanceReduceIx(args({ reduceQ: -1n }))).toThrow(/reduceQ must be > 0/);
    expect(() => buildRebalanceReduceIx(args({ reduceQ: U128_MAX + 1n }))).toThrow(/u128/);
    expect(() => buildRebalanceReduceIx(args({ portfolioId: -1n }))).toThrow();
    expect(() => buildRebalanceReduceIx(args({ portfolioId: U64_MAX + 1n }))).toThrow(/u64/);
    expect(() => buildRebalanceReduceIx(args({ positionEpoch: -1n }))).toThrow();
    expect(() => buildRebalanceReduceIx(args({ positionEpoch: U64_MAX + 1n }))).toThrow(/u64/);
    expect(() => buildRebalanceReduceIx(args({ assetIndex: -1 }))).toThrow(/encU16/);
    expect(() => buildRebalanceReduceIx(args({ assetIndex: U16_MAX + 1 }))).toThrow(/encU16/);
    expect(() => buildRebalanceReduceIx(args({ assetIndex: 1.5 }))).toThrow(/encU16/);
  });
});
