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
 * Asset 0's insurance-authority state.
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
  /** Asset 0's live authority_epoch. */
  authorityEpoch: bigint;
}

/**
 * Read asset 0's insurance-authority freeze state from a v2.2 market account.
 *
 * @param marketData      Raw market account bytes.
 * @param market          The market account address (derives the stake pool + vault_auth).
 * @param stakeProgramId  Stake program id (default: the SDK's stake program id for the network).
 * @returns The state.
 * @throws UnknownLayoutError if the account is not a known market layout.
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
): InsuranceAuthStateV22 {
  const g = resolveMarketGeometry(marketData, { parser: "readInsuranceAuthStateV22", strictLength: false });
  const slot = g.slotOff(0);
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
