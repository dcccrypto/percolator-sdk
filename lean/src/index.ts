/**
 * @percolator/lean — TypeScript SDK for Toly's Lean Core + companion programs.
 *
 * Layering (so the package tracks upstream instead of forking it):
 *   vendor/percolator-cli/lean/*   aeyakovenko/percolator-cli src/lean, byte-identical at the pin in UPSTREAM.json
 *                                  (instruction encoders, account parsers, PDAs, LEAN_CODE hashes, errors, keepers' math)
 *   src/*                          thin typed API on top: deployment config, account decoding, reads, instruction bundles
 * Everything upstream exports is re-exported flat here AND as the `upstream` namespace.
 */
export * from "../vendor/percolator-cli/lean/index.js";
export * as upstream from "../vendor/percolator-cli/lean/index.js";
export * from "./deployment.js";
export * from "./decode.js";
export * from "./client.js";
export * from "./tx.js";
export * from "./coverage.js";
export * from "./companions/index.js";
export * as companions from "./companions/index.js";
