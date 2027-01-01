/** `PoolView.resolved` is read from the market's status: accounts written byte by byte behind a node that is made up. 100 of 1,000 shares were asked for when 1,000 stood behind them (at most 100), then 500 came in */
import { expect, it } from "vitest";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { INS_POOL_SIZE, MAGIC, MARKET_SIZE, MODULE_INS_RECEIPT_SIZE, MktOff } from "../../src/core2/constants.js";
import { deriveInsPool } from "../../src/core2/pda.js";
import { quotePayout, readStake } from "../../src/pool.js";
const key = () => Keypair.generate().publicKey;
const k = { core: key(), dex: key(), insuranceModule: key() }, market = key(), receipt = key(), owner = key();
const [pool] = deriveInsPool(k.insuranceModule, market, 0n, 100n, 1);
const acc = (size: number, magic: number, put: (b: Buffer) => void) => { const b = Buffer.alloc(size); b.writeUInt32LE(magic, 0); put(b); return b; };
const u = (b: Buffer, at: number, v: bigint) => b.writeBigUInt64LE(v, at), p = (b: Buffer, at: number, x: PublicKey) => x.toBuffer().copy(b, at);
const node = (status: number) => {
  const m = acc(MARKET_SIZE, MAGIC.MARKET, (b) => { b[MktOff.status] = status; u(b, MktOff.marketId, 1n); p(b, MktOff.dex, k.dex); p(b, MktOff.bufferAuth, pool); u(b, MktOff.buffer, 1500n); });
  const i = acc(INS_POOL_SIZE, MAGIC.INS_POOL, (b) => { b[5] = 1; u(b, 16, 1000n); p(b, 24, k.core); p(b, 56, k.dex); p(b, 88, market); u(b, 152, 100n); u(b, 160, 1n); });
  const r = acc(MODULE_INS_RECEIPT_SIZE, MAGIC.INS_RECEIPT, (b) => { u(b, 8, 100n); p(b, 16, pool); p(b, 48, owner); u(b, 88, 100n); u(b, 96, 500n); u(b, 112, 100n); });
  const at = new Map([[market.toBase58(), { owner: k.core, data: m }], [pool.toBase58(), { owner: k.insuranceModule, data: i }], [receipt.toBase58(), { owner: k.insuranceModule, data: r }]]);
  const clock = Buffer.alloc(40); u(clock, 0, 1000n);
  return { getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((x, n) => (n === ks.length - 1 ? { owner: SystemProgram.programId, data: clock, lamports: 1 } : at.has(x.toBase58()) ? { ...at.get(x.toBase58())!, lamports: 1 } : null)) } as never;
};
it.each([["running", 0, false, 100n], ["winding down", 1, false, 100n], ["resolved", 2, true, 150n]] as const)("a market that is %s (status %i): resolved %s, pays %s", async (_, status, resolved, payout) => {
  const { stake } = await readStake(node(status), k, receipt);
  expect(stake.pool.resolved).toBe(resolved);
  expect(quotePayout(stake).payout).toBe(payout);
});
