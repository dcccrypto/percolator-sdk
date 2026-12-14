/**
 * prog #816 (merged 6814fad9): CloseSlab aux-PDA tail, error 137, the asset-0 aux-rent marker (profile `_padding2`),
 * tag 80 with the market writable. Parity fixture test/fixtures/close-slab-aux-parity.json is generated from the REAL
 * crate by scripts/close-slab-aux-parity/sdk_816_parity.rs (see its header).
 */
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import * as A from "../src/solana/close-slab-aux-v22.js";
import { planCloseSlabAttempt, planPayeeGraceCloseSequenceV22 } from "../src/solana/market-lifecycle.js";
import { deriveLpVaultRegistry } from "../src/solana/pda.js";
import { parseAssetOracleProfileV17 } from "../src/solana/slab.js";
import { deriveCreatorFeePayeeV22 } from "../src/abi/creator-fee-payee-v22.js";
import { deriveInsuranceUnitsV22 } from "../src/abi/v22-wire.js";
import { ACCOUNTS_CLOSE_LP_VAULT } from "../src/abi/accounts.js";
import { IX_TAG } from "../src/abi/instructions.js";
import { LAYOUT_V22 } from "../src/abi/layout.js";
import { decodeError } from "../src/abi/errors.js";
import { stampMarket } from "./helpers/stamp.js";

interface Fx {
  prog: string;
  constants: { errorAuxRentOpen: number; insUnitsBit: number; registryBit: number; padding2Off: number; profileLen: number };
  markers: { insUnitsOpen: boolean; lpVaultRegistryOpen: boolean; creatorFeePayeeOpen: number; hex: string; ok: boolean; empty: boolean; roundTrip: boolean }[];
  raw: { hex: string; insUnitsOpen: boolean; lpVaultRegistryOpen: boolean; creatorFeePayeeOpen: number; ok: boolean }[];
  pdas: { program: string; market: string; insUnits: string; registry: string; creatorFeePayees: { assetIndex: number; pda: string }[] }[];
}
const FX = JSON.parse(readFileSync(new URL("./fixtures/close-slab-aux-parity.json", import.meta.url), "utf8")) as Fx;
const unhex = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s, "hex"));
const pk = (): PublicKey => Keypair.generate().publicKey;

/** A synthetic v2.2 market with `n` asset slots; asset 0's `_padding2` set to `marker`. */
function market(n: number, marker: number[] = [0, 0, 0, 0, 0, 0, 0, 0]): Uint8Array {
  const L = LAYOUT_V22;
  const d = stampMarket(new Uint8Array(L.marketGroupOff + L.marketGroupLen + n * L.assetSlotStride), L.version);
  d.set(marker, L.marketGroupOff + L.marketGroupLen + L.wrapperSlot.oracleProfile + A.AUX_RENT_MARKER_PROFILE_OFF_V22);
  return d;
}

describe("pinned oracle (real crate)", () => {
  it("is prog 6814fad9 (#816 merge)", () => expect(FX.prog).toBe("6814fad94b76cf9143c8aebd840d97e28a83ce2e"));
  it("error 137, marker bits and the _padding2 offset match the crate", () => {
    expect(FX.constants.errorAuxRentOpen).toBe(A.CLOSE_SLAB_AUX_RENT_OPEN_ERROR_V22);
    expect(decodeError(137)?.name).toBe("CloseSlabAuxRentOpen");
    expect(decodeError(137)?.hint).toMatch(/Pass them at the end of the close/);
    expect(FX.constants.insUnitsBit).toBe(A.AUX_RENT_INS_UNITS_BIT_V22);
    expect(FX.constants.registryBit).toBe(A.AUX_RENT_LP_VAULT_REGISTRY_BIT_V22);
    expect(FX.constants.padding2Off).toBe(A.AUX_RENT_MARKER_PROFILE_OFF_V22);
  });
});

describe("marker codec == state::aux_rent_marker / set_aux_rent_marker", () => {
  for (const m of FX.markers) {
    it(`encode ${m.hex}`, () => {
      const d = A.decodeAuxRentMarkerV22(unhex(m.hex));
      expect(d).toEqual({ insUnitsOpen: m.insUnitsOpen, lpVaultRegistryOpen: m.lpVaultRegistryOpen, creatorFeePayeeOpen: m.creatorFeePayeeOpen });
      expect(A.isAuxRentMarkerEmptyV22(d)).toBe(m.empty);
      expect(m.roundTrip && m.ok).toBe(true);
    });
  }
  for (const r of FX.raw) {
    it(`decode raw ${r.hex}`, () => {
      expect(A.decodeAuxRentMarkerV22(unhex(r.hex))).toEqual({ insUnitsOpen: r.insUnitsOpen, lpVaultRegistryOpen: r.lpVaultRegistryOpen, creatorFeePayeeOpen: r.creatorFeePayeeOpen });
    });
  }
  it("rejects a wrong length", () => expect(() => A.decodeAuxRentMarkerV22(new Uint8Array(7))).toThrow(/8 bytes/));
  it("parseAssetOracleProfileV17 exposes it (asset 0 profile bytes 488..496)", () => {
    const d = market(1, [3, 2, 1, 0, 0, 0, 0, 0]);
    const off = LAYOUT_V22.marketGroupOff + LAYOUT_V22.marketGroupLen + LAYOUT_V22.wrapperSlot.oracleProfile;
    expect(parseAssetOracleProfileV17(d, off).auxRentMarker).toEqual({ insUnitsOpen: true, lpVaultRegistryOpen: true, creatorFeePayeeOpen: 0x0102 });
    expect(A.readAuxRentMarkerV22(d)).toEqual({ insUnitsOpen: true, lpVaultRegistryOpen: true, creatorFeePayeeOpen: 0x0102 });
    // NEGATIVE CONTROL: one byte off (nextPortfolioId's last byte) is not the marker.
    const e = market(1);
    e[off + 487] = 3;
    expect(A.isAuxRentMarkerEmptyV22(A.readAuxRentMarkerV22(e))).toBe(true);
  });
});

describe("aux PDAs == state::derive_* (close_slab_aux_accounts order)", () => {
  for (const p of FX.pdas) {
    it(`${p.program.slice(0, 6)}/${p.market.slice(0, 6)}`, () => {
      const prog = new PublicKey(p.program), mkt = new PublicKey(p.market);
      expect(deriveInsuranceUnitsV22(prog, mkt)[0].toBase58()).toBe(p.insUnits);
      expect(deriveLpVaultRegistry(prog, mkt)[0].toBase58()).toBe(p.registry);
      for (const c of p.creatorFeePayees) expect(deriveCreatorFeePayeeV22(prog, mkt, c.assetIndex)[0].toBase58()).toBe(c.pda);
      const all = A.closeSlabAuxAccountsV22(prog, mkt, market(3));
      expect(all.map((k) => k.toBase58())).toEqual([p.insUnits, p.registry, ...p.creatorFeePayees.slice(0, 3).map((c) => c.pda)]);
    });
  }
});

describe("selectCloseSlabAuxTailV22", () => {
  const programId = pk(), mkt = pk();
  const live = { owner: programId, lamports: 1_000_000 };
  const ins = deriveInsuranceUnitsV22(programId, mkt)[0];
  const reg = deriveLpVaultRegistry(programId, mkt)[0];
  const cfp = (i: number) => deriveCreatorFeePayeeV22(programId, mkt, i)[0];
  it("empty marker -> no tail (pre-#816 and aux-free markets)", () => {
    const t = A.selectCloseSlabAuxTailV22({ programId, market: mkt, marketData: market(2), creatorFeePayees: [live, live] });
    expect(t.metas).toEqual([]);
    expect(t.missingCreatorFeePayees).toBe(0);
  });
  it("bits set -> ins + registry addresses even if gone; only live program-owned CFPs; order ins, registry, CFP by index; all writable", () => {
    const t = A.selectCloseSlabAuxTailV22({
      programId, market: mkt, marketData: market(4, [3, 2, 0, 0, 0, 0, 0, 0]),
      creatorFeePayees: [null, live, { owner: pk(), lamports: 5 }, live],
    });
    expect(t.metas.map((m) => m.pubkey.toBase58())).toEqual([ins, reg, cfp(1), cfp(3)].map((k) => k.toBase58()));
    expect(t.metas.every((m) => m.isWritable && !m.isSigner)).toBe(true);
    expect(t.missingCreatorFeePayees).toBe(0);
  });
  it("counts recorded payees that were not found (CloseSlab would refuse 137)", () => {
    const t = A.selectCloseSlabAuxTailV22({ programId, market: mkt, marketData: market(2, [0, 2, 0, 0, 0, 0, 0, 0]), creatorFeePayees: [live, { owner: programId, lamports: 0 }] });
    expect(t.metas.map((m) => m.pubkey.toBase58())).toEqual([cfp(0).toBase58()]);
    expect(t.missingCreatorFeePayees).toBe(1);
  });
  it("only the registry bit -> only the registry", () => {
    const t = A.selectCloseSlabAuxTailV22({ programId, market: mkt, marketData: market(1, [2, 0, 0, 0, 0, 0, 0, 0]), creatorFeePayees: [live] });
    expect(t.metas.map((m) => m.pubkey.toBase58())).toEqual([reg.toBase58()]);
  });
});

describe("fetchCloseSlabAuxTailV22", () => {
  const programId = pk(), mkt = pk();
  it("reads the market, fetches CFPs only when the marker has a count", async () => {
    const calls: number[] = [];
    const data = market(3, [1, 1, 0, 0, 0, 0, 0, 0]);
    const conn = {
      getAccountInfo: async () => ({ data: Buffer.from(data), owner: programId, lamports: 1, executable: false }),
      getMultipleAccountsInfo: async (keys: PublicKey[]) => {
        calls.push(keys.length);
        return keys.map((_, i) => (i === 2 ? { data: Buffer.alloc(0), owner: programId, lamports: 9, executable: false } : null));
      },
    };
    const t = await A.fetchCloseSlabAuxTailV22(conn as never, programId, mkt);
    expect(calls).toEqual([3]);
    expect(t.metas.map((m) => m.pubkey.toBase58())).toEqual(
      [deriveInsuranceUnitsV22(programId, mkt)[0], deriveCreatorFeePayeeV22(programId, mkt, 2)[0]].map((k) => k.toBase58()),
    );
    const none = await A.fetchCloseSlabAuxTailV22(conn as never, programId, mkt, { marketData: market(3, [1, 0, 0, 0, 0, 0, 0, 0]) });
    expect(calls).toEqual([3]);
    expect(none.metas).toHaveLength(1);
  });
  it("throws when the market does not exist", async () => {
    const conn = { getAccountInfo: async () => null, getMultipleAccountsInfo: async () => [] };
    await expect(A.fetchCloseSlabAuxTailV22(conn as never, programId, mkt)).rejects.toThrow(/not found/);
  });
});

/**
 * J-20261210 (launch #3975 pattern): an RPC failure must surface as an error, never as "payee closed". A dropped
 * payee makes CloseSlab refuse 137 (marker count > payees passed); a mis-aligned partial batch passes the wrong PDA.
 */
describe("fetchCloseSlabAuxTailV22 RPC failure modes (error, null, partial, closed, open, commitment)", () => {
  const programId = pk(), mkt = pk();
  const cfp = (i: number) => deriveCreatorFeePayeeV22(programId, mkt, i)[0].toBase58();
  const acct = (lamports = 9, owner = programId) => ({ data: Buffer.alloc(0), owner, lamports, executable: false });
  /** Fake Connection: `payees(keys)` answers getMultipleAccountsInfo; records every commitment it sees. */
  function fake(data: Uint8Array, payees: (keys: PublicKey[]) => unknown[] | Promise<unknown[]>) {
    const seen: { call: string; commitment: unknown }[] = [];
    return {
      seen,
      conn: {
        getAccountInfo: async (_k: PublicKey, c?: unknown) => { seen.push({ call: "market", commitment: c }); return { ...acct(1), data: Buffer.from(data) }; },
        getMultipleAccountsInfo: async (keys: PublicKey[], c?: unknown) => { seen.push({ call: "payees", commitment: c }); return payees(keys); },
      },
    };
  }
  const liveAt = (live: Set<number>, base = 0) => (keys: PublicKey[]) => keys.map((_, i) => (live.has(base + i) ? acct() : null));

  it("error: getMultipleAccountsInfo throws -> the error propagates (no tail is built)", async () => {
    const { conn } = fake(market(3, [0, 1, 0, 0, 0, 0, 0, 0]), () => Promise.reject(new Error("429 Too Many Requests")));
    await expect(A.fetchCloseSlabAuxTailV22(conn as never, programId, mkt)).rejects.toThrow(/429/);
  });
  it("error: getAccountInfo (market) throws -> the error propagates", async () => {
    const conn = { getAccountInfo: () => Promise.reject(new Error("fetch failed")), getMultipleAccountsInfo: async () => [] };
    await expect(A.fetchCloseSlabAuxTailV22(conn as never, programId, mkt)).rejects.toThrow(/fetch failed/);
  });
  it("null: RPC returns null for a payee the marker records -> throws (would be a certain 137), not 'closed'", async () => {
    // marker: 1 payee open; the lagging RPC says every payee is missing.
    const { conn } = fake(market(3, [0, 1, 0, 0, 0, 0, 0, 0]), liveAt(new Set()));
    await expect(A.fetchCloseSlabAuxTailV22(conn as never, programId, mkt)).rejects.toThrow(/137/);
  });
  it("partial (single batch): a short getMultipleAccountsInfo result -> throws, not 'the rest are closed'", async () => {
    // payee 2 is open, but the RPC answers only 2 of 3 keys.
    const { conn } = fake(market(3, [0, 1, 0, 0, 0, 0, 0, 0]), (keys) => liveAt(new Set([2]))(keys).slice(0, 2));
    await expect(A.fetchCloseSlabAuxTailV22(conn as never, programId, mkt)).rejects.toThrow(/partial|returned 2/);
  });
  it("partial (multi batch): a short first batch must not shift the next batch onto the wrong PDAs", async () => {
    // 150 slots -> batches of 100 + 50. Only payee 120 is open. Batch 1 comes back one short.
    let batch = 0;
    const { conn } = fake(market(150, [0, 1, 0, 0, 0, 0, 0, 0]), (keys) => {
      const base = batch++ * 100;
      const out = liveAt(new Set([120]), base)(keys);
      return base === 0 ? out.slice(0, 99) : out;
    });
    // Old code: concatenates 99 + 50 entries, so payee 120's info lands at index 119 and the tail carries cfp(119)
    // (a PDA that does not exist) while the real open payee 120 is dropped -> CloseSlab refuses 137.
    await expect(A.fetchCloseSlabAuxTailV22(conn as never, programId, mkt)).rejects.toThrow(/partial|returned 99/);
  });
  it("closed: closed (null) and foreign/zero-lamport payees are skipped when the marker count is met", async () => {
    // marker count 1: payee 0 closed (null), payee 1 drained (0 lamports), payee 2 open.
    const { conn } = fake(market(3, [0, 1, 0, 0, 0, 0, 0, 0]), () => [null, acct(0), acct()]);
    const t = await A.fetchCloseSlabAuxTailV22(conn as never, programId, mkt);
    expect(t.metas.map((m) => m.pubkey.toBase58())).toEqual([cfp(2)]);
    expect(t.missingCreatorFeePayees).toBe(0);
  });
  it("open: multi batch, every open payee lands on its own PDA (control for the partial case)", async () => {
    let batch = 0;
    const { conn } = fake(market(150, [0, 2, 0, 0, 0, 0, 0, 0]), (keys) => liveAt(new Set([5, 120]), batch++ * 100)(keys));
    const t = await A.fetchCloseSlabAuxTailV22(conn as never, programId, mkt);
    expect(t.metas.map((m) => m.pubkey.toBase58())).toEqual([cfp(5), cfp(120)]);
    expect(t.missingCreatorFeePayees).toBe(0);
  });
  it("commitment: the same commitment reaches the market read and every payee batch", async () => {
    let batch = 0;
    const { conn, seen } = fake(market(150, [0, 2, 0, 0, 0, 0, 0, 0]), (keys) => liveAt(new Set([5, 120]), batch++ * 100)(keys));
    await A.fetchCloseSlabAuxTailV22(conn as never, programId, mkt, { commitment: "finalized" });
    expect(seen).toEqual([
      { call: "market", commitment: "finalized" }, { call: "payees", commitment: "finalized" }, { call: "payees", commitment: "finalized" },
    ]);
  });
  it("selectCloseSlabAuxTailV22 (pure) still reports the shortfall instead of throwing", () => {
    const t = A.selectCloseSlabAuxTailV22({ programId, market: mkt, marketData: market(3, [0, 1, 0, 0, 0, 0, 0, 0]), creatorFeePayees: [null, null, null] });
    expect(t.metas).toEqual([]);
    expect(t.missingCreatorFeePayees).toBe(1);
  });
});

describe("planCloseSlabAttempt appends the aux tail LAST (after the positional optionals)", () => {
  const programId = pk(), mkt = pk();
  const base = { programId, market: mkt, vaultToken: pk(), closer: pk(), closerDestToken: pk(), closeAuthorityEpoch: 7n, hasLpVault: false };
  const aux = [pk(), pk()];
  it("no secondary / residue: aux at [6], [7]", () => {
    const ixs = planCloseSlabAttempt({ ...base, auxAccounts: aux });
    const k = ixs[ixs.length - 1].keys;
    expect(k).toHaveLength(8);
    expect(k.slice(6).map((m) => [m.pubkey.toBase58(), m.isWritable, m.isSigner])).toEqual(aux.map((a) => [a.toBase58(), true, false]));
  });
  it("secondary + residue mint + escheat dest: aux after [9]", () => {
    const sv = pk(), sd = pk(), rm = pk(), re = pk();
    const ixs = planCloseSlabAttempt({
      ...base, secondaryCollateral: { vault: sv, destAta: sd }, residueMint: rm, residueEscheatDest: re,
      auxAccounts: aux.map((pubkey) => ({ pubkey, isSigner: false, isWritable: false })),
    });
    const k = ixs[ixs.length - 1].keys.map((m) => m.pubkey.toBase58());
    expect(k.slice(6)).toEqual([sv, sd, rm, re, ...aux].map((x) => x.toBase58()));
    // a read-only meta handed in is forced writable (the program drains it).
    expect(ixs[ixs.length - 1].keys.slice(10).every((m) => m.isWritable)).toBe(true);
  });
  it("omitted -> unchanged 6-account CloseSlab (aux-free markets)", () => {
    const ixs = planCloseSlabAttempt(base);
    expect(ixs[ixs.length - 1].keys).toHaveLength(6);
  });
  it("payee-grace sequence carries the tail into both transactions", () => {
    const [t1, t2] = planPayeeGraceCloseSequenceV22({
      ...base, auxAccounts: aux, protocolFee: { authority: pk(), destToken: pk(), authorityEpoch: 0n, owed: 0n },
      creatorFees: [{ assetIndex: 0, route: "Payee", owed: 5n, authorityEpoch: 0n, payee: pk(), vaultMint: pk() }],
    });
    for (const t of [t1, t2]) expect(t[t.length - 1].keys.slice(-2).map((m) => m.pubkey.toBase58())).toEqual(aux.map((a) => a.toBase58()));
  });
});

describe("tag 80 CloseLpVault sends the market writable", () => {
  it("ACCOUNTS_CLOSE_LP_VAULT and buildCloseLpVaultIxV22", () => {
    expect(ACCOUNTS_CLOSE_LP_VAULT.map((a) => [a.name, a.signer, a.writable])).toEqual([
      ["admin", true, true], ["market", false, true], ["registry", false, true], ["lpMint", false, false],
    ]);
    const programId = pk(), admin = pk(), mkt = pk(), lpMint = pk();
    const ix = A.buildCloseLpVaultIxV22({ programId, admin, market: mkt, lpMint });
    expect([...ix.data]).toEqual([IX_TAG.CloseLpVault]);
    expect(ix.keys.map((m) => m.pubkey.toBase58())).toEqual([admin, mkt, deriveLpVaultRegistry(programId, mkt)[0], lpMint].map((k) => k.toBase58()));
    expect(ix.keys[1].isWritable).toBe(true);
  });
});

describe("stake tag 30 AdminCloseSlab carries the aux tail after [9]", () => {
  it("adminCloseSlabAccounts", async () => {
    const { adminCloseSlabAccounts } = await import("../src/solana/stake.js");
    const k = { admin: pk(), pool: pk(), market: pk(), wrapperVault: pk(), wrapperVaultAuthority: pk(), poolDestToken: pk(), collateralMint: pk(), poolVault: pk(), wrapperProgram: pk() };
    expect(adminCloseSlabAccounts(k)).toHaveLength(10);
    const aux = [pk(), pk()];
    const m = adminCloseSlabAccounts({ ...k, auxAccounts: [aux[0], { pubkey: aux[1] }] });
    expect(m).toHaveLength(12);
    expect(m.slice(10).map((x) => [x.pubkey.toBase58(), x.isWritable, x.isSigner])).toEqual(aux.map((a) => [a.toBase58(), true, false]));
  });
});
