/**
 * Coverage of the companion programs' instructions by this package: one row per (companion, opcode) with the vendored builder.
 * Which rows are proven against a real program is asserted by test/unit/companions-golden.test.ts (captured e2e instructions
 * rebuilt byte-identical) and test/integration/companions-live.test.ts; the evidence table lives in README.md / RESULT.md.
 */
import { COMPANION_OPS, type CompanionName, type OpRow } from "./ops.js";

export interface CoverageRow extends OpRow { companion: CompanionName }
export function companionCoverage(): CoverageRow[] {
  return (Object.entries(COMPANION_OPS) as [CompanionName, readonly OpRow[]][]).flatMap(([companion, rows]) => rows.map((r) => ({ companion, ...r })));
}
/** Staking has no program of its own: these are Toly's InsuranceModule ops on a kind-1 (buffer) pool, wrapped by the vendored `stake` helpers. */
export const STAKE_OPS = [
  { name: "InitPool", builder: "stakeInitPool", imOp: 0 }, { name: "Deposit", builder: "stake", imOp: 1 },
  { name: "Withdraw", builder: "unstake", imOp: 2 }, { name: "CloseReceipt", builder: "closeStakeReceipt", imOp: 3 },
  { name: "RequestWithdraw", builder: "requestUnstake", imOp: 4 }, { name: "CancelWithdraw", builder: "cancelUnstake", imOp: 5 },
] as const;
