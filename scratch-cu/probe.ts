// Read-only devnet probe: state of the Q-7 market and portfolios on the v2.2 wrapper. Nothing is sent.
import { Connection, PublicKey } from "@solana/web3.js";
import { parsePortfolioV17, PROGRAM_IDS_DEVNET_V22 } from "../src/index.js";
import { resolveMarketGeometry } from "../src/abi/layout.js";
import { toEngineDisc20Portfolio } from "../test/helpers/portfolio-disc20.js";

const conn = new Connection(process.env.RPC ?? "https://api.devnet.solana.com", "confirmed");
const W = new PublicKey(PROGRAM_IDS_DEVNET_V22.percolator);
const MKT = new PublicKey(process.argv[2] ?? "2xhsLP9NLkUMMsCsyzkHM9R1zsVU2V2vDo6v9WuPBzVw");

const m = await conn.getAccountInfo(MKT);
if (!m) throw new Error("market missing");
const g = resolveMarketGeometry(m.data, { parser: "probe", strictLength: false });
const cfgSlots = new DataView(m.data.buffer, m.data.byteOffset, m.data.byteLength).getUint32(g.groupOff + g.layout.group.config + g.layout.group.maxMarketSlotsInConfig, true);
console.log("market", MKT.toBase58(), "owner", m.owner.toBase58(), "len", m.data.length, "slotCount", g.slotCount, "configSlots", cfgSlots);
for (let k = 0; k < cfgSlots; k++) console.log(" asset", k, "marketId", m.data.readBigUInt64LE(g.engineOff(k)));

// every portfolio of the wrapper whose market group field equals MKT
const pfs = await conn.getProgramAccounts(W, { filters: [{ dataSize: 10_603 }] });
console.log("wrapper portfolios (10603 B):", pfs.length);
const rows: string[] = [];
for (const { pubkey, account } of pfs) {
  try {
    const p = parsePortfolioV17(toEngineDisc20Portfolio(new Uint8Array(account.data)));
    if (!p.marketGroupId.equals(MKT)) continue;
    const legs = p.legs.filter((l) => l.active);
    rows.push(`${pubkey.toBase58()} owner ${p.owner.toBase58()} legs ${legs.length} [${legs.map((l) => `${l.assetIndex}:${l.side ? "S" : "L"}${l.basisPosQ}`).join(",")}] cap ${p.capital} pnl ${p.pnl} id ${p.portfolioId} seq ${p.matcherSequence}`);
  } catch (e) { rows.push(`${pubkey.toBase58()} PARSE FAIL ${(e as Error).message.slice(0, 80)}`); }
}
console.log(rows.filter((r) => !r.includes("PARSE FAIL")).join("\n"));
console.log("parse fails:", rows.filter((r) => r.includes("PARSE FAIL")).length);
console.log("slot", await conn.getSlot());
