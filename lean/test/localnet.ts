/**
 * The launched stack on a local validator, for trying the README's quickstart as a newcomer would: real blocks, a real connection, real price servers.
 *   LEAN_ELF_DIR=.. LEAN_ORDERS_ELF_DIR=.. VAL=solana-test-validator npx tsx test/localnet.ts 25900 OUTDIR
 *   for i in 0 1 2: CFG=OUTDIR/server$i.json, percolator-lean/companions/orders-server/server.ts
 * It makes a user market (COIN) with a pool in LiteSVM, starts the validator (ports from the first argument on) with all its accounts, writes OUTDIR/manifest.json,
 * OUTDIR/wallet.json (SOL and 1,000 of the test money) and a config for each price server, and then is the keeper and the servers' price feed until it is stopped.
 */
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { address, lamports } from "@solana/kit";
import { createAssociatedTokenAccountInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair } from "@solana/web3.js";
import { sendIxs } from "../src/index.js";
import { deriveRelayRoot } from "../src/companions/feedrelay.js";
import { policyTagOf, post } from "../src/companions/pushfeed.js";
import { LaunchWorld, ORDERS_DIR } from "./e2e/launch-world.js";
import { stackManifest } from "./e2e/manifest.js";
import { PRICE, U } from "./e2e/world.js";

const port = Number(process.argv[2]), out = process.argv[3], local = (n: number, scheme = "ws") => `${scheme}://127.0.0.1:${port + n}`, now = () => BigInt(Math.floor(Date.now() / 1000));
// the validator starts its clock now and adds 400 ms for each slot that it skips: few of them, or it is far ahead of the servers, which then do not start
const w = new LaunchWorld({ slot: 1n, time: now() - 600n }, ORDERS_DIR), COIN = w.userMarket();
const wallet = Keypair.generate(), mint = w.mint.publicKey, ata = getAssociatedTokenAddressSync(mint, wallet.publicKey), rich = (k: Keypair) => w.svm.airdrop(address(k.publicKey.toBase58()), lamports(10_000_000_000n));
[wallet, ...w.pushers].forEach(rich);
w.send([createAssociatedTokenAccountInstruction(w.payer.publicKey, ata, wallet.publicKey, mint), createMintToInstruction(mint, ata, w.admin.publicKey, 1_000n * U)], [w.admin]).must();

rmSync(out, { recursive: true, force: true }); mkdirSync(`${out}/accounts`, { recursive: true });
const secret = (name: string, k: Keypair) => writeFileSync(`${out}/${name}.json`, JSON.stringify([...k.secretKey]), { mode: 0o600 });
const OWNERS = ["11111111111111111111111111111111", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "BPFLoaderUpgradeab1e11111111111111111111111", ...Object.values(w.programs).map(String), ...Object.values(w.addons).map(String)];
for (const a of OWNERS.flatMap((o) => w.svm.getProgramAccounts(address(o)))) {
  const data = Buffer.from(a.data);
  if (a.programAddress === OWNERS[2] && data[0] === 3) data.writeBigUInt64LE(0n, 4); // LiteSVM deploys at a slot of the far future: a validator would not run it
  writeFileSync(`${out}/accounts/${a.address}.json`, JSON.stringify({ pubkey: a.address, account: { lamports: Number(a.lamports), data: [data.toString("base64"), "base64"], owner: a.programAddress, executable: a.executable, rentEpoch: 0, space: data.length } }));
}
writeFileSync(`${out}/manifest.json`, JSON.stringify({ ...stackManifest(w, { COIN }), orderServers: [2, 3, 4].map((n) => local(n)) }, null, 1));
secret("wallet", wallet);
const { feedProof: _, ...pool } = COIN.keys;
writeFileSync(`${out}/markets.json`, JSON.stringify([{ pool, relayCfg: COIN.relayCfg, relayRoot: deriveRelayRoot(w.addons.feedRelay)[0], pusherSet: w.set.publicKey, capUsd: `${1_000_000n * U}`, minUsd: `${U}` }]));
w.pushers.forEach((k, i) => {
  secret(`key${i}`, k);
  writeFileSync(`${out}/server${i}.json`, JSON.stringify({ idx: i, port: port + 2 + i, peers: [2, 3, 4].map((n) => local(n)), rpc: local(0, "http"), wss: local(1), feed: local(5, "http"), keys: w.pushers.map((p) => p.publicKey), keyFile: `${out}/key${i}.json`, markets: `${out}/markets.json` }));
});

const chain = spawn(process.env.VAL ?? "solana-test-validator", ["--reset", "--quiet", "--ledger", `${out}/ledger`, "--rpc-port", `${port}`, "--faucet-port", `${port + 6}`, "--gossip-port", `${port + 7}`, "--dynamic-port-range", `${port + 10}-${port + 45}`,
  "--bind-address", "127.0.0.1", "--warp-slot", `${w.slot + 2n}`, "--account-dir", `${out}/accounts`], { stdio: "ignore" });
chain.on("exit", (code) => { console.log(`the validator ended: ${code}`); process.exit(1); });
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => { chain.removeAllListeners(); chain.kill(); process.exit(0); });

/** the servers' price feed: a line for every new price */
const readers = new Set<ServerResponse>(); let price = PRICE;
createServer((q, r) => { if (!q.url?.startsWith("/ticks")) return void r.end(); readers.add(r); r.on("close", () => readers.delete(r)); }).listen(port + 5, "127.0.0.1");
setInterval(() => { for (const r of readers) r.write(`${JSON.stringify({ m: COIN.keys.cfg, px: `${price}`, at: Date.now() })}\n`); }, 300);

const conn = new Connection(local(0, "http"), "confirmed");
for (let i = 0; ; i++) {
  price = PRICE + (BigInt(i % 7) * PRICE) / 10_000n;
  try {
    const pubTime = BigInt((await conn.getBlockTime(await conn.getSlot("confirmed")))!), entry = { feed: COIN.source, price, conf: 0n, pubTime, policyTag: policyTagOf(Buffer.alloc(32, 7)) };
    await sendIxs(conn, w.payer, [...w.pushers.map((k, idx) => post(w.addons.pushFeed, { pusher: k.publicKey, set: w.set.publicKey, keyIdx: idx, entries: [entry] })), w.crankIx(COIN)], w.pushers);
    if (i % 20 === 0) console.log(`round ${i}: price ${price}`);
  } catch (e) { console.log(`round ${i}: ${(e as Error).message.slice(0, 200)}`); }
  await new Promise((r) => setTimeout(r, 1_500));
}
