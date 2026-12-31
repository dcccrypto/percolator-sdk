/** Custom error numbers of the programs, their names, and a decoder for failed transactions. */

export const LEAN_ERRORS: Readonly<Record<number, string>> = {
  100: "invalidMagic", 101: "invalidStatus", 102: "unauthorized", 103: "invalidParams", 104: "oracleClamp",
  105: "oracleNotStale", 106: "oracleStale", 107: "insufficientMargin", 108: "insufficientFunds",
  109: "aliasedAccounts", 110: "marketMismatch", 111: "ownerMismatch", 112: "mintMismatch", 113: "vaultMismatch",
  114: "oiLimitExceeded", 116: "positionHealthy", 118: "nonzeroOi", 119: "nonzeroState", 120: "invalidTokenProg",
  121: "invalidSide", 122: "stalePortfolioLeg", 123: "invalidInstruction", 125: "legNotFound", 126: "oracleSameSlot",
  127: "dexMismatch", 130: "execPriceClamp",
  200: "propAmmPaused", 201: "propAmmMarketNotAllowed",
};
export const INS_MODULE_ERRORS: Readonly<Record<number, string>> = {
  500: "progMismatch", 501: "dexMismatch", 502: "mktMismatch", 503: "mintMismatch", 504: "poolMismatch",
  505: "cooldownActive", 506: "authMismatch", 507: "pdaMismatch", 508: "poolWipedOut", 509: "sharesNonzero",
  510: "minSharesNotMet", 511: "withdrawNotRequested", 512: "withdrawExceedsRequest", 513: "withdrawTimerActive",
  514: "withdrawAlreadyPending", 515: "minPayoutNotMet", 516: "sharesWorthSomething",
};
export const ADAPTER_ERRORS: Readonly<Record<number, string>> = {
  300: "feedStale", 301: "feedWideConf", 302: "feedMismatch", 303: "progMismatch", 304: "badFeedFormat", 305: "badFeedId",
};
const ALL: Readonly<Record<number, string>> = { ...LEAN_ERRORS, ...ADAPTER_ERRORS, ...INS_MODULE_ERRORS };

/** name of a custom program error number ("custom:<n>" if unknown) */
export const leanErrorName = (code: number): string => ALL[code] ?? `custom:${code}`;

const HELP: Readonly<Record<number, string>> = {
  101: "the market is in another state than this needs (it runs, winds down or is resolved)",
  103: "a number in this call is out of its range, or there is nothing it could do",
  104: "the price moved further than one update may move it",
  105: "the price is not too old: only a market without a new price for its longest time can be wound down",
  106: "a market in this transaction has no young price: the one asked for, or another one in which the account has a position. Crank its price and retry, or wind that market down, which ends it for everybody",
  107: "not enough margin",
  108: "not enough money",
  116: "the position is healthy: nothing to take over or close",
  119: "it is not empty yet: take out all money (anybody can pay some in) and leave all markets first",
  122: "a position is not settled at the newest price (or a market of the account was not passed): refresh the portfolio and retry",
  126: "the price was already updated in this slot: retry",
  130: "the price is too far from the mark for a trade that opens or hands over",
  200: "the maker takes no orders now",
  201: "the maker does not trade this market",
  505: "the last deposit has to stay for the pool's waiting time",
  508: "the pool has lost everything or nearly everything: nothing can be put in until it holds more money, and shares that are worth nothing cannot be asked for",
  509: "the receipt still holds shares",
  510: "a share costs more now than when the deposit was quoted: ask for a new quote",
  511: "a withdrawal from this pool has to be asked for first",
  512: "that is more than was asked for",
  513: "the waiting time of the withdrawal is not over",
  514: "a withdrawal is asked for already",
  515: "the shares pay less now than when the payout was quoted: ask for a new quote",
  516: "the shares have a part of the pool or of the fees that wait: ask for them or withdraw them",
};
/** what a refusal with this number means for the user, or "" */
export const errorHelp = (code: number): string => HELP[code] ?? "";
/** the same numbers when the transaction trades against a maker */
const TRADE_HELP: Readonly<Record<number, string>> = {
  106: "a market in this trade has no young price: the one traded, or another one in which you or the maker have a position. Crank its price and retry, or wind that market down, which ends it for everybody",
  107: "one side of the trade, you or the maker, has not enough margin. Opening: try a smaller size, or preview the trade to see whose. Closing a part more than 10 % from the market's price: what stays open would need the opening margin, so close all of it",
  108: "one side of the trade, you or the maker, has not enough money: try a smaller size, or preview the trade to see whose",
};
const TRADE_NO_NUMBER = "the price moved past your limit, the order would do more than reduce, or the maker does not take it: look at the price and order again";

export type LeanProgramKind = "core" | "adapter" | "insurance" | "matcher" | "vault" | "governance" | "incentives" | "token" | "ata" | "system";
export interface ExplainedError { program: string | null; kind: LeanProgramKind | null; code: number | null; name: string; help: string; line: string }

/** The program's custom error number from a thrown error / simulation result / logs, or null. */
export function customErrorCode(e: unknown): number | null {
  const parts: string[] = [], json = (x: unknown) => { try { return JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v)) ?? ""; } catch { return ""; } };
  if (e && typeof e === "object") {
    const o = e as { message?: unknown; logs?: unknown; err?: unknown };
    if (Array.isArray(o.logs)) parts.push(...o.logs.map(String));
    if (typeof o.message === "string") parts.push(o.message);
    if (o.err) parts.push(json(o.err));
    if (!parts.length) parts.push(json(e));
  } else if (e !== undefined && e !== null) parts.push(String(e));
  const text = parts.join("\n");
  const hex = /^Program \w+ failed: custom program error: 0x([0-9a-f]+)$/im.exec(text) ?? /custom program error: 0x([0-9a-f]+)/i.exec(text);
  if (hex) return parseInt(hex[1], 16);
  const n = /"Custom"\s*:\s*(\d+)/.exec(text);
  return n ? Number(n[1]) : null;
}

const WELL_KNOWN: Readonly<Record<string, LeanProgramKind>> = {
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: "token",
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "ata",
  "11111111111111111111111111111111": "system",
};

const BY_KIND: Readonly<Partial<Record<LeanProgramKind, Readonly<Record<number, string>>>>> = {
  // the programs around Core use its numbers too
  core: LEAN_ERRORS, adapter: { ...LEAN_ERRORS, ...ADAPTER_ERRORS }, insurance: { ...LEAN_ERRORS, ...INS_MODULE_ERRORS }, matcher: LEAN_ERRORS,
};
/**
 * Decode a failed transaction. `programs`: program id (base58) -> kind, for the deployment in use. The number is read in the table of the
 * program that failed first; without logs the program is not known and all tables are tried.
 */
export function explainLeanError(programs: Readonly<Record<string, LeanProgramKind>>, logs: readonly string[] | null | undefined, err?: unknown): ExplainedError {
  const kinds: Record<string, LeanProgramKind> = { ...WELL_KNOWN, ...programs };
  let program: string | null = null, code: number | null = null, raw = "", matched = false;
  for (const l of logs ?? []) {
    const call = /^Program (\w+) (invoke|success)/.exec(l);
    if (call && kinds[call[1]] === "matcher") matched = true;
    const m = /^Program (\w+) failed: (.*)$/.exec(l);
    if (m) {
      program = m[1]; raw = m[2];
      const c = /custom program error: 0x([0-9a-fA-F]+)/.exec(m[2]);
      code = c ? parseInt(c[1], 16) : null;
      break;
    }
  }
  if (code === null && !raw && err !== undefined) {
    code = customErrorCode(err);
    raw = typeof err === "string" ? err : (err as Error)?.message ?? "";
  }
  const kind = program ? kinds[program] ?? null : null;
  const known = code === null ? undefined : program === null ? ALL[code] : kind ? BY_KIND[kind]?.[code] : undefined;
  const name = code === null ? raw.replace(/\s+/g, " ").slice(0, 120) : known ?? `custom ${code}`;
  const ours = known !== undefined || (code === null && kind === "core");
  const help = !ours ? "" : code === null ? (matched && /invalid (program )?argument/i.test(raw) ? TRADE_NO_NUMBER : "") : (matched ? TRADE_HELP[code] : undefined) ?? HELP[code] ?? "";
  const who = kind ?? (program ? `${program.slice(0, 8)}…` : "transaction");
  return { program, kind, code, name, help, line: `${who} refused: ${name}${code !== null ? ` (${code})` : ""}${help ? `: ${help}` : ""}` };
}
