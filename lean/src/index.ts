/**
 * @percolator/lean: TypeScript SDK for the rewritten Percolator Core and its programs. Browser safe.
 *   src/core2/*   constants, errors, parsers, PDAs, instruction builders and the money math
 *   src/*         deployment manifest, LeanClient (reads + instruction bundles), transaction helpers
 */
export * from "./core2/index.js";
export * as core2 from "./core2/index.js";
export * from "./deployment.js";
export * from "./client.js";
export * from "./tx.js";
