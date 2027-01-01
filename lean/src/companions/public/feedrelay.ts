/** What this package offers of the FeedRelay client (`../feedrelay.ts`): setting up a relay for a market, cranking it, reading it. The registrar's instructions are not here. */
export {
  DEFAULT_MIN_FUND_DT, FUND_CARRY_DEN, RELAY_CFG_SIZE, RELAY_VERSION, ROOT_SIZE, SOURCE_PUSH, SOURCE_PYTH_V2, USER_MARKET, RERR,
  deriveRelayPda, deriveRelayRoot, initRelay, crank, crankLanded, paceRoom, parseRelayCfg, parseRelayRoot,
  userTermsOk, userMaxOi, fundingGapSlots, fundingRegime, holdSlots, maxMinFundDt,
} from "../feedrelay.js";
export type { InitRelayParams } from "../feedrelay.js";
