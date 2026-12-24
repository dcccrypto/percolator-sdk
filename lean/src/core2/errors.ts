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
export const REWARD_ERRORS: Readonly<Record<number, string>> = {
  400: "progMismatch", 401: "dexMismatch", 402: "mktMismatch", 403: "mintMismatch", 404: "sinkMismatch",
  405: "epochActive", 407: "recipientBad", 408: "belowMinBatch", 409: "epochClosed", 410: "epochNotEnded",
  411: "epochMismatch", 413: "vaultMismatch",
};
export const ADAPTER_ERRORS: Readonly<Record<number, string>> = {
  300: "feedStale", 301: "feedWideConf", 302: "feedMismatch", 303: "progMismatch", 304: "badFeedFormat", 305: "badFeedId",
};
const ALL: Readonly<Record<number, string>> = { ...LEAN_ERRORS, ...ADAPTER_ERRORS, ...REWARD_ERRORS, ...INS_MODULE_ERRORS };

/** name of a custom program error number ("custom:<n>" if unknown) */
export const leanErrorName = (code: number): string => ALL[code] ?? `custom:${code}`;

const HELP: Readonly<Record<number, string>> = {
  104: "the price moved further than one update may move it",
  106: "the market has no young price: crank the oracle and retry",
  107: "not enough margin",
  108: "not enough money",
  116: "the position is healthy: nothing to take over or close",
  122: "a position is not settled at the newest price (or a market of the account was not passed): refresh the portfolio and retry",
  126: "the price was already updated in this slot: retry",
  130: "the price is too far from the mark for a trade that opens or hands over",
};

export type LeanProgramKind = "core" | "adapter" | "reward" | "insurance" | "matcher" | "vault" | "governance" | "incentives" | "token" | "ata" | "system";
export interface ExplainedError { program: string | null; kind: LeanProgramKind | null; code: number | null; name: string; help: string; line: string }

/** The program's custom error number from a thrown error / simulation message / logs, or null. */
export function customErrorCode(e: unknown): number | null {
  const parts: string[] = [];
  if (e && typeof e === "object") {
    const o = e as { message?: unknown; logs?: unknown };
    if (typeof o.message === "string") parts.push(o.message);
    if (Array.isArray(o.logs)) parts.push(...o.logs.map(String));
    if (!parts.length) parts.push(JSON.stringify(e, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
  } else if (e !== undefined && e !== null) parts.push(String(e));
  const text = parts.join("\n");
  const hex = /custom program error: 0x([0-9a-f]+)/i.exec(text);
  if (hex) return parseInt(hex[1], 16);
  const json = /"Custom"\s*:\s*(\d+)/.exec(text);
  return json ? Number(json[1]) : null;
}

const WELL_KNOWN: Readonly<Record<string, LeanProgramKind>> = {
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: "token",
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "ata",
  "11111111111111111111111111111111": "system",
};

/** Decode a failed transaction. `programs`: program id (base58) -> kind, for the deployment in use. */
export function explainLeanError(programs: Readonly<Record<string, LeanProgramKind>>, logs: readonly string[] | null | undefined, err?: unknown): ExplainedError {
  const kinds: Record<string, LeanProgramKind> = { ...WELL_KNOWN, ...programs };
  let program: string | null = null, code: number | null = null, raw = "";
  for (const l of logs ?? []) {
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
  let name = code === null ? raw.replace(/\s+/g, " ").slice(0, 120) : `custom ${code}`;
  if (code !== null && kind !== "token" && kind !== "ata" && kind !== "system") name = ALL[code] ?? name;
  const help = code !== null ? HELP[code] ?? "" : "";
  const who = kind ?? (program ? `${program.slice(0, 8)}…` : "transaction");
  return { program, kind, code, name, help, line: `${who} refused: ${name}${code !== null ? ` (${code})` : ""}${help ? `: ${help}` : ""}` };
}
