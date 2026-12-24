/**
 * The launched stack on a local RPC node, for trying the README's quickstart as a newcomer would, with real blocks and a real connection.
 *   surfpool start --no-tui --no-deploy --offline --no-studio -p 25900 -w 25901
 *   LEAN_ELF_DIR=.. LEAN_ADDON_ELF_DIR=.. npx tsx test/localnet.ts http://127.0.0.1:25900 OUTDIR
 * It makes one verified market (PYTH) and one user market (COIN) in LiteSVM, copies all accounts to the node, writes OUTDIR/manifest.json and
 * OUTDIR/wallet.json (SOL and 1,000 of the test money), and then is the keeper: new prices and cranks until it is stopped.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { address } from "@solana/kit";
import { createAssociatedTokenAccountInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, type TransactionInstruction } from "@solana/web3.js";
import { sendIxs } from "../src/index.js";
import { policyTagOf, post } from "../src/companions/pushfeed.js";
import { LaunchWorld, type Launched } from "./e2e/launch-world.js";
import { stackManifest } from "./e2e/manifest.js";
import { PRICE, U } from "./e2e/world.js";

const [rpc, out] = process.argv.slice(2), conn = new Connection(rpc, "confirmed");
const call = async (method: string, params: unknown[]) => {
  const r = (await (await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()) as { error?: unknown };
  if (r.error) throw new Error(`${method}: ${JSON.stringify(r.error)}`);
};
const slot = await conn.getSlot("confirmed"), time = (await conn.getBlockTime(slot))!;
const w = new LaunchWorld({ slot: BigInt(slot), time: BigInt(time) }), markets = { PYTH: w.verified(), COIN: w.userMarket() };
const wallet = Keypair.generate(), mint = w.mint.publicKey, ata = getAssociatedTokenAddressSync(mint, wallet.publicKey);
w.fund(wallet.publicKey);
w.send([createAssociatedTokenAccountInstruction(w.payer.publicKey, ata, wallet.publicKey, mint), createMintToInstruction(mint, ata, w.admin.publicKey, 1_000n * U)], [w.admin]).must();

const OWNERS = ["11111111111111111111111111111111", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "BPFLoaderUpgradeab1e11111111111111111111111", ...Object.values(w.programs).map(String), ...Object.values(w.addons).map(String),
  w.sourceOwner.toBase58()];
const rows = OWNERS.flatMap((o) => w.svm.getProgramAccounts(address(o)));
rows.sort((a, b) => Number(a.executable) - Number(b.executable)); // a program's code before the program
for (const a of rows)
  await call("surfnet_setAccount", [a.address, { lamports: Number(a.lamports), owner: a.programAddress, executable: a.executable, data: Buffer.from(a.data).toString("hex"), rentEpoch: 0 }]);

mkdirSync(out, { recursive: true });
writeFileSync(`${out}/manifest.json`, JSON.stringify(stackManifest(w, markets), null, 1));
writeFileSync(`${out}/wallet.json`, JSON.stringify([...wallet.secretKey]), { mode: 0o600 });
console.log(`${rows.length} accounts copied; ${out}/manifest.json, ${out}/wallet.json`);

const pyth = async (x: Launched, price: bigint) => {
  const s = await conn.getSlot("confirmed"), t = await conn.getBlockTime(s), d = w.data(x.source);
  d.writeBigInt64LE(price, 73); d.writeBigInt64LE(BigInt(t!), 93); d.writeBigUInt64LE(BigInt(s), 125);
  await call("surfnet_setAccount", [x.source.toBase58(), { data: d.toString("hex") }]);
};
const pushed = async (x: Launched, price: bigint): Promise<TransactionInstruction[]> => {
  const s = await conn.getSlot("confirmed"), pubTime = BigInt((await conn.getBlockTime(s))!);
  return w.pushers.map((k, i) => post(w.addons.pushFeed, { pusher: k.publicKey, set: w.set.publicKey, keyIdx: i, entries: [{ feed: x.source, price, conf: 0n, pubTime, policyTag: policyTagOf(Buffer.alloc(32, 7)) }] }));
};
for (let i = 0; ; i++) {
  const price = PRICE + (BigInt(i % 7) * PRICE) / 10_000n;
  try {
    await pyth(markets.PYTH, price);
    await sendIxs(conn, w.payer, [w.crankIx(markets.PYTH)]);
    await sendIxs(conn, w.payer, [...(await pushed(markets.COIN, price)), w.crankIx(markets.COIN)], w.pushers);
    if (i % 20 === 0) console.log(`round ${i}: price ${price}`);
  } catch (e) { console.log(`round ${i}: ${(e as Error).message.slice(0, 200)}`); }
  await new Promise((r) => setTimeout(r, 1_500));
}
