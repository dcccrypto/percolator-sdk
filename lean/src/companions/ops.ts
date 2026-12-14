/**
 * Opcode tables of the companion programs: one row per instruction, with the vendored builder that encodes it.
 * The opcode is byte 0 of the instruction data. Every row is checked against captured e2e instructions by
 * test/unit/companions-golden.test.ts (the builder's output must carry this opcode and be byte-identical to the capture).
 */
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";

export type CompanionName =
  | "launcher" | "betaGate" | "feedRelay" | "positionCustody" | "riskController" | "earnTranche" | "bufferTranche" | "longTailVault";
export interface OpRow { op: number; name: string; builder: string; /** who normally sends it */ role: "user" | "creator" | "authority" | "keeper" | "program CPI" | "permissionless" }

export const COMPANION_OPS: Readonly<Record<CompanionName, readonly OpRow[]>> = {
  launcher: [
    { op: 0, name: "InitLauncher", builder: "initLauncher", role: "authority" },
    { op: 1, name: "LaunchMarket", builder: "launchMarket", role: "creator" },
    { op: 2, name: "Distribute", builder: "distribute", role: "permissionless" },
    { op: 3, name: "Activate", builder: "activate", role: "permissionless" },
    { op: 4, name: "BindVault", builder: "bindVault", role: "authority" },
  ],
  betaGate: [
    { op: 0, name: "InitGate", builder: "initGate", role: "authority" },
    { op: 1, name: "GrantPermit", builder: "grantPermit", role: "authority" },
    { op: 2, name: "RevokePermit", builder: "revokePermit", role: "authority" },
    { op: 3, name: "SetCaps", builder: "setCaps", role: "authority" },
    { op: 4, name: "SetOpen", builder: "setOpen", role: "authority" },
    { op: 5, name: "Renounce", builder: "renounce", role: "authority" },
    { op: 6, name: "RecordLaunch", builder: "recordLaunch", role: "program CPI" },
  ],
  feedRelay: [
    { op: 0, name: "InitRelay", builder: "initRelay", role: "authority" },
    { op: 1, name: "Push", builder: "push", role: "permissionless" },
    { op: 2, name: "SetHalt", builder: "setHalt", role: "authority" },
    { op: 3, name: "Crank", builder: "crank", role: "keeper" },
  ],
  positionCustody: [
    { op: 0, name: "Open", builder: "open", role: "user" },
    { op: 1, name: "Withdraw", builder: "withdraw", role: "user" },
    { op: 2, name: "Trade", builder: "trade", role: "user" },
    { op: 3, name: "TradeWithMatcher", builder: "twm", role: "user" },
    { op: 4, name: "SetMatcher", builder: "setMatcher", role: "user" },
    { op: 5, name: "Close", builder: "close", role: "user" },
    { op: 6, name: "InitConfig", builder: "initConfig", role: "authority" },
    { op: 7, name: "Transfer", builder: "transfer", role: "user" },
  ],
  riskController: [
    { op: 0, name: "InitRisk", builder: "initRisk", role: "authority" },
    { op: 1, name: "Trade", builder: "trade", role: "user" },
    { op: 2, name: "Crank", builder: "crank", role: "keeper" },
    { op: 3, name: "Report", builder: "report", role: "authority" },
    { op: 4, name: "SetDials", builder: "setDials", role: "authority" },
    { op: 5, name: "LpWithdraw", builder: "lpWithdraw", role: "authority" },
  ],
  earnTranche: [
    { op: 0, name: "InitTranche", builder: "initTranche", role: "authority" },
    { op: 1, name: "Deposit", builder: "deposit", role: "user" },
    { op: 2, name: "Sync", builder: "sync", role: "permissionless" },
    { op: 3, name: "RequestExit", builder: "requestExit", role: "user" },
    { op: 4, name: "CompleteExit", builder: "completeExit", role: "user" },
    { op: 5, name: "CancelExit", builder: "cancelExit", role: "user" },
  ],
  bufferTranche: [
    { op: 0, name: "Init", builder: "initTranche", role: "creator" },
    { op: 1, name: "DepositSenior", builder: "depositSenior", role: "user" },
    { op: 2, name: "DepositJunior", builder: "depositJunior", role: "creator" },
    { op: 3, name: "Sync", builder: "sync", role: "permissionless" },
    { op: 4, name: "RequestExit", builder: "requestExit", role: "user" },
    { op: 5, name: "CompleteExit", builder: "completeExit", role: "user" },
    { op: 6, name: "CancelExit", builder: "cancelExit", role: "user" },
    { op: 7, name: "JuniorRequest", builder: "juniorRequest", role: "creator" },
    { op: 8, name: "JuniorComplete", builder: "juniorComplete", role: "creator" },
    { op: 9, name: "JuniorCancel", builder: "juniorCancel", role: "creator" },
    { op: 10, name: "CloseReceipt", builder: "closeReceipt", role: "user" },
    { op: 11, name: "InitPins", builder: "initPins", role: "authority" },
  ],
  longTailVault: [
    { op: 0, name: "InitVault", builder: "initVault", role: "authority" },
    { op: 1, name: "DepositSenior", builder: "depositSenior", role: "user" },
    { op: 2, name: "DepositJunior", builder: "depositJunior", role: "creator" },
    { op: 3, name: "RequestRedeem", builder: "requestRedeem", role: "user" },
    { op: 4, name: "CancelRedeem", builder: "cancelRedeem", role: "user" },
    { op: 5, name: "ExecRedeem", builder: "execRedeem", role: "user" },
    { op: 6, name: "WithdrawJunior", builder: "withdrawJunior", role: "creator" },
  ],
};

/** Program ids by companion (any subset of a deployment). */
export type CompanionPrograms = Partial<Record<CompanionName, PublicKey>>;

/** Which companion + instruction a transaction instruction is, judged by program id and opcode byte; null if it is none of ours. */
export function classifyCompanionInstruction(ix: Pick<TransactionInstruction, "programId" | "data">, programs: CompanionPrograms): { companion: CompanionName; op: number; name: string } | null {
  for (const [c, id] of Object.entries(programs) as [CompanionName, PublicKey | undefined][]) {
    if (!id || !id.equals(ix.programId) || ix.data.length < 1) continue;
    const row = COMPANION_OPS[c].find((r) => r.op === ix.data[0]);
    return row ? { companion: c, op: row.op, name: row.name } : null;
  }
  return null;
}
