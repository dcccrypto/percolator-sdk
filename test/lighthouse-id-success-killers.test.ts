/**
 * Mutation killers for src/runtime/lighthouse.ts, follow-up to the
 * lighthouse-id-success mutation report (29 mutants, 16 killed by
 * test/lighthouse-id-success.test.ts alone).
 *
 * The send path asks "was this failure the wallet's Lighthouse guard or the
 * program?". A wrong "Lighthouse" tells the trader the wallet blocked a trade
 * the program refused; a wrong "not Lighthouse" hides the guard. These tests
 * use log lines shaped like real simulation output.
 *
 * Killed here: A2, S7, S8, S9, D8, O2, O3.
 *
 * Accepted survivors (not tested on purpose):
 * - P1, P3, P4, P5 only change behaviour for a program id that shares the
 *   Lighthouse id's prefix (4-8 leading chars, or the full id plus extra
 *   chars). Grinding such a prefix is cheap, but the lookalike program would
 *   also have to run in the same failing tx as the wallet's guard. Accepted
 *   as unlikely.
 * - P2, D6, D7 are equivalent mutants (P2: every later check uses the exact
 *   id; D6/D7: the depth counter in isLighthouseFailureInLogs is never read).
 */
import { describe, it, expect, vi } from "vitest";

// The functions under test parse log strings only. lighthouse.ts pulls in
// @solana/web3.js solely for the PublicKey/Transaction helpers (not exercised
// here), and that import is ~99% of this file's wall time. Stub it.
vi.mock("@solana/web3.js", () => ({
  PublicKey: class {
    constructor(readonly s: string) {}
    toBase58() {
      return this.s;
    }
  },
  Transaction: class {},
  TransactionInstruction: class {},
}));

import {
  LIGHTHOUSE_PROGRAM_ID_STR as LH,
  LIGHTHOUSE_USER_MESSAGE,
  isLighthouseError,
  isLighthouseFailureInLogs,
  classifyLighthouseError,
} from "../src/runtime/lighthouse.js";

const PERC = "PERCopuL6d4mMhAPGvVSfyFMuDe22p3vBE3Nz24SSXD";
const CB = "ComputeBudget111111111111111111111111111111";

// Wallet-injected Lighthouse guard ran and passed, then the Percolator trade ix.
const guardPassed = [
  `Program ${CB} invoke [1]`,
  `Program ${CB} success`,
  `Program ${LH} invoke [1]`,
  `Program ${LH} consumed 3120 of 1399850 compute units`,
  `Program ${LH} success`,
  `Program ${PERC} invoke [1]`,
  "Program log: Instruction: TradeCpiV2",
];

// Same guard, but the Lighthouse assertion itself failed.
const guardFailed = [
  `Program ${CB} invoke [1]`,
  `Program ${CB} success`,
  `Program ${LH} invoke [1]`,
  `Program ${LH} consumed 3120 of 1399850 compute units`,
  `Program ${LH} failed: custom program error: 0x1900`,
];

describe("another program failing with 0x1900 after the guard passed (S7, S8)", () => {
  const logs = [
    ...guardPassed,
    `Program ${PERC} consumed 41210 of 1396730 compute units`,
    `Program ${PERC} failed: custom program error: 0x1900`,
  ];

  it("logs array -> not Lighthouse", () => {
    expect(isLighthouseError(logs)).toBe(false);
    expect(classifyLighthouseError(logs)).toBeNull();
  });

  it("simulation Error text with the same logs -> not Lighthouse", () => {
    const err = new Error(
      "Simulation failed. \nMessage: Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1900. \nLogs: \n" +
        JSON.stringify(logs, null, 2),
    );
    expect(isLighthouseError(err)).toBe(false);
  });

  it("the guard's own 0x1900 failure is still Lighthouse", () => {
    expect(isLighthouseError(guardFailed)).toBe(true);
  });
});

// Wallets add Lighthouse as top-level ixs; the depth [2] call here is
// synthetic, and only exists to reach the "invoke [n]" counter for n > 1.
describe("Lighthouse invoked by CPI and cut before success (D8)", () => {
  it("unfinished Lighthouse invoke [2] counts as unfinished -> Lighthouse", () => {
    const logs = [
      `Program ${LH} invoke [1]`,
      `Program ${LH} success`,
      `Program ${PERC} invoke [1]`,
      "Program log: Instruction: TradeCpiV2",
      `Program ${LH} invoke [2]`,
      "Log truncated",
    ];
    expect(isLighthouseError(logs)).toBe(true);
  });

  it("the same CPI that reached success -> not Lighthouse", () => {
    const logs = [
      `Program ${LH} invoke [1]`,
      `Program ${LH} success`,
      `Program ${PERC} invoke [1]`,
      `Program ${LH} invoke [2]`,
      `Program ${LH} success`,
      "Log truncated",
    ];
    expect(isLighthouseError(logs)).toBe(false);
  });
});

describe("isLighthouseFailureInLogs (A2, S9)", () => {
  it("guard ran and succeeded, trade succeeded -> false", () => {
    const logs = [
      ...guardPassed,
      `Program ${LH} invoke [2]`,
      `Program ${LH} success`,
      `Program ${PERC} consumed 50000 of 1396730 compute units`,
      `Program ${PERC} success`,
    ];
    expect(isLighthouseFailureInLogs(logs)).toBe(false);
  });

  it("guard passed, Percolator failed -> false", () => {
    const logs = [...guardPassed, `Program ${PERC} failed: custom program error: 0xe`];
    expect(isLighthouseFailureInLogs(logs)).toBe(false);
  });

  it("guard failed -> true", () => {
    expect(isLighthouseFailureInLogs(guardFailed)).toBe(true);
  });
});

describe("Error objects and classify (O2, O3)", () => {
  it("an Error carrying the guard's failure logs is Lighthouse", () => {
    const err = new Error(
      "Transaction simulation failed: Error processing Instruction 1: custom program error: 0x1900\n" +
        guardFailed.join("\n"),
    );
    expect(isLighthouseError(err)).toBe(true);
    expect(classifyLighthouseError(err)).toBe(LIGHTHOUSE_USER_MESSAGE);
  });

  it("classify returns the Lighthouse user message for guard-failure logs", () => {
    expect(classifyLighthouseError(guardFailed)).toBe(LIGHTHOUSE_USER_MESSAGE);
  });
});
