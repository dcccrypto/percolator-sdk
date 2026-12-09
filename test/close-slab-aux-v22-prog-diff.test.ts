/**
 * Differential test: src/solana/close-slab-aux-v22.ts vs percolator-prog feat/v22-rc23-2026-10-22 (c7442467), plus a
 * read-only devnet capture of four v2.2 markets.
 *
 * test/fixtures/close-slab-aux-prog-pins.json holds the prog source lines (file:line + text) that each SDK value
 * mirrors; scripts/close-slab-aux-parity/prog-pins.mjs regenerates it with `git show` (no cargo). Every pin is parsed
 * here and compared with the SDK, so a drifted line fails by name.
 *
 * test/fixtures/close-slab-aux-devnet-census.json holds the raw bytes of four devnet markets on wrapper 6kpg2wi7… and
 * the account views (exists / owner / lamports / kind) of every derived aux PDA, captured by
 * scripts/close-slab-aux-parity/devnet-census.ts.
 */
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import * as A from "../src/solana/close-slab-aux-v22.js";
import { planCloseSlabAttempt } from "../src/solana/market-lifecycle.js";
import { deriveLpVaultRegistry } from "../src/solana/pda.js";
import { CREATOR_FEE_PAYEE_SEED_V22, deriveCreatorFeePayeeV22 } from "../src/abi/creator-fee-payee-v22.js";
import { SEEDS_V22, deriveInsuranceUnitsV22 } from "../src/abi/v22-wire.js";
import { ACCOUNTS_CLOSE_LP_VAULT } from "../src/abi/accounts.js";
import { IX_TAG } from "../src/abi/instructions.js";
import { LAYOUT_V22, resolveMarketGeometry } from "../src/abi/layout.js";
import { PROGRAM_IDS_DEVNET_V22 } from "../src/config/program-id-strings.js";

interface Pin { id: string; file: string; line: number; text: string }
const PINS = JSON.parse(readFileSync(new URL("./fixtures/close-slab-aux-prog-pins.json", import.meta.url), "utf8")) as {
  sha: string; pins: Pin[];
};
const pin = (id: string): Pin => {
  const p = PINS.pins.find((x) => x.id === id);
  if (!p) throw new Error(`no pin ${id}`);
  return p;
};
const at = (id: string): string => `${pin(id).file}:${pin(id).line}`;
/** First capture of `re` in pin `id`'s text; fails if absent. */
const grab = (id: string, re: RegExp): string => {
  const m = pin(id).text.match(re);
  expect(m, `${at(id)}: ${pin(id).text}`).not.toBeNull();
  return m![1];
};
const seedOf = (id: string): string => grab(id, /b"([^"]+)"/);
const pk = (): PublicKey => Keypair.generate().publicKey;
const u16le = (i: number): Buffer => Buffer.from([i & 0xff, i >> 8]);
const typeBytes = (t: string): number => {
  const m = t.match(/^\[u8; (\d+)\]$/);
  if (m) return Number(m[1]);
  return { u64: 8, u32: 4, u16: 2, u8: 1, u128: 16 }[t]!;
};
const fieldBytes = (id: string): number => typeBytes(grab(id, /^pub \w+: (.+),$/));

describe("prog pins (percolator-prog c7442467, feat/v22-rc23-2026-10-22)", () => {
  it("fixture is the rc23 head this diff was taken at", () => expect(PINS.sha.slice(0, 8)).toBe("c7442467"));

  it("AUX_RENT_MARKER_PROFILE_OFF_V22 = 488: the profile tail is next_portfolio_id, _padding2, insurance_top_up, backing_top_up", () => {
    const len = Number(grab("profile.len", /= (\d+);/));
    expect(len).toBe(512);
    expect(pin("profile.sizeAssert").text).toContain("size_of::<AssetOracleProfileV16>() == ASSET_ORACLE_PROFILE_LEN");
    // Field lines in declaration order (the struct is Pod: no implicit padding, so offsets are cumulative).
    const order = ["profile.nextPortfolioId", "profile.padding2", "profile.insuranceTopUp", "profile.backingTopUp"];
    const lines = order.map((id) => pin(id).line);
    expect([...lines].sort((a, b) => a - b)).toEqual(lines);
    expect(pin("profile.backingTopUp").line).toBe(pin("profile.insuranceTopUp").line + 1);
    expect(pin("profile.structEnd").line).toBe(pin("profile.backingTopUp").line + 1); // backing_top_up is the last field
    const padOff = len - fieldBytes("profile.backingTopUp") - fieldBytes("profile.insuranceTopUp") - fieldBytes("profile.padding2");
    expect(padOff).toBe(A.AUX_RENT_MARKER_PROFILE_OFF_V22);
    expect(len - fieldBytes("profile.backingTopUp") - fieldBytes("profile.insuranceTopUp") - fieldBytes("profile.padding2") - fieldBytes("profile.nextPortfolioId")).toBe(480);
    expect(fieldBytes("profile.padding2")).toBe(8);
  });

  it("the profile starts at the asset slot start and CloseSlab reads asset 0's", () => {
    expect(pin("profile.atSlotStart").text).toBe("Ok(start..start + ASSET_ORACLE_PROFILE_LEN)");
    expect(LAYOUT_V22.wrapperSlot.oracleProfile).toBe(0);
    expect(grab("marker.readsAsset0", /read_asset_oracle_profile\(&data, (\d+)\)/)).toBe("0");
  });

  it("marker bits and the u32 LE CreatorFeePayee count", () => {
    expect(1 << Number(grab("marker.insUnitsBit", /= 1 << (\d+);/))).toBe(A.AUX_RENT_INS_UNITS_BIT_V22);
    expect(1 << Number(grab("marker.registryBit", /= 1 << (\d+);/))).toBe(A.AUX_RENT_LP_VAULT_REGISTRY_BIT_V22);
    expect(pin("marker.insDecode").text).toContain("b[0] & AUX_RENT_INS_UNITS_BIT");
    expect(pin("marker.registryDecode").text).toContain("b[0] & AUX_RENT_LP_VAULT_REGISTRY_BIT");
    expect(grab("marker.cfpCount", /u32::from_le_bytes\(\[(.+)\]\)/)).toBe("b[1], b[2], b[3], b[4]");
    const m = A.decodeAuxRentMarkerV22(Uint8Array.from([0b11, 0x04, 0x03, 0x02, 0x01, 0, 0, 0]));
    expect(m).toEqual({ insUnitsOpen: true, lpVaultRegistryOpen: true, creatorFeePayeeOpen: 0x01020304 });
    // Reserved bits / bytes 5..8 are validated by the program on every profile write (marker.reserved), not decoded.
    expect(pin("marker.reserved").text).toContain("b[5..] == [0u8; 3]");
    expect(A.decodeAuxRentMarkerV22(Uint8Array.from([0xfc, 0, 0, 0, 0, 9, 9, 9]))).toEqual({ insUnitsOpen: false, lpVaultRegistryOpen: false, creatorFeePayeeOpen: 0 });
  });

  it("error 137 CloseSlabAuxRentOpen", () => {
    expect(Number(grab("error.variant", /= (\d+),/))).toBe(A.CLOSE_SLAB_AUX_RENT_OPEN_ERROR_V22);
    expect(Number(grab("error.assert", /== (\d+)\)/))).toBe(A.CLOSE_SLAB_AUX_RENT_OPEN_ERROR_V22);
    expect(pin("error.raised").text).toContain("CloseSlabAuxRentOpen");
  });

  it("PDA seeds and derivations", () => {
    expect(seedOf("seed.insUnits")).toBe(SEEDS_V22.insuranceUnits);
    expect(seedOf("seed.creatorFeePayee")).toBe(CREATOR_FEE_PAYEE_SEED_V22);
    expect(pin("derive.insUnits").text).toBe("&[crate::constants::INS_UNITS_SEED, market_group.as_ref()],");
    expect(pin("derive.registry").text).toBe("&[LP_VAULT_REGISTRY_SEED, market_group.as_ref()],");
    expect(pin("derive.cfpSeed").line + 1).toBe(pin("derive.cfpMarket").line);
    expect(pin("derive.cfpMarket").line + 1).toBe(pin("derive.cfpIndex").line);
    expect(grab("derive.cfpIndexType", /asset_index: (\w+),/)).toBe("u16");
    const programId = pk(), market = pk();
    const fpa = (seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, programId)[0].toBase58();
    const m = market.toBuffer();
    expect(deriveInsuranceUnitsV22(programId, market)[0].toBase58()).toBe(fpa([Buffer.from(seedOf("seed.insUnits")), m]));
    expect(deriveLpVaultRegistry(programId, market)[0].toBase58()).toBe(fpa([Buffer.from(seedOf("seed.registry")), m]));
    for (const i of [0, 1, 255, 256, 0xfffe]) {
      expect(deriveCreatorFeePayeeV22(programId, market, i)[0].toBase58()).toBe(fpa([Buffer.from(seedOf("seed.creatorFeePayee")), m, u16le(i)]));
    }
  });

  it("closeSlabAuxAccountsV22 order: InsuranceUnits, registry, CreatorFeePayee by index", () => {
    expect(pin("order.insUnits").line).toBeLessThan(pin("order.registry").line);
    expect(pin("order.registry").line).toBeLessThan(pin("order.cfp").line);
    expect(pin("order.cfpBound").text).toContain("u16::MAX");
    const programId = pk(), market = pk();
    const L = LAYOUT_V22;
    const d = new Uint8Array(L.marketGroupOff + L.marketGroupLen + 3 * L.assetSlotStride);
    const v = new DataView(d.buffer);
    v.setBigUint64(0, 0x5045_5243_5631_3600n, true);
    v.setUint16(8, L.version, true);
    d[10] = 1;
    expect(A.closeSlabAuxAccountsV22(programId, market, d).map((k) => k.toBase58())).toEqual([
      deriveInsuranceUnitsV22(programId, market)[0],
      deriveLpVaultRegistry(programId, market)[0],
      ...[0, 1, 2].map((i) => deriveCreatorFeePayeeV22(programId, market, i)[0]),
    ].map((k) => k.toBase58()));
  });

  it("CreatorFeePayee bound: SDK uses physical slots; prog's helper uses max_market_slots, but a payee needs a physical slot", () => {
    // order.cfpBound iterates configured (max_market_slots) slots; tag 125 refuses idx >= max_market_slots
    // (cfp.createBound) AND idx >= group.markets.len() (cfp.createPhysical, require_asset_generation_view). So every
    // payee that can exist has index < physical slots, which is the SDK bound: the SDK list never misses one.
    // market_view_mut also refuses configured > capacity (cfp.configuredLeCapacity), so the prog list is a prefix of
    // the SDK list.
    expect(pin("order.cfpBound").text).toContain("configured_slots");
    expect(pin("cfp.createBound").text).toContain("max_market_slots");
    expect(pin("cfp.createPhysical").text).toContain("group.markets.len()");
    expect(pin("cfp.createCallsPhysical").line).toBe(pin("cfp.createBound").line + 3);
    expect(pin("cfp.configuredLeCapacity").text).toContain("configured > capacity");
    const c = CENSUS.markets[FIVE_SLOTS];
    const data = Uint8Array.from(Buffer.from(c.dataB64, "base64"));
    const n = resolveMarketGeometry(data, { parser: "test", strictLength: false }).slotCount;
    expect(A.closeSlabAuxAccountsV22(DEVNET, new PublicKey(FIVE_SLOTS), data)).toHaveLength(2 + n);
  });

  it("CreatorFeePayee in the tail only when program-owned with lamports (tail.cfpLive); ins / registry by address whatever the owner", () => {
    expect(pin("tail.cfpLive").text).toBe("&& ai.lamports() != 0");
    expect(pin("tail.cfpLive").line - 1).toBeGreaterThan(pin("tail.registryForeignOk").line);
    expect(pin("tail.insForeignOk").text).toBe("if ai.owner == program_id {"); // drained only if owned, accepted either way
    expect(pin("tail.registryForeignOk").text).toBe("if ai.owner != program_id {");
    expect(pin("cfp.countOnCreate").text).toContain("creator_fee_payee_open");
    const c = CENSUS.markets[FIVE_SLOTS];
    const data = Uint8Array.from(Buffer.from(c.dataB64, "base64"));
    const mk = new PublicKey(FIVE_SLOTS);
    const g = resolveMarketGeometry(data, { parser: "test", strictLength: false });
    const d = Uint8Array.from(data);
    d.set([0b11, 4, 0, 0, 0], g.slotOff(0) + g.layout.wrapperSlot.oracleProfile + A.AUX_RENT_MARKER_PROFILE_OFF_V22);
    const other = pk();
    const t = A.selectCloseSlabAuxTailV22({
      programId: DEVNET, market: mk, marketData: d,
      creatorFeePayees: [
        { owner: DEVNET, lamports: 1 }, // live -> in
        { owner: DEVNET, lamports: 0 }, // drained -> out (prog skips lamports == 0)
        { owner: other, lamports: 5 }, // foreign -> out (prog requires ai.owner == program_id)
        null, // absent -> out
        { owner: DEVNET, lamports: 7 }, // live -> in
      ],
    });
    expect(t.metas.map((m) => m.pubkey.toBase58())).toEqual([
      deriveInsuranceUnitsV22(DEVNET, mk)[0], deriveLpVaultRegistry(DEVNET, mk)[0],
      deriveCreatorFeePayeeV22(DEVNET, mk, 0)[0], deriveCreatorFeePayeeV22(DEVNET, mk, 4)[0],
    ].map((k) => k.toBase58()));
    expect(t.missingCreatorFeePayees).toBe(2);
  });

  it("aux tail goes after the six fixed accounts and every aux meta is writable", () => {
    expect(grab("tail.afterSix", /skip\((\d+)\)/)).toBe("6");
    expect(pin("tail.writable").text).toBe("expect_writable(ai)?;");
    const aux = [pk(), pk(), pk()];
    const ixs = planCloseSlabAttempt({
      programId: pk(), market: pk(), vaultToken: pk(), closer: pk(), closerDestToken: pk(), closeAuthorityEpoch: 1n, hasLpVault: false, auxAccounts: aux,
    });
    const k = ixs[ixs.length - 1].keys;
    expect(k.slice(6).map((m) => [m.pubkey.toBase58(), m.isWritable, m.isSigner])).toEqual(aux.map((a) => [a.toBase58(), true, false]));
  });

  it("tag 80 CloseLpVault: tag, account order, signer / writable, market writable clears the registry bit", () => {
    expect(Number(grab("tag80.tag", /= (\d+);/))).toBe(IX_TAG.CloseLpVault);
    expect(Number(grab("tag80.wireLen", /out\.push\((\d+)\)/))).toBe(IX_TAG.CloseLpVault);
    const idx = (id: string) => Number(grab(id, /account\(accounts, (\d+)\)/));
    expect(ACCOUNTS_CLOSE_LP_VAULT.map((a) => [a.name, a.signer, a.writable])).toEqual([
      ["admin", true, true], ["market", false, true], ["registry", false, true], ["lpMint", false, false],
    ]);
    expect([idx("tag80.admin"), idx("tag80.market"), idx("tag80.registry"), idx("tag80.lpMint")]).toEqual([0, 1, 2, 3]);
    expect(pin("tag80.adminSigner").text).toBe("expect_signer(admin)?;");
    expect(pin("tag80.adminWritable").text).toBe("expect_writable(admin)?;");
    expect(pin("tag80.registryWritable").text).toBe("expect_writable(registry_ai)?;");
    expect(pin("tag80.marketWritableClears").text).toBe("if market_ai.is_writable {");
    const programId = pk(), admin = pk(), market = pk(), lpMint = pk();
    const ix = A.buildCloseLpVaultIxV22({ programId, admin, market, lpMint });
    expect([...ix.data]).toEqual([80]);
    expect(ix.keys.map((m) => [m.pubkey.toBase58(), m.isSigner, m.isWritable])).toEqual([
      [admin.toBase58(), true, true],
      [market.toBase58(), false, true],
      [deriveLpVaultRegistry(programId, market)[0].toBase58(), false, true],
      [lpMint.toBase58(), false, false],
    ]);
  });
});

interface AuxView { pda: string; exists: boolean; owner: string | null; lamports: number; kind: number | null; dataLen: number }
const CENSUS = JSON.parse(readFileSync(new URL("./fixtures/close-slab-aux-devnet-census.json", import.meta.url), "utf8")) as {
  slot: number; programId: string; markets: Record<string, { dataB64: string; aux: AuxView[] }>;
};
const DEVNET = new PublicKey(PROGRAM_IDS_DEVNET_V22.percolator);
const SOL = "BYFuWyuoUGhP1n8wpD8gXH2ciDsegyF1UJCQvBiVx7T5";
const FUNDED_REGISTRY = "Su3emGX1YuyfEevu4HB1ANMXrnGdxcjXcR2JbRvAoGC";
const REGISTRY_ONLY = "K6xMbo6GUNhhAf2Krrm6pUCiFj1qbdZPSnrXig1scHi";
const FIVE_SLOTS = "2xhsLP9NLkUMMsCsyzkHM9R1zsVU2V2vDo6v9WuPBzVw";
/** Expected on-chain state at the capture slot: [insUnits exists, registry exists, physical slots]. */
const EXPECT: Record<string, [boolean, boolean, number]> = {
  [SOL]: [true, true, 1],
  [FUNDED_REGISTRY]: [true, true, 1],
  [REGISTRY_ONLY]: [false, true, 1],
  [FIVE_SLOTS]: [false, false, 5],
};

describe(`devnet v2.2 markets (wrapper 6kpg2wi7…, slot ${CENSUS.slot})`, () => {
  it("capture is the SDK's devnet v2.2 wrapper", () => {
    expect(CENSUS.programId).toBe(DEVNET.toBase58());
    expect(Object.keys(CENSUS.markets).sort()).toEqual(Object.keys(EXPECT).sort());
  });

  for (const [market, [ins, reg, slots]] of Object.entries(EXPECT)) {
    describe(market.slice(0, 8), () => {
      const c = CENSUS.markets[market];
      const data = Uint8Array.from(Buffer.from(c.dataB64, "base64"));
      const mk = new PublicKey(market);
      const g = resolveMarketGeometry(data, { parser: "test", strictLength: false });
      const prof = g.slotOff(0) + g.layout.wrapperSlot.oracleProfile;
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);

      it("marker reads all-zero (the deployed program predates #816), and the bytes around it are live fields", () => {
        expect(g.slotCount).toBe(slots);
        expect([...data.subarray(prof + A.AUX_RENT_MARKER_PROFILE_OFF_V22, prof + A.AUX_RENT_MARKER_PROFILE_OFF_V22 + 8)]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
        expect(A.readAuxRentMarkerV22(data)).toEqual({ insUnitsOpen: false, lpVaultRegistryOpen: false, creatorFeePayeeOpen: 0 });
        // next_portfolio_id (profile +480) and one of the top-ups (+496 / +504) are set on every captured market, so
        // the marker sits between two live fields, not in a zero region.
        expect(dv.getBigUint64(prof + 480, true)).toBeGreaterThan(0n);
        expect(dv.getBigUint64(prof + 496, true) + dv.getBigUint64(prof + 504, true)).toBeGreaterThan(0n);
      });

      // The captured addresses were derived by the SDK, so the equality below only pins the capture; the independent
      // evidence for the ins_units / lp_vault seeds is that the account at each address exists on chain, owned by the
      // wrapper, with kind 13 / 5. No CreatorFeePayee exists on devnet, so that seed is checked against the pin only.
      it("derived aux addresses match the captured accounts; live ones are program-owned with the right kind", () => {
        const all = A.closeSlabAuxAccountsV22(DEVNET, mk, data);
        expect(all.map((k) => k.toBase58())).toEqual(c.aux.map((a) => a.pda));
        expect(all).toHaveLength(2 + slots);
        expect([c.aux[0].exists, c.aux[1].exists]).toEqual([ins, reg]);
        if (ins) expect([c.aux[0].owner, c.aux[0].kind]).toEqual([DEVNET.toBase58(), 13]);
        if (reg) expect([c.aux[1].owner, c.aux[1].kind]).toEqual([DEVNET.toBase58(), 5]);
        expect(c.aux.slice(2).every((a) => !a.exists)).toBe(true);
      });

      it("CloseSlab tail on the real bytes is empty (marker empty: the program returns before the tail loop)", () => {
        const payees = c.aux.slice(2).map((a) => (a.exists ? { owner: new PublicKey(a.owner!), lamports: a.lamports } : null));
        const t = A.selectCloseSlabAuxTailV22({ programId: DEVNET, market: mk, marketData: data, creatorFeePayees: payees });
        expect(t.metas).toEqual([]);
        expect(t.missingCreatorFeePayees).toBe(0);
      });

      it("with the marker bits set on the same bytes, the tail is exactly the live captured PDAs, writable", () => {
        const d = Uint8Array.from(data);
        d[prof + A.AUX_RENT_MARKER_PROFILE_OFF_V22] = A.AUX_RENT_INS_UNITS_BIT_V22 | A.AUX_RENT_LP_VAULT_REGISTRY_BIT_V22;
        const t = A.selectCloseSlabAuxTailV22({ programId: DEVNET, market: mk, marketData: d, creatorFeePayees: [] });
        expect(t.metas.map((m) => [m.pubkey.toBase58(), m.isWritable, m.isSigner])).toEqual([
          [c.aux[0].pda, true, false], [c.aux[1].pda, true, false],
        ]);
      });
    });
  }
});
