| companion | op | instruction | vendored builder | built (fixtures) | accepted by validator | refused (negative rows) |
|---|---|---|---|---|---|---|
| launcher | 0 | InitLauncher | `initLauncher` | 9 | 3 | 6 |
| launcher | 1 | LaunchMarket | `launchMarket` | 15 | 5 | 10 |
| launcher | 2 | Distribute | `distribute` | 8 | 3 | 5 |
| launcher | 3 | Activate | `activate` | 4 | 2 | 2 |
| launcher | 4 | BindVault | `bindVault` | 7 | 1 | 6 |
| launcher | 5 | RegisterFeed | `registerFeed` | 0 | 0 | 0 |
| launcher | 6 | RetireFeed | `retireFeed` | 0 | 0 | 0 |
| launcher | 7 | Unverify | `unverify` | 0 | 0 | 0 |
| launcher | 8 | RefreshFeed | `refreshFeed` | 0 | 0 | 0 |
| launcher | 9 | UnverifyMark | `unverifyMark` | 0 | 0 | 0 |
| betaGate | 0 | InitGate | `initGate` | 6 | 2 | 4 |
| betaGate | 1 | GrantPermit | `grantPermit` | 9 | 5 | 4 |
| betaGate | 2 | RevokePermit | `revokePermit` | 3 | 1 | 2 |
| betaGate | 3 | SetCaps | `setCaps` | 5 | 2 | 3 |
| betaGate | 4 | SetOpen | `setOpen` | 4 | 2 | 2 |
| betaGate | 5 | Renounce | `renounce` | 3 | 1 | 1 |
| betaGate | 6 | RecordLaunch | `recordLaunch` | 3 | 0 | 3 |
| feedRelay | 0 | InitRelay | `initRelay` | 20 | 13 | 7 |
| feedRelay | 1 | Push | `push` | 5 | 2 | 3 |
| feedRelay | 2 | SetHalt | `setHalt` | 7 | 5 | 2 |
| feedRelay | 3 | Crank | `crank` | 13 | 10 | 3 |
| feedRelay | 4 | InitRoot | `initRoot` | 0 | 0 | 0 |
| feedRelay | 5 | RegisterSource | `registerSource` | 0 | 0 | 0 |
| feedRelay | 6 | RetireSource | `retireSource` | 0 | 0 | 0 |
| positionCustody | 0 | Open | `open` | 15 | 2 | 12 |
| positionCustody | 1 | Withdraw | `withdraw` | 9 | 4 | 5 |
| positionCustody | 2 | Trade | `trade` | 10 | 2 | 8 |
| positionCustody | 3 | TradeWithMatcher | `twm` | 3 | 2 | 1 |
| positionCustody | 4 | SetMatcher | `setMatcher` | 4 | 3 | 1 |
| positionCustody | 5 | Close | `close` | 4 | 2 | 2 |
| positionCustody | 6 | InitConfig | `initConfig` | 3 | 1 | 2 |
| positionCustody | 7 | Transfer | `transfer` | 3 | 1 | 2 |
| riskController | 0 | InitRisk | `initRisk` | 18 | 13 | 5 |
| riskController | 1 | Trade | `trade` | 25 | 14 | 11 |
| riskController | 2 | Crank | `crank` | 1 | 1 | 0 |
| riskController | 3 | Report | `report` | 5 | 4 | 1 |
| riskController | 4 | SetDials | `setDials` | 3 | 1 | 2 |
| riskController | 5 | LpWithdraw | `lpWithdraw` | 6 | 3 | 3 |
| riskController | 6 | SyncRec | `syncRec` | 0 | 0 | 0 |
| riskController | 7 | InitRec | `initRec` | 0 | 0 | 0 |
| riskController | 12 | InitRx | `initRx` | 0 | 0 | 0 |
| riskController | 13 | Split | `split` | 0 | 0 | 0 |
| riskController | 14 | Drain | `drain` | 0 | 0 | 0 |
| earnTranche | 0 | InitTranche | `initTranche` | 4 | 1 | 3 |
| earnTranche | 1 | Deposit | `deposit` | 10 | 6 | 4 |
| earnTranche | 2 | Sync | `sync` | 3 | 1 | 2 |
| earnTranche | 3 | RequestExit | `requestExit` | 5 | 3 | 2 |
| earnTranche | 4 | CompleteExit | `completeExit` | 2 | 1 | 1 |
| earnTranche | 5 | CancelExit | `cancelExit` | 2 | 1 | 1 |
| earnTranche | 6 | LaunchBatch | `launchBatch` | 0 | 0 | 0 |
| earnTranche | 7 | CloseBatch | `closeBatch` | 0 | 0 | 0 |
| earnTranche | 8 | InitPins | `initPins` | 0 | 0 | 0 |
| earnTranche | 9 | ClaimSettled | `claimSettled` | 0 | 0 | 0 |
| earnTranche | 10 | Sweep | `sweep` | 0 | 0 | 0 |
| earnTranche | 11 | Materialize | `materialize` | 0 | 0 | 0 |
| bufferTranche | 0 | Init | `initTranche` | 17 | 1 | 16 |
| bufferTranche | 1 | DepositSenior | `depositSenior` | 10 | 2 | 7 |
| bufferTranche | 2 | DepositJunior | `depositJunior` | 4 | 2 | 2 |
| bufferTranche | 3 | Sync | `sync` | 2 | 1 | 1 |
| bufferTranche | 4 | RequestExit | `requestExit` | 7 | 3 | 4 |
| bufferTranche | 5 | CompleteExit | `completeExit` | 2 | 2 | 0 |
| bufferTranche | 6 | CancelExit | `cancelExit` | 1 | 1 | 0 |
| bufferTranche | 7 | JuniorWithdraw | `juniorWithdraw` | 0 | 0 | 0 |
| bufferTranche | 8 | JuniorNotice | `juniorNotice` | 0 | 0 | 0 |
| bufferTranche | 10 | CloseReceipt | `closeReceipt` | 1 | 1 | 0 |
| bufferTranche | 11 | InitPins | `initPins` | 4 | 1 | 3 |
| longTailVault | 0 | InitVault | `initVault` | 8 | 2 | 6 |
| longTailVault | 1 | DepositSenior | `depositSenior` | 9 | 5 | 4 |
| longTailVault | 2 | DepositJunior | `depositJunior` | 5 | 3 | 2 |
| longTailVault | 3 | RequestRedeem | `requestRedeem` | 8 | 4 | 4 |
| longTailVault | 4 | CancelRedeem | `cancelRedeem` | 1 | 1 | 0 |
| longTailVault | 5 | ExecRedeem | `execRedeem` | 3 | 2 | 1 |
| longTailVault | 6 | WithdrawJunior | `withdrawJunior` | 7 | 1 | 6 |
| longTailVault | 7 | InitRoot | `initRoot` | 0 | 0 | 0 |
| stake (Toly IM kind 1) | 0 | InitPool | `stakeInitPool` | 4 | 2 | 2 |
| stake (Toly IM kind 1) | 1 | Deposit | `stake` | 6 | 3 | 3 |
| stake (Toly IM kind 1) | 2 | Withdraw | `unstake` | 4 | 2 | 2 |
| stake (Toly IM kind 1) | 3 | CloseReceipt | `closeStakeReceipt` | 2 | 2 | 0 |
| stake (Toly IM kind 1) | 4 | RequestWithdraw | `requestUnstake` | 2 | 2 | 0 |
| stake (Toly IM kind 1) | 5 | CancelWithdraw | `cancelUnstake` | 0 | 0 | 0 |
