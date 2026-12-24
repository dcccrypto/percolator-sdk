/** Program addresses. */
import { PublicKey } from "@solana/web3.js";
import { pack } from "./bytes.js";

const tag = (s: string) => new TextEncoder().encode(s);

/** the vault of a Dex: ["dvlt", dex] under Core. It is its own authority. */
export const deriveDexVault = (core: PublicKey, dex: PublicKey): [PublicKey, number] =>
  PublicKey.findProgramAddressSync([tag("dvlt"), dex.toBytes()], core);
/** the oracle authority of a market served by the OracleAdapter: ["orac", adapter account] */
export const deriveOracleAuth = (adapterProgram: PublicKey, adapterCfg: PublicKey): [PublicKey, number] =>
  PublicKey.findProgramAddressSync([tag("orac"), adapterCfg.toBytes()], adapterProgram);
/** an insurance (kind 0) or buffer (kind 1) pool of the InsuranceModule */
export function deriveInsPool(module: PublicKey, market: PublicKey, cooldownSlots: bigint, withdrawDelaySlots = 0n, poolKind: 0 | 1 = 0): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [tag(poolKind === 1 ? "bufp" : "insp"), market.toBytes(), pack({ u64: cooldownSlots }), pack({ u64: withdrawDelaySlots })], module);
}
/** the reward authority of a reward config: ["rewm", config] */
export const deriveRewardAuthority = (rewardProgram: PublicKey, cfg: PublicKey): [PublicKey, number] =>
  PublicKey.findProgramAddressSync([tag("rewm"), cfg.toBytes()], rewardProgram);
