/** Reads over RPC: program account scans, and the market map the math wants. */
import type { PublicKey, Connection, GetProgramAccountsFilter } from "@solana/web3.js";
import { parseModuleInsReceipt, parsePortfolio, type Market, type ModuleInsReceipt, type Portfolio } from "./accounts.js";
import { MAGIC, MODULE_INS_RECEIPT_SIZE, PORTFOLIO_SIZE } from "./constants.js";
import { MAX_ONE_READ, marketOrWhy, listAccounts, ownedData, readTogether, type CoreKeys, type Reader, type WantedMarket } from "./snapshot.js";

export interface Row<T> { address: PublicKey; data: T }

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** the 4 marker bytes (little endian) in base58; a marker never starts with a zero byte */
const magicFilter = (magic: number): GetProgramAccountsFilter => {
  let n = BigInt((((magic & 0xff) << 24) | ((magic & 0xff00) << 8) | ((magic >>> 8) & 0xff00) | (magic >>> 24)) >>> 0), bytes = "";
  for (; n > 0n; n /= 58n) bytes = B58[Number(n % 58n)] + bytes;
  return { memcmp: { offset: 0, bytes } };
};
const at = (offset: number, key: PublicKey): GetProgramAccountsFilter => ({ memcmp: { offset, bytes: key.toBase58() } });

/** what the node lists is not taken on trust: every row is the program's account and `check`ed for what was asked */
async function scan<T>(conn: Connection, program: PublicKey, whose: string, size: number, magic: number, extra: GetProgramAccountsFilter[], parse: (b: Uint8Array) => T, check: (x: T, address: PublicKey) => void): Promise<Row<T>[]> {
  const rows = await listAccounts(conn, program, [{ dataSize: size }, magicFilter(magic), ...extra]);
  return rows.map(({ pubkey: address, account: { data, owner } }) => {
    const x = parse(ownedData({ data, owner }, address, program, "account", whose));
    check(x, address);
    return { address, data: x };
  });
}
const same = (got: PublicKey, want: PublicKey | undefined, what: string, address: PublicKey) => {
  if (want && !got.equals(want)) throw new Error(`the node's list has ${address.toBase58()}, which belongs to another ${what} (${got.toBase58()})`);
};
export const discoverPortfolios = (conn: Connection, core: PublicKey, o: { dex?: PublicKey; owner?: PublicKey } = {}): Promise<Row<Portfolio>[]> =>
  scan(conn, core, "Core", PORTFOLIO_SIZE, MAGIC.PORTFOLIO, [...(o.dex ? [at(8, o.dex)] : []), ...(o.owner ? [at(40, o.owner)] : [])], parsePortfolio, (p, k) => { same(p.dex, o.dex, "dex", k); same(p.owner, o.owner, "owner", k); });

/** receipts of the InsuranceModule, by pool and holder */
export const discoverReceipts = (conn: Connection, insuranceModule: PublicKey, o: { pool?: PublicKey; owner?: PublicKey }): Promise<Row<ModuleInsReceipt>[]> =>
  scan(conn, insuranceModule, "InsuranceModule", MODULE_INS_RECEIPT_SIZE, MAGIC.INS_RECEIPT, [...(o.pool ? [at(16, o.pool)] : []), ...(o.owner ? [at(48, o.owner)] : [])], parseModuleInsReceipt, (x, k) => { same(x.pool, o.pool, "pool", k); same(x.owner, o.owner, "owner", k); });

/** Markets by address (base58), each one checked. One that is gone (closed: any stranger can do that to an empty market with an old price; or made again) is left
 *  out, and `skipped` is told why. */
export async function loadMarkets(conn: Reader, k: CoreKeys, wanted: readonly WantedMarket[], skipped?: (w: WantedMarket, why: string) => void): Promise<Map<string, Market>> {
  const out = new Map<string, Market>();
  for (let i = 0; i < wanted.length; i += MAX_ONE_READ) {
    const part = wanted.slice(i, i + MAX_ONE_READ), r = await readTogether(conn, part.map((w) => w.market));
    for (const w of part) {
      const m = marketOrWhy(r.account(w.market), w, k);
      if (typeof m === "string") skipped?.(w, m); else out.set(w.market.toBase58(), m);
    }
  }
  return out;
}
