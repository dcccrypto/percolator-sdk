/** set-up shared by the r7 rows: a pool of signed orders, a wallet with 100 USDC, three price servers, a node */
import { vi } from "vitest";
import { Keypair, Transaction, type Connection, type PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PRICE as ROUND, U } from "../world.js";
import { LaunchWorld, ORDERS_DIR } from "../launch-world.js";
import { OrderDesk } from "../order-desk.js";
import { stackManifest } from "../manifest.js";
// @ts-expect-error a tool of the tests: a whole trade with the order servers
import { quickstart as example } from "../quick.mjs";
// @ts-expect-error a tool of the tests: the example, and behind it the way out with the plain calls when the price servers are away
import { quickstart as run } from "../alone.mjs";
import { companions } from "../../../src/index.js";
export { U, companions };
export const po = companions.poolOrders, PRICE = ROUND + 37n;
const quickstart = run as (c: Connection, manifest: unknown, wallet: Keypair, symbol: string, log: (s: string) => void, wait?: number) => Promise<{ account: PublicKey; amount: bigint }>;
export function setUp(kind: "verified" | "user" = "user", dir = ORDERS_DIR, before = (_: LaunchWorld) => {}) {
  const w = new LaunchWorld(undefined, dir); before(w); const x = kind === "verified" ? w.verified() : w.userMarket(), wallet = Keypair.generate(), me = wallet.publicKey, mint = w.mint.publicKey, ata = getAssociatedTokenAddressSync(mint, me);
  w.fund(me);
  w.send([createAssociatedTokenAccountInstruction(w.payer.publicKey, ata, me, mint), createMintToInstruction(mint, ata, w.admin.publicKey, 100n * U)], [w.admin]).must();
  for (let i = 0; i < 5; i++) w.tick(x, PRICE);
  const desk = new OrderDesk(w, x), lines: string[] = [], sent: Transaction[] = [];
  desk.price = PRICE;
  const conn = desk.node(Object.assign(w.connection(), {
    sendRawTransaction: async (raw: Uint8Array) => { const tx = Transaction.from(raw); w.sendSigned(tx).must(); sent.push(tx); if (w.exists(x.market) && w.market(x.market).status === 0) w.tick(x, w.mark(x)); return "sig"; },
    getSignatureStatuses: async () => ({ context: { slot: Number(w.slot) }, value: [{ slot: Number(w.slot), confirmations: 1, err: null, confirmationStatus: "confirmed" }] }),
  }) as unknown as Connection);
  vi.stubGlobal("WebSocket", class { constructor(url: string) { return desk.make(url) as never; } });
  const manifest = { ...stackManifest(w, { COIN: x }), orderServers: desk.urls }, /** one look, without waiting for a close that is asked on the chain, unless told; null: as long as a user who runs it */ go = (wait: number | null = 0) => quickstart(conn, manifest, wallet, "COIN", (s) => lines.push(s), wait ?? undefined), /** the same without the plain calls: quick.mjs */ quick = () => (example as typeof quickstart)(conn, manifest, wallet, "COIN", (s) => lines.push(s));
  return { w, x, wallet, me, ata, desk, conn, lines, sent, manifest, go, quick };
}
export type S = ReturnType<typeof setUp>;
/** the pushers stand still from here on: what lands moves the clock and brings no new price. Gives back what makes one price by hand */
export const still = (s: S) => { const post = s.w.tick.bind(s.w); s.w.tick = ((_: unknown, __: unknown, slots = 2n) => s.w.warp(slots)) as never; return post; };
/** how many wishes to close the user has written */
export const asks = (s: S) => s.sent.flatMap((x) => x.instructions).filter((x) => x.programId.equals(s.x.keys.program) && x.data[0] === 15).length;
export async function seated(s: S, key?: PublicKey, keyEnd?: bigint) {
  const account = Keypair.generate(), core = s.w.client;
  s.w.send([...po.newSeatIxs(s.x.keys, { wallet: s.me, portfolio: account.publicKey, key, keyEnd }),
    ...(await core.deposit({ portfolio: account.publicKey, depositor: s.me, sourceToken: s.ata, amount: 100n * U }))], [s.wallet, account]).must();
  const servers = await po.OrderServers.connect(s.desk.urls, s.x.keys, s.desk.make);
  return { account: account.publicKey, servers, seat: async () => (await po.readSeat(s.conn, s.x.keys, s.me))!, size: () => s.w.portfolio(account.publicKey).legs.find((l) => l.side !== 0)?.rawBasis ?? 0n };
}
export const buy = { buys: true, qty: U / 5n, worst: (PRICE * 103n) / 100n };
export const failed = (p: Promise<unknown>) => p.then(() => "it went through", (e: Error) => e.message);
export const idOf = (m: Record<string, string>) => { const o = po.parseOrder(Buffer.from(m.order, "base64")); return `${o.seat.toBase58()}/${o.seq}`; };
