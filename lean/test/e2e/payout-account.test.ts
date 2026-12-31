/**
 * A creator who hands their usual token account to another key: `Distribute` into it is refused (908), and `creatorFeeAccount` gives an account that takes the part.
 * On the compiled programs (LEAN_ELF_DIR, LEAN_ORDERS_ELF_DIR), with a user's market.
 */
import { describe, expect, it } from "vitest";
import { Keypair, SystemProgram, type PublicKey } from "@solana/web3.js";
import { AuthorityType, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createSetAuthorityInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MktOff, companions } from "../../src/index.js";
import { LaunchWorld, ORDERS_DIR, haveOrders } from "./launch-world.js";
const L = companions.launcher;

describe.skipIf(!haveOrders)("the creator's usual token account belongs to somebody else", () => {
  const FEES = 10_000_000n;
  function stage() {
    const w = new LaunchWorld(undefined, ORDERS_DIR), x = w.userMarket(), creator = x.creator.publicKey, mint = w.mint.publicKey;
    const conn = Object.assign(w.connection(), { getMinimumBalanceForRentExemption: async (n: number) => w.rent(n) });
    const usual = getAssociatedTokenAddressSync(mint, creator), splitPda = L.deriveSplitPda(w.addons.launcher, x.record)[0];
    const protocolTok = w.tokenAccount(w.protocol.publicKey), bufTok = w.tokenAccount(splitPda);
    const pay = async (payer: Keypair = w.payer) => {
      const d = w.data(x.market); d.writeBigUInt64LE(FEES, MktOff.rewardAccrued); w.setData(x.market, w.programs.percolator, d);
      const to = (await L.creatorFeeAccount(conn, { payer: payer.publicKey, creator, mint }))!;
      const sent = w.send([...to.setup, distribute(to.account)], payer === w.payer ? [] : [payer]);
      return { to, sent };
    };
    const distribute = (creatorTok: PublicKey) => L.distribute(w.addons.launcher, {
      cfg: w.lcfg.publicKey, record: x.record, percolator: w.programs.percolator, dex: w.dex.publicKey, market: x.market, splitPda, mint, dexVault: w.vault, protocolTok, creatorTok,
      tokenProgram: TOKEN_PROGRAM_ID, bufTok, bufPool: L.deriveBufferPool(w.programs.insuranceModule, x.market, 150n, 4_500n)[0],
    });
    const handOn = (account: PublicKey) => w.send([createSetAuthorityInstruction(account, creator, AuthorityType.AccountOwner, Keypair.generate().publicKey)], [x.creator]).must();
    const freeze = (account: PublicKey) => { const d = Buffer.from(w.data(account)); d[108] = 2; w.setData(account, TOKEN_PROGRAM_ID, d); };
    const make = () => w.send([createAssociatedTokenAccountIdempotentInstruction(w.payer.publicKey, usual, creator, mint)]).must();
    const owner = (k: PublicKey) => w.data(k).subarray(32, 64).toString("hex");
    return { w, x, conn, creator, mint, usual, pay, distribute, handOn, freeze, make, owner };
  }

  it("the program refuses the usual account for good; the payout goes to another account of the creator's, and the next one into the same", async () => {
    const { w, creator, usual, pay, distribute, handOn, make, owner } = stage(); make(); handOn(usual);
    expect(w.send([createAssociatedTokenAccountIdempotentInstruction(w.payer.publicKey, usual, creator, w.mint.publicKey)]).ok).toBe(false); // nor can it be made again
    const first = await pay(); expect(first.sent.ok, first.sent.logs).toBe(true); expect(first.to.account.equals(usual)).toBe(false); expect(owner(first.to.account)).toBe(creator.toBuffer().toString("hex"));
    const got = w.tokens(first.to.account); expect(got).toBeGreaterThan(0n); expect(w.tokens(usual)).toBe(0n); expect(first.to.once?.equals(first.to.account)).toBe(true);
    const second = await pay(); expect(second.sent.ok, second.sent.logs).toBe(true); expect(second.to).toEqual({ account: first.to.account, setup: [] }); expect(w.tokens(first.to.account)).toBe(2n * got);
    // the usual account itself is still refused
    const x = w.send([distribute(usual)]); expect(x.ok).toBe(false); expect(x.code).toBe(908);
  });

  it("a frozen usual account is refused; the payout goes to another account of the creator's", async () => {
    const { w, usual, pay, distribute, freeze, make } = stage(); make(); freeze(usual);
    const r = w.send([distribute(usual)]); expect(r.ok).toBe(false); expect(r.code).toBe(908);
    const first = await pay(); expect(first.sent.ok, first.sent.logs).toBe(true); expect(first.to.account.equals(usual)).toBe(false); expect(w.tokens(first.to.account)).toBeGreaterThan(0n);
  });

  it("SOL at the address is no hindrance, a further account handed on leads to the next, and after the last there is none for this payer only", async () => {
    const { w, conn, creator, mint, usual, pay, handOn, make } = stage(); make(); handOn(usual);
    const seen = new Set<string>();
    for (let i = 0; i < L.OTHER_FEE_ACCOUNTS; i++) {
      const next = (await L.creatorFeeAccount(conn, { payer: w.payer.publicKey, creator, mint }))!;
      w.send([SystemProgram.transfer({ fromPubkey: w.payer.publicKey, toPubkey: next.account, lamports: i % 2 ? w.rent(0) : 3_000_000 })]).must();
      const r = await pay(); expect(r.sent.ok, r.sent.logs).toBe(true); expect(r.to.account.equals(next.account)).toBe(true); expect(w.tokens(r.to.account)).toBeGreaterThan(0n);
      seen.add(r.to.account.toBase58()); handOn(r.to.account);
    }
    expect(seen.size).toBe(L.OTHER_FEE_ACCOUNTS);
    expect(await L.creatorFeeAccount(conn, { payer: w.payer.publicKey, creator, mint })).toBeNull();
    const stranger = Keypair.generate(); w.fund(stranger.publicKey);
    const r = await pay(stranger); expect(r.sent.ok, r.sent.logs).toBe(true);
  });

  it("a usual account that is not there is made, also when somebody sent SOL to its address", async () => {
    const { w, usual, pay } = stage();
    w.send([SystemProgram.transfer({ fromPubkey: w.payer.publicKey, toPubkey: usual, lamports: w.rent(0) })]).must();
    const r = await pay(); expect(r.sent.ok, r.sent.logs).toBe(true); expect(r.to.account.equals(usual)).toBe(true); expect(w.tokens(usual)).toBeGreaterThan(0n);
  });
});
