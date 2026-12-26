/** The program in the README, run as it stands, on both kinds of market. */
import { describe, expect, it } from "vitest";
import { createAssociatedTokenAccountInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, Transaction, type Connection } from "@solana/web3.js";
import { PRICE as ROUND, U } from "./world.js";
import { LaunchWorld, haveAddons, type Launched } from "./launch-world.js";
import { stackManifest } from "./manifest.js";
// @ts-expect-error a plain .mjs example without types
import { quickstart as run } from "./older-pool.mjs";
// @ts-expect-error the same
import { stake } from "../../examples/pool.mjs";
import { LeanClient, deploymentFromManifest } from "../../src/index.js";

/** no round number: the pool rounds its price up */
const PRICE = ROUND + 37n;
const quickstart = run as (c: Connection, manifest: unknown, wallet: Keypair, symbol: string, log: (s: string) => void) => Promise<{ amount: bigint }>;
/** a node that lands what it is sent, one slot and one new price later, as with a keeper that runs */
function node(w: LaunchWorld, x: Launched, price: () => bigint): Connection & { sent: number } {
  const c = Object.assign(w.connection(), { sent: 0 });
  return Object.assign(c, {
    sendRawTransaction: async (raw: Uint8Array) => { w.sendSigned(Transaction.from(raw)).must(); c.sent++; w.tick(x, price()); return "sig"; },
    getSignatureStatuses: async () => ({ context: { slot: Number(w.slot) }, value: [{ slot: Number(w.slot), confirmations: 1, err: null, confirmationStatus: "confirmed" }] }),
  });
}

describe.skipIf(!haveAddons)("examples/quickstart.mjs", () => {
  for (const kind of ["verified", "user"] as const) {
    it(`${kind} market: deposit, open, close, withdraw`, async () => {
      const w = new LaunchWorld(), x = kind === "verified" ? w.verified() : w.userMarket(), wallet = Keypair.generate(), me = wallet.publicKey, mint = w.mint.publicKey, ata = getAssociatedTokenAddressSync(mint, me);
      w.fund(me);
      w.send([createAssociatedTokenAccountInstruction(w.payer.publicKey, ata, me, mint), createMintToInstruction(mint, ata, w.admin.publicKey, 100n * U)], [w.admin]).must();
      for (let i = 0; i < 5; i++) w.tick(x, PRICE);
      const lines: string[] = [], conn = node(w, x, () => PRICE), { amount } = await quickstart(conn, stackManifest(w, { COIN: x }), wallet, "COIN", (s) => lines.push(s));
      expect(conn.sent).toBe(4);
      expect(lines[1]).toMatch(/^buying .*the pool asks at most [\d.]+ % on top, the worst price taken is/);
      expect(lines[3]).toMatch(/^open: long .* contracts, worth (19\.9|20)/);
      // it pays the spread and the fee of the way in, nothing on the way out
      expect(w.tokens(ata)).toBe(amount);
      expect(amount).toBeLessThan(100n * U);
      expect(amount).toBeGreaterThan(99n * U + U / 2n);
      // the pool behind the market, with the same wallet
      const samples = Object.assign(conn, { getRecentPerformanceSamples: async () => [{ numSlots: 150, samplePeriodSecs: 60 }] }), client = new LeanClient(samples, deploymentFromManifest(stackManifest(w, { COIN: x })));
      const receipt = await stake(samples, client, wallet, "COIN", (s: string) => lines.push(s));
      expect(lines.at(-1)).toMatch(/^worth 4\.99\d* USDC, to be taken in \d+ (s|min|h)$/);
      const s = await client.getStake(receipt); w.warp((s.request!.unlockSlot > s.cooldownUntil ? s.request!.unlockSlot : s.cooldownUntil) - w.slot);
      w.send(await client.poolWithdraw({ receipt, owner: me, destToken: ata }), [wallet]).must(); w.send(await client.poolClose({ receipt, owner: me }), [wallet]).must();
      expect(amount - w.tokens(ata)).toBeLessThan(2_000n);
    });
  }
});
