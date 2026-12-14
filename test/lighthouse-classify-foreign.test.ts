/**
 * Who failed: Lighthouse (wallet guard) or a real program?
 *
 * Inputs use the shapes web3.js 1.99 and the RPC actually produce:
 * - SendTransactionError (preflight): message embeds the last 10 logs.
 * - JSON-RPC error object {code, message, data: {err, logs}} (wallets pass it through).
 * - confirmTransaction / getSignatureStatus err: {InstructionError: [i, {Custom: n}]}.
 * - sendAndConfirmTransaction Error: `Transaction <sig> failed ({"err":...})`.
 * Codes: Lighthouse single assert 6001 (0x1771); multi-assert index i is
 * 0x1900 + i; Percolator margin refusal EngineInsufficientInitialMargin 49 (0x31).
 */
import { describe, it, expect } from "vitest";
import { ComputeBudgetProgram, PublicKey, SendTransactionError, Transaction, TransactionInstruction } from "@solana/web3.js";
import {
  LIGHTHOUSE_PROGRAM_ID,
  LIGHTHOUSE_PROGRAM_ID_STR as L,
  LIGHTHOUSE_USER_MESSAGE,
  classifyLighthouseError,
  isLighthouseError,
  isLighthouseFailureInLogs,
} from "../src/runtime/lighthouse.js";

const P = "PERCopuL6d4mMhAPGvVSfyFMuDe22p3vBE3Nz24SSXD"; // Percolator wrapper stand-in
const JUP = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"; // foreign Anchor program (6000+ codes)
const CB = "ComputeBudget111111111111111111111111111111";
const SIG = "5".repeat(88);

const cb = ["Program " + CB + " invoke [1]", "Program " + CB + " success"];
const lhOk = [`Program ${L} invoke [1]`, `Program ${L} consumed 1200 of 1399700 compute units`, `Program ${L} success`];
const lhFail = (hex: string) => [
  `Program ${L} invoke [1]`,
  `Program ${L} consumed 1500 of 1399700 compute units`,
  `Program ${L} failed: custom program error: ${hex}`,
];
const percOk = [`Program ${P} invoke [1]`, "Program log: trade ok", `Program ${P} consumed 90000 of 1398000 compute units`, `Program ${P} success`];
const percFail = (hex: string) => [
  `Program ${P} invoke [1]`,
  "Program log: initial margin check failed",
  `Program ${P} consumed 60000 of 1398000 compute units`,
  `Program ${P} failed: custom program error: ${hex}`,
];

function simError(ixIndex: number, hex: string, logs: string[]): SendTransactionError {
  return new SendTransactionError({
    action: "simulate",
    signature: "",
    transactionMessage: `Transaction simulation failed: Error processing Instruction ${ixIndex}: custom program error: ${hex}`,
    logs,
  });
}
function rpcError(ixIndex: number, code: number, logs: string[]) {
  return {
    code: -32002,
    message: `Transaction simulation failed: Error processing Instruction ${ixIndex}: custom program error: 0x${code.toString(16)}`,
    data: { accounts: null, err: { InstructionError: [ixIndex, { Custom: code }] }, logs, unitsConsumed: 61500 },
  };
}
const statusErr = (i: number, code: number) => ({ InstructionError: [i, { Custom: code }] });
const confirmError = (i: number, code: number) =>
  new Error(`Transaction ${SIG} failed (${JSON.stringify({ err: statusErr(i, code) })})`);

// The signed transaction: [ComputeBudget, Percolator trade, Lighthouse assert] (wallet appends the guard).
const ix = (pid: string) => new TransactionInstruction({ programId: new PublicKey(pid), keys: [], data: Buffer.alloc(0) });
const signedIxs = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ix(P), ix(L)];
const signedTx = new Transaction().add(...signedIxs);
const signedIds = [CB, P, L];

interface Row {
  name: string;
  input: unknown;
  ctx?: Parameters<typeof isLighthouseError>[1];
  expected: boolean;
}

const rows: Row[] = [
  // ---- logs available: the failing program's "failed" line decides ----
  { name: "1 sim error: guard OK, Percolator margin refusal 0x31", input: simError(1, "0x31", [...cb, ...lhOk, ...percFail("0x31")]), expected: false },
  { name: "2 sim error: Percolator OK, guard multi-assert 0x1900", input: simError(2, "0x1900", [...cb, ...percOk, ...lhFail("0x1900")]), expected: true },
  { name: "3 sim error: guard single assert 0x1771", input: simError(2, "0x1771", [...cb, ...percOk, ...lhFail("0x1771")]), expected: true },
  { name: "4 sim error: guard multi-assert index 1 0x1901", input: simError(2, "0x1901", [...cb, ...percOk, ...lhFail("0x1901")]), expected: true },
  { name: "5 logs array: guard OK then Percolator fails", input: [...cb, ...lhOk, ...percFail("0x31")], expected: false },
  { name: "6 foreign Anchor 6001 (0x1771) after guard OK", input: [...lhOk, `Program ${JUP} invoke [1]`, `Program ${JUP} failed: custom program error: 0x1771`], expected: false },
  { name: "7 JSON-RPC error, data.logs: guard single assert 0x1771", input: rpcError(2, 0x1771, [...cb, ...percOk, ...lhFail("0x1771")]), expected: true },
  { name: "8 JSON-RPC error, data.logs: guard OK, Percolator 0x31", input: rpcError(1, 0x31, [...cb, ...lhOk, ...percFail("0x31")]), expected: false },
  { name: "9 tx-level error (rent) after guard OK", input: new Error(`Transaction simulation failed: Transaction results in an account (3) with insufficient funds for rent. Logs: ${JSON.stringify([...lhOk, ...percOk])}`), expected: false },
  // ---- code only, no logs, no instruction list ----
  { name: "10 status err Custom 6400, no context", input: statusErr(2, 6400), expected: true },
  { name: "11 status err Custom 6401 (multi-assert index 1), no context", input: statusErr(2, 6401), expected: true },
  { name: "12 confirm Error Custom 6401, no context", input: confirmError(2, 6401), expected: true },
  { name: "13 text 0x1901 no logs, no context", input: "Error processing Instruction 2: custom program error: 0x1901", expected: true },
  { name: "14 text 0x19ff (multi-assert index 255)", input: "custom program error: 0x19ff", expected: true },
  { name: "15 text 0x1a00 is past the multi-assert range", input: "custom program error: 0x1a00", expected: false },
  { name: "16 status err Percolator 49, no context", input: statusErr(1, 49), expected: false },
  // ---- code only + the signed transaction's instructions: failing ix's program decides ----
  { name: "17 Custom 6400 at ix 1 (Percolator), tx context", input: statusErr(1, 6400), ctx: signedTx, expected: false },
  { name: "18 Custom 6001 at ix 2 (Lighthouse), tx context", input: statusErr(2, 6001), ctx: signedTx, expected: true },
  { name: "19 Custom 6001 at ix 1 (Percolator), ix context", input: statusErr(1, 6001), ctx: signedIxs, expected: false },
  { name: "20 confirm Error 6001 at ix 2, program-id strings", input: confirmError(2, 6001), ctx: signedIds, expected: true },
  { name: "21 text 'Instruction 2: 0x1771', PublicKey list", input: "Error processing Instruction 2: custom program error: 0x1771", ctx: signedIds.map((s) => new PublicKey(s)), expected: true },
  { name: "22 text 'Instruction 1: 0x1900', ix 1 is Percolator", input: "Transaction simulation failed: Error processing Instruction 1: custom program error: 0x1900", ctx: signedTx, expected: false },
  { name: "23 index past the list falls back to the code rule (6400)", input: statusErr(5, 6400), ctx: signedTx, expected: true },
  { name: "24 index past the list, 6001 stays unknown -> false", input: statusErr(5, 6001), ctx: signedTx, expected: false },
  { name: "25 logs beat the index: guard OK, Percolator failed line", input: simError(2, "0x31", [...lhOk, ...percFail("0x31")]), ctx: signedTx, expected: false },
  // wallet-adapter WalletSendTransactionError(message, rawRpcError): logs at error.data.logs
  { name: "26 wallet-adapter wrapper: guard single assert in error.data.logs", input: Object.assign(new Error(rpcError(2, 0x1771, []).message), { error: rpcError(2, 0x1771, [...cb, ...percOk, ...lhFail("0x1771")]) }), expected: true },
  { name: "27 wallet-adapter wrapper: guard OK, Percolator 0x31 in error.data.logs", input: Object.assign(new Error(rpcError(1, 0x31, []).message), { error: rpcError(1, 0x31, [...cb, ...lhOk, ...percFail("0x31")]) }), expected: false },
];

describe("lighthouse: attached-log edge cases", () => {
  it("a throwing logs getter falls back to the message", () => {
    const e = Object.defineProperty(new Error("custom program error: 0x1900"), "logs", { get() { throw new Error("boom"); } });
    expect(isLighthouseError(e)).toBe(true);
  });
  it("non-string or empty log arrays are ignored", () => {
    expect(isLighthouseError({ message: "custom program error: 0x1771", logs: [1, 2] })).toBe(false);
    expect(isLighthouseError({ message: "custom program error: 0x1771", data: { logs: [] } })).toBe(false);
  });
  it("SendTransactionError logs already in the message are not appended twice", () => {
    const e = simError(2, "0x1771", [...percOk, ...lhFail("0x1771")]);
    expect(e.message.split(`Program ${L} failed`).length - 1).toBe(1);
    expect(isLighthouseError(e)).toBe(true);
  });
  it("an empty instruction list falls back to the code rule", () => {
    expect(isLighthouseError(statusErr(0, 6400), [])).toBe(true);
    expect(isLighthouseError(statusErr(0, 6001), [])).toBe(false);
  });
});

describe("lighthouse: who failed, guard or program (expected vs actual)", () => {
  it.each(rows)("$name", ({ input, ctx, expected }) => {
    expect(isLighthouseError(input, ctx)).toBe(expected);
    expect(classifyLighthouseError(input, ctx)).toBe(expected ? LIGHTHOUSE_USER_MESSAGE : null);
  });
});

describe("isLighthouseFailureInLogs on the same log shapes", () => {
  it("guard OK, Percolator margin refusal -> false", () => {
    expect(isLighthouseFailureInLogs([...cb, ...lhOk, ...percFail("0x31")])).toBe(false);
  });
  it("guard multi-assert index 1 -> true", () => {
    expect(isLighthouseFailureInLogs([...cb, ...percOk, ...lhFail("0x1901")])).toBe(true);
  });
  it("foreign program 0x1771 after guard OK -> false", () => {
    expect(isLighthouseFailureInLogs([...lhOk, `Program ${JUP} invoke [1]`, `Program ${JUP} failed: custom program error: 0x1771`])).toBe(false);
  });
  it("LIGHTHOUSE_PROGRAM_ID matches the string used in the logs", () => {
    expect(LIGHTHOUSE_PROGRAM_ID.toBase58()).toBe(L);
  });
});
