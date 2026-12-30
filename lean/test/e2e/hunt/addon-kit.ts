import { Keypair, PublicKey, Transaction, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { U, PRICE, type Trader } from "../world.js";
import { LaunchWorld, type Launched } from "../launch-world.js";
import { companions, trade } from "../../../src/index.js";
export { U, PRICE, LaunchWorld, type Launched, type Trader };
export const { riskController: rc, riskExit, riskExitFallback } = companions;
export const people = async (w: LaunchWorld, n: number, each = 20_000n * U) => { const out: Trader[] = []; for (let i = 0; i < n; i++) out.push(await w.trader(each)); return out; };
export const order = (w: LaunchWorld, x: Launched, t: Trader, buys: boolean, qty: bigint, limitPx: companions.riskController.LimitPx = rc.NO_LIMIT, o = {}) => riskExit.buildTrade(w.connection(), { ...x.keys, takerPortfolio: t.portfolio, takerOwner: t.kp.publicKey, buys, qty, limitPx, ...o });
export const gate = (w: LaunchWorld, x: Launched, o?: { takerPortfolio: PublicKey; buys: boolean; qty: bigint }) => riskExit.priceGate(w.connection(), { ...x.keys, feedProof: x.keys.feedProof! }, o);
export const exit = (w: LaunchWorld, x: Launched, t: Trader, qty?: bigint, o: Partial<companions.riskExit.ExitCtx> = {}) => riskExit.buildExit(w.connection(), { ...x.keys, holderPortfolio: t.portfolio, holderOwner: t.kp.publicKey, ...o }, qty);
export const send = (w: LaunchWorld, ixs: TransactionInstruction[], t: Trader) => w.send(ixs, ixs.some((ix) => ix.keys.some((k) => k.isSigner && k.pubkey.equals(t.kp.publicKey))) ? [t.kp] : []);
export const p2p = (w: LaunchWorld, market: PublicKey, buyer: Trader, seller: Trader, qty: bigint, held: PublicKey[] = []) =>
  w.send([trade(w.programs.percolator, { dex: w.dex.publicKey, buyerPortfolio: buyer.portfolio, sellerPortfolio: seller.portfolio, buyer: buyer.kp.publicKey, seller: seller.kp.publicKey, orders: [...held.map((market) => ({ market, qty: 0n })), { market, qty }] })], [buyer.kp, seller.kp]).must();
export const leg = (w: LaunchWorld, t: Trader, market: PublicKey) => w.portfolio(t.portfolio).legs.find((l) => l.market.equals(market) && l.side !== 0);
const STACK = { launcher: "launcher", feedRelay: "feed_relay", pushFeed: "push_feed", riskController: "risk_controller" } as const;
export const manifest = (w: LaunchWorld, x: Launched) => ({
  schema: "percolator-lean-stack/1", network: "local", coreRules: "rewrite-v1",
  programs: {
    ...Object.fromEntries(Object.entries({ percolator: w.programs.percolator, oracle_adapter: w.programs.oracleAdapter, insurance_module: w.programs.insuranceModule }).map(([k, id]) => [k, { id: id.toBase58() }])),
    ...Object.fromEntries(Object.entries(STACK).map(([k, name]) => [name, { id: w.addons[k as keyof typeof STACK].toBase58() }])),
  },
  singletons: { dex: w.dex.publicKey.toBase58(), quoteMint: w.mint.publicKey.toBase58(), launcherCfg: w.lcfg.publicKey.toBase58() },
  markets: { COIN: { market: x.market.toBase58(), marketId: x.id.toString() } },
});
export function node(w: LaunchWorld, x: Launched, price: () => bigint): Connection & { sent: number } {
  const c = Object.assign(w.connection(), { sent: 0 });
  return Object.assign(c, {
    sendRawTransaction: async (raw: Uint8Array) => { w.sendSigned(Transaction.from(raw)).must(); c.sent++; w.tick(x, price()); return "sig"; },
    getSignatureStatuses: async () => ({ context: { slot: Number(w.slot) }, value: [{ slot: Number(w.slot), confirmations: 1, err: null, confirmationStatus: "confirmed" }] }),
  });
}
export function newcomer(w: LaunchWorld, money = 100n * U) {
  const wallet = Keypair.generate(), me = wallet.publicKey, mint = w.mint.publicKey, ata = getAssociatedTokenAddressSync(mint, me);
  w.fund(me);
  w.send([createAssociatedTokenAccountInstruction(w.payer.publicKey, ata, me, mint), createMintToInstruction(mint, ata, w.admin.publicKey, money)], [w.admin]).must();
  return { wallet, ata };
}
