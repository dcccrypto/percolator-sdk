/** the README's quickstart on an RPC address with several nodes behind it, one of which is a block late for one read */
import { expect, it } from "vitest";
import { Keypair, SYSVAR_CLOCK_PUBKEY, Transaction, type PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { LaunchWorld } from "../launch-world.js";
import { PRICE, U } from "../world.js";
// @ts-expect-error plain js
import { quickstart } from "../older-pool.mjs";
for (const late of [false, true]) it(`Q1 ${late ? "one late answer" : "control"}: "closed" is only said when it is closed`, async () => {
  const w = new LaunchWorld(), x = w.userMarket(), wallet = Keypair.generate(), me = wallet.publicKey, mint = w.mint.publicKey, ata = getAssociatedTokenAddressSync(mint, me), core = w.programs.percolator, rc = w.addons.riskController;
  w.fund(me); w.send([createAssociatedTokenAccountInstruction(w.payer.publicKey, ata, me, mint), createMintToInstruction(mint, ata, w.admin.publicKey, 100n * U)], [w.admin]).must();
  const base = w.connection(), live = base.getMultipleAccountsInfo.bind(base) as (k: PublicKey[]) => Promise<any[]>; let sent = 0, old: Map<string, any> | null = null, staleReads = 0;
  const conn = Object.assign(w.connection(), {
    getMultipleAccountsInfo: async (keys: PublicKey[]) => {
      const now = await live(keys);
      if (!late || sent !== 2 || !/buildExit/.test(new Error().stack ?? "")) return now;
      staleReads++; return keys.map((k, i) => old!.get(k.toBase58()) ?? (now[i]?.owner.equals(rc) || now[i]?.owner.equals(core) ? null : now[i]));
    },
    sendRawTransaction: async (raw: Uint8Array) => {
      if (sent === 1) { old = new Map(); for (const p of [core, rc]) for (const r of await base.getProgramAccounts(p, { filters: [] })) old.set(r.pubkey.toBase58(), (await live([r.pubkey]))[0]); old.set(SYSVAR_CLOCK_PUBKEY.toBase58(), (await live([SYSVAR_CLOCK_PUBKEY]))[0]); }
      w.sendSigned(Transaction.from(raw)).must(); sent++; w.tick(x, PRICE); return "sig";
    },
    getSignatureStatuses: async () => ({ context: { slot: Number(w.slot) }, value: [{ slot: Number(w.slot), confirmations: 1, err: null, confirmationStatus: "confirmed" }] }),
  });
  const id = (k: PublicKey) => k.toBase58(), man = {
    schema: "percolator-lean-stack/1", network: "local", coreRules: "rewrite-v1", mint: id(mint), dex: id(w.dex.publicKey),
    programs: { percolator: { id: id(core) }, oracle_adapter: { id: id(w.programs.oracleAdapter) }, insurance_module: { id: id(w.programs.insuranceModule) }, launcher: { id: id(w.addons.launcher) }, feed_relay: { id: id(w.addons.feedRelay) }, push_feed: { id: id(w.addons.pushFeed) }, risk_controller: { id: id(rc) } },
    singletons: { dex: id(w.dex.publicKey), quoteMint: id(mint), launcherCfg: id(w.lcfg.publicKey) }, markets: { COIN: { market: id(x.market), marketId: x.id.toString() } },
  };
  const lines: string[] = []; let err: string | null = null, r: any = null; try { r = await quickstart(conn as never, man, wallet, "COIN", (s: string) => lines.push(s)); } catch (e) { err = String((e as Error).message); }
  const acct = r && w.exists(r.account) ? w.portfolio(r.account).legs.map((l) => [l.sideName, l.rawBasis]) : null;
  console.log("Q1", { late, staleReads, sent, lines, err: err?.slice(0, 300), stillOpen: acct, wallet: w.tokens(ata) });
  expect(err !== null || (acct ?? []).length === 0).toBe(true);
});
