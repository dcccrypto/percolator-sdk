import { PublicKey, type Connection } from "@solana/web3.js";
import bs58 from "bs58";
import { listAccounts } from "../core2/snapshot.js";
import { MARKET_RECORD_SIZE } from "./launcher.js";

const RECORD_MAGIC = 0x524d4c50, RECORD_MARKET_OFFSET = 40;
/** addresses of the Launcher's market records that name `market` (their content is read afterwards, with everything it is compared with) */
export async function recordsOf(conn: Pick<Connection, "getProgramAccounts">, launcherProgram: PublicKey, market: PublicKey): Promise<PublicKey[]> {
  const magic = Buffer.alloc(4); magic.writeUInt32LE(RECORD_MAGIC);
  const rows = await listAccounts(conn, launcherProgram, [
    { dataSize: MARKET_RECORD_SIZE }, { memcmp: { offset: 0, bytes: bs58.encode(magic) } }, { memcmp: { offset: RECORD_MARKET_OFFSET, bytes: market.toBase58() } },
  ]);
  return rows.map((r) => r.pubkey);
}
