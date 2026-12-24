/** What a buyer of a position NFT is told, on the real programs. LEAN_ADDON_ELF_DIR names the folder with position_custody.so. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { address, lamports } from "@solana/kit";
import { Keypair, PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { World, haveElfs, PRICE, U, type TestMarket } from "./world.js";
import {
  CompanionClient, type CompanionDeployment, buildSaleOffer, closeMarket, companions, decodeSaleOffer, encodeSaleOffer, freshMintNftAccounts, inspectSaleOffer, planMintNft, resolveMarket, startWindDown, trustedMarketAuths,
} from "../../src/index.js";

const SO = join(process.env.LEAN_ADDON_ELF_DIR ?? "", "position_custody.so"), have = haveElfs && existsSync(SO);
const V = companions.positionCustody, LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

/** a seller with a long position in a market whose price key is his second key, and his signed offer at its full value. `holds` = what else that key holds there (or a third key, `other`);
 *  `before` runs before the offer is made */
async function offered(o: { insurance?: boolean; other?: "insuranceAuth" | "bufferAuth"; before?: (w: World) => void; price?: bigint } = {}) {
  const w = new World(), program = Keypair.generate().publicKey, at = (k: PublicKey) => address(k.toBase58());
  const official = w.addMarket("SOL"); // the deployment's own market
  const [seller, second, priceKey, buyer] = [0, 0, 0, 0].map(() => { const k = Keypair.generate(); w.fund(k.publicKey); return k; });
  w.svm.addProgramFromFile(at(program), SO);
  const pd = PublicKey.findProgramAddressSync([program.toBuffer()], LOADER)[0], d = w.data(pd);
  d[12] = 1; w.admin.publicKey.toBuffer().copy(d, 13);
  w.svm.setAccount({ address: at(pd), programAddress: at(LOADER), data: d, executable: false, lamports: lamports(w.lamportsOf(pd)), space: BigInt(d.length) });
  w.send([V.initConfig(program, { authority: w.admin.publicKey, percolator: w.programs.percolator, dex: w.dex.publicKey })], [w.admin]).must();

  const third = Keypair.generate().publicKey;
  const own = w.addMarket("OWN", { tradeFeeBps: 0n, insuranceAuth: o.insurance ? priceKey.publicKey : null, ...(o.other ? { [o.other]: third } : {}) }, 100n * U, undefined, priceKey);
  const acc = freshMintNftAccounts(), rent = (n: number) => Number(w.svm.minimumBalanceForRentExemption(BigInt(n)));
  const plan = planMintNft({ program, core: w.programs.percolator, dex: w.dex.publicKey, owner: seller.publicKey, accounts: acc, rent: { rec: rent(144), portfolio: rent(904), mint: rent(82), token: rent(165) } });
  w.send(plan.prepare.instructions, [seller, ...plan.prepare.signers]).must();
  w.send(plan.open.instructions, [seller, ...plan.open.signers]).must();
  w.send(await w.client.deposit({ portfolio: plan.portfolio, depositor: seller.publicKey, sourceToken: w.tokenAccount(seller.publicKey, 1_000n * U), amount: 1_000n * U }), [seller]).must();
  const other = await w.trader(1_000n * U);
  const flip = (side: 0 | 1) => w.send([V.trade(program, { rec: plan.rec, holder: seller.publicKey, holderTok: plan.holderTok, percolator: w.programs.percolator, custodyPda: plan.custodyPda },
    { dex: w.dex.publicKey, custodyPortfolio: plan.portfolio, otherPortfolio: other.portfolio, otherOwner: other.kp.publicKey, side, orders: [{ market: own.key, qty: 50n * U }] })], [seller, other.kp]).must();
  flip(0);

  const mint = w.mint.publicKey, quote = (o: PublicKey) => getAssociatedTokenAddressSync(mint, o);
  w.send([seller, buyer].map((k) => createAssociatedTokenAccountInstruction(w.payer.publicKey, quote(k.publicKey), k.publicKey, mint))).must();
  w.send([createMintToInstruction(mint, quote(buyer.publicKey), w.admin.publicKey, 2_000n * U)], [w.admin]).must();
  o.before?.(w);
  const conn = w.connection();
  const offer = await buildSaleOffer(conn, program, { rec: plan.rec, seller: seller.publicKey, sellerTok: plan.holderTok, buyer: buyer.publicKey, price: o.price ?? 1_000n * U, quoteMint: mint, quoteDecimals: 6 });
  offer.tx.partialSign(seller);
  const text = encodeSaleOffer(offer.tx, offer.lastValidBlockHeight);
  const inspect = (trustedOracleAuths?: PublicKey[], c = conn) =>
    inspectSaleOffer(c, program, text, buyer.publicKey, { percolator: w.programs.percolator, dex: w.dex.publicKey, quoteMint: mint, quoteDecimals: 6, trustedOracleAuths: trustedOracleAuths! });
  const verify = (trustedOracleAuths?: PublicKey[]) => new CompanionClient(conn, { programs: { positionCustody: program } } as unknown as CompanionDeployment).verifyPosition(plan.rec,
    { percolator: w.programs.percolator, dex: w.dex.publicKey, sellerTok: plan.holderTok, seller: seller.publicKey, trustedOracleAuths: trustedOracleAuths! });
  const trusted = (...ms: TestMarket[]) => trustedMarketAuths(conn, { percolator: w.programs.percolator, dex: w.dex.publicKey }, ms.map((m) => ({ market: m.key, marketId: m.id })));
  return { w, plan, conn, flip, official, own, priceKey, third, second, buyer, text, inspect, verify, trusted, quote };
}

describe.skipIf(!have)("the buyer of a position", () => {
  it("is told that nobody he trusts sets the price, whatever he leaves out", async () => {
    const x = await offered();
    for (const list of [undefined, [], await x.trusted(x.official)]) {
      const v = await x.inspect(list);
      expect(v.ok).toBe(false);
      expect(v.problems.join("\n")).toContain(`oracle authority ${x.priceKey.publicKey.toBase58()} is not trusted`);
      expect((await x.verify(list)).join("\n")).toContain(`oracle authority ${x.priceKey.publicKey.toBase58()} is not trusted`);
    }
  });
  it("is told the same of the market's insurance key", async () => {
    const x = await offered({ insurance: true });
    expect((await x.inspect()).problems.join("\n")).toContain(`insurance authority ${x.priceKey.publicKey.toBase58()} is not trusted`);
  });
  it.each([["insurance", "insuranceAuth"], ["buffer", "bufferAuth"]] as const)("is told of a stranger who holds only the %s key, and his trusted market brings all three keys", async (name, other) => {
    const x = await offered({ other }), all = await x.trusted(x.own), says = `${name} authority ${x.third.toBase58()} is not trusted`;
    expect((await x.inspect([x.priceKey.publicKey])).problems).toEqual([expect.stringContaining(says)]);
    expect(await x.verify([x.priceKey.publicKey])).toEqual([expect.stringContaining(says)]);
    expect(all.map(String).sort()).toEqual([x.priceKey.publicKey, x.third].map(String).sort());
    expect((await x.inspect(all)).ok).toBe(true);
  });
  it("is told when the price is too old to pay anything out", async () => {
    const x = await offered({ before: (w) => w.warp(w.market(w.markets[1].key).maxStaleness + 1n) }), list = await x.trusted(x.own), v = await x.inspect(list);
    expect(v.ok).toBe(false);
    expect(v.problems).toEqual([expect.stringMatching(/the price of market .* is too old/)]);
    expect(await x.verify(list)).toEqual(v.problems);
    x.w.price(x.own, 100n * U);
    x.w.warp(x.w.market(x.own.key).maxStaleness); // the oldest that Core still takes
    expect(await x.verify(list)).toEqual([]);
  });
  it("is told when anybody may take the position over", async () => {
    const at = async (usd: bigint, price: bigint) => { const x = await offered({ price, before: (w) => w.walkPrice(w.markets[1], usd * U) }); return x.inspect(await x.trusted(x.own)); };
    expect(await at(86n, 200n * U)).toMatchObject({ ok: true, problems: [], warnings: [] });
    expect((await at(84n, 150n * U)).problems).toEqual([expect.stringMatching(/anybody may take it over/)]);
    expect((await at(79n, 0n)).problems.join()).toMatch(/owes more than it has/);
  });
  it("gets no trusted keys from a market that was closed and made again, or is on another dex", async () => {
    const w = new World(), core = w.programs.percolator, kp = Keypair.generate(), sol = w.addMarket("SOL", { maxStaleness: 10n }, PRICE, kp), conn = w.connection(), dex = w.dex.publicKey;
    const manifest = Object.values(w.deployment().markets), read = () => trustedMarketAuths(conn, { percolator: core, dex }, manifest);
    expect((await read()).map(String)).toEqual([w.admin.publicKey.toBase58()]);
    await expect(trustedMarketAuths(conn, { percolator: core, dex: Keypair.generate().publicKey }, manifest)).rejects.toThrow(/another dex/);
    w.warp(30n);
    w.send([startWindDown(core, { market: sol.key }), resolveMarket(core, { market: sol.key }), closeMarket(core, { market: sol.key, rentTo: w.admin.publicKey })]).must();
    const thief = Keypair.generate(); w.fund(thief.publicKey);
    w.addMarket("SOL2", {}, PRICE, kp, thief);
    await expect(read()).rejects.toThrow(/closed and made again/);
  });
  // council r3: the seller closes the position against his second wallet for one read and opens it again; what the buyer signs must be what was judged
  it("is told when the position is closed for one of his reads", async () => {
    const x = await offered(), list = await x.trusted(x.official), at = x.plan.portfolio;
    let ok = 0, seen = 0;
    for (let n = 1; n <= 6; n++) {
      let reads = 0, open = true;
      const conn = new Proxy(x.conn, { get: (t, p) => { const f = (t as never)[p]; return typeof f !== "function" ? f : async (...a: unknown[]) => {
        if (p === "getAccountInfo" && (a[0] as PublicKey).equals(at)) { reads++; if (reads === n && open) { x.flip(1); open = false; } else if (reads > n && !open) { x.flip(0); open = true; } }
        return (f as (...y: unknown[]) => unknown)(...a); }; } });
      const v = await x.inspect(list, conn);
      seen = Math.max(seen, reads); if (v.ok) ok++;
      if (!open) x.flip(0);
    }
    expect(seen).toBeGreaterThan(1);
    expect(ok).toBe(0);
  });
  it("buys when he trusts the market, for the price he was shown", async () => {
    const x = await offered({ insurance: true }), v = await x.inspect(await x.trusted(x.official, x.own));
    expect(v.problems).toEqual([]);
    expect(await x.verify(await x.trusted(x.own))).toEqual([]);
    expect([v.ok, v.price, v.value]).toEqual([true, 1_000n * U, 1_000n * U]);
    const { tx } = decodeSaleOffer(x.text);
    tx.partialSign(x.buyer);
    x.w.sendSigned(tx).must();
    expect(x.w.tokens(x.quote(x.buyer.publicKey))).toBe(1_000n * U);
  });
});
