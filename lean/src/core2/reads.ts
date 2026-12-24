/** Reads over RPC: program account scans, and the market map the math wants. */
import { PublicKey, type Connection, type GetProgramAccountsFilter } from "@solana/web3.js";
import {
  parseMarket, parsePortfolio, parseModuleInsReceipt, type Market, type Portfolio, type ModuleInsReceipt,
} from "./accounts.js";
import { MAGIC, MARKET_SIZE, MODULE_INS_RECEIPT_SIZE, PORTFOLIO_SIZE } from "./constants.js";

export interface Row<T> { address: PublicKey; data: T }

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** the 4 marker bytes (little endian) in base58; a marker never starts with a zero byte */
const magicFilter = (magic: number): GetProgramAccountsFilter => {
  let n = BigInt((((magic & 0xff) << 24) | ((magic & 0xff00) << 8) | ((magic >>> 8) & 0xff00) | (magic >>> 24)) >>> 0), bytes = "";
  for (; n > 0n; n /= 58n) bytes = B58[Number(n % 58n)] + bytes;
  return { memcmp: { offset: 0, bytes } };
};
const at = (offset: number, key: PublicKey): GetProgramAccountsFilter => ({ memcmp: { offset, bytes: key.toBase58() } });

async function scan<T>(conn: Connection, program: PublicKey, size: number, magic: number, extra: GetProgramAccountsFilter[], parse: (b: Uint8Array) => T): Promise<Row<T>[]> {
  const rows = await conn.getProgramAccounts(program, { commitment: "confirmed", filters: [{ dataSize: size }, magicFilter(magic), ...extra] });
  return rows.map((r) => ({ address: r.pubkey, data: parse(r.account.data) }));
}
export const discoverPortfolios = (conn: Connection, core: PublicKey, o: { dex?: PublicKey; owner?: PublicKey } = {}): Promise<Row<Portfolio>[]> =>
  scan(conn, core, PORTFOLIO_SIZE, MAGIC.PORTFOLIO, [...(o.dex ? [at(8, o.dex)] : []), ...(o.owner ? [at(40, o.owner)] : [])], parsePortfolio);
export const discoverMarkets = (conn: Connection, core: PublicKey, o: { dex?: PublicKey } = {}): Promise<Row<Market>[]> =>
  scan(conn, core, MARKET_SIZE, MAGIC.MARKET, o.dex ? [at(16, o.dex)] : [], parseMarket);
export const discoverModuleInsReceipts = (conn: Connection, module: PublicKey, o: { pool?: PublicKey; owner?: PublicKey } = {}): Promise<Row<ModuleInsReceipt>[]> =>
  scan(conn, module, MODULE_INS_RECEIPT_SIZE, MAGIC.INS_RECEIPT, [...(o.pool ? [at(16, o.pool)] : []), ...(o.owner ? [at(48, o.owner)] : [])], parseModuleInsReceipt);

/** the markets named by `addresses`, keyed by base58 address. Throws when one is not a market of `core`. */
export async function loadMarkets(conn: Connection, core: PublicKey, addresses: readonly PublicKey[]): Promise<Map<string, Market>> {
  const list = [...new Map(addresses.map((a) => [a.toBase58(), a])).values()];
  const out = new Map<string, Market>();
  for (let i = 0; i < list.length; i += 100) {
    const part = list.slice(i, i + 100);
    const infos = await conn.getMultipleAccountsInfo(part, "confirmed");
    infos.forEach((info, j) => {
      const k = part[j].toBase58();
      if (!info) throw new Error(`market ${k}: account not found`);
      if (!info.owner.equals(core)) throw new Error(`market ${k}: not an account of the Core ${core.toBase58()}`);
      out.set(k, parseMarket(info.data));
    });
  }
  return out;
}
