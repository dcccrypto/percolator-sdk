/**
 * One entry point that turns the raw bytes of ANY account owned by a Lean program into a typed value. It only
 * dispatches (magic + exact size, as the programs themselves check them); the layouts are upstream's parsers.
 */
import {
  parseDex, parseMarket, parsePortfolio, parseOracleAmmCtx, parseAdapterConfig, parseFeed,
  parseEpochState, parseBidReceipt,
  type Dex, type Market, type Portfolio, type OracleAmmCtx, type AdapterConfig, type Feed, type EpochState, type BidReceipt,
} from "../vendor/percolator-cli/lean/parsers.js";
import {
  parseInsPool, parseModuleInsReceipt, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, MAGIC_INS_POOL, MAGIC_INS_RECEIPT,
  type InsPool, type ModuleInsReceipt,
} from "../vendor/percolator-cli/lean/insurance-module.js";
import { parsePvReceipt, PV_RECEIPT_SIZE, MAGIC_PVAULT, MAGIC_PVREC, type PvReceipt } from "../vendor/percolator-cli/lean/percolator-vault.js";
import { accountKind, parseRewardCfg, parsePvVault, PV_VAULT_SIZES, type RewardCfg, type PvVault } from "./dual.js";
import { parsePriceUpdateV2, PRICE_UPDATE_V2_DISC, type PriceUpdateV2 } from "./pyth-browser.js";

export type DecodedAccount =
  | { kind: "dex"; data: Dex }
  | { kind: "market"; data: Market }
  | { kind: "portfolio"; data: Portfolio }
  | { kind: "oracleAmmCtx"; data: OracleAmmCtx }
  | { kind: "adapterCfg"; data: AdapterConfig }
  | { kind: "feed"; data: Feed }
  | { kind: "rewardCfg"; data: RewardCfg }
  | { kind: "epochState"; data: EpochState }
  | { kind: "bidReceipt"; data: BidReceipt }
  | { kind: "insPool"; data: InsPool }
  | { kind: "insReceipt"; data: ModuleInsReceipt }
  | { kind: "pvVault"; data: PvVault }
  | { kind: "pvReceipt"; data: PvReceipt }
  | { kind: "priceUpdateV2"; data: PriceUpdateV2 };
export type AccountKind = DecodedAccount["kind"];

/**
 * Decode the bytes of an account of the six Lean programs (or a Pyth PriceUpdateV2 feed). Returns null when the bytes
 * are none of the known layouts (wrong magic or size, a closed "DEAD" account, an unrelated account). A buffer that
 * IS a known layout but fails its parser's own validity checks throws (that is corruption, not "unknown").
 */
export function decodeAccount(b: Buffer): DecodedAccount | null {
  const core = accountKind(b);
  switch (core) {
    case "dex": return { kind: "dex", data: parseDex(b) };
    case "market": return { kind: "market", data: parseMarket(b) };
    case "portfolio": return { kind: "portfolio", data: parsePortfolio(b) };
    case "oracleAmmCtx": return { kind: "oracleAmmCtx", data: parseOracleAmmCtx(b) };
    case "adapterCfg": return { kind: "adapterCfg", data: parseAdapterConfig(b) };
    case "feed": return { kind: "feed", data: parseFeed(b) };
    case "rewardCfg": return { kind: "rewardCfg", data: parseRewardCfg(b) };
    case "epochState": return { kind: "epochState", data: parseEpochState(b) };
    case "bidReceipt": return { kind: "bidReceipt", data: parseBidReceipt(b) };
    case null: break;
  }
  if (b.length < 4) return null;
  const magic = b.readUInt32LE(0);
  if (magic === MAGIC_INS_POOL && b.length === INS_POOL_SIZE) return { kind: "insPool", data: parseInsPool(b) };
  if (magic === MAGIC_INS_RECEIPT && b.length === MODULE_INS_RECEIPT_SIZE) return { kind: "insReceipt", data: parseModuleInsReceipt(b) };
  if (magic === MAGIC_PVAULT && PV_VAULT_SIZES.includes(b.length)) return { kind: "pvVault", data: parsePvVault(b) };
  if (magic === MAGIC_PVREC && b.length === PV_RECEIPT_SIZE) return { kind: "pvReceipt", data: parsePvReceipt(b) };
  if (b.length >= 133 && b.readBigUInt64LE(0) === PRICE_UPDATE_V2_DISC) return { kind: "priceUpdateV2", data: parsePriceUpdateV2(b) };
  return null;
}
