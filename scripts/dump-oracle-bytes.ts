import { requireRpcUrl } from "./config.mjs";
/**
 * Dump the oracle state of a v2.2 market, raw bytes next to the SDK decode.
 *
 * A v2.2 market keeps its price inside the market account: each asset's
 * AssetOracleProfileV16 (prog src/v16_program.rs `AssetOracleProfileV16`) holds the mode,
 * the oracle authority, the pushed target price (e6 per 10^lot_exp base units; there is no
 * on-chain exponent), its publish time, last_good_oracle_slot, the mark EWMA and up to 3
 * Pyth leg feeds with their last prices. Asset 0's values are mirrored in WrapperConfigV16.
 *
 * Usage: PERCOLATOR_RPC_URL=<devnet rpc> npx tsx scripts/dump-oracle-bytes.ts <market-pubkey>
 * Exits 1 when the account is missing or is not a known v2.2 market layout.
 */
import { Connection, PublicKey } from '@solana/web3.js';
import { resolveMarketGeometry } from '../src/abi/layout.js';
import { parseAssetOracleProfileV17, parseWrapperConfigV17 } from '../src/solana/slab.js';

const MODES = ['Manual', 'HybridAfterHours', 'EwmaMark', 'AuthMark'];
// Byte offsets inside AssetOracleProfileV16 (repr(C); checked against prog a901ab01 and aca02ba6).
const PROFILE_FIELDS: [string, number, number, string][] = [
  ['oracle_mode', 0, 1, 'oracleMode'],
  ['oracle_leg_count', 1, 1, 'oracleLegCount'],
  ['oracle_leg_flags', 2, 1, 'oracleLegFlags'],
  ['invert', 3, 1, 'invert'],
  ['unit_scale', 4, 4, 'unitScale'],
  ['conf_filter_bps', 8, 2, 'confFilterBps'],
  ['lot_exp', 19, 1, 'lotExp'],
  ['oracle_authority', 120, 32, 'oracleAuthority'],
  ['max_staleness_secs', 152, 8, 'maxStalenessSecs'],
  ['hybrid_soft_stale_slots', 160, 8, 'hybridSoftStaleSlots'],
  ['mark_ewma_e6', 168, 8, 'markEwmaE6'],
  ['mark_ewma_last_slot', 176, 8, 'markEwmaLastSlot'],
  ['oracle_target_price_e6', 200, 8, 'oracleTargetPriceE6'],
  ['oracle_target_publish_time', 208, 8, 'oracleTargetPublishTime'],
  ['last_good_oracle_slot', 216, 8, 'lastGoodOracleSlot'],
  ['oracle_leg_feeds', 224, 96, 'oracleLegFeeds'],
  ['oracle_leg_prices_e6', 320, 24, 'oracleLegPricesE6'],
  ['oracle_leg_publish_times', 344, 24, 'oracleLegPublishTimes'],
];

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const show = (v: unknown): string =>
  Array.isArray(v) ? v.map(show).join(' / ') : v instanceof PublicKey ? v.toBase58() : String(v);

async function main() {
  const arg = process.argv[2];
  if (!arg) throw new Error('usage: npx tsx scripts/dump-oracle-bytes.ts <market-pubkey>');
  const market = new PublicKey(arg);
  const conn = new Connection(requireRpcUrl(), 'confirmed');
  const { context, value: info } = await conn.getAccountInfoAndContext(market);
  if (!info) throw new Error(`account ${market.toBase58()} not found`);
  const data = new Uint8Array(info.data);
  const g = resolveMarketGeometry(data, { parser: 'dump-oracle-bytes', strictLength: false });
  const nowSecs = BigInt(Math.floor(Date.now() / 1000));
  console.log(`market ${market.toBase58()} owner ${info.owner.toBase58()} len ${data.length} slot ${context.slot}`);
  console.log(`layout ${g.layout.name} slots ${g.slotCount} slotsBase ${g.slotsBase}`);

  for (let a = 0; a < g.slotCount; a++) {
    const off = g.slotOff(a) + g.layout.wrapperSlot.oracleProfile;
    const p = parseAssetOracleProfileV17(data, off) as unknown as Record<string, unknown>;
    console.log(`\nasset ${a} profile @${off}: mode ${MODES[p.oracleMode as number] ?? `unknown(${p.oracleMode})`}`);
    for (const [name, rel, len, key] of PROFILE_FIELDS) {
      const raw = data.subarray(off + rel, off + rel + len);
      const rawStr = len <= 8 ? hex(raw) : `${hex(raw.subarray(0, 8))} ..`;
      console.log(`  [${off + rel}] ${name.padEnd(26)} ${rawStr.padEnd(23)} = ${show(p[key])}`);
    }
    const pt = p.oracleTargetPublishTime as bigint;
    const lgs = p.lastGoodOracleSlot as bigint;
    console.log(`  publish age ${pt === 0n ? 'n/a (publish_time 0)' : `${nowSecs - pt}s`}, slots since last_good_oracle_slot ${BigInt(context.slot) - lgs}`);
  }

  const c = parseWrapperConfigV17(data);
  console.log('\nWrapperConfigV16 (asset 0 mirror):');
  console.log(`  mode ${MODES[c.oracleMode] ?? c.oracleMode} target_e6 ${c.oracleTargetPriceE6} publish_time ${c.oracleTargetPublishTime}`);
  console.log(`  last_good_oracle_slot ${c.lastGoodOracleSlot} mark_ewma_e6 ${c.markEwmaE6} max_staleness_secs ${c.maxStalenessSecs}`);
  console.log(`  legs ${c.oracleLegCount} prices ${c.oracleLegPricesE6.join(' / ')}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
