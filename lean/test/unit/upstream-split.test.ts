import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import * as browser from "../../src/index.js";
import * as node from "../../src/node.js";
import * as upstreamFull from "../../vendor/percolator-cli/lean/index.js";

const mods = (f: string) => [...readFileSync(new URL(f, import.meta.url), "utf8").matchAll(/export \* from "[./]*(?:vendor\/percolator-cli\/lean\/)?\.?\/?([\w-]+)\.js";/g)].map((m) => m[1]);
const NODE_ONLY = ["secret-file", "pyth", "pyth-keeper", "spend-budget"];

describe("browser / node entry split", () => {
  it("the browser upstream barrel is the vendored barrel minus exactly the four Node-only modules", () => {
    const vendored = mods("../../vendor/percolator-cli/lean/index.ts"), safe = mods("../../src/upstream-browser.ts");
    expect(vendored.filter((m) => !safe.includes(m)).sort()).toEqual([...NODE_ONLY].sort());
    expect(safe.filter((m) => !vendored.includes(m))).toEqual([]);
  });
  it("every export of the vendored barrel is on the node entry (as the vendored one, or the browser copy for the five re-implemented Pyth names)", () => {
    const copies = new Set(["PRICE_UPDATE_V2_DISC", "parsePriceUpdateV2", "pythScaleE6", "pythScaleConfE6"]);
    const missing = Object.keys(upstreamFull).filter((k) => !(k in node));
    expect(missing).toEqual([]);
    // redefined by src/dual.ts to speak both program generations
    const dual = new Set(["parsePvVault", "parseRewardCfg", "accountKind", "discoverRewardCfgs", "PV_IX", "pvRequestVaultAmmExit", "INS_MODULE_IX", "INS_MODULE_ERRORS", "insDeposit", "insDepositWithSubmit", "explainLeanError", "SOL_LOG64_EVENTS", "decodeSolLog64"]);
    for (const k of dual) expect((node as Record<string, unknown>)[k], k).not.toBe((upstreamFull as Record<string, unknown>)[k]);
    for (const k of Object.keys(upstreamFull)) if (!copies.has(k) && !dual.has(k)) expect((node as Record<string, unknown>)[k], k).toBe((upstreamFull as Record<string, unknown>)[k]);
  });
  it("the browser entry carries no Node-only export (no Hermes fetch, spend ledger, secret-file writer)", () => {
    for (const k of ["fetchHermesLatest", "SpendLedger", "writeSecretFile", "planPythPost"]) expect(k in browser, k).toBe(false);
    expect(typeof (browser as Record<string, unknown>).parsePriceUpdateV2).toBe("function");
  });
});
