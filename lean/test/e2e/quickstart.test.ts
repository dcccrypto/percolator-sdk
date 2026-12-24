/** The program in the README, run as it stands, on both kinds of market. */
import { describe, expect, it } from "vitest";
import { createAssociatedTokenAccountInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, Transaction, type Connection } from "@solana/web3.js";
import { PRICE, U } from "./world.js";
import { LaunchWorld, haveAddons, type Launched } from "./launch-world.js";
// @ts-expect-error a plain .mjs example without types
import { quickstart as run } from "../../examples/quickstart.mjs";

const quickstart = run as (c: Connection, manifest: unknown, wallet: Keypair, symbol: string, log: (s: string) => void) => Promise<{ amount: bigint }>;
const STACK = { launcher: "launcher", feedRelay: "feed_relay", pushFeed: "push_feed", riskController: "risk_controller" } as const;

/** the manifest a network publishes (percolator-lean-stack/1) */
const manifest = (w: LaunchWorld, x: Launched) => ({
  schema: "percolator-lean-stack/1", network: "local", coreRules: "rewrite-v1",
  programs: {
    ...Object.fromEntries(Object.entries({ percolator: w.programs.percolator, oracle_adapter: w.programs.oracleAdapter, insurance_module: w.programs.insuranceModule }).map(([k, id]) => [k, { id: id.toBase58() }])),
    ...Object.fromEntries(Object.entries(STACK).map(([k, name]) => [name, { id: w.addons[k as keyof typeof STACK].toBase58() }])),
  },
  singletons: { dex: w.dex.publicKey.toBase58(), quoteMint: w.mint.publicKey.toBase58(), launcherCfg: w.lcfg.publicKey.toBase58() },
  markets: { COIN: { market: x.market.toBase58(), marketId: x.id.toString() } },
});
/** a node that lands what it is sent, one slot and one new price later, as with a keeper that runs */
function node(w: LaunchWorld, x: Launched, price: () => bigint): Connection & { sent: number } {
  const c = Object.assign(w.connection(), { sent: 0 });
  return Object.assign(c, {
    sendRawTransaction: async (raw: Uint8Array) => { w.sendSigned(Transaction.from(raw)).must(); c.sent++; w.tick(x, price()); return "sig"; },
    confirmTransaction: async () => ({ context: { slot: 0 }, value: { err: null } }),
  });
}

describe.skipIf(!haveAddons)("examples/quickstart.mjs", () => {
  for (const kind of ["verified", "user"] as const) {
    it(`${kind} market: deposit, open, close, withdraw`, async () => {
      const w = new LaunchWorld(), x = kind === "verified" ? w.verified() : w.userMarket(), wallet = Keypair.generate(), me = wallet.publicKey, mint = w.mint.publicKey, ata = getAssociatedTokenAddressSync(mint, me);
      w.fund(me);
      w.send([createAssociatedTokenAccountInstruction(w.payer.publicKey, ata, me, mint), createMintToInstruction(mint, ata, w.admin.publicKey, 100n * U)], [w.admin]).must();
      const lines: string[] = [], conn = node(w, x, () => PRICE), { amount } = await quickstart(conn, manifest(w, x), wallet, "COIN", (s) => lines.push(s));
      expect(conn.sent).toBe(4);
      expect(lines[1]).toMatch(/^open: long .* contracts, worth (19\.9|20)/);
      // it pays the spread and the fee of the way in, nothing on the way out
      expect(w.tokens(ata)).toBe(amount);
      expect(amount).toBeLessThan(100n * U);
      expect(amount).toBeGreaterThan(99n * U + U / 2n);
    });
  }
});
