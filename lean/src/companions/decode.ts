/**
 * Decoding of the data accounts the companion programs own. Dispatch = 4-byte magic + exact size, the same two checks
 * the programs and the vendored parsers make; the layouts are the vendored clients' parsers (nothing is re-parsed here).
 * Pass `owner` + `programs` to also require that the account belongs to the right companion program: a magic alone is
 * only a tag, anyone can create an account with these bytes under their own program.
 */
import type { PublicKey } from "@solana/web3.js";
import { LAUNCHER_CFG_SIZE_V6, LAUNCHER_CFG_SIZE_V7, MARKET_RECORD_SIZE, MARKET_RECORD_SIZE_V5, MARKET_RECORD_SIZE_V3, FEED_REGISTRY_SIZE, parseLauncherCfg, parseMarketRecord, parseFeedRegistry } from "../../vendor/companions/launcher.js";
import { GATE_CFG_SIZE, PERMIT_SIZE, parseGateCfg, parsePermit } from "../../vendor/companions/betagate.js";
import { RELAY_CFG_SIZE, ROOT_SIZE as RELAY_ROOT_SIZE, parseRelayCfg, parseRelayRoot } from "../../vendor/companions/feedrelay.js";
import { CUSTODY_CFG_SIZE, CUSTODY_REC_SIZE, parseCustodyCfg, parseCustodyRec } from "../../vendor/companions/custody.js";
import { RC_CFG_SIZE, REC_SIZE as TAKER_REC_SIZE, parseRiskCfg, parseTakerRec } from "../../vendor/companions/risk.js";
import { LTV_CFG_SIZE, SHARE_SIZE, ROOT_SIZE as LTV_ROOT_SIZE, parseLtvCfg, parseShare, parseRoot as parseLtvRoot } from "../../vendor/companions/long-tail-vault.js";
import { BT_CFG_SIZE, BT_REC_SIZE, BT_PINS_SIZE, parseTrCfg, parseTrReceipt, parsePins } from "../../vendor/companions/buffer-tranche.js";
import { TRANCHE_CFG_SIZE, TICKET_SIZE, PINS_SIZE as EARN_PINS_SIZE, parseCfg as parseEarnCfg, parseTicket, parsePins as parseEarnPins } from "../../vendor/companions/earn-tranche.js";
import type { CompanionName, CompanionPrograms } from "./ops.js";

type Ret<F> = F extends (...a: any[]) => infer R ? R : never;
export type CompanionAccount =
  | { kind: "launcherCfg"; data: Ret<typeof parseLauncherCfg> }
  | { kind: "marketRecord"; data: Ret<typeof parseMarketRecord> }
  | { kind: "feedRegistry"; data: Ret<typeof parseFeedRegistry> }
  | { kind: "gateCfg"; data: Ret<typeof parseGateCfg> }
  | { kind: "creatorPermit"; data: Ret<typeof parsePermit> }
  | { kind: "relayCfg"; data: Ret<typeof parseRelayCfg> }
  | { kind: "relayRoot"; data: Ret<typeof parseRelayRoot> }
  | { kind: "custodyCfg"; data: Ret<typeof parseCustodyCfg> }
  | { kind: "custodyRecord"; data: Ret<typeof parseCustodyRec> }
  | { kind: "riskCfg"; data: Ret<typeof parseRiskCfg> }
  | { kind: "takerRec"; data: Ret<typeof parseTakerRec> }
  | { kind: "ltvCfg"; data: Ret<typeof parseLtvCfg> }
  | { kind: "ltvShare"; data: Ret<typeof parseShare> }
  | { kind: "ltvRoot"; data: Ret<typeof parseLtvRoot> }
  | { kind: "bufferTrancheCfg"; data: Ret<typeof parseTrCfg> }
  | { kind: "bufferTrancheReceipt"; data: Ret<typeof parseTrReceipt> }
  | { kind: "bufferTranchePins"; data: Ret<typeof parsePins> }
  | { kind: "earnTrancheCfg"; data: Ret<typeof parseEarnCfg> }
  | { kind: "earnTrancheTicket"; data: NonNullable<Ret<typeof parseTicket>> }
  | { kind: "earnTranchePins"; data: NonNullable<Ret<typeof parseEarnPins>> };
export type CompanionAccountKind = CompanionAccount["kind"];

/** The v5 RiskCfg (536 B) that `parseRiskCfg` still accepts next to the v6 `RC_CFG_SIZE` (552 B): the client keeps this as a literal in its parser, not as an export. */
const RISK_CFG_SIZE_V5 = 536;

interface Layout { kind: CompanionAccountKind; companion: CompanionName; magic: number; sizes: number[]; parse: (b: Buffer) => CompanionAccount["data"] | null }
/** One row per account type; magic = little-endian u32 of the 4-byte tag the Lean program writes first. The FeedRelay's FEED
 *  account is Toly's OracleAdapter Custom FEED (magic "FEED"): decoded by `decodeAccount` (kind "feed"), not here. */
export const COMPANION_LAYOUTS: readonly Layout[] = [
  { kind: "launcherCfg", companion: "launcher", magic: 0x46434c50, sizes: [LAUNCHER_CFG_SIZE_V6, LAUNCHER_CFG_SIZE_V7], parse: parseLauncherCfg },
  { kind: "marketRecord", companion: "launcher", magic: 0x524d4c50, sizes: [MARKET_RECORD_SIZE, MARKET_RECORD_SIZE_V5, MARKET_RECORD_SIZE_V3], parse: parseMarketRecord },
  { kind: "feedRegistry", companion: "launcher", magic: 0x52464c50, sizes: [FEED_REGISTRY_SIZE], parse: parseFeedRegistry },
  { kind: "gateCfg", companion: "betaGate", magic: 0x54414742, sizes: [GATE_CFG_SIZE], parse: parseGateCfg },
  { kind: "creatorPermit", companion: "betaGate", magic: 0x4d504742, sizes: [PERMIT_SIZE], parse: parsePermit },
  { kind: "relayCfg", companion: "feedRelay", magic: 0x594c5246, sizes: [RELAY_CFG_SIZE], parse: parseRelayCfg },
  { kind: "relayRoot", companion: "feedRelay", magic: 0x54525246, sizes: [RELAY_ROOT_SIZE], parse: parseRelayRoot },
  { kind: "custodyCfg", companion: "positionCustody", magic: 0x46434350, sizes: [CUSTODY_CFG_SIZE], parse: parseCustodyCfg },
  { kind: "custodyRecord", companion: "positionCustody", magic: 0x53554350, sizes: [CUSTODY_REC_SIZE], parse: parseCustodyRec },
  { kind: "riskCfg", companion: "riskController", magic: 0x43524c50, sizes: [RISK_CFG_SIZE_V5, RC_CFG_SIZE], parse: parseRiskCfg },
  { kind: "takerRec", companion: "riskController", magic: 0x54524c50, sizes: [TAKER_REC_SIZE], parse: parseTakerRec },
  { kind: "ltvCfg", companion: "longTailVault", magic: 0x56544c50, sizes: [LTV_CFG_SIZE], parse: parseLtvCfg },
  { kind: "ltvShare", companion: "longTailVault", magic: 0x48534c50, sizes: [SHARE_SIZE], parse: parseShare },
  { kind: "ltvRoot", companion: "longTailVault", magic: 0x52544c50, sizes: [LTV_ROOT_SIZE], parse: parseLtvRoot },
  { kind: "bufferTrancheCfg", companion: "bufferTranche", magic: 0x46435442, sizes: [BT_CFG_SIZE], parse: parseTrCfg },
  { kind: "bufferTrancheReceipt", companion: "bufferTranche", magic: 0x52525442, sizes: [BT_REC_SIZE], parse: parseTrReceipt },
  { kind: "bufferTranchePins", companion: "bufferTranche", magic: 0x4e495042, sizes: [BT_PINS_SIZE], parse: parsePins },
  { kind: "earnTrancheCfg", companion: "earnTranche", magic: 0x4e525445, sizes: [TRANCHE_CFG_SIZE], parse: parseEarnCfg },
  { kind: "earnTrancheTicket", companion: "earnTranche", magic: 0x544b5445, sizes: [TICKET_SIZE], parse: parseTicket },
  { kind: "earnTranchePins", companion: "earnTranche", magic: 0x4e505445, sizes: [EARN_PINS_SIZE], parse: parseEarnPins },
];

/** The layout row for these bytes (magic + size), or null. */
export function companionLayoutOf(b: Uint8Array): Layout | null {
  if (b.length < 4) return null;
  const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength), magic = buf.readUInt32LE(0);
  return COMPANION_LAYOUTS.find((l) => l.magic === magic && l.sizes.includes(buf.length)) ?? null;
}

/**
 * Decode companion account bytes. Returns null for anything that is not a known companion layout (wrong magic or size,
 * closed/zeroed account) and, when `owner` and `programs` are given, also when `owner` is not that companion's program id.
 * A known layout that fails its parser's own checks throws.
 */
export function decodeCompanionAccount(b: Uint8Array, o: { owner?: PublicKey; programs?: CompanionPrograms } = {}): CompanionAccount | null {
  const l = companionLayoutOf(b);
  if (!l) return null;
  if (o.owner && o.programs) {
    const want = o.programs[l.companion];
    if (!want || !want.equals(o.owner)) return null;
  }
  const data = l.parse(Buffer.from(b));
  return data === null ? null : ({ kind: l.kind, data } as CompanionAccount);
}
