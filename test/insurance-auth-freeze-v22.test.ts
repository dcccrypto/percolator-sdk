/**
 * authfreeze-d5d3ee7: SDK side of the wrapper's insurance-authority freeze (percolator-prog
 * feat/v22-insurance-auth-freeze-d5d3ee7; stake feat/v22-insurance-auth-freeze-d5d3ee7 193cbe4c).
 */
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { LAYOUT_V22 } from "../src/abi/layout.js";
import { P4_FLAG_INSURANCE_AUTH_FROZEN_V22, P4_FLAG_CREATOR_FEE_PAYEE_V22 } from "../src/abi/v22-wire.js";
import { ASSET_AUTH_KIND, encodeFreezeInsuranceAuthority, encodeUpdateAssetAuthority } from "../src/abi/instructions.js";
import { decodeError } from "../src/abi/errors.js";
import { STAKE_ERRORS_V5 } from "../src/abi/v22-stake-errors.js";
import { isInsuranceAuthFrozenV22, readInsuranceAuthStateV22 } from "../src/solana/insurance-auth-freeze-v22.js";
import { deriveStakePool, deriveStakeVaultAuth } from "../src/solana/stake.js";
import { stampMarket } from "./helpers/stamp.js";

const STAKE = new PublicKey("7JrgAUHi4PxaRv5JKHoGAxodDFbozYexpERei66Xgq4V");

function market(): Uint8Array {
  const L = LAYOUT_V22;
  return stampMarket(new Uint8Array(L.marketGroupOff + L.marketGroupLen + L.assetSlotStride), L.version);
}
function setAsset0(d: Uint8Array, o: { auth?: PublicKey; op?: PublicKey; p4?: number; epoch?: bigint }): void {
  const L = LAYOUT_V22;
  const slot = L.marketGroupOff + L.marketGroupLen;
  const prof = slot + L.wrapperSlot.oracleProfile;
  if (o.auth) d.set(o.auth.toBytes(), prof + 24);
  if (o.op) d.set(o.op.toBytes(), prof + 56);
  if (o.p4 !== undefined) d[prof + L.wrapperSlot.profileP4Flags] = o.p4;
  if (o.epoch !== undefined) new DataView(d.buffer).setBigUint64(slot + L.wrapperSlot.controlSequences + 72, o.epoch, true);
}

describe("authfreeze: wire constants", () => {
  it("p4 bit 4, disjoint from bit 3; kind 5; error 138 (wrapper) and 50 (stake)", () => {
    expect(P4_FLAG_INSURANCE_AUTH_FROZEN_V22).toBe(16);
    expect(P4_FLAG_INSURANCE_AUTH_FROZEN_V22 & P4_FLAG_CREATOR_FEE_PAYEE_V22).toBe(0);
    expect(ASSET_AUTH_KIND.InsuranceFreeze).toBe(5);
    expect(decodeError(138)?.name).toBe("InsuranceAuthorityFrozen");
    expect(STAKE_ERRORS_V5[50]?.name).toBe("InsuranceAuthorityFrozen");
    expect(isInsuranceAuthFrozenV22(0b1_1101)).toBe(true);
    expect(isInsuranceAuthFrozenV22(0b0_1101)).toBe(false);
  });
  it("encodeFreezeInsuranceAuthority = tag 65, asset 0, kind 5, zero key, CAS epoch", () => {
    const d = encodeFreezeInsuranceAuthority({ marketId: 7n, authorityEpoch: 3n });
    expect(d.length).toBe(52);
    expect(Array.from(d)).toEqual(
      Array.from(encodeUpdateAssetAuthority({ assetIndex: 0, marketId: 7n, kind: 5 as never, newPubkey: new PublicKey(new Uint8Array(32)), authorityEpoch: 3n })),
    );
    expect(d[0]).toBe(65);
    expect(d[11]).toBe(5);
    expect(d.subarray(12, 44).every((b) => b === 0)).toBe(true);
  });
});

describe("readInsuranceAuthStateV22", () => {
  const mkt = new PublicKey("Fz8nTSoX8T8nn2rhXwhgdeqD1L35ygw5xgVUUnzMPeuZ");
  const [pool] = deriveStakePool(mkt, STAKE);
  const [va] = deriveStakeVaultAuth(pool, STAKE);
  const creator = new PublicKey("9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin");
  it("birth: unfrozen creator keys", () => {
    const d = market();
    setAsset0(d, { auth: creator, op: creator, p4: 0b100, epoch: 2n });
    expect(readInsuranceAuthStateV22(d, mkt, STAKE)).toMatchObject({ frozen: false, mode: "unfrozen", authorityEpoch: 2n });
  });
  it("bound to the stake vault_auth + frozen = module", () => {
    const d = market();
    setAsset0(d, { auth: va, op: va, p4: 0b1_0100 });
    const s = readInsuranceAuthStateV22(d, mkt, STAKE);
    expect(s).toMatchObject({ frozen: true, mode: "module" });
    expect(s.stakeVaultAuth.toBase58()).toBe(va.toBase58());
  });
  it("frozen wallet = wallet; a half bind is still unfrozen", () => {
    const d = market();
    setAsset0(d, { auth: creator, op: creator, p4: 0b1_0100 });
    expect(readInsuranceAuthStateV22(d, mkt, STAKE).mode).toBe("wallet");
    setAsset0(d, { auth: va, op: creator, p4: 0b100 });
    expect(readInsuranceAuthStateV22(d, mkt, STAKE).mode).toBe("unfrozen");
  });
});
