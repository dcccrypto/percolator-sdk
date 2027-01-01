/** What this package offers of the Launcher client (`../launcher.ts`): launching and activating a market, reading its record, paying out its fees. Whether a market is one of ours: `CompanionClient.findMarketRecord`. */
export {
  CANON, CANON_MARK, ORACLE_CLASS, FEED_REGISTRY_SIZE, LAUNCHER_CFG_SIZE, MARKET_RECORD_SIZE, PYTH_PUSH_PROGRAM,
  deriveSplitPda, deriveBufferPool, launchMarket, activate, markHeadroomOk, distribute, feeParts, FEE_SPLIT, MIN_POOL_SHARES, isOurBufferPool, parseLauncherCfg, parseMarketRecord, pythPriceE6, registryIndex,
} from "../launcher.js";
export type { LaunchParams } from "../launcher.js";
export { OTHER_FEE_ACCOUNTS, canTakeFees, creatorFeeAccount } from "../fee-account.js";
export type { CreatorFeeAccount } from "../fee-account.js";
