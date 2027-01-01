import { Keypair, type PublicKey } from "@solana/web3.js";
import { MktOff, deriveInsPool, insInitPool, type LeanProgramKind, type PoolKind } from "../../../src/index.js";
import { PRICE, U, World } from "../world.js";
export interface Holder { kp: Keypair; token: PublicKey; receipt: Keypair }
export function pooled(kind: PoolKind, cooldown = 10n, delay = 20n, w = new World(), key = Keypair.generate(), symbol = "SOL") {
  const module = w.programs.insuranceModule, no = kind === "buffer" ? 1 : 0, pool = deriveInsPool(module, key.publicKey, cooldown, delay, no)[0];
  const m = w.addMarket(symbol, { [kind === "buffer" ? "bufferAuth" : "insuranceAuth"]: pool, maxStaleness: 5_000n }, PRICE, key);
  w.send([insInitPool(module, { payer: w.payer.publicKey, market: key.publicKey, dex: w.dex.publicKey, quoteMint: w.mint.publicKey, percolatorProgram: w.programs.percolator, cooldownSlots: cooldown, withdrawDelaySlots: delay, poolKind: no })]).must();
  return { w, kind, m, market: key.publicKey, key, pool, at: { market: key.publicKey, kind } };
}
export type P = ReturnType<typeof pooled>;
export const holder = (w: World, money = 1_000n * U): Holder => { const kp = Keypair.generate(); w.fund(kp.publicKey); return { kp, token: w.tokenAccount(kp.publicKey, money), receipt: Keypair.generate() }; };
export const own = (h: Holder) => ({ owner: h.kp.publicKey, receipt: h.receipt.publicKey });
export const put = async (p: P, h: Holder, amount: bigint, o: object = {}) =>
  p.w.send(await p.w.client.poolDeposit({ ...p.at, ...own(h), sourceToken: h.token, amount, ...o }), [h.kp, ...(p.w.exists(h.receipt.publicKey) ? [] : [h.receipt])]);
/** the money behind the pool after a loss or fees */
export const setMoney = (p: P, money: bigint, lent = 0n) => {
  const d = p.w.data(p.market), off = p.kind === "buffer" ? MktOff.buffer : MktOff.insurance, was = d.readBigUInt64LE(off), v = p.w.data(p.w.vault);
  d.writeBigUInt64LE(money, off); d.writeBigUInt64LE(lent, MktOff.insFronted); p.w.setData(p.market, p.w.programs.percolator, d);
  v.writeBigUInt64LE(v.readBigUInt64LE(64) + money - was, 64);
  const a = p.w.svm.getAccount(p.w.vault.toBase58() as never) as unknown as { programAddress: string }; p.w.setData(p.w.vault, new (p.market.constructor as typeof PublicKey)(a.programAddress), v);
};
export const kinds = (w: World): Record<string, LeanProgramKind> => ({ [w.programs.percolator.toBase58()]: "core", [w.programs.insuranceModule.toBase58()]: "insurance", [w.programs.propAmm.toBase58()]: "matcher", [w.programs.oracleAdapter.toBase58()]: "adapter" });
