| companion | op | instruction | vendored builder | built (fixtures) | accepted by validator | refused (negative rows) |
|---|---|---|---|---|---|---|
| launcher | 0 | InitLauncher | `initLauncher` | 10 | 3 | 7 |
| launcher | 1 | LaunchMarket | `launchMarket` | 29 | 18 | 11 |
| launcher | 2 | Distribute | `distribute` | 9 | 3 | 6 |
| launcher | 3 | Activate | `activate` | 17 | 5 | 12 |
| launcher | 4 | BindVault | `bindVault` | 8 | 1 | 0 |
| launcher | 5 | RegisterFeed | `registerFeed` | 9 | 3 | 6 |
| launcher | 6 | RetireFeed | `retireFeed` | 2 | 1 | 1 |
| launcher | 7 | Unverify | `unverify` | 1 | 1 | 0 |
| launcher | 8 | RefreshFeed | `refreshFeed` | 3 | 1 | 2 |
| launcher | 9 | UnverifyMark | `unverifyMark` | 0 | 0 | 0 |
| betaGate | 0 | InitGate | `initGate` | 6 | 2 | 4 |
| betaGate | 1 | GrantPermit | `grantPermit` | 9 | 5 | 4 |
| betaGate | 2 | RevokePermit | `revokePermit` | 3 | 1 | 2 |
| betaGate | 3 | SetCaps | `setCaps` | 5 | 2 | 3 |
| betaGate | 4 | SetOpen | `setOpen` | 4 | 2 | 2 |
| betaGate | 5 | Renounce | `renounce` | 3 | 1 | 1 |
| betaGate | 6 | RecordLaunch | `recordLaunch` | 3 | 0 | 3 |
| feedRelay | 0 | InitRelay | `initRelay` | 80 | 65 | 15 |
| feedRelay | 1 | Push | `push` | 10 | 3 | 7 |
| feedRelay | 2 | SetHalt | `setHalt` | 9 | 7 | 2 |
| feedRelay | 3 | Crank | `crank` | 55 | 49 | 6 |
| feedRelay | 4 | InitRoot | `initRoot` | 4 | 2 | 2 |
| feedRelay | 5 | RegisterSource | `registerSource` | 71 | 65 | 6 |
| feedRelay | 6 | RetireSource | `retireSource` | 3 | 2 | 1 |
| positionCustody | 0 | Open | `open` | 15 | 2 | 12 |
| positionCustody | 1 | Withdraw | `withdraw` | 9 | 4 | 5 |
| positionCustody | 2 | Trade | `trade` | 10 | 2 | 8 |
| positionCustody | 3 | TradeWithMatcher | `twm` | 3 | 2 | 1 |
| positionCustody | 4 | SetMatcher | `setMatcher` | 4 | 3 | 1 |
| positionCustody | 5 | Close | `close` | 4 | 2 | 2 |
| positionCustody | 6 | InitConfig | `initConfig` | 3 | 1 | 2 |
| positionCustody | 7 | Transfer | `transfer` | 3 | 1 | 2 |
| riskController | 0 | InitRisk | `initRisk` | 38 | 31 | 7 |
| riskController | 1 | Trade | `trade` | 127 | 103 | 24 |
| riskController | 2 | Crank | `crank` | 2 | 1 | 0 |
| riskController | 3 | Report | `report` | 5 | 4 | 1 |
| riskController | 4 | SetDials | `setDials` | 4 | 1 | 3 |
| riskController | 5 | LpWithdraw | `lpWithdraw` | 194 | 20 | 9 |
| riskController | 6 | SyncRec | `syncRec` | 10 | 10 | 0 |
| riskController | 7 | InitRec | `initRec` | 0 | 0 | 0 |
| riskController | 12 | InitRx | `initRx` | 76 | 62 | 0 |
| riskController | 13 | Split | `split` | 9 | 6 | 3 |
| riskController | 14 | Drain | `drain` | 4 | 3 | 1 |
| earnTranche | 0 | InitTranche | `initTranche` | 12 | 5 | 7 |
| earnTranche | 1 | Deposit | `deposit` | 71 | 35 | 35 |
| earnTranche | 2 | Sync | `sync` | 12 | 10 | 2 |
| earnTranche | 3 | RequestExit | `requestExit` | 77 | 66 | 11 |
| earnTranche | 4 | CompleteExit | `completeExit` | 48 | 47 | 1 |
| earnTranche | 5 | CancelExit | `cancelExit` | 20 | 10 | 10 |
| earnTranche | 6 | LaunchBatch | `launchBatch` | 5 | 5 | 0 |
| earnTranche | 7 | CloseBatch | `closeBatch` | 5 | 5 | 0 |
| earnTranche | 8 | InitPins | `initPins` | 1 | 1 | 0 |
| earnTranche | 9 | ClaimSettled | `claimSettled` | 0 | 0 | 0 |
| earnTranche | 10 | Sweep | `sweep` | 0 | 0 | 0 |
| earnTranche | 11 | Materialize | `materialize` | 12 | 12 | 0 |
| bufferTranche | 0 | Init | `initTranche` | 17 | 1 | 16 |
| bufferTranche | 1 | DepositSenior | `depositSenior` | 9 | 2 | 6 |
| bufferTranche | 2 | DepositJunior | `depositJunior` | 4 | 2 | 2 |
| bufferTranche | 3 | Sync | `sync` | 2 | 1 | 1 |
| bufferTranche | 4 | RequestExit | `requestExit` | 7 | 3 | 4 |
| bufferTranche | 5 | CompleteExit | `completeExit` | 2 | 2 | 0 |
| bufferTranche | 6 | CancelExit | `cancelExit` | 1 | 1 | 0 |
| bufferTranche | 7 | JuniorWithdraw | `juniorWithdraw` | 9 | 2 | 7 |
| bufferTranche | 8 | JuniorNotice | `juniorNotice` | 4 | 3 | 1 |
| bufferTranche | 10 | CloseReceipt | `closeReceipt` | 1 | 1 | 0 |
| bufferTranche | 11 | InitPins | `initPins` | 4 | 1 | 3 |
| longTailVault | 0 | InitVault | `initVault` | 10 | 6 | 4 |
| longTailVault | 1 | DepositSenior | `depositSenior` | 5 | 3 | 2 |
| longTailVault | 2 | DepositJunior | `depositJunior` | 6 | 6 | 0 |
| longTailVault | 3 | RequestRedeem | `requestRedeem` | 2 | 2 | 0 |
| longTailVault | 4 | CancelRedeem | `cancelRedeem` | 0 | 0 | 0 |
| longTailVault | 5 | ExecRedeem | `execRedeem` | 2 | 2 | 0 |
| longTailVault | 6 | WithdrawJunior | `withdrawJunior` | 4 | 2 | 2 |
| longTailVault | 7 | InitRoot | `initRoot` | 12 | 5 | 7 |
| stake (Toly IM kind 1) | 0 | InitPool | `stakeInitPool` | 4 | 2 | 2 |
| stake (Toly IM kind 1) | 1 | Deposit | `stake` | 6 | 3 | 3 |
| stake (Toly IM kind 1) | 2 | Withdraw | `unstake` | 4 | 2 | 2 |
| stake (Toly IM kind 1) | 3 | CloseReceipt | `closeStakeReceipt` | 2 | 2 | 0 |
| stake (Toly IM kind 1) | 4 | RequestWithdraw | `requestUnstake` | 2 | 2 | 0 |
| stake (Toly IM kind 1) | 5 | CancelWithdraw | `cancelUnstake` | 0 | 0 | 0 |
