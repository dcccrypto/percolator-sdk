/** What a buyer of a position NFT is told, on the real programs. LEAN_ADDON_ELF_DIR names the folder with position_custody.so. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { address, lamports } from "@solana/kit";
import { Keypair, PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { World, haveElfs, U } from "./world.js";
import {
  CompanionClient, type CompanionDeployment, buildSaleOffer, companions, decodeSaleOffer, encodeSaleOffer, freshMintNftAccounts, inspectSaleOffer, planMintNft, trustedMarketAuths,
} from "../../src/index.js";

const SO = join(process.env.LEAN_ADDON_ELF_DIR ?? "", "position_custody.so"), have = haveElfs && existsSync(SO);
const V = companions.positionCustody, LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

/** a seller with a long position in a market whose price key is his second key, and his signed offer at its full value */
async function offered(insurance = false) {
  const w = new World(), program = Keypair.generate().publicKey, at = (k: PublicKey) => address(k.toBase58());
  const official = w.addMarket("SOL"); // the deployment's own market
  const [seller, second, priceKey, buyer] = [0, 0, 0, 0].map(() => { const k = Keypair.generate(); w.fund(k.publicKey); return k; });
  w.svm.addProgramFromFile(at(program), SO);
  const pd = PublicKey.findProgramAddressSync([program.toBuffer()], LOADER)[0], d = w.data(pd);
  d[12] = 1; w.admin.publicKey.toBuffer().copy(d, 13);
  w.svm.setAccount({ address: at(pd), programAddress: at(LOADER), data: d, executable: false, lamports: lamports(w.lamportsOf(pd)), space: BigInt(d.length) });
  w.send([V.initConfig(program, { authority: w.admin.publicKey, percolator: w.programs.percolator, dex: w.dex.publicKey })], [w.admin]).must();

  const own = w.addMarket("OWN", { tradeFeeBps: 0n, insuranceAuth: insurance ? priceKey.publicKey : null }, 100n * U, undefined, priceKey);
  const acc = freshMintNftAccounts(), rent = (n: number) => Number(w.svm.minimumBalanceForRentExemption(BigInt(n)));
  const plan = planMintNft({ program, core: w.programs.percolator, dex: w.dex.publicKey, owner: seller.publicKey, accounts: acc, rent: { rec: rent(144), portfolio: rent(904), mint: rent(82), token: rent(165) } });
  w.send(plan.prepare.instructions, [seller, ...plan.prepare.signers]).must();
  w.send(plan.open.instructions, [seller, ...plan.open.signers]).must();
  w.send(await w.client.deposit({ portfolio: plan.portfolio, depositor: seller.publicKey, sourceToken: w.tokenAccount(seller.publicKey, 1_000n * U), amount: 1_000n * U }), [seller]).must();
  const other = await w.trader(1_000n * U);
  w.send([V.trade(program, { rec: plan.rec, holder: seller.publicKey, holderTok: plan.holderTok, percolator: w.programs.percolator, custodyPda: plan.custodyPda },
    { dex: w.dex.publicKey, custodyPortfolio: plan.portfolio, otherPortfolio: other.portfolio, otherOwner: other.kp.publicKey, side: 0, orders: [{ market: own.key, qty: 50n * U }] })], [seller, other.kp]).must();

  const mint = w.mint.publicKey, quote = (o: PublicKey) => getAssociatedTokenAddressSync(mint, o);
  w.send([seller, buyer].map((k) => createAssociatedTokenAccountInstruction(w.payer.publicKey, quote(k.publicKey), k.publicKey, mint))).must();
  w.send([createMintToInstruction(mint, quote(buyer.publicKey), w.admin.publicKey, 2_000n * U)], [w.admin]).must();
  const conn = w.connection();
  const offer = await buildSaleOffer(conn, program, { rec: plan.rec, seller: seller.publicKey, sellerTok: plan.holderTok, buyer: buyer.publicKey, price: 1_000n * U, quoteMint: mint, quoteDecimals: 6 });
  offer.tx.partialSign(seller);
  const text = encodeSaleOffer(offer.tx, offer.lastValidBlockHeight);
  const inspect = (trustedOracleAuths?: PublicKey[]) =>
    inspectSaleOffer(conn, program, text, buyer.publicKey, { percolator: w.programs.percolator, dex: w.dex.publicKey, quoteMint: mint, quoteDecimals: 6, trustedOracleAuths: trustedOracleAuths! });
  const verify = (trustedOracleAuths?: PublicKey[]) => new CompanionClient(conn, { programs: { positionCustody: program } } as unknown as CompanionDeployment).verifyPosition(plan.rec,
    { percolator: w.programs.percolator, dex: w.dex.publicKey, sellerTok: plan.holderTok, seller: seller.publicKey, trustedOracleAuths: trustedOracleAuths! });
  const trusted = (...ms: PublicKey[]) => trustedMarketAuths(conn, w.programs.percolator, ms);
  return { w, official, own, priceKey, second, buyer, text, inspect, verify, trusted, quote };
}

describe.skipIf(!have)("the buyer of a position", () => {
  it("is told that nobody he trusts sets the price, whatever he leaves out", async () => {
    const x = await offered();
    for (const list of [undefined, [], await x.trusted(x.official.key)]) {
      const v = await x.inspect(list);
      expect(v.ok).toBe(false);
      expect(v.problems.join("\n")).toContain(`oracle authority ${x.priceKey.publicKey.toBase58()} is not trusted`);
      expect((await x.verify(list)).join("\n")).toContain(`oracle authority ${x.priceKey.publicKey.toBase58()} is not trusted`);
    }
  });
  it("is told the same of the market's insurance key", async () => {
    const x = await offered(true);
    expect((await x.inspect()).problems.join("\n")).toContain(`insurance authority ${x.priceKey.publicKey.toBase58()} is not trusted`);
  });
  it("buys when he trusts the market, for the price he was shown", async () => {
    const x = await offered(true), v = await x.inspect(await x.trusted(x.official.key, x.own.key));
    expect(v.problems).toEqual([]);
    expect(await x.verify(await x.trusted(x.own.key))).toEqual([]);
    expect([v.ok, v.price, v.value]).toEqual([true, 1_000n * U, 1_000n * U]);
    const { tx } = decodeSaleOffer(x.text);
    tx.partialSign(x.buyer);
    x.w.sendSigned(tx).must();
    expect(x.w.tokens(x.quote(x.buyer.publicKey))).toBe(1_000n * U);
  });
});
