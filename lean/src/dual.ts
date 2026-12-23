/**
 * Both program generations from one client: the programs devnet runs today ("release") and the upgraded ones ("track").
 * The vendored percolator-cli stays byte-identical; the few names whose behaviour differs are redefined here and exported
 * over the vendored ones by src/index.ts (`upstream` / `upstreamFull` still carry the originals).
 */
import { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  accountKind as vendoredAccountKind, parseRewardCfg as vendoredParseRewardCfg, type RewardCfg as VendoredRewardCfg,
} from "../vendor/percolator-cli/lean/parsers.js";
import { MAGIC_REWARD, RewOff, REWARD_CFG_SIZE } from "../vendor/percolator-cli/lean/constants.js";
import {
  parsePvVault as vendoredParsePvVault, pvWithdraw, pvRequestVaultAmmExit as vendoredPvRequestVaultAmmExit, PV_IX as VENDORED_PV_IX, PV_VAULT_SIZE,
  type PvVault as VendoredPvVault, type PvAmmExitArgs,
} from "../vendor/percolator-cli/lean/percolator-vault.js";
import {
  insDeposit as vendoredInsDeposit, deriveInsPool, INS_MODULE_IX as VENDORED_INS_IX, INS_MODULE_ERRORS as VENDORED_INS_ERRORS,
} from "../vendor/percolator-cli/lean/insurance-module.js";
import { insDepositWithSubmit as vendoredInsDepositWithSubmit } from "../vendor/percolator-cli/lean/incentives-module.js";
import { explainLeanError as vendoredExplainLeanError, type ExplainedError, type LeanProgramKind } from "../vendor/percolator-cli/lean/errors.js";
import { decodeSolLog64 as vendoredDecodeSolLog64, SOL_LOG64_EVENTS as VENDORED_EVENTS, type SolLog64Event } from "../vendor/percolator-cli/lean/events.js";
import type { CoreRules } from "./core-rules.js";

// ------------------------------------------------------------------ account sizes
export const PV_VAULT_SIZE_V2 = 320;
export const PV_VAULT_SIZES: readonly number[] = [PV_VAULT_SIZE, PV_VAULT_SIZE_V2];
export const REWARD_CFG_SIZE_V2 = 408;
export const REWARD_CFG_SIZES: readonly number[] = [REWARD_CFG_SIZE, REWARD_CFG_SIZE_V2];
/** the sizes to CREATE accounts at: each program checks the exact size of its own build */
export const accountSizes = (rules: CoreRules): { pvVault: number; rewardCfg: number } =>
  rules === "portfolio-v1" ? { pvVault: PV_VAULT_SIZE_V2, rewardCfg: REWARD_CFG_SIZE_V2 } : { pvVault: PV_VAULT_SIZE, rewardCfg: REWARD_CFG_SIZE };

/** DataView, not Buffer.readBigUInt64LE: the browser Buffer polyfill has no BigInt reads */
const u64 = (b: Uint8Array, o: number): bigint => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(o, true);
export interface PvVault extends VendoredPvVault { /** number of AMM-exit arms (0 on a 304 B vault) */ ammExitEpoch: bigint; /** shares queued before the current arm and still unpaid (0 on a 304 B vault) */ armedPendingShares: bigint }
export function parsePvVault(b: Buffer): PvVault {
  const v2 = b.length === PV_VAULT_SIZE_V2;
  const v = vendoredParsePvVault(v2 ? b.subarray(0, PV_VAULT_SIZE) : b);
  return { ...v, ammExitEpoch: v2 ? u64(b, 304) : 0n, armedPendingShares: v2 ? u64(b, 312) : 0n };
}
export interface RewardCfg extends VendoredRewardCfg { /** Core Market.marketId bound at InitReward (0 on a 400 B cfg) */ marketId: bigint }
export function parseRewardCfg(b: Buffer): RewardCfg {
  const v2 = b.length === REWARD_CFG_SIZE_V2;
  return { ...vendoredParseRewardCfg(v2 ? b.subarray(0, REWARD_CFG_SIZE) : b), marketId: v2 ? u64(b, 400) : 0n };
}
export function accountKind(b: Buffer): ReturnType<typeof vendoredAccountKind> {
  if (b.length === REWARD_CFG_SIZE_V2 && b.readUInt32LE(0) === MAGIC_REWARD) return "rewardCfg";
  return vendoredAccountKind(b);
}
/** Reward configs of either size. */
export async function discoverRewardCfgs(conn: Connection, rewardProgram: PublicKey, opts: { market?: PublicKey; dex?: PublicKey } = {}) {
  const magic = Buffer.alloc(4); magic.writeUInt32LE(MAGIC_REWARD, 0);
  const keys = ([[RewOff.market, opts.market], [RewOff.dex, opts.dex]] as const).flatMap(([offset, k]) => (k ? [{ memcmp: { offset, bytes: k.toBase58() } }] : []));
  const sets = await Promise.all(REWARD_CFG_SIZES.map((dataSize) => conn.getProgramAccounts(rewardProgram, {
    commitment: "confirmed", filters: [{ dataSize }, { memcmp: { offset: 0, bytes: magic.toString("base64"), encoding: "base64" as const } }, ...keys],
  })));
  return sets.flat().map(({ pubkey, account }) => ({ address: pubkey, lamports: account.lamports, data: parseRewardCfg(Buffer.from(account.data)) }));
}

// ------------------------------------------------------------------ PercolatorVault ops
export const PV_IX = { ...VENDORED_PV_IX, SettleMaturedWithdrawVault: 9 } as const;
/** op 7 RequestVaultAmmExit: the upgraded vault WRITES the vault (arm epoch), so it is writable (harmless on today's). */
export function pvRequestVaultAmmExit(vaultProgram: PublicKey, a: PvAmmExitArgs): TransactionInstruction {
  const ix = vendoredPvRequestVaultAmmExit(vaultProgram, a);
  ix.keys[0]!.isWritable = true;
  return ix;
}
/**
 * op 9 SettleMaturedWithdrawVault (upgraded vault only): permissionless payout of a matured queued withdrawal. Accounts as op 3,
 * with `owner` writable but NOT a signer; the program burns exactly the receipt's queued shares. `destToken`: a quote token account of `owner`.
 */
export function pvSettleMaturedWithdraw(vaultProgram: PublicKey, v: Parameters<typeof pvWithdraw>[1], a: Omit<Parameters<typeof pvWithdraw>[2], "burnShares">): TransactionInstruction {
  const ix = pvWithdraw(vaultProgram, v, { ...a, burnShares: 1n });
  ix.keys[2]!.isSigner = false;
  ix.data = Buffer.from([PV_IX.SettleMaturedWithdrawVault]);
  return ix;
}

// ------------------------------------------------------------------ InsuranceModule ops
export const INS_MODULE_IX = { ...VENDORED_INS_IX, Forfeit: 6 } as const;
export const INS_MODULE_ERRORS: Readonly<Record<number, string>> = { ...VENDORED_INS_ERRORS, 515: "minPayoutNotMet", 516: "sharesWorthSomething" };
/** Deposit, always in the 17-byte form (the upgraded module refuses 9 bytes; today's accepts both). `minShares` omitted = 0 (no floor). */
export function insDeposit(moduleProgram: PublicKey, v: Parameters<typeof vendoredInsDeposit>[1], a: Parameters<typeof vendoredInsDeposit>[2]): TransactionInstruction {
  return vendoredInsDeposit(moduleProgram, v, { ...a, minShares: a.minShares ?? 0n });
}
export const insDepositWithSubmit: typeof vendoredInsDepositWithSubmit = (rd, moduleProgram, v, a, inc, payer) =>
  vendoredInsDepositWithSubmit(rd, moduleProgram, v, { ...a, minShares: a.minShares ?? 0n }, inc, payer);
/** op 6 Forfeit (upgraded module only): give up all shares of a receipt while they are worth nothing (516 otherwise). */
export function insForfeit(moduleProgram: PublicKey, a: { market: PublicKey; receipt: PublicKey; owner: PublicKey; poolCooldownSlots: bigint; poolWithdrawDelaySlots?: bigint; poolKind?: 0 | 1 }): TransactionInstruction {
  const [pool] = deriveInsPool(moduleProgram, a.market, a.poolCooldownSlots, a.poolWithdrawDelaySlots ?? 0n, a.poolKind ?? 0);
  return new TransactionInstruction({ programId: moduleProgram, data: Buffer.from([INS_MODULE_IX.Forfeit]), keys: [
    { pubkey: pool, isSigner: false, isWritable: true }, { pubkey: a.receipt, isSigner: false, isWritable: true },
    { pubkey: a.owner, isSigner: true, isWritable: false }, { pubkey: a.market, isSigner: false, isWritable: false },
  ] });
}

// ------------------------------------------------------------------ errors and events
const NEW_INS_HELP: Readonly<Record<number, string>> = {
  515: "the pool would pay less than the minimum this withdrawal asked for: nothing moved; read the pool again and retry",
  516: "these shares are still worth something, so they cannot be given up",
};
export function explainLeanError(programs: Readonly<Record<string, LeanProgramKind>>, logs: readonly string[] | null | undefined, err?: unknown): ExplainedError {
  const e = vendoredExplainLeanError(programs, logs, err);
  if (e.kind !== "insurance" || e.code === null || !NEW_INS_HELP[e.code]) return e;
  const name = `ins.${INS_MODULE_ERRORS[e.code]}`, help = NEW_INS_HELP[e.code]!;
  return { ...e, name, help, line: `insurance refused: ${name} (${e.code}) — ${help}` };
}
const NEW_EVENTS = {
  57: { name: "EVT_INS_FORFEIT", fields: ["shares", "totalShares", "slot"] },
  65: { name: "EVT_PV_REQ_WITHDRAW", fields: ["shares", "unlockSlot", "exitCapPayout", "slot"] },
  66: { name: "EVT_PV_CANCEL_WITHDRAW", fields: ["shares", "totalPendingShares", "slot"] },
} as const;
export const SOL_LOG64_EVENTS = { ...VENDORED_EVENTS, ...NEW_EVENTS };
export function decodeSolLog64(logs: readonly string[] | null | undefined, opts: Parameters<typeof vendoredDecodeSolLog64>[1] = {}): SolLog64Event[] {
  return vendoredDecodeSolLog64(logs, opts).map((e) => {
    const spec = e.tag <= 0xffffn ? NEW_EVENTS[Number(e.tag) as keyof typeof NEW_EVENTS] : undefined;
    return spec ? { ...e, name: spec.name, fields: Object.fromEntries(spec.fields.map((f, i) => [f, e.args[i]!])) } : e;
  });
}
