/** What this package offers for trades against a RiskController pool (`../risk-exit.ts`): is it open (`priceGate`), an order (`buildTrade`; `orderIxs` for accounts already read), and the way out (`buildExit`). A pool that takes signed orders only: `poolOrders`. */
export { EXIT_WINDOW_TEXT, MAXQ, buildExit, buildTrade, priceGate, orderIxs, worthOf } from "../risk-exit.js";
export type { Exit, ExitCtx, ExitStep, Gate, PoolKeys } from "../risk-exit.js";
