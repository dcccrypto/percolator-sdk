/** Creating the accounts the programs expect: exact size, owned by the program, zeroed, and the new key signs. */
import { PublicKey, SystemProgram, TransactionInstruction, type Connection } from "@solana/web3.js";
import { DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, ADAPTER_CFG_SIZE, MODULE_INS_RECEIPT_SIZE, PROPAMM_CTX_SIZE } from "./constants.js";
import { initDex, createMarket, initPortfolio, type MarketTerms } from "./ix.js";
import { inTime } from "./wait.js";

/** rent-exempt lamports for an account of `size` bytes at the network's standard rate */
export const rentExempt = (size: number): number => (128 + size) * 6_960;

/** the same as the node says it. One that names more than twice the known rate is wrong, and the money would go into the account */
export async function rentAt(conn: Pick<Connection, "getMinimumBalanceForRentExemption">, size: number): Promise<number> {
  const n = await inTime(conn.getMinimumBalanceForRentExemption(size)), known = rentExempt(size);
  if (!(n >= 0 && n <= 2 * known)) throw new Error(`the node says that an account of ${size} bytes costs ${n} lamports, and ${known} is the known price: ask another node`);
  return n;
}

export const createProgramAccount = (a: { payer: PublicKey; account: PublicKey; programId: PublicKey; space: number; lamports?: number }): TransactionInstruction =>
  SystemProgram.createAccount({ fromPubkey: a.payer, newAccountPubkey: a.account, lamports: a.lamports ?? rentExempt(a.space), space: a.space, programId: a.programId });

export const createDexIxs = (core: PublicKey, a: { dex: PublicKey; payer: PublicKey; mint: PublicKey; allowFreeze?: boolean; lamports?: number }) =>
  [createProgramAccount({ payer: a.payer, account: a.dex, programId: core, space: DEX_SIZE, lamports: a.lamports }), initDex(core, a)];
export const createMarketIxs = (core: PublicKey, a: { dex: PublicKey; payer: PublicKey; market: PublicKey; mint: PublicKey; oracleAuth: PublicKey; terms: MarketTerms; lamports?: number }) =>
  [createProgramAccount({ payer: a.payer, account: a.market, programId: core, space: MARKET_SIZE, lamports: a.lamports }), createMarket(core, a)];
export const createPortfolioIxs = (core: PublicKey, a: { dex: PublicKey; portfolio: PublicKey; owner: PublicKey; payer?: PublicKey; lamports?: number }) =>
  [createProgramAccount({ payer: a.payer ?? a.owner, account: a.portfolio, programId: core, space: PORTFOLIO_SIZE, lamports: a.lamports }), initPortfolio(core, a)];
export const createAdapterAccount = (adapter: PublicKey, a: { payer: PublicKey; cfg: PublicKey; lamports?: number }) =>
  createProgramAccount({ payer: a.payer, account: a.cfg, programId: adapter, space: ADAPTER_CFG_SIZE, lamports: a.lamports });
export const createInsReceiptAccount = (module: PublicKey, a: { payer: PublicKey; receipt: PublicKey; lamports?: number }) =>
  createProgramAccount({ payer: a.payer, account: a.receipt, programId: module, space: MODULE_INS_RECEIPT_SIZE, lamports: a.lamports });
export const createPropAmmAccount = (propAmm: PublicKey, a: { payer: PublicKey; ctx: PublicKey; lamports?: number }) =>
  createProgramAccount({ payer: a.payer, account: a.ctx, programId: propAmm, space: PROPAMM_CTX_SIZE, lamports: a.lamports });
