/** The life of a position NFT on the real programs: mint, find, deposit, trade, withdraw, redeem. LEAN_ADDON_ELF_DIR names the folder with position_custody.so. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { address, lamports } from "@solana/kit";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { World, haveElfs, U } from "./world.js";
import { companions, freshMintNftAccounts, listHeldPositions, planMintNft, replanOpen, wrapCoreWithdraw } from "../../src/index.js";

const SO = join(process.env.LEAN_ADDON_ELF_DIR ?? "", "position_custody.so"), have = haveElfs && existsSync(SO);
const V = companions.positionCustody, LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

async function minted() {
  const w = new World(), program = Keypair.generate().publicKey, at = (k: PublicKey) => address(k.toBase58());
  const sol = w.addMarket("SOL"), holder = Keypair.generate();
  w.fund(holder.publicKey);
  w.svm.addProgramFromFile(at(program), SO);
  const pd = PublicKey.findProgramAddressSync([program.toBuffer()], LOADER)[0], d = w.data(pd);
  d[12] = 1; w.admin.publicKey.toBuffer().copy(d, 13);
  w.svm.setAccount({ address: at(pd), programAddress: at(LOADER), data: d, executable: false, lamports: lamports(w.lamportsOf(pd)), space: BigInt(d.length) });
  w.send([V.initConfig(program, { authority: w.admin.publicKey, percolator: w.programs.percolator, dex: w.dex.publicKey })], [w.admin]).must();
  const rent = (n: number) => Number(w.svm.minimumBalanceForRentExemption(BigInt(n)));
  const args = { program, core: w.programs.percolator, dex: w.dex.publicKey, owner: holder.publicKey, accounts: freshMintNftAccounts(), rent: { rec: rent(144), portfolio: rent(904), mint: rent(82), token: rent(165) } };
  const first = planMintNft(args);
  w.send(first.prepare.instructions, [holder, ...first.prepare.signers]).must();
  // somebody pays into the unused portfolio address: Open fails as a whole and goes through with a new portfolio
  w.fund(first.portfolio, 1_000_000n);
  expect(w.send(first.open.instructions, [holder, ...first.open.signers]).ok).toBe(false);
  const plan = replanOpen(first, args, Keypair.generate());
  w.send(plan.open.instructions, [holder, ...plan.open.signers]).must();
  const as = (who: Keypair) => ({ rec: plan.rec, holder: who.publicKey, holderTok: plan.holderTok, percolator: w.programs.percolator, custodyPda: plan.custodyPda });
  // what the wallet's token account says, as an RPC node parses it
  const conn = Object.assign(w.connection(), { getParsedTokenAccountsByOwner: async (owner: PublicKey) => {
    if (!w.exists(plan.holderTok)) return { value: [] };
    const t = w.data(plan.holderTok);
    return { value: new PublicKey(t.subarray(32, 64)).equals(owner) ? [{ pubkey: plan.holderTok, account: { data: { parsed: { info: { mint: new PublicKey(t.subarray(0, 32)).toBase58(), state: t[108] === 2 ? "frozen" : "initialized", tokenAmount: { amount: t.readBigUInt64LE(64).toString(), decimals: 0 } } } } } }] : [] };
  } }) as unknown as Connection;
  const held = (owner: PublicKey, pins = { percolator: w.programs.percolator, dex: w.dex.publicKey }) => listHeldPositions(conn, program, owner, pins);
  return { w, program, sol, holder, plan, as, held };
}

describe.skipIf(!have)("a position NFT", () => {
  it("is minted, found, funded, traded, emptied and redeemed by its holder", async () => {
    const x = await minted(), { w, plan, holder } = x;
    expect((await x.held(holder.publicKey)).map((p) => [p.rec, p.nftMint, p.holderTok, p.record.portfolio].map(String))).toEqual([[plan.rec, plan.nftMint, plan.holderTok, plan.portfolio].map(String)]);
    expect(await x.held(w.admin.publicKey)).toEqual([]);
    // an NFT of another Core or another dex is not shown: its position is not one this app can act on
    const [ours, another] = [{ percolator: w.programs.percolator, dex: w.dex.publicKey }, Keypair.generate().publicKey];
    for (const pins of [{ ...ours, dex: another }, { ...ours, percolator: another }]) expect(await x.held(holder.publicKey, pins)).toEqual([]);
    const purse = w.tokenAccount(holder.publicKey, 1_000n * U), other = await w.trader(1_000n * U);
    w.send(await w.client.deposit({ portfolio: plan.portfolio, depositor: holder.publicKey, sourceToken: purse, amount: 1_000n * U }), [holder]).must();
    const trade = (side: 0 | 1) => V.trade(x.program, x.as(holder), { dex: w.dex.publicKey, custodyPortfolio: plan.portfolio, otherPortfolio: other.portfolio, otherOwner: other.kp.publicKey, side, orders: [{ market: x.sol.key, qty: U }] });
    w.send([trade(V.SIDE.CUSTODY_LONG)], [holder, other.kp]).must();
    expect(w.portfolio(plan.portfolio).legs.filter((l) => l.side !== 0)).toHaveLength(1);
    const out = async (who: Keypair, amount: bigint) => wrapCoreWithdraw(x.program, x.as(who), await w.client.withdraw({ portfolio: plan.portfolio, owner: plan.custodyPda, destToken: purse, amount }), amount);
    // money that the open position does not need can leave while it is open
    w.send(await out(holder, 10n * U), [holder]).must();
    expect(w.tokens(purse)).toBe(10n * U);
    expect(w.portfolio(plan.portfolio).legs.filter((l) => l.side !== 0)).toHaveLength(1);
    w.send([trade(V.SIDE.CUSTODY_SHORT)], [holder, other.kp]).must();
    const left = w.portfolio(plan.portfolio).capital;
    // another wallet that names the same accounts gets nothing
    const thief = Keypair.generate(); w.fund(thief.publicKey);
    expect(w.send(await out(thief, left), [thief])).toMatchObject({ ok: false, code: V.CERR.notHolder });
    w.send(await out(holder, left), [holder]).must();
    expect(w.tokens(purse)).toBe(left + 10n * U);
    const close = (who: Keypair) => V.close(x.program, x.as(who), { portfolio: plan.portfolio, nftMint: plan.nftMint });
    expect(w.send([close(thief)], [thief]).ok).toBe(false);
    w.send([close(holder)], [holder]).must();
    expect(await x.held(holder.publicKey)).toEqual([]);
  });
});
