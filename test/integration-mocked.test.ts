/**
 * PERC-8339: Offline / mocked integration test suite for mainnet smoke paths.
 *
 * All tests run without a live RPC connection — network calls are replaced with
 * in-process mocks that return realistic on-chain-shaped data.
 *
 * Coverage:
 *   1. discoverMarkets() — mocked getProgramAccounts, sequential mode
 *   2. fetchAdlRankedPositions() — mocked getAccountInfo returning valid slab bytes
 *   3. buildAdlTransaction() — end-to-end: mock slab → rank → instruction output
 *   4. fetchAdlRankings() — mocked HTTP fetch returning /api/adl/rankings JSON
 *   5. Error codes 61-65 — parseErrorFromLogs with realistic on-chain error logs
 */

import { describe, it, expect } from "vitest";
import { PublicKey, Connection, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";

// SDK under test
import { discoverMarkets } from "../src/solana/discovery.js";
import {
  fetchAdlRankedPositions,
  buildAdlTransaction,
  buildAdlInstruction,
  fetchAdlRankings,
  rankAdlPositions,
  isAdlTriggered,
  parseAdlEvent,
  selectAdlTarget,
} from "../src/solana/adl.js";
import {
  parseErrorFromLogs,
  decodeError,
  PERCOLATOR_ERRORS,
} from "../src/abi/errors.js";
import { detectSlabLayout, parseWrapperConfigV17 } from "../src/solana/slab.js";
import v22DiscoveryFixture from "./fixtures/v22-discovery-memcmp-devnet.json";

// ============================================================================
// Slab fixture builder
// ============================================================================

/**
 * Build a minimal but structurally valid V1M small slab (65_416 bytes).
 *
 * SLAB_TIERS_V1M.small!.dataSize=65_416 maps to the V1M layout (mainnet program ESa89R5):
 *   ENGINE_OFF=640, CONFIG_LEN=536, BITMAP_OFF_REL=720, pnlPosTotOff=552
 *   accountsOff_abs=1928, bitmapAbs=1360, acctOwnerOff=184, acctPositionSizeOff=80
 *
 * Only the bytes that affect the fields read by the SDK are filled.
 * The resulting buffer is accepted by detectSlabLayout, parseConfig,
 * parseEngine, and rankAdlPositions.
 */
function buildV1SmallSlab(opts: {
  pnlPosTot?: bigint;
  maxPnlCap?: bigint;
  /** List of user accounts to embed: idx, pnl, capital, positionSize */
  accounts?: Array<{ idx: number; pnl: bigint; capital: bigint; positionSize: bigint }>;
} = {}): Uint8Array {
  // V1M small slab: 65,416 bytes (ENGINE_OFF=640, ACCOUNT_SIZE=248, BITMAP_OFF_REL=720)
  // 1928 (accountsOff) + 256*248 (accounts) = 65,416.
  const size = 65_416;
  const buf = Buffer.alloc(size, 0);
  const dv = new DataView(buf.buffer);

  // ---- HEADER (offset 0) ----
  // magic: "PERCOLAT" = 0x504552434f4c4154  (LE)
  dv.setBigUint64(0, 0x504552434f4c4154n, true);
  // version = 1
  dv.setUint32(8, 1, true);
  buf[12] = 255; // bump
  buf.set(new PublicKey("SysvarC1ock11111111111111111111111111111111").toBytes(), 16);

  // ---- CONFIG (offset 104, V1M_CONFIG_LEN=536) ----
  // Collateral mint / vault / index_feed_id  (each 32 bytes starting at 104)
  buf.set(new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v").toBytes(), 104);
  buf.set(new PublicKey("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM").toBytes(), 136);
  buf.set(new PublicKey("So11111111111111111111111111111111111111112").toBytes(), 168);
  // max_staleness_slots u64 at 200
  dv.setBigUint64(200, 200n, true);
  // conf_filter_bps u16 at 208, vault_authority_bump u8 at 210, unit_scale u32 at 212
  dv.setUint16(208, 100, true);
  buf[210] = 254;
  dv.setUint32(212, 1_000_000, true);

  // maxPnlCap (u64 LE) — offset within config:
  //   3 pubkeys(96) + maxStaleness(8)+confFilter(2)+bump(1)+invert(1)+unitScale(4)=16
  //   + 5 funding fields: 8+8+16+8+8=48 (extended funding fields removed in V12_1 rebase)
  //   + 8 thresh fields: 16+8+8+8+8+16+16+16=96
  //   + oracleAuthority(32)+authorityPriceE6(8)+authorityTimestamp(8)=48
  //   + oraclePriceCapE2bps(8)+lastEffPriceE6(8)+oiCapMultiplierBps(8)=24
  //   → 328 bytes before maxPnlCap → absolute = 104 + 328 = 432
  dv.setBigUint64(432, opts.maxPnlCap ?? 0n, true);

  // ---- ENGINE (V1M: ENGINE_OFF=640, BITMAP_OFF_REL=720, bitmapAbs=1360) ----
  // SLAB_TIERS_V1M.small!.dataSize=65_416 → detectSlabLayout returns V1M layout:
  //   engineOff=640, pnlPosTotOff=552, bitmapAbs=1360, accountsOff=1928, acctOwnerOff=184
  // pnlPosTot u128 at absolute = 640 + 552 = 1192
  if (opts.pnlPosTot !== undefined) {
    writeBigUint128LE(buf, 1192, opts.pnlPosTot);
  }

  // ---- ACCOUNTS ----
  // V1M small: accountsOff=1928, bitmapAbs=1360, acctOwnerOff=184
  const ACCOUNTS_OFF = 1928;
  const ACCOUNT_SIZE = 248;
  const BITMAP_ABS   = 1360; // 640 + 720

  for (const acct of (opts.accounts ?? [])) {
    const base = ACCOUNTS_OFF + acct.idx * ACCOUNT_SIZE;
    if (base + ACCOUNT_SIZE > size) throw new Error(`Account idx ${acct.idx} out of range`);
    dv.setBigUint64(base + 0, BigInt(acct.idx + 1), true); // account_id
    writeBigUint128LE(buf, base + 8, acct.capital < 0n ? 0n : acct.capital); // capital u128
    buf[base + 24] = 0; // kind = User
    writeBigInt128LE(buf, base + 32, acct.pnl);             // pnl i128
    writeBigInt128LE(buf, base + 80, acct.positionSize);    // positionSize i128
    // owner pubkey at acctOwnerOff=184 (V1M)
    const ownerSeed = `ACCT${String(acct.idx).padStart(7, "0")}11111111111111111111111`;
    buf.set(Buffer.from(ownerSeed.slice(0, 32)), base + 184);
    setBitmapBit(buf, BITMAP_ABS, acct.idx);
  }

  return new Uint8Array(buf);
}

// ---- u128/i128 LE write helpers ----

function writeBigUint128LE(buf: Buffer, off: number, v: bigint): void {
  const lo = v & 0xFFFF_FFFF_FFFF_FFFFn;
  const hi = (v >> 64n) & 0xFFFF_FFFF_FFFF_FFFFn;
  const dv = new DataView(buf.buffer, buf.byteOffset);
  dv.setBigUint64(off, lo, true);
  dv.setBigUint64(off + 8, hi, true);
}

function writeBigInt128LE(buf: Buffer, off: number, v: bigint): void {
  // Two's complement 128-bit LE
  const mask = (1n << 128n) - 1n;
  const raw = v < 0n ? (v + (1n << 128n)) & mask : v & mask;
  writeBigUint128LE(buf, off, raw);
}

function setBitmapBit(buf: Buffer, bitmapAbs: number, idx: number): void {
  const word = Math.floor(idx / 64);
  const bit = idx % 64;
  const dv = new DataView(buf.buffer, buf.byteOffset);
  const current = dv.getBigUint64(bitmapAbs + word * 8, true);
  dv.setBigUint64(bitmapAbs + word * 8, current | (1n << BigInt(bit)), true);
}

// ---- Connection mock factory ----

function makeConnection(opts: {
  slabData?: Uint8Array;
  programAccounts?: Array<{ pubkey: PublicKey; account: { data: Buffer; owner: PublicKey; lamports: number; executable: boolean; rentEpoch: number } }>;
}): Connection {
  return {
    getAccountInfo: async (_key: PublicKey) => {
      if (!opts.slabData) return null;
      return {
        data: Buffer.from(opts.slabData),
        owner: new PublicKey("11111111111111111111111111111111"),
        lamports: 10_000_000,
        executable: false,
        rentEpoch: 0,
      };
    },
    getProgramAccounts: async (programId: PublicKey, config?: unknown) =>
      rpcGetProgramAccounts(opts.programAccounts ?? [], programId, config),
  } as unknown as Connection;
}

// ---- getProgramAccounts semantics, as an RPC node applies them ----

type MockProgramAccount = NonNullable<Parameters<typeof makeConnection>[0]["programAccounts"]>[number];
type GpaFilter = { dataSize?: number; memcmp?: { offset: number; bytes: string; encoding?: string } };
type GpaConfig = { filters?: GpaFilter[]; dataSlice?: { offset: number; length: number } };

const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Strict base58 decode (leading '1' = leading 0x00 byte); throws on a non-alphabet char like the RPC does. */
function base58Decode(s: string): Uint8Array {
  let n = 0n;
  for (const ch of s) {
    const v = B58_ALPHABET.indexOf(ch);
    if (v < 0) throw new Error(`mock RPC: invalid base58 character ${JSON.stringify(ch)}`);
    n = n * 58n + BigInt(v);
  }
  const body: number[] = [];
  while (n > 0n) { body.unshift(Number(n & 0xffn)); n >>= 8n; }
  let zeros = 0;
  while (zeros < s.length && s[zeros] === "1") zeros++;
  return Uint8Array.from([...new Array(zeros).fill(0), ...body]);
}

/** memcmp `bytes` per its `encoding` — base58 when absent (the RPC default), else base64. */
function memcmpBytes(m: { bytes: string; encoding?: string }): Uint8Array {
  if (m.encoding === undefined || m.encoding === "base58") return base58Decode(m.bytes);
  if (m.encoding === "base64") {
    const b = Buffer.from(m.bytes, "base64");
    if (b.toString("base64") !== m.bytes) throw new Error(`mock RPC: invalid base64 ${JSON.stringify(m.bytes)}`); // node rejects; Buffer skips bad chars
    return new Uint8Array(b);
  }
  throw new Error(`mock RPC: unsupported memcmp encoding ${m.encoding}`);
}

function matchesFilter(data: Uint8Array, f: GpaFilter): boolean {
  if (f.dataSize !== undefined) return data.length === f.dataSize;
  if (f.memcmp !== undefined) {
    const want = memcmpBytes(f.memcmp);
    const { offset } = f.memcmp;
    if (offset + want.length > data.length) return false; // node: out-of-range memcmp never matches
    for (let i = 0; i < want.length; i++) if (data[offset + i] !== want[i]) return false;
    return true;
  }
  throw new Error(`mock RPC: unknown filter ${JSON.stringify(f)}`);
}

/**
 * getProgramAccounts as a node runs it: owner == programId, every filter ANDed against the FULL
 * account data (dataSize = exact length, memcmp = offset + decoded bytes), then dataSlice cuts
 * data[offset, offset+length) (clamped to the account, possibly empty). Filters never see the slice.
 */
function rpcGetProgramAccounts(accounts: MockProgramAccount[], programId: PublicKey, config?: unknown): MockProgramAccount[] {
  const cfg = (config ?? {}) as GpaConfig;
  const filters = cfg.filters ?? [];
  return accounts
    .filter(e => e.account.owner.equals(programId))
    .filter(e => filters.every(f => matchesFilter(e.account.data, f)))
    .map(e => {
      if (!cfg.dataSlice) return e;
      const { offset, length } = cfg.dataSlice;
      return { ...e, account: { ...e.account, data: Buffer.from(e.account.data.subarray(offset, offset + length)) } };
    });
}

// ---- Real v2.2 devnet fixture (address + slot in the JSON header) ----

type DevnetFixtureAccount = { role: string; address: string; owner: string; lamports: number; data_length: number; version: number; kind: number; data_base64: string };
const V22_DEVNET = v22DiscoveryFixture as { slot: number; program_id: string; accounts: DevnetFixtureAccount[] };

function fixtureAccount(role: string): MockProgramAccount {
  const a = V22_DEVNET.accounts.find(x => x.role === role)!;
  return {
    pubkey: new PublicKey(a.address),
    account: { data: Buffer.from(a.data_base64, "base64"), owner: new PublicKey(a.owner), lamports: a.lamports, executable: false, rentEpoch: 0 },
  };
}

const PROGRAM_ID = new PublicKey("EXsr2Tfz8ntWYP3vgCStdknFBoafvJQugJKAh4nFdo8f");
const SLAB_KEY   = new PublicKey("7rUiMfQVTRMJb44fzDT7Gq1BGtioN3UVqNKaMVuqyqyH");
const ORACLE_KEY = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const CALLER     = new PublicKey("5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1");

// ============================================================================
// 1. discoverMarkets() — mocked getProgramAccounts
// ============================================================================

describe("discoverMarkets — mocked RPC (PERC-8339)", () => {
  it("returns empty array when no program accounts match", async () => {
    const conn = makeConnection({ programAccounts: [] });
    const markets = await discoverMarkets(conn, PROGRAM_ID);
    expect(markets).toEqual([]);
  });

  it("returns a discovered market when getProgramAccounts returns a valid slab", async () => {
    const slabData = buildV1SmallSlab();
    const conn = makeConnection({
      programAccounts: [
        {
          pubkey: SLAB_KEY,
          account: {
            data: Buffer.from(slabData),
            owner: PROGRAM_ID,
            lamports: 10_000_000,
            executable: false,
            rentEpoch: 0,
          },
        },
      ],
    });

    const markets = await discoverMarkets(conn, PROGRAM_ID);
    expect(markets.length).toBe(1);
    expect(markets[0].slabAddress.equals(SLAB_KEY)).toBe(true);
    expect(markets[0].header.version).toBe(1);
  });

  it("detects layout correctly for the V1M small slab fixture (65_416 bytes)", () => {
    const slabData = buildV1SmallSlab();
    expect(slabData.length).toBe(65_416); // V1M small
    const layout = detectSlabLayout(slabData.length);
    expect(layout).not.toBeNull();
    expect(layout!.maxAccounts).toBe(256);
    expect(layout!.accountSize).toBe(248);
  });

  it("sequential mode returns markets without throwing on 429 retry paths", async () => {
    let callCount = 0;
    const conn = {
      getProgramAccounts: async (_programId: PublicKey, _cfg: unknown) => {
        callCount++;
        return [];
      },
    } as unknown as Connection;

    const markets = await discoverMarkets(conn, PROGRAM_ID, {
      sequential: true,
      interTierDelayMs: 0,
      rateLimitBackoffMs: [0, 0],
    });

    expect(markets).toEqual([]);
    expect(callCount).toBeGreaterThan(0);
  });

  it("returns discovered market from mocked slab data", async () => {
    const slabData = buildV1SmallSlab();
    const conn = makeConnection({
      programAccounts: [
        {
          pubkey: SLAB_KEY,
          account: {
            data: Buffer.from(slabData),
            owner: PROGRAM_ID,
            lamports: 10_000_000,
            executable: false,
            rentEpoch: 0,
          },
        },
      ],
    });

    const markets = await discoverMarkets(conn, PROGRAM_ID);
    // V1M slab (65_416 bytes) is discovered via the matching tier dataSize query.
    // The filter-aware mock returns it only for the V1M-small tier query; config
    // field offsets align with the V1M layout, so discovery succeeds cleanly.
    expect(markets.length).toBe(1);
    expect(markets[0].slabAddress.equals(SLAB_KEY)).toBe(true);
  });

  it("handles multiple markets in parallel mode", async () => {
    const slabData = buildV1SmallSlab();
    const slab2 = new PublicKey("3Eq3G6fiPFkvqQdUXNMGRrgqVCcNV74Mo7Td9qhvq3HR");
    const conn = {
      getProgramAccounts: async (_programId: PublicKey, _cfg: unknown) => {
        return [
          { pubkey: SLAB_KEY, account: { data: Buffer.from(slabData), owner: PROGRAM_ID, lamports: 10_000_000, executable: false, rentEpoch: 0 } },
          { pubkey: slab2,    account: { data: Buffer.from(slabData), owner: PROGRAM_ID, lamports: 10_000_000, executable: false, rentEpoch: 0 } },
        ];
      },
    } as unknown as Connection;

    const markets = await discoverMarkets(conn, PROGRAM_ID);
    // Each tier query returns both slabs — they will be deduplicated by address
    const addrs = new Set(markets.map(m => m.slabAddress.toBase58()));
    expect(addrs.size).toBe(2);
  });
});

// ============================================================================
// 1b. Mock RPC fidelity: memcmp + dataSlice applied like a node
// ============================================================================

describe("mock getProgramAccounts — memcmp/dataSlice semantics", () => {
  const V22_PROGRAM = new PublicKey(V22_DEVNET.program_id);
  const market = fixtureAccount("market");
  const V17_MAGIC_LE = Buffer.from([0x00, 0x36, 0x31, 0x56, 0x43, 0x52, 0x45, 0x50]);

  it("memcmp matches decoded bytes at the exact offset only (base64 and base58)", () => {
    const accts = [market];
    const at = (offset: number, bytes: string, encoding?: string) =>
      rpcGetProgramAccounts(accts, V22_PROGRAM, { filters: [{ memcmp: { offset, bytes, encoding } }] }).length;
    expect(at(0, V17_MAGIC_LE.toString("base64"), "base64")).toBe(1);
    expect(at(1, V17_MAGIC_LE.toString("base64"), "base64")).toBe(0);
    // base58 (the RPC default encoding when `encoding` is absent)
    const pk = new PublicKey(market.account.data.subarray(16, 48)); // 32 bytes → base58 via PublicKey
    expect(at(16, pk.toBase58())).toBe(1);
    expect(at(17, pk.toBase58())).toBe(0);
    // the legacy TALOCREP filter the SDK sends must not match a PERCV16 account
    expect(at(0, "F6P2QNqpQV5")).toBe(0);
    // out-of-range memcmp never matches
    expect(at(market.account.data.length - 4, V17_MAGIC_LE.toString("base64"), "base64")).toBe(0);
  });

  it("base58 decode of the SDK's TALOCREP literal is the PERCOLAT LE magic", () => {
    expect(Buffer.from(base58Decode("F6P2QNqpQV5")).toString("latin1")).toBe("TALOCREP");
  });

  it("filters see full data; dataSlice cuts [offset, offset+length) after filtering", () => {
    const full = market.account.data;
    const sliced = rpcGetProgramAccounts([market], V22_PROGRAM, {
      filters: [{ dataSize: full.length }],
      dataSlice: { offset: 8, length: 4 },
    });
    expect(sliced).toHaveLength(1);
    expect(Buffer.from(sliced[0].account.data).equals(full.subarray(8, 12))).toBe(true);
    // dataSize is checked against the full account, not the slice
    expect(rpcGetProgramAccounts([market], V22_PROGRAM, { filters: [{ dataSize: 4 }], dataSlice: { offset: 8, length: 4 } })).toHaveLength(0);
    // slice past the end clamps to empty, like the node
    const past = rpcGetProgramAccounts([market], V22_PROGRAM, { dataSlice: { offset: full.length + 10, length: 16 } });
    expect(past[0].account.data.length).toBe(0);
    // the fixture itself is unchanged
    expect(market.account.data.length).toBe(V22_DEVNET.accounts.find(x => x.role === "market")!.data_length);
  });

  it("only returns accounts owned by the queried program", () => {
    expect(rpcGetProgramAccounts([market], PROGRAM_ID, {})).toHaveLength(0);
    expect(rpcGetProgramAccounts([market], V22_PROGRAM, {})).toHaveLength(1);
  });
});

// ============================================================================
// 1c. discoverMarkets() — real v2.2 devnet accounts through the v17 memcmp branch
// ============================================================================

describe("discoverMarkets — real v2.2 devnet market via memcmp (fixture slot " + V22_DEVNET.slot + ")", () => {
  const V22_PROGRAM = new PublicKey(V22_DEVNET.program_id);
  const market = fixtureAccount("market");
  const portfolio = fixtureAccount("portfolio");

  it("fixture is a PERCV16 VERSION 19 kind-1 market and a kind-2 portfolio, both larger than the header slice", () => {
    for (const a of [market, portfolio]) {
      expect(a.account.data.subarray(0, 8).toString("hex")).toBe("0036315643524550");
      expect(a.account.data.readUInt16LE(8)).toBe(19);
      expect(a.account.data.length).toBeGreaterThan(1940);
    }
    expect(market.account.data[10]).toBe(1);
    expect(portfolio.account.data[10]).toBe(2);
  });

  it("finds the market, filters out the portfolio, and parses the 1940-byte dataSlice", async () => {
    const calls: Array<{ cfg: GpaConfig; returned: number[] }> = [];
    const conn = {
      getProgramAccounts: async (programId: PublicKey, config?: unknown) => {
        const out = rpcGetProgramAccounts([market, portfolio], programId, config);
        calls.push({ cfg: config as GpaConfig, returned: out.map(e => e.account.data.length) });
        return out;
      },
    } as unknown as Connection;

    const markets = await discoverMarkets(conn, V22_PROGRAM);

    expect(markets).toHaveLength(1);
    expect(markets[0].slabAddress.equals(market.pubkey)).toBe(true);
    expect(markets[0].wrapperVersion).toBe(19);
    expect(markets[0].configV17).toEqual(parseWrapperConfigV17(new Uint8Array(market.account.data)));

    // Exactly one query matched anything: the v17 memcmp, returning both accounts sliced to 1940 bytes.
    const hits = calls.filter(c => c.returned.length > 0);
    expect(hits).toHaveLength(1);
    expect(hits[0].cfg.filters?.[0]?.memcmp?.offset).toBe(0);
    expect(hits[0].returned).toEqual([1940, 1940]);
  });

  it("returns nothing for a portfolio-only program (kind gate, not the memcmp, drops it)", async () => {
    let memcmpReturned = 0;
    const conn = {
      getProgramAccounts: async (programId: PublicKey, config?: unknown) => {
        const out = rpcGetProgramAccounts([portfolio], programId, config);
        if ((config as GpaConfig | undefined)?.filters?.some(f => f.memcmp)) memcmpReturned += out.length;
        return out;
      },
    } as unknown as Connection;
    expect(await discoverMarkets(conn, V22_PROGRAM)).toEqual([]);
    expect(memcmpReturned).toBe(1); // the PERCV16 memcmp did hand the portfolio to discovery
  });
});

// ============================================================================
// 2. fetchAdlRankedPositions() — mocked getAccountInfo
// ============================================================================

describe("fetchAdlRankedPositions — mocked RPC (PERC-8339)", () => {
  it("returns empty ranked list when slab has no open positions", async () => {
    const slabData = buildV1SmallSlab({ pnlPosTot: 0n, maxPnlCap: 1_000_000n });
    const conn = makeConnection({ slabData });

    const result = await fetchAdlRankedPositions(conn, SLAB_KEY);
    expect(result.ranked).toHaveLength(0);
    expect(result.longs).toHaveLength(0);
    expect(result.shorts).toHaveLength(0);
    expect(result.isTriggered).toBe(false);
  });

  it("returns positions ranked by pnlPct when slab has open user accounts", async () => {
    const slabData = buildV1SmallSlab({
      pnlPosTot: 0n,
      maxPnlCap: 0n, // ADL disabled — no trigger
      accounts: [
        { idx: 0, positionSize: 1_000_000_000n, pnl: 200_000n, capital: 1_000_000n },
        { idx: 1, positionSize: 2_000_000_000n, pnl: 50_000n,  capital: 1_000_000n },
        { idx: 2, positionSize: 500_000_000n,   pnl: 300_000n, capital: 1_000_000n },
      ],
    });
    const conn = makeConnection({ slabData });

    const result = await fetchAdlRankedPositions(conn, SLAB_KEY);
    expect(result.ranked).toHaveLength(3);
    // Highest pnlPct first: idx 2 (30%), idx 0 (20%), idx 1 (5%)
    expect(result.ranked[0].idx).toBe(2);
    expect(result.ranked[1].idx).toBe(0);
    expect(result.ranked[2].idx).toBe(1);
    // ADL ranks
    expect(result.ranked[0].adlRank).toBe(0);
    expect(result.ranked[2].adlRank).toBe(2);
  });

  it("correctly separates longs and shorts", async () => {
    const slabData = buildV1SmallSlab({
      accounts: [
        { idx: 0, positionSize:  1_000_000n, pnl: 100_000n, capital: 500_000n }, // long
        { idx: 1, positionSize: -2_000_000n, pnl: 150_000n, capital: 500_000n }, // short
        { idx: 2, positionSize:  3_000_000n, pnl:  50_000n, capital: 500_000n }, // long
      ],
    });
    const conn = makeConnection({ slabData });

    const { longs, shorts } = await fetchAdlRankedPositions(conn, SLAB_KEY);
    expect(longs.length).toBe(2);
    expect(shorts.length).toBe(1);
    expect(shorts[0].idx).toBe(1);
    expect(longs.every(p => p.positionSize > 0n)).toBe(true);
  });

  it("isTriggered=true when pnlPosTot > maxPnlCap", async () => {
    const slabData = buildV1SmallSlab({
      pnlPosTot: 5_000_000n,
      maxPnlCap: 2_000_000n,
      accounts: [
        { idx: 0, positionSize: 1_000_000n, pnl: 100_000n, capital: 500_000n },
      ],
    });
    const conn = makeConnection({ slabData });

    const result = await fetchAdlRankedPositions(conn, SLAB_KEY);
    expect(result.isTriggered).toBe(true);
    expect(result.pnlPosTot).toBe(5_000_000n);
    expect(result.maxPnlCap).toBe(2_000_000n);
  });

  it("isTriggered=false when maxPnlCap=0 (ADL disabled)", async () => {
    const slabData = buildV1SmallSlab({
      pnlPosTot: 999_000_000n,
      maxPnlCap: 0n, // 0 = disabled
      accounts: [
        { idx: 0, positionSize: 1_000_000n, pnl: 100_000n, capital: 500_000n },
      ],
    });
    const conn = makeConnection({ slabData });

    const result = await fetchAdlRankedPositions(conn, SLAB_KEY);
    expect(result.isTriggered).toBe(false);
  });

  it("isTriggered=false when pnlPosTot <= maxPnlCap", async () => {
    const slabData = buildV1SmallSlab({
      pnlPosTot: 1_000_000n,
      maxPnlCap: 1_000_000n, // exactly equal — not triggered
    });
    const conn = makeConnection({ slabData });

    const result = await fetchAdlRankedPositions(conn, SLAB_KEY);
    expect(result.isTriggered).toBe(false);
  });

  it("throws when slab account is not found", async () => {
    const conn = makeConnection({ slabData: undefined });
    await expect(fetchAdlRankedPositions(conn, SLAB_KEY)).rejects.toThrow(
      /not found/i
    );
  });
});

// ============================================================================
// 3. buildAdlTransaction() — full end-to-end mock
// ============================================================================

describe("buildAdlTransaction — mocked RPC (PERC-8339)", () => {
  it("returns null when ADL is not triggered (maxPnlCap=0)", async () => {
    const slabData = buildV1SmallSlab({
      pnlPosTot: 9_999_999n,
      maxPnlCap: 0n,
      accounts: [{ idx: 0, positionSize: 1_000_000n, pnl: 100_000n, capital: 500_000n }],
    });
    const conn = makeConnection({ slabData });

    const ix = await buildAdlTransaction(conn, CALLER, SLAB_KEY, ORACLE_KEY, PROGRAM_ID);
    expect(ix).toBeNull();
  });

  it("returns null when ADL is triggered but no open positions exist", async () => {
    const slabData = buildV1SmallSlab({
      pnlPosTot: 5_000_000n,
      maxPnlCap: 1_000_000n,
      accounts: [], // no positions
    });
    const conn = makeConnection({ slabData });

    const ix = await buildAdlTransaction(conn, CALLER, SLAB_KEY, ORACLE_KEY, PROGRAM_ID);
    expect(ix).toBeNull();
  });

  // NOTE: In v17, ExecuteAdl transaction building is unsupported. When ADL is
  // triggered and positions exist, the function throws rather than returning an ix.

  it("throws when ADL is triggered and positions exist (ExecuteAdl removed in v17)", async () => {
    const slabData = buildV1SmallSlab({
      pnlPosTot: 5_000_000n,
      maxPnlCap: 1_000_000n,
      accounts: [
        { idx: 3, positionSize: 2_000_000n, pnl: 400_000n, capital: 1_000_000n },
        { idx: 7, positionSize: 1_000_000n, pnl: 100_000n, capital: 1_000_000n },
      ],
    });
    const conn = makeConnection({ slabData });

    await expect(
      buildAdlTransaction(conn, CALLER, SLAB_KEY, ORACLE_KEY, PROGRAM_ID)
    ).rejects.toThrow("not supported by the v17 SDK");
  });

  it("throws for highest pnlPct long path too (ExecuteAdl removed in v17)", async () => {
    const slabData = buildV1SmallSlab({
      pnlPosTot: 5_000_000n,
      maxPnlCap: 1_000_000n,
      accounts: [
        { idx: 3,  positionSize: 2_000_000n, pnl: 400_000n, capital: 1_000_000n }, // 40%
        { idx: 7,  positionSize: 1_000_000n, pnl: 100_000n, capital: 1_000_000n }, // 10%
        { idx: 12, positionSize: 3_000_000n, pnl: 200_000n, capital: 1_000_000n }, // 20%
      ],
    });
    const conn = makeConnection({ slabData });

    await expect(
      buildAdlTransaction(conn, CALLER, SLAB_KEY, ORACLE_KEY, PROGRAM_ID)
    ).rejects.toThrow("not supported by the v17 SDK");
  });

  it("throws for preferSide=long path too (ExecuteAdl removed in v17)", async () => {
    const slabData = buildV1SmallSlab({
      pnlPosTot: 5_000_000n,
      maxPnlCap: 1_000_000n,
      accounts: [
        { idx: 0, positionSize: -1_000_000n, pnl: 999_000n, capital: 1_000_000n }, // short
        { idx: 1, positionSize:  1_000_000n, pnl: 200_000n, capital: 1_000_000n }, // long
        { idx: 2, positionSize:  2_000_000n, pnl: 100_000n, capital: 1_000_000n }, // long
      ],
    });
    const conn = makeConnection({ slabData });

    await expect(
      buildAdlTransaction(conn, CALLER, SLAB_KEY, ORACLE_KEY, PROGRAM_ID, "long")
    ).rejects.toThrow("not supported by the v17 SDK");
  });

  it("throws for large targetIdx too (ExecuteAdl removed in v17)", async () => {
    const slabData = buildV1SmallSlab({
      pnlPosTot: 5_000_000n,
      maxPnlCap: 1_000_000n,
      accounts: Array.from({ length: 3 }, (_, i) => ({
        idx: 200 + i,
        positionSize: BigInt(1_000_000 * (3 - i)),
        pnl: BigInt(100_000 * (3 - i)),
        capital: 1_000_000n,
      })),
    });
    const conn = makeConnection({ slabData });

    await expect(
      buildAdlTransaction(conn, CALLER, SLAB_KEY, ORACLE_KEY, PROGRAM_ID)
    ).rejects.toThrow("not supported by the v17 SDK");
  });
});

// ============================================================================
// 4. fetchAdlRankings() — mocked HTTP fetch
// ============================================================================

describe("fetchAdlRankings — mocked HTTP fetch (PERC-8339)", () => {
  const MOCK_BASE = "https://api.percolator.io";

  function makeMockFetch(
    statusCode: number,
    body: unknown
  ): typeof fetch {
    return async (_url: string | URL | Request, _init?: RequestInit) => {
      return {
        ok: statusCode >= 200 && statusCode < 300,
        status: statusCode,
        json: async () => body,
        text: async () => JSON.stringify(body),
      } as Response;
    };
  }

  const MOCK_RESULT = {
    slabAddress: SLAB_KEY.toBase58(),
    pnlPosTot: "5000000",
    maxPnlCap: "2000000",
    insuranceFundBalance: "0",
    insuranceFundFeeRevenue: "1000000",
    insuranceUtilizationBps: 10000,
    capExceeded: true,
    insuranceDepleted: true,
    utilizationTriggered: false,
    adlNeeded: true,
    excess: "3000000",
    rankings: [
      {
        rank: 1,
        idx: 3,
        pnlAbs: "400000",
        capital: "1000000",
        pnlPctMillionths: "400000",
      },
      {
        rank: 2,
        idx: 7,
        pnlAbs: "100000",
        capital: "1000000",
        pnlPctMillionths: "100000",
      },
    ],
  };

  it("returns parsed result for successful response", async () => {
    const result = await fetchAdlRankings(
      MOCK_BASE,
      SLAB_KEY,
      makeMockFetch(200, MOCK_RESULT)
    );

    expect(result.slabAddress).toBe(SLAB_KEY.toBase58());
    expect(result.adlNeeded).toBe(true);
    expect(result.capExceeded).toBe(true);
    expect(result.insuranceDepleted).toBe(true);
    expect(result.pnlPosTot).toBe("5000000");
    expect(result.maxPnlCap).toBe("2000000");
    expect(result.excess).toBe("3000000");
  });

  it("returns ranked positions in correct order (rank 1 first)", async () => {
    const result = await fetchAdlRankings(
      MOCK_BASE,
      SLAB_KEY,
      makeMockFetch(200, MOCK_RESULT)
    );

    expect(result.rankings).toHaveLength(2);
    expect(result.rankings[0].rank).toBe(1);
    expect(result.rankings[0].idx).toBe(3);
    expect(result.rankings[1].rank).toBe(2);
    expect(result.rankings[1].idx).toBe(7);
  });

  it("correct field names: .idx (not .account_index), .pnlAbs (not .unrealized_pnl), .rank (not .adl_rank)", async () => {
    const result = await fetchAdlRankings(
      MOCK_BASE,
      SLAB_KEY,
      makeMockFetch(200, MOCK_RESULT)
    );

    const r = result.rankings[0];
    // These must be the correct names per the ADL API spec (GH QA block on PR#51)
    expect(r).toHaveProperty("idx");
    expect(r).toHaveProperty("pnlAbs");
    expect(r).toHaveProperty("rank");
    // Wrong names must NOT exist
    expect(r).not.toHaveProperty("account_index");
    expect(r).not.toHaveProperty("unrealized_pnl");
    expect(r).not.toHaveProperty("adl_rank");
  });

  it("result has adlNeeded, capExceeded, insuranceDepleted fields", async () => {
    const result = await fetchAdlRankings(
      MOCK_BASE,
      SLAB_KEY,
      makeMockFetch(200, MOCK_RESULT)
    );

    expect(result).toHaveProperty("adlNeeded");
    expect(result).toHaveProperty("capExceeded");
    expect(result).toHaveProperty("insuranceDepleted");
  });

  it("throws on HTTP 404 with message including status code", async () => {
    await expect(
      fetchAdlRankings(MOCK_BASE, SLAB_KEY, makeMockFetch(404, { error: "not found" }))
    ).rejects.toThrow("404");
  });

  it("throws on HTTP 500 with message including status code", async () => {
    await expect(
      fetchAdlRankings(MOCK_BASE, SLAB_KEY, makeMockFetch(500, { error: "internal" }))
    ).rejects.toThrow("500");
  });

  it("accepts string slab address instead of PublicKey", async () => {
    const result = await fetchAdlRankings(
      MOCK_BASE,
      SLAB_KEY.toBase58(),
      makeMockFetch(200, MOCK_RESULT)
    );

    expect(result.slabAddress).toBe(SLAB_KEY.toBase58());
  });

  it("trailing slash in apiBase is normalized (no double-slash in URL)", async () => {
    let capturedUrl = "";
    const mockFetch: typeof fetch = async (url, _init) => {
      capturedUrl = url.toString();
      return {
        ok: true,
        status: 200,
        json: async () => MOCK_RESULT,
        text: async () => "",
      } as Response;
    };

    await fetchAdlRankings("https://api.percolator.io/", SLAB_KEY, mockFetch);
    expect(capturedUrl).not.toContain("//api/");
    expect(capturedUrl).toContain("/api/adl/rankings");
  });

  it("empty rankings array when adlNeeded=false", async () => {
    const noAdlResult = { ...MOCK_RESULT, adlNeeded: false, rankings: [] };
    const result = await fetchAdlRankings(
      MOCK_BASE,
      SLAB_KEY,
      makeMockFetch(200, noAdlResult)
    );

    expect(result.adlNeeded).toBe(false);
    expect(result.rankings).toHaveLength(0);
  });
});

// ============================================================================
// 5. Error codes — v17 error boundary tests (v12 ADL codes 61-65 removed)
// ============================================================================

describe("Error codes 61-65 (ADL) — parseErrorFromLogs + decodeError (PERC-8339)", () => {
  // NOTE: the v12-specific ADL error codes (61-65: EngineSideBlocked,
  // EngineCorruptState, InsuranceFundNotDepleted, NoAdlCandidates,
  // BankruptPositionAlreadyClosed) do not exist in v17.
  //
  // ⚠ ORDINAL 61 IS NO LONGER FREE. percolator-prog@10acb5ae appended
  // AssetSlotAlreadyConfigured at 61, so 0x3D now decodes to a REAL v17 error
  // with a completely different meaning from v12's EngineSideBlocked. A client
  // must never carry the v12 interpretation of 0x3D forward. 62-65 remain
  // undefined. These tests verify that boundary.

  // Helper: build a realistic Solana failed transaction log for a given error code
  function makeErrorLogs(hexCode: string): string[] {
    return [
      `Program ${PROGRAM_ID.toBase58()} invoke [1]`,
      "Program log: Instruction: ExecuteAdl",
      `Program ${PROGRAM_ID.toBase58()} failed: custom program error: 0x${hexCode}`,
    ];
  }

  // ---- v17: code 61 IS defined (AssetSlotAlreadyConfigured); 62-65 are not ----
  it("61 (0x3D) — parseErrorFromLogs returns AssetSlotAlreadyConfigured, NOT the v12 ADL meaning", () => {
    const logs = makeErrorLogs("3D");
    const result = parseErrorFromLogs(logs);
    expect(result).not.toBeNull();
    expect(result!.code).toBe(61);
    // v17 reuses ordinal 61 for a wholly unrelated error.
    expect(result!.name).toBe("AssetSlotAlreadyConfigured");
    expect(result!.name).not.toBe("EngineSideBlocked");
    expect(result!.hint).toBeDefined();
  });

  it("61 — decodeError returns AssetSlotAlreadyConfigured (v17 tail ordinal)", () => {
    expect(decodeError(61)?.name).toBe("AssetSlotAlreadyConfigured");
    expect(PERCOLATOR_ERRORS[61]).toBeDefined();
  });

  it("62 — decodeError returns CreatorFeeOverClaim (v17 creator-fee claim)", () => {
    // v17 now DEFINES 62. The v12 ADL meaning of 0x3E is still gone; this
    // ordinal is reused by CreatorFeeOverClaim, exactly as 61 was reused.
    expect(decodeError(62)!.name).toBe("CreatorFeeOverClaim");
    expect(PERCOLATOR_ERRORS[62]).toBeDefined();
  });

  it("62 (0x3E) — parseErrorFromLogs resolves CreatorFeeOverClaim", () => {
    const result = parseErrorFromLogs(makeErrorLogs("3E"));
    expect(result).not.toBeNull();
    expect(result!.name).toBe("CreatorFeeOverClaim");
  });

  it("63 — decodeError returns LpVaultBackingBucketNotEmpty (v17 reuses the v12 ADL ordinal)", () => {
    // BOUNDARY MOVED 2026-08-29. 63 used to be undefined in v17; the LP-vault reachability
    // guard now occupies it (DEPLOYED, wrapper 02326f4f). The property this file actually
    // cares about is unchanged and asserted below: the v12 MEANING of 63 is gone. v17 reusing
    // the ordinal for its own variant is the same thing that already happened at 61 and 62.
    expect(decodeError(63)?.name).toBe("LpVaultBackingBucketNotEmpty");
    expect(PERCOLATOR_ERRORS[63].name).toBe("LpVaultBackingBucketNotEmpty");
    expect(decodeError(91)?.name).toBe("LpVaultTargetPotImpaired");
    expect(decodeError(92)?.name).toBe("GrowthLeverageExceeded");
    expect(decodeError(139), "139 is past the tail (137 = prog#816 CloseSlabAuxRentOpen, 138 = authfreeze InsuranceAuthorityFrozen; 139 reserved for front)").toBeUndefined();
  });

  it("63 (0x3F) — parseErrorFromLogs returns LpVaultBackingBucketNotEmpty", () => {
    const result = parseErrorFromLogs(makeErrorLogs("3F"));
    expect(result).not.toBeNull();
    expect(result!.name).toBe("LpVaultBackingBucketNotEmpty");
  });

  it("63 — realistic log: error 0x3f resolves to LpVaultBackingBucketNotEmpty", () => {
    const logs = [
      `Program ${PROGRAM_ID.toBase58()} invoke [1]`,
      "Program log: Instruction: SomeInstruction",
      "Program log: insurance_balance=500000 > 0",
      `Program ${PROGRAM_ID.toBase58()} failed: custom program error: 0x3f`,
    ];
    const result = parseErrorFromLogs(logs);
    expect(result).not.toBeNull();
    expect(result!.code).toBe(63);
    expect(result!.name).toBe("LpVaultBackingBucketNotEmpty");
  });

  it("64 — decodeError returns RentExemptRequired (v18 reuses the ordinal; the v12 ADL meaning is gone)", () => {
    expect(decodeError(64)?.name).toBe("RentExemptRequired");
    expect(PERCOLATOR_ERRORS[64].name).toBe("RentExemptRequired");
  });

  it("64 (0x40) — parseErrorFromLogs returns RentExemptRequired", () => {
    const result = parseErrorFromLogs(makeErrorLogs("40"));
    expect(result).not.toBeNull();
    expect(result!.name).toBe("RentExemptRequired");
  });

  it("64 — realistic log: error 0x40 resolves to RentExemptRequired, not the v12 ADL meaning", () => {
    const logs = [
      `Program ${PROGRAM_ID.toBase58()} invoke [1]`,
      "Program log: adl_candidates_count=0",
      `Program ${PROGRAM_ID.toBase58()} failed: custom program error: 0x40`,
    ];
    const result = parseErrorFromLogs(logs);
    expect(result!.name).toBe("RentExemptRequired");
  });

  it("65 — decodeError returns AssetGenerationMismatch (v18 reuses the ordinal; the v12 ADL meaning is gone)", () => {
    expect(decodeError(65)?.name).toBe("AssetGenerationMismatch");
    expect(PERCOLATOR_ERRORS[65].name).toBe("AssetGenerationMismatch");
  });

  it("65 (0x41) — parseErrorFromLogs returns AssetGenerationMismatch", () => {
    const result = parseErrorFromLogs(makeErrorLogs("41"));
    expect(result).not.toBeNull();
    expect(result!.name).toBe("AssetGenerationMismatch");
  });

  it("65 — realistic log: error 0x41 resolves to AssetGenerationMismatch, not the v12 ADL meaning", () => {
    const logs = [
      `Program ${PROGRAM_ID.toBase58()} invoke [1]`,
      "Program log: target_idx=3 position_size=0",
      `Program ${PROGRAM_ID.toBase58()} failed: custom program error: 0x41`,
    ];
    const result = parseErrorFromLogs(logs);
    expect(result!.name).toBe("AssetGenerationMismatch");
  });

  // ---- Adjacent codes: code 46 IS in v17 (NftPortfolioProvenance), 47 is not ----
  it("60 (0x3C) — parseErrorFromLogs returns StakeProgramNotPinned (fee-collection split)", () => {
    const logs = makeErrorLogs("3C");
    const result = parseErrorFromLogs(logs);
    expect(result).not.toBeNull();
    expect(result!.code).toBe(60);
    // The fee-collection split extended the table to 60; 60 is the tail
    // variant (a non-devnet wrapper build with no pinned stake program id).
    expect(result!.name).toBe("StakeProgramNotPinned");
  });

  it("v12 ADL error codes 63-65 are NOT in the v17 PERCOLATOR_ERRORS table", () => {
    // 61, 62 and now 63 are deliberately excluded from the loop: v17 REUSES those ordinals.
    // The property under test is the one this comment always stated — the v12 MEANINGS are
    // gone — NOT that the slots are empty. Checking `undefined` conflated the two, which is
    // why adding a legitimate v17 variant at 63 turned this red.
    // 2026-09-30: 64/65 are now reused by v18 (RentExemptRequired, AssetGenerationMismatch), so
    // every v12 ADL ordinal 61-65 carries a v17/v18 meaning. The invariant — no v12 ADL NAME
    // survives — is asserted by name.
    const v12AdlNames = ["EngineSideBlocked", "EngineCorruptState", "InsuranceFundNotDepleted", "NoAdlCandidates", "BankruptPositionAlreadyClosed"];
    for (let code = 61; code <= 65; code++) {
      expect(v12AdlNames, `code ${code} must not carry a v12 ADL meaning`).not.toContain(PERCOLATOR_ERRORS[code].name);
    }
    expect(PERCOLATOR_ERRORS[64].name).toBe("RentExemptRequired");
    expect(PERCOLATOR_ERRORS[65].name).toBe("AssetGenerationMismatch");
    expect(PERCOLATOR_ERRORS[61].name).toBe("AssetSlotAlreadyConfigured");
    expect(PERCOLATOR_ERRORS[62].name).toBe("CreatorFeeOverClaim");
    expect(PERCOLATOR_ERRORS[63].name).toBe("LpVaultBackingBucketNotEmpty");
  });

  it("uppercase hex (0x3D vs 0x3d) handled identically — both AssetSlotAlreadyConfigured", () => {
    const lower = parseErrorFromLogs(makeErrorLogs("3d"));
    const upper = parseErrorFromLogs(makeErrorLogs("3D"));
    expect(lower).not.toBeNull();
    expect(upper).not.toBeNull();
    expect(lower!.code).toBe(upper!.code);
    expect(lower!.name).toBe(upper!.name);
    expect(lower!.name).toBe("AssetSlotAlreadyConfigured");
  });

  it("returns null when logs have no error line (successful tx)", () => {
    const logs = [
      `Program ${PROGRAM_ID.toBase58()} invoke [1]`,
      "Program log: Instruction: SomeTrade",
      `Program log: ${0xAD1E_0001} 3 150000000 500000000 0`,
      `Program ${PROGRAM_ID.toBase58()} consumed 40000 of 200000 compute units`,
      `Program ${PROGRAM_ID.toBase58()} success`,
    ];
    expect(parseErrorFromLogs(logs)).toBeNull();
  });
});

// ============================================================================
// 6. isAdlTriggered() + rankAdlPositions() — pure (no-RPC) path
// ============================================================================

describe("isAdlTriggered + rankAdlPositions — pure path (PERC-8339)", () => {
  it("isAdlTriggered returns false for zeroed slab (no trigger)", () => {
    const slabData = buildV1SmallSlab({ pnlPosTot: 0n, maxPnlCap: 0n });
    expect(isAdlTriggered(slabData)).toBe(false);
  });

  it("isAdlTriggered returns false when maxPnlCap=0 regardless of pnlPosTot", () => {
    const slabData = buildV1SmallSlab({ pnlPosTot: 1_000_000_000n, maxPnlCap: 0n });
    expect(isAdlTriggered(slabData)).toBe(false);
  });

  it("isAdlTriggered returns true when pnlPosTot > maxPnlCap", () => {
    const slabData = buildV1SmallSlab({ pnlPosTot: 5_000_000n, maxPnlCap: 2_000_000n });
    expect(isAdlTriggered(slabData)).toBe(true);
  });

  it("isAdlTriggered returns false when pnlPosTot === maxPnlCap", () => {
    const slabData = buildV1SmallSlab({ pnlPosTot: 2_000_000n, maxPnlCap: 2_000_000n });
    expect(isAdlTriggered(slabData)).toBe(false);
  });

  it("rankAdlPositions assigns adlRank=0 to highest pnlPct", () => {
    const slabData = buildV1SmallSlab({
      pnlPosTot: 5_000_000n,
      maxPnlCap: 1_000_000n,
      accounts: [
        { idx: 0, positionSize: 1_000_000n, pnl: 100_000n, capital: 1_000_000n }, // 10%
        { idx: 1, positionSize: 1_000_000n, pnl: 400_000n, capital: 1_000_000n }, // 40%
        { idx: 2, positionSize: 1_000_000n, pnl: 250_000n, capital: 1_000_000n }, // 25%
      ],
    });

    const { ranked } = rankAdlPositions(slabData);
    expect(ranked[0].adlRank).toBe(0);
    expect(ranked[0].idx).toBe(1); // 40% — top
    expect(ranked[1].idx).toBe(2); // 25%
    expect(ranked[2].idx).toBe(0); // 10%
  });

  it("rankAdlPositions pnlPct formula: pnl * 10_000 / capital", () => {
    const slabData = buildV1SmallSlab({
      accounts: [
        { idx: 0, positionSize: 1_000_000n, pnl: 500_000n, capital: 2_000_000n }, // 2500 bps = 25%
      ],
    });
    const { ranked } = rankAdlPositions(slabData);
    expect(ranked[0].pnlPct).toBe(2500n);
  });

  it("rankAdlPositions skips accounts with positionSize=0 (inactive)", () => {
    const slabData = buildV1SmallSlab({
      accounts: [
        { idx: 0, positionSize: 0n, pnl: 999_000n, capital: 1_000_000n }, // inactive
        { idx: 1, positionSize: 1_000_000n, pnl: 100_000n, capital: 1_000_000n }, // active
      ],
    });
    const { ranked } = rankAdlPositions(slabData);
    expect(ranked).toHaveLength(1);
    expect(ranked[0].idx).toBe(1);
  });

  it("parseAdlEvent extracts targetIdx from realistic ADL execution log", () => {
    const targetIdx = 3;
    const price = 150_000_000n;
    const closedAbs = 500_000_000n;
    const lo = closedAbs & 0xFFFF_FFFF_FFFF_FFFFn;
    const hi = closedAbs >> 64n;

    const logs = [
      `Program ${PROGRAM_ID.toBase58()} invoke [1]`,
      "Program log: Instruction: ExecuteAdl",
      `Program log: ${[0xad1e0001, targetIdx, price, lo, hi].map((x) => "0x" + x.toString(16)).join(", ")}`,
      `Program ${PROGRAM_ID.toBase58()} success`,
    ];

    const event = parseAdlEvent(logs);
    expect(event).not.toBeNull();
    expect(event!.targetIdx).toBe(targetIdx);
    expect(event!.price).toBe(price);
    expect(event!.closedAbs).toBe(closedAbs);
  });
});

// ============================================================================
// 7. Mutation killers: wrapper fee offsets, mixed-layout discovery, ADL across sides
//    (each block pins behaviour the tests above could not see)
// ============================================================================

describe("v17 wrapper config fee/share fields through discoverMarkets (sentinel bytes)", () => {
  // The devnet fixture has zeros at most fee offsets, and the existing test compares
  // parseWrapperConfigV17 against itself, so it can't see a wrong offset. Write a
  // distinct sentinel at each field AND at its neighbours, then pin literals.
  const V22_PROGRAM = new PublicKey(V22_DEVNET.program_id);
  const B = 16; // V17_HEADER_LEN — the wrapper config starts here
  function sentinelMarket() {
    const base = fixtureAccount("market");
    const data = Buffer.from(base.account.data); // copy; the fixture stays untouched
    const u16 = (o: number, v: number) => data.writeUInt16LE(v, B + o);
    const u64 = (o: number, v: bigint) => data.writeBigUInt64LE(v, B + o);
    const u128 = (o: number, v: bigint) => { data.writeBigUInt64LE(v & 0xffff_ffff_ffff_ffffn, B + o); data.writeBigUInt64LE(v >> 64n, B + o + 8); };
    u128(96, 1_001n);   // maintenanceFeePerSlot
    u128(112, 2_002n);  // permissionlessMarketInitFee
    u64(128, 33n);      // tradeFeeBps
    u64(136, 4_004n);   // permissionlessResolveStaleSlots (neighbour)
    u16(182, 11);       // backingTradeFeeBpsLong
    u16(190, 22);       // backingTradeFeeBpsShort
    u16(428, 44);       // backingTradeFeeInsuranceShareBpsShort (neighbour)
    u16(430, 55);       // feeRedirectToMarket0Bps
    u128(464, 6_006n);  // protocolFeeAccruedAtoms
    u128(480, 7_007n);  // protocolFeeWithdrawnAtoms
    u128(496, 8_008n);  // lpFeeAccruedAtoms
    u128(512, 9_009n);  // lpFeeWithdrawnAtoms
    u16(560, 1_100);    // creatorShareBps
    u16(562, 2_200);    // lpShareBps
    u16(564, 3_300);    // insuranceShareBps
    u64(568, 12_345n);  // creatorFeeClaimableAtoms
    return { ...base, account: { ...base.account, data } };
  }

  it("pins every fee/share field to its WrapperConfigV16 offset", async () => {
    const market = sentinelMarket();
    const conn = { getProgramAccounts: async (p: PublicKey, c?: unknown) => rpcGetProgramAccounts([market], p, c) } as unknown as Connection;
    const [m] = await discoverMarkets(conn, V22_PROGRAM);
    const c = m.configV17!;
    expect(c.maintenanceFeePerSlot).toBe(1_001n);
    expect(c.permissionlessMarketInitFee).toBe(2_002n);
    expect(c.tradeFeeBps).toBe(33n);
    expect(c.backingTradeFeeBpsLong).toBe(11);
    expect(c.backingTradeFeeBpsShort).toBe(22);
    expect(c.feeRedirectToMarket0Bps).toBe(55);
    expect(c.protocolFeeAccruedAtoms).toBe(6_006n);
    expect(c.protocolFeeWithdrawnAtoms).toBe(7_007n);
    expect(c.lpFeeAccruedAtoms).toBe(8_008n);
    expect(c.lpFeeWithdrawnAtoms).toBe(9_009n);
    expect(c.creatorShareBps).toBe(1_100);
    expect(c.lpShareBps).toBe(2_200);
    expect(c.insuranceShareBps).toBe(3_300);
    expect(c.creatorFeeClaimableAtoms).toBe(12_345n);
  });
});

describe("discovery tier filters on a mixed-layout program", () => {
  // A program with BOTH a V1M slab and a v17 market: the v17 memcmp is non-empty, so the
  // TALOCREP fallback never runs. The V1M slab must be found by its own dataSize tier query,
  // so a wrong/missing tier size can't hide behind the fallback.
  function mixed() {
    const v17 = fixtureAccount("market");
    const v17Here = { ...v17, account: { ...v17.account, owner: PROGRAM_ID } };
    const v1m = { pubkey: SLAB_KEY, account: { data: Buffer.from(buildV1SmallSlab()), owner: PROGRAM_ID, lamports: 10_000_000, executable: false, rentEpoch: 0 } };
    return [v1m, v17Here];
  }
  const conn = (accts: ReturnType<typeof mixed>) => ({ getProgramAccounts: async (p: PublicKey, c?: unknown) => rpcGetProgramAccounts(accts, p, c) }) as unknown as Connection;

  it("parallel mode finds the V1M slab via its 65_416 tier and the v17 market via memcmp", async () => {
    const markets = await discoverMarkets(conn(mixed()), PROGRAM_ID);
    expect(markets.map(m => m.slabAddress.toBase58()).sort()).toEqual([SLAB_KEY.toBase58(), fixtureAccount("market").pubkey.toBase58()].sort());
  });

  it("sequential mode finds the same two markets", async () => {
    const markets = await discoverMarkets(conn(mixed()), PROGRAM_ID, { sequential: true, interTierDelayMs: 0, rateLimitBackoffMs: [0, 0] });
    expect(markets.map(m => m.slabAddress.toBase58()).sort()).toEqual([SLAB_KEY.toBase58(), fixtureAccount("market").pubkey.toBase58()].sort());
  });

  it("empty tier results fall back to the TALOCREP memcmp at offset 0 and still find the slab", async () => {
    const v1m = mixed()[0];
    const c = {
      // A node that knows no tier size: every dataSize query is empty, memcmp queries are honoured.
      getProgramAccounts: async (p: PublicKey, cfg?: unknown) =>
        (cfg as GpaConfig | undefined)?.filters?.some(f => f.dataSize !== undefined) ? [] : rpcGetProgramAccounts([v1m], p, cfg),
    } as unknown as Connection;
    const markets = await discoverMarkets(c, PROGRAM_ID);
    expect(markets).toHaveLength(1);
    expect(markets[0].slabAddress.equals(SLAB_KEY)).toBe(true);
  });
});

describe("ADL ranking across sides, LPs and zero capital", () => {
  function withLp(slab: Uint8Array, idx: number): Uint8Array {
    const b = Buffer.from(slab);
    b[1928 + idx * 248 + 24] = 1; // AccountKind.LP at ACCT_KIND_OFF (V1M small)
    return new Uint8Array(b);
  }
  const slab = withLp(buildV1SmallSlab({
    accounts: [
      { idx: 0, positionSize:  1_000_000n, pnl: 100_000n, capital: 1_000_000n }, // long 10%
      { idx: 1, positionSize: -1_000_000n, pnl: 400_000n, capital: 1_000_000n }, // short 40%
      { idx: 2, positionSize: -1_000_000n, pnl: 200_000n, capital: 1_000_000n }, // short 20%
      { idx: 3, positionSize:  1_000_000n, pnl: 900_000n, capital: 1_000_000n }, // LP — never ranked
      { idx: 4, positionSize:  1_000_000n, pnl: 500_000n, capital: 0n },         // long, capital 0 → 0 bps
    ],
  }), 3);

  it("ranks shorts descending, merges sides by pnlPct, skips LPs, treats capital=0 as 0 bps", () => {
    const r = rankAdlPositions(slab);
    expect(r.longs.map(p => [p.idx, p.adlRank])).toEqual([[0, 0], [4, 1]]);
    expect(r.shorts.map(p => [p.idx, p.adlRank])).toEqual([[1, 0], [2, 1]]);
    expect(r.ranked.map(p => p.idx)).toEqual([1, 2, 0, 4]);
    expect(r.ranked.find(p => p.idx === 4)!.pnlPct).toBe(0n);
    expect(r.ranked.some(p => p.idx === 3)).toBe(false);
  });

  it("selectAdlTarget honours preferSide", () => {
    const r = rankAdlPositions(slab);
    expect(selectAdlTarget(r, "long")!.idx).toBe(0);
    expect(selectAdlTarget(r, "short")!.idx).toBe(1);
  });
});
