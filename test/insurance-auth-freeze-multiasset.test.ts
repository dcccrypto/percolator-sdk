/**
 * readInsuranceAuthStateV22 on a multi-asset market. percolator-prog feat/v22-rc23-2026-10-22 (fa998d2f) keeps the
 * insurance keys per asset and freezes only asset 0:
 * - each asset's profile carries its own insurance_authority / insurance_operator (v16_program.rs:5545-5600
 *   activate_dynamic_asset_slot; :29728-29729 permissionless re-activation and :29980-29984 privileged
 *   re-activation write the activator's keys);
 * - tag 9 domain top-up checks the TARGET asset's own key and authority_epoch (v16_program.rs:22875-22887);
 * - InitMarket births and freezes asset 0 only (v16_program.rs:18199-18219, "Only asset 0's profile is touched");
 * - tag 65 refuses kinds 1/2 for asset_index == 0 only (insurance_auth_freeze_v22.rs:86-90; v16_program.rs:28816).
 * So asset N >= 1 can be unfrozen and bound to a wallet while asset 0 reads "module". The reader must be able to
 * read asset N.
 */
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { LAYOUT_V22 } from "../src/abi/layout.js";
import { readInsuranceAuthStateV22 } from "../src/solana/insurance-auth-freeze-v22.js";
import { deriveStakePool, deriveStakeVaultAuth } from "../src/solana/stake.js";
import { stampMarket } from "./helpers/stamp.js";

const STAKE = new PublicKey("7JrgAUHi4PxaRv5JKHoGAxodDFbozYexpERei66Xgq4V");
const L = LAYOUT_V22;
const mkt = new PublicKey("Fz8nTSoX8T8nn2rhXwhgdeqD1L35ygw5xgVUUnzMPeuZ");
const [pool] = deriveStakePool(mkt, STAKE);
const [va] = deriveStakeVaultAuth(pool, STAKE);
const wallet = new PublicKey("9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin");
const operator = new PublicKey("SysvarRent111111111111111111111111111111111");

function market(assets: number): Uint8Array {
  return stampMarket(new Uint8Array(L.marketGroupOff + L.marketGroupLen + assets * L.assetSlotStride), L.version);
}
function setAsset(d: Uint8Array, i: number, o: { auth: PublicKey; op: PublicKey; p4: number; epoch: bigint }): void {
  const slot = L.marketGroupOff + L.marketGroupLen + i * L.assetSlotStride;
  const prof = slot + L.wrapperSlot.oracleProfile;
  d.set(o.auth.toBytes(), prof + 24);
  d.set(o.op.toBytes(), prof + 56);
  d[prof + L.wrapperSlot.profileP4Flags] = o.p4;
  new DataView(d.buffer).setBigUint64(slot + L.wrapperSlot.controlSequences + 72, o.epoch, true);
}

/** Asset 0 born bound + frozen (module); asset 1 activated by a wallet, never frozen, its own epoch. */
function twoAssetMarket(): Uint8Array {
  const d = market(2);
  setAsset(d, 0, { auth: va, op: va, p4: 0b1_0100, epoch: 2n });
  setAsset(d, 1, { auth: wallet, op: operator, p4: 0b0_0100, epoch: 7n });
  return d;
}

describe("readInsuranceAuthStateV22: per-asset profile", () => {
  it("asset 1 reads asset 1's keys, flag and epoch (not asset 0's)", () => {
    const s = readInsuranceAuthStateV22(twoAssetMarket(), mkt, STAKE, 1);
    expect(s.frozen).toBe(false);
    expect(s.mode).toBe("unfrozen");
    expect(s.insuranceAuthority.toBase58()).toBe(wallet.toBase58());
    expect(s.insuranceOperator.toBase58()).toBe(operator.toBase58());
    expect(s.authorityEpoch).toBe(7n);
    expect(s.stakeVaultAuth.toBase58()).toBe(va.toBase58());
  });

  it("default (no assetIndex) and assetIndex 0 still read asset 0", () => {
    const d = twoAssetMarket();
    const a = readInsuranceAuthStateV22(d, mkt, STAKE);
    const b = readInsuranceAuthStateV22(d, mkt, STAKE, 0);
    expect(a).toMatchObject({ frozen: true, mode: "module", authorityEpoch: 2n });
    expect(a.insuranceAuthority.toBase58()).toBe(va.toBase58());
    expect(b).toEqual(a);
  });

  it("asset 1 bound to the vault_auth but unfrozen is still unfrozen", () => {
    const d = twoAssetMarket();
    setAsset(d, 1, { auth: va, op: va, p4: 0, epoch: 1n });
    expect(readInsuranceAuthStateV22(d, mkt, STAKE, 1)).toMatchObject({ frozen: false, mode: "unfrozen", authorityEpoch: 1n });
  });

  it("rejects an assetIndex outside the account's slots or not a whole number", () => {
    const d = twoAssetMarket();
    for (const bad of [2, 99, -1, 1.5, Number.NaN]) {
      expect(() => readInsuranceAuthStateV22(d, mkt, STAKE, bad)).toThrow(RangeError);
    }
    expect(() => readInsuranceAuthStateV22(market(1), mkt, STAKE, 1)).toThrow(RangeError);
  });
});
