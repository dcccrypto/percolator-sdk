/**
 * Custom-error bands of the companion programs (specs/README.md: launcher 900-919, beta-gate 920-939, stake-buffer 940-959
 * (no on-chain code), feed-relay 960-979, nft-custody 980-999, earn-tranche 1000-1019, risk-controller 1020-1039,
 * long-tail-vault 1040-1059, buffer-tranche 1060-1079). Names come from each vendored client's error table; Toly's own
 * codes (Core 100-131, 200-820) are described by `describeLeanError`.
 */
import { LERR as LAUNCHER } from "../../vendor/companions/launcher.js";
import { GERR } from "../../vendor/companions/betagate.js";
import { RERR as RELAY } from "../../vendor/companions/feedrelay.js";
import { CERR } from "../../vendor/companions/custody.js";
import { TERR } from "../../vendor/companions/earn-tranche.js";
import { RERR as RISK } from "../../vendor/companions/risk.js";
import { LERR as LTV } from "../../vendor/companions/long-tail-vault.js";
import { BERR } from "../../vendor/companions/buffer-tranche.js";
import { describeLeanError } from "../tx.js";
import type { CompanionName } from "./ops.js";

export const COMPANION_ERROR_BANDS: Readonly<Record<CompanionName, { lo: number; hi: number; names: Readonly<Record<string, number>> }>> = {
  launcher: { lo: 900, hi: 919, names: LAUNCHER },
  betaGate: { lo: 920, hi: 939, names: GERR },
  feedRelay: { lo: 960, hi: 979, names: RELAY },
  positionCustody: { lo: 980, hi: 999, names: CERR },
  earnTranche: { lo: 1000, hi: 1019, names: TERR },
  riskController: { lo: 1020, hi: 1039, names: RISK },
  longTailVault: { lo: 1040, hi: 1059, names: LTV },
  /** spec band is 1060-1079; BufferTranche v2 (675a8df) also uses 1080-1083, so the band is read as 1060-1089 here (flagged to the companions owner) */
  bufferTranche: { lo: 1060, hi: 1089, names: BERR },
};

export interface CompanionError { companion: CompanionName; code: number; name: string }

/** The companion error for a custom code, or null when the code is outside every companion band. Aliases (two names, one code) join with " | ". */
export function describeCompanionError(code: number): CompanionError | null {
  for (const [companion, b] of Object.entries(COMPANION_ERROR_BANDS) as [CompanionName, (typeof COMPANION_ERROR_BANDS)[CompanionName]][]) {
    if (code < b.lo || code > b.hi) continue;
    const names = Object.entries(b.names).filter(([, v]) => v === code).map(([k]) => k);
    return { companion, code, name: names.length ? names.join(" | ") : `unnamed(${code})` };
  }
  return null;
}

/** Any Lean-stack error code: a companion band first, then Toly's tables ("custom:<n>" when unknown). */
export function describeError(code: number): string {
  const c = describeCompanionError(code);
  return c ? `${c.companion}.${c.name}` : describeLeanError(code);
}
