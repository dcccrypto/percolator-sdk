/**
 * @percolator/lean — TypeScript SDK for Toly's Lean Core + companion programs.
 *
 * Layering (so the package tracks upstream instead of forking it):
 *   vendor/percolator-cli/lean/*   aeyakovenko/percolator-cli src/lean, byte-identical at the pin in UPSTREAM.json
 *                                  (instruction encoders, account parsers, PDAs, LEAN_CODE hashes, errors, keepers' math)
 *   src/*                          thin typed API on top: deployment config, account decoding, reads, instruction bundles
 * Everything upstream exports that is browser-safe is re-exported flat here AND as the `upstream` namespace. This entry never reaches a Node
 * builtin (enforced by test/unit/browser-safety.test.ts); Toly's Node-only modules (Hermes/Pyth posting + keeper, spend budget, secret files) are in `@percolator/lean/node`.
 */
export * from "./upstream-browser.js";
export * as upstream from "./upstream-browser.js";
export { PRICE_UPDATE_V2_DISC, parsePriceUpdateV2, pythScaleE6, pythScaleConfE6, type PriceUpdateV2 } from "./pyth-browser.js";
export * from "./deployment.js";
export * from "./code-pin.js";
export * from "./core-rules.js";
/** Names that differ between the two program generations: these explicit exports replace the vendored ones of the same name. */
export {
  PV_VAULT_SIZE_V2, PV_VAULT_SIZES, REWARD_CFG_SIZE_V2, REWARD_CFG_SIZES, accountSizes, parsePvVault, parseRewardCfg, accountKind, discoverRewardCfgs,
  PV_IX, pvRequestVaultAmmExit, pvSettleMaturedWithdraw, INS_MODULE_IX, INS_MODULE_ERRORS, insDeposit, insDepositWithSubmit, insForfeit,
  explainLeanError, SOL_LOG64_EVENTS, decodeSolLog64, type PvVault, type RewardCfg,
} from "./dual.js";
export * from "./decode.js";
export * from "./client.js";
export { legCloseCapU64, closeModeQtyAccepted, largestAcceptedCloseQty, type CloseLeg } from "./close-cap.js";
export * from "./tx.js";
export * from "./coverage.js";
export * from "./companions/index.js";
export * as companions from "./companions/index.js";
