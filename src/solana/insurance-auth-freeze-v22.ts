/**
 * authfreeze-d5d3ee7 (Khubair decision 3; Toly percolator-lean d5d3ee75 `Market.insuranceAuth` @368 is birth-frozen).
 *
 * Round 2: InitMarket writes asset 0's insurance authority + operator = the market's stake `vault_auth`
 * (`PDA(["vault_auth", PDA(["stake_pool", market])])` under the stake program) and sets the FROZEN bit (profile
 * `p4_flags` bit 4) in the same instruction. Nothing can move them afterwards: wrapper tag 65 kinds 1/2 on asset 0 are
 * refused (Custom 138); stake InitPool refuses a market frozen to another key, a repeated stake Bind and stake
 * Rotate / RotateOperator are refused (stake Custom 50). The creator seeds insurance with TopUpInsurance (tag 9) as
 * `marketauth` BEFORE stake InitPool (which hands `marketauth` to the pool); stake Bind then records that seed once.
 */
import { PublicKey } from "@solana/web3.js";
import { P4_FLAG_INSURANCE_AUTH_FROZEN_V22 } from "../abi/v22-wire.js";
import { resolveMarketGeometry } from "../abi/layout.js";
import { parseAssetControlSequencesV17, parseAssetOracleProfileV17 } from "./slab.js";
import { deriveStakePool, deriveStakeVaultAuth } from "./stake.js";

/** Whether profile `p4_flags` (byte +20) has the insurance-authority FROZEN bit. */
export function isInsuranceAuthFrozenV22(p4Flags: number): boolean {
  return (p4Flags & P4_FLAG_INSURANCE_AUTH_FROZEN_V22) !== 0;
}

/**
 * One asset's insurance-authority state (keys, flag and epoch live in each asset's own profile).
 * - `"module"`: frozen, both keys are the market's stake vault_auth (every market a freeze-aware wrapper creates).
 * - `"wallet"`: frozen to another key (a wrapper build with no pinned stake program births the creator, frozen).
 * - `"unfrozen"`: a market created before the freeze (no migration; old markets keep their keys).
 */
export type InsuranceAuthModeV22 = "module" | "wallet" | "unfrozen";

export interface InsuranceAuthStateV22 {
  frozen: boolean;
  mode: InsuranceAuthModeV22;
  insuranceAuthority: PublicKey;
  insuranceOperator: PublicKey;
  /** The market's derived stake vault_auth (the key a freeze-aware InitMarket writes). */
  stakeVaultAuth: PublicKey;
  /** The asset's live authority_epoch. */
  authorityEpoch: bigint;
}

/**
 * Read one asset's insurance-authority freeze state from a v2.2 market account.
 *
 * Each asset has its own insurance authority, operator and authority_epoch. The wrapper births and freezes
 * asset 0 only; assets 1..N keep the keys their activator set and can be rotated with tag 65, so they read
 * `"unfrozen"` (prog rc23 `insurance_auth_freeze_v22.rs` `refuses`).
 *
 * @param marketData      Raw market account bytes.
 * @param market          The market account address (derives the stake pool + vault_auth).
 * @param stakeProgramId  Stake program id (default: the SDK's stake program id for the network).
 * @param assetIndex      Asset slot to read (default 0). Bounds are the account's physical slots, so a slot that was
 *                        never activated reads as zeroed keys, `"unfrozen"`.
 * @returns The state.
 * @throws UnknownLayoutError if the account is not a known market layout.
 * @throws RangeError if `assetIndex` is not an integer slot present in the account.
 * @example
 * ```ts
 * const s = readInsuranceAuthStateV22(info.data, market);
 * if (s.mode !== "module") warn("insurance authority is not this market's staking pool");
 * ```
 */
export function readInsuranceAuthStateV22(
  marketData: Uint8Array,
  market: PublicKey,
  stakeProgramId?: PublicKey,
  assetIndex = 0,
): InsuranceAuthStateV22 {
  const g = resolveMarketGeometry(marketData, { parser: "readInsuranceAuthStateV22", strictLength: false });
  if (!Number.isInteger(assetIndex) || assetIndex < 0 || assetIndex >= g.slotCount) {
    throw new RangeError(`readInsuranceAuthStateV22: assetIndex ${assetIndex} out of range (account has ${g.slotCount} asset slots)`);
  }
  const slot = g.slotOff(assetIndex);
  const profileOff = slot + g.layout.wrapperSlot.oracleProfile;
  const profile = parseAssetOracleProfileV17(marketData, profileOff);
  const frozen = isInsuranceAuthFrozenV22(marketData[profileOff + g.layout.wrapperSlot.profileP4Flags]);
  const [pool] = deriveStakePool(market, stakeProgramId);
  const [stakeVaultAuth] = deriveStakeVaultAuth(pool, stakeProgramId);
  const bound = profile.insuranceAuthority.equals(stakeVaultAuth) && profile.insuranceOperator.equals(stakeVaultAuth);
  return {
    frozen,
    mode: !frozen ? "unfrozen" : bound ? "module" : "wallet",
    insuranceAuthority: profile.insuranceAuthority,
    insuranceOperator: profile.insuranceOperator,
    stakeVaultAuth,
    authorityEpoch: parseAssetControlSequencesV17(marketData, slot).authorityEpoch,
  };
}
