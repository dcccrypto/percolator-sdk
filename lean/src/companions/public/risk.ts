/** What this package offers of the RiskController client (`../risk.ts`): setting a pool up, reading it, its limits and fees. Trades and exits against a pool: `riskExit`. */
export {
  MAX_OTHERS, PAD_MAX, PAD_MIN, RC_CFG_SIZE, RC_CFG_VERSION, RC_CFG_ORDERS, REC_SIZE, NO_LIMIT, REFUSAL_TEXT, RERR,
  deriveRcPda, deriveRiskCfg, deriveTakerRec, parseRiskCfg, parseTakerRec, assertCfgBound,
  prepareCfg, prepareCfgIxs, initRisk, crank, lpWithdraw, lpWithdrawLocked, lpModel, effCeil, tieOk,
  isUserMarket, gapBps, openRefusal, feedCheck,
  baseImr, dynImr, nCap, tierOf, utilFee, wOf,
} from "../risk.js";
export type { Dials, FeedProof, HeldMarket, LimitPx, Refusal, RiskCfg, SourceNow, TakerRec } from "../risk.js";
