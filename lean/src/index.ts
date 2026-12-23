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
// SDK-side corrections of the vendored liquidator (percolator-cli#153, #155): explicit exports shadow the star export above; the originals stay on `upstream` / `upstreamFull`.
export { isDeadLeg, planDeadLegs, planTick, simClearDeadLeg, simClearDeadLegBundle, coreClearsDustLeg, type DeadLegCore } from "./liquidator-fixes.js";
export { PRICE_UPDATE_V2_DISC, parsePriceUpdateV2, pythScaleE6, pythScaleConfE6, type PriceUpdateV2 } from "./pyth-browser.js";
export * from "./deployment.js";
export * from "./code-pin.js";
export * from "./decode.js";
export * from "./client.js";
export { legCloseCapU64, closeModeQtyAccepted, largestAcceptedCloseQty, type CloseLeg } from "./close-cap.js";
export * from "./tx.js";
export * from "./coverage.js";
export * from "./companions/index.js";
export * as companions from "./companions/index.js";
