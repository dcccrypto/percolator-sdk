/** what the rows of r40 share: a seat on either kind of market, and the single steps of a close without the price servers */
import { Keypair, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { CompanionClient, LeanClient, companionsFromManifest, deploymentFromManifest } from "../../../src/index.js";
import { PRICE, U, buy, companions, po, seated, setUp, type S } from "./r7-kit.js";
export const kinds = ["verified", "user"] as const, sides = [["a long", true], ["a short", false]] as const;
export const other = async (s: S, long: boolean, qty: bigint, money = 200n) => {
  const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const ata = s.w.tokenAccount(me, money * U), u = await seated({ ...s, wallet, me, ata } as S);
  if (money > 100n) s.w.send(await s.w.client.deposit({ portfolio: u.account, depositor: me, sourceToken: ata, amount: (money - 100n) * U }), [wallet]).must();
  s.desk.price = s.w.mark(s.x); const r = await u.servers.send(s.conn, { wallet: me, key: wallet, buys: long, qty, worst: long ? PRICE * 2n : 1n }); if (!r.filled) throw new Error(`other: ${r.code}`); return { ...u, wallet, me };
};
export const world = async (kind: "verified" | "user", long?: boolean, flat = false, qty = buy.qty) => {
  const s = setUp(kind), { w, x, conn } = s, t = await seated(s), client = new LeanClient(conn, deploymentFromManifest(s.manifest)), addons = new CompanionClient(conn, companionsFromManifest(s.manifest)), pool = (await addons.getRiskPool(x.market, client.coreKeys))!;
  const order = (o: Partial<Parameters<typeof t.servers.send>[1]>) => t.servers.send(conn, { wallet: s.me, key: s.wallet, buys: true, qty, worst: o.buys === false ? 1n : PRICE * 2n, ...o });
  if (long !== undefined) { const r = await order({ buys: long }); if (!r.filled) throw new Error(`open: ${r.code}`); if (flat) await other(s, !long, qty); }
  const { address } = await t.seat(), mine = { seat: address, signer: s.me }, { relayCfg, feed: price } = pool.feedProof!;
  const ask = (o: { qty?: bigint; worst?: bigint } = {}) => w.send([po.askClose(pool, { ...mine, qty: po.ALL, worst: (long ?? true) ? 1n : PRICE * 9n, ...o })], [s.wallet]), drop = () => w.send([po.dropClose(pool, mine)], [s.wallet]);
  /** the fill as a keeper sends it: `fresh` for each account that holds a position, by `getPositions` */
  const settle = async () => { const ixs: TransactionInstruction[] = []; for (const p of [t.account, pool.lpPortfolio]) if ((await client.getPositions(p)).length) ixs.push(po.fresh(pool, p)); return w.send([...ixs, po.settleClose(pool, { seat: address, portfolio: t.account, relayCfg, price })]); };
  const post = (px = PRICE, slots = 5n) => { w.warp(slots); w.post(x, px); }, places = () => w.portfolio(t.account).legs.length > 0;
  const until = async (n: number, px = PRICE) => { for (let i = 0; i < n && t.size(); i++) { post(px); await settle(); } return t.size(); };
  const take = async (amount: bigint, holds = places()) => w.send(po.seatWithdraw(pool, { ...(await client.vaultAccounts()), wallet: s.me, portfolio: t.account, holds, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount }), [s.wallet]);
  const found = async () => (await po.findSeats(conn, addons.programs.riskController!, s.me))[0];
  const exit = (holderPortfolio = t.account, holderOwner = address) => companions.riskExit.buildExit(conn, { ...pool, holderPortfolio, holderOwner });
  return { s, w, x, t, conn, client, addons, pool, order, mine, ask, drop, settle, post, until, take, found, exit, places };
};
export const stale = (a: Awaited<ReturnType<typeof world>>) => a.w.warp(a.w.market(a.x.market).maxStaleness + 10n);
export { PRICE, U, buy, companions, po };
