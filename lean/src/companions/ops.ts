/** Opcode tables of the add-on programs (byte 0 of the data) and the builder that encodes each. */
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";

export type CompanionName = "launcher" | "betaGate" | "feedRelay" | "pushFeed" | "positionCustody" | "riskController" | "bufferTranche" | "longTailVault";
export interface OpRow { op: number; name: string; builder: string; /** who normally sends it */ role: "user" | "creator" | "authority" | "keeper" | "program CPI" | "permissionless" }
const rows = (role: OpRow["role"], ...list: [number, string, string][]): OpRow[] => list.map(([op, name, builder]) => ({ op, name, builder, role }));
const sorted = (...lists: OpRow[][]) => lists.flat().sort((a, b) => a.op - b.op);

export const COMPANION_OPS: Readonly<Record<CompanionName, readonly OpRow[]>> = {
  // op 4 (BindVault) is gone with the vault
  launcher: sorted(
    rows("authority", [0, "InitLauncher", "initLauncher"], [5, "RegisterFeed", "registerFeed"], [6, "RetireFeed", "retireFeed"], [8, "RefreshFeed", "refreshFeed"]),
    rows("creator", [1, "LaunchMarket", "launchMarket"]),
    rows("permissionless", [2, "Distribute", "distribute"], [3, "Activate", "activate"], [7, "Unverify", "unverify"], [9, "UnverifyMark", "unverifyMark"]),
  ),
  betaGate: sorted(
    rows("authority", [0, "InitGate", "initGate"], [1, "GrantPermit", "grantPermit"], [2, "RevokePermit", "revokePermit"], [3, "SetCaps", "setCaps"], [4, "SetOpen", "setOpen"], [5, "Renounce", "renounce"]),
    rows("program CPI", [6, "RecordLaunch", "recordLaunch"]),
  ),
  feedRelay: sorted(
    rows("authority", [0, "InitRelay", "initRelay"], [2, "SetHalt", "setHalt"], [4, "InitRoot", "initRoot"], [5, "RegisterSource", "registerSource"], [6, "RetireSource", "retireSource"], [7, "SetPush", "setPush"]),
    rows("permissionless", [1, "Push", "push"]),
    rows("keeper", [3, "Crank", "crank"]),
  ),
  // price feeds for tokens without a Pyth feed. Propose and Apply have one builder for each thing that can be proposed; the first is named here
  pushFeed: sorted(
    rows("authority", [0, "InitRoot", "initRoot"], [1, "InitSet", "initSet"], [2, "InitFeed", "initFeed"], [4, "Propose", "proposeSetPolicy"], [6, "Cancel", "cancelFeed"], [7, "RemoveKey", "removeKey"], [8, "Tighten", "tighten"],
      [9, "RevertTighten", "revertTighten"], [10, "SetPause", "setPause"], [11, "SetPausers", "setPausers"], [12, "LowerCap", "lowerCap"]),
    rows("keeper", [3, "Post", "post"]),
    rows("permissionless", [5, "Apply", "applyFeed"]),
  ),
  positionCustody: sorted(
    rows("user", [0, "Open", "open"], [1, "Withdraw", "withdraw"], [2, "Trade", "trade"], [3, "TradeWithMatcher", "twm"], [4, "SetMatcher", "setMatcher"], [5, "Close", "close"], [7, "Transfer", "transfer"]),
    rows("authority", [6, "InitConfig", "initConfig"]),
  ),
  // the receivers (InitReceiver, Split, Drain) are gone
  riskController: sorted(
    rows("creator", [0, "InitRisk", "initRisk"]),
    rows("user", [1, "Trade", "trade"]),
    rows("keeper", [2, "Crank", "crank"]),
    rows("authority", [3, "Report", "report"], [4, "SetDials", "setDials"], [5, "LpWithdraw", "lpWithdraw"]),
    rows("permissionless", [6, "SyncRec", "syncRec"], [7, "InitRec", "initRec"], [8, "PrepareCfg", "prepareCfg"], [9, "FeedCheck", "feedCheck"]),
  ),
  bufferTranche: sorted(
    rows("creator", [0, "Init", "initTranche"], [2, "DepositJunior", "depositJunior"], [7, "JuniorWithdraw", "juniorWithdraw"], [8, "JuniorNotice", "juniorNotice"]),
    rows("user", [1, "DepositSenior", "depositSenior"], [4, "RequestExit", "requestExit"], [5, "CompleteExit", "completeExit"], [6, "CancelExit", "cancelExit"], [10, "CloseReceipt", "closeReceipt"]),
    rows("permissionless", [3, "Sync", "sync"]),
    rows("authority", [11, "InitPins", "initPins"]),
  ),
  longTailVault: sorted(
    rows("authority", [0, "InitVault", "initVault"], [7, "InitRoot", "initRoot"]),
    rows("user", [1, "DepositSenior", "depositSenior"], [3, "RequestRedeem", "requestRedeem"], [4, "CancelRedeem", "cancelRedeem"], [5, "ExecRedeem", "execRedeem"]),
    rows("creator", [2, "DepositJunior", "depositJunior"], [6, "WithdrawJunior", "withdrawJunior"]),
    rows("permissionless", [8, "PrepareCfg", "prepareCfg"]),
  ),
};

/** Program ids by add-on (any subset of a deployment). */
export type CompanionPrograms = Partial<Record<CompanionName, PublicKey>>;

/** Which add-on + instruction this is, judged by program id and opcode byte; null if it is none of ours. */
export function classifyCompanionInstruction(ix: Pick<TransactionInstruction, "programId" | "data">, programs: CompanionPrograms): { companion: CompanionName; op: number; name: string } | null {
  for (const [c, id] of Object.entries(programs) as [CompanionName, PublicKey | undefined][]) {
    if (!id || !id.equals(ix.programId) || ix.data.length < 1) continue;
    const row = COMPANION_OPS[c].find((r) => r.op === ix.data[0]);
    return row ? { companion: c, op: row.op, name: row.name } : null;
  }
  return null;
}
