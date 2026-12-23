/** The vendored stake client with one change: `stake` sends the 17-byte Deposit (the upgraded InsuranceModule refuses the 9-byte form). */
import * as v from "../../vendor/companions/stake.js";
export * from "../../vendor/companions/stake.js";
export const stake: typeof v.stake = (c, a) => v.stake(c, { ...a, minShares: a.minShares ?? 0n });
