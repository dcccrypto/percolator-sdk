/**
 * authfreeze-d5d3ee7 (Khubair decision 3; Toly percolator-lean d5d3ee75 `Market.insuranceAuth` @368 is birth-frozen).
 *
 * Asset 0's insurance authority + operator are born as the creator, may move ONCE to the market's stake `vault_auth`
 * (stake BindInsuranceAuthority, tag 19; the default launch path, in the creation transaction), and are then FROZEN
 * (profile `p4_flags` bit 4). The explicit alternative is to freeze the birth wallet in place (wrapper tag 65 kind 5,
 * `encodeFreezeInsuranceAuthority`). A frozen market refuses every further tag 65 kind 1/2/5 (wrapper Custom 138) and
 * the stake Bind / Rotate / RotateOperator (stake Custom 50).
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
 * - `"module"`: frozen, both keys are the market's stake vault_auth (the default launch).
 * - `"wallet"`: frozen to a wallet (kind 5 at launch).
 * - `"unfrozen"`: the birth state; the only possible moves are the stake bind or a kind-5 freeze. A UI should treat this
 *   as an unfinished launch.
 */
export type InsuranceAuthModeV22 = "module" | "wallet" | "unfrozen";

export interface InsuranceAuthStateV22 {
  frozen: boolean;
  mode: InsuranceAuthModeV22;
  insuranceAuthority: PublicKey;
  insuranceOperator: PublicKey;
  /** The market's derived stake vault_auth (the only key the birth key may move to). */
  stakeVaultAuth: PublicKey;
  /** Asset 0's live authority_epoch (pass to `encodeFreezeInsuranceAuthority`). */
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
 * if (s.mode === "unfrozen") warn("launch not finished: bind the stake pool");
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
