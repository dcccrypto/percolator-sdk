/**
 * Which of the 21 Core opcodes (constants.ts IX) this package can drive, and how. `encoder` = the vendored upstream
 * builder (instructions.ts); `client` = LeanClient methods that put it into a user-flow bundle; `via` says when the
 * caller is not the user directly. The golden / integration columns are asserted by test/unit/golden-txs.test.ts and
 * test/integration/e2e-subset.test.ts (README.md has the evidence table).
 */
export interface CoreOpRow { op: number; name: string; encoder: string; client: string[]; via: "user" | "keeper" | "deployer" | "insurance_module CPI" | "oracle authority" | "reward_module CPI" }
export const CORE_OPS: readonly CoreOpRow[] = [
  { op: 0, name: "InitDex", encoder: "initDex", client: [], via: "deployer" },
  { op: 2, name: "CreateMarket", encoder: "createMarket", client: [], via: "deployer" },
  { op: 4, name: "UpdateOracle", encoder: "updateOracle", client: [], via: "oracle authority" },
  { op: 5, name: "InitPortfolio", encoder: "initPortfolio", client: ["createPortfolio"], via: "user" },
  { op: 6, name: "DepositCollateral", encoder: "depositCollateral", client: ["deposit"], via: "user" },
  { op: 7, name: "WithdrawCollateral", encoder: "withdrawCollateral", client: ["withdraw"], via: "user" },
  { op: 8, name: "DepositInsurance", encoder: "depositInsurance", client: ["poolDeposit"], via: "insurance_module CPI" },
  { op: 9, name: "WithdrawInsurance", encoder: "withdrawInsurance", client: ["poolWithdraw"], via: "insurance_module CPI" },
  { op: 10, name: "RefreshLeg", encoder: "refreshLeg", client: ["withdraw", "openPosition", "closePosition", "vaultDeposit"], via: "user" },
  { op: 11, name: "Trade", encoder: "trade", client: [], via: "user" },
  { op: 12, name: "Liquidate", encoder: "liquidate", client: [], via: "keeper" },
  { op: 13, name: "ClearDeadLeg", encoder: "clearDeadLeg", client: [], via: "keeper" },
  { op: 14, name: "StartWindDown", encoder: "startWindDown", client: [], via: "keeper" },
  { op: 16, name: "ResolveMarket", encoder: "resolveMarket", client: [], via: "keeper" },
  { op: 17, name: "ClaimResolved", encoder: "claimResolved", client: [], via: "keeper" },
  { op: 19, name: "CloseAccount", encoder: "closeAccount", client: ["closePortfolio"], via: "user" },
  { op: 21, name: "ClaimReward", encoder: "claimReward", client: [], via: "reward_module CPI" },
  { op: 22, name: "SetPortfolioMatcher", encoder: "setPortfolioMatcher", client: [], via: "deployer" },
  { op: 23, name: "TradeWithMatcher", encoder: "tradeWithMatcher", client: ["openPosition", "closePosition"], via: "user" },
  { op: 24, name: "DepositBuffer", encoder: "depositBuffer", client: ["poolDeposit"], via: "insurance_module CPI" },
  { op: 25, name: "WithdrawBuffer", encoder: "withdrawBuffer", client: ["poolWithdraw"], via: "insurance_module CPI" },
];
