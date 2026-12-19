import { describe, it, expect } from "vitest";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  companions, planMintNft, replanOpen, freshMintNftAccounts, wrapCoreWithdraw, saleBounds, buildSaleOffer, encodeSaleOffer, decodeSaleOffer, inspectSaleOffer,
  listHeldPositions, resolvePositionRecord, DEFAULT_SALE_SLIPPAGE_BPS,
} from "../../src/index.js";

/**
 * Position NFT at app level: mint plan, wrap of Core's withdraw, the sale offer the seller builds and the buyer inspects. The chain is a tiny
 * in-memory stand-in with the exact byte layouts of the vendored client (record 144 B, Core portfolio 976 B, market 464 B, SPL mint 82 B, token 165 B).
 */
const { positionCustody: custody } = companions;
const k = () => Keypair.generate().publicKey;
const PROGRAM = k(), CORE = k(), DEX = k(), QUOTE = k(), MARKET = k(), ORACLE_AUTH = k();
const [CFG] = custody.deriveCfgPda(PROGRAM);

const u64 = (b: Buffer, o: number, v: bigint) => b.writeBigUInt64LE(v, o);
class Chain {
  accts = new Map<string, { owner: PublicKey; data: Buffer }>();
  slot = 1000n; height = 5000; balances = new Map<string, bigint>();
  put(key: PublicKey, owner: PublicKey, data: Buffer) { this.accts.set(key.toBase58(), { owner, data }); }
  async getAccountInfo(key: PublicKey) { const a = this.accts.get(key.toBase58()); return a ? { owner: a.owner, data: Buffer.from(a.data), lamports: 1, executable: false } : null; }
  async getMultipleAccountsInfoAndContext(keys: PublicKey[]) { return { context: { slot: Number(this.slot) }, value: await Promise.all(keys.map((x) => this.getAccountInfo(x))) }; }
  async getSlot() { return Number(this.slot); }
  async getBlockHeight() { return this.height; }
  async getLatestBlockhash() { return { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: this.height + 150 }; }
  async getTokenAccountBalance(key: PublicKey) { const b = this.balances.get(key.toBase58()); if (b === undefined) throw new Error("no account"); return { value: { amount: b.toString() } }; }
  /** the app's /api/rpc proxy does not serve getTokenLargestAccounts (its method allowlist): a browser client must not need it */
  async getTokenLargestAccounts(mint: PublicKey): Promise<never> { void mint; throw new Error("Method not allowed: getTokenLargestAccounts"); }
  async getTokenLargestAccountsReal(mint: PublicKey) {
    const out: { address: PublicKey; amount: string }[] = [];
    for (const [a, v] of this.accts) if (v.owner.equals(TOKEN_PROGRAM_ID) && v.data.length === 165 && new PublicKey(v.data.subarray(0, 32)).equals(mint) && v.data.readBigUInt64LE(64) > 0n) out.push({ address: new PublicKey(a), amount: v.data.readBigUInt64LE(64).toString() });
    return { value: out };
  }
  async getParsedAccountInfo(key: PublicKey) { const a = this.accts.get(key.toBase58()); return { value: a ? { data: { parsed: { info: { owner: new PublicKey(a.data.subarray(32, 64)).toBase58() } } } } : null }; }
  async getParsedTokenAccountsByOwner(owner: PublicKey) {
    const value: any[] = [];
    for (const [a, v] of this.accts) if (v.owner.equals(TOKEN_PROGRAM_ID) && v.data.length === 165 && new PublicKey(v.data.subarray(32, 64)).equals(owner))
      value.push({ pubkey: new PublicKey(a), account: { data: { parsed: { info: { mint: new PublicKey(v.data.subarray(0, 32)).toBase58(), state: v.data[108] === 2 ? "frozen" : "initialized", tokenAmount: { amount: v.data.readBigUInt64LE(64).toString(), decimals: 0 } } } } } });
    return { value };
  }
  async getProgramAccounts(program: PublicKey, cfg: { filters?: any[] }) {
    return [...this.accts].filter(([, v]) => v.owner.equals(program)).filter(([, v]) => (cfg.filters ?? []).every((f) => f.dataSize !== undefined ? v.data.length === f.dataSize
      : new PublicKey(v.data.subarray(f.memcmp.offset, f.memcmp.offset + 32)).toBase58() === f.memcmp.bytes)).map(([a, v]) => ({ pubkey: new PublicKey(a), account: { owner: v.owner, data: v.data } }));
  }
}

interface World {
  chain: Chain; rec: PublicKey; portfolio: PublicKey; nft: PublicKey; pda: PublicKey; seller: Keypair; sellerTok: PublicKey; buyer: Keypair; buyerQuote: PublicKey; sellerQuote: PublicKey;
}
function world(o: { legs?: boolean; capital?: bigint } = {}): World {
  const chain = new Chain(), rec = k(), portfolio = k(), nft = k(), seller = Keypair.generate(), buyer = Keypair.generate(), sellerTok = k();
  const [pda, bump] = custody.deriveCustodyPda(PROGRAM, rec);
  const cfg = Buffer.alloc(80); cfg.writeUInt32LE(0x46434350, 0); cfg[4] = 255; CORE.toBuffer().copy(cfg, 8); DEX.toBuffer().copy(cfg, 40);
  chain.put(CFG, PROGRAM, cfg);
  const r = Buffer.alloc(144); r.writeUInt32LE(0x53554350, 0); r[4] = bump; CORE.toBuffer().copy(r, 8); DEX.toBuffer().copy(r, 40); portfolio.toBuffer().copy(r, 72); nft.toBuffer().copy(r, 104);
  chain.put(rec, PROGRAM, r);
  const p = Buffer.alloc(976); DEX.toBuffer().copy(p, 24); pda.toBuffer().copy(p, 56); u64(p, 88, o.capital ?? 400_000_000n); u64(p, 16, o.legs ? 50_000_000n : 0n);
  if (o.legs) { const l = 144; p[l] = 1; p[l + 1] = 1; MARKET.toBuffer().copy(p, l + 16); u64(p, l + 48, 20_000_000n); u64(p, l + 56, 10_000n * 10_000n); u64(p, l + 64, 0n); u64(p, l + 96, 50_000_000n);
    const m = Buffer.alloc(464); m[4] = 0; ORACLE_AUTH.toBuffer().copy(m, 48); u64(m, 80, 100_000_000n); u64(m, 256, 10_000n * 10_000n); u64(m, 264, 10_000n * 10_000n); chain.put(MARKET, CORE, m); }
  chain.put(portfolio, CORE, p);
  const mint = Buffer.alloc(82); u64(mint, 36, 1n); mint.writeUInt32LE(1, 46); pda.toBuffer().copy(mint, 50); chain.put(nft, TOKEN_PROGRAM_ID, mint);
  const tok = Buffer.alloc(165); nft.toBuffer().copy(tok, 0); seller.publicKey.toBuffer().copy(tok, 32); u64(tok, 64, 1n); tok[108] = 2; chain.put(sellerTok, TOKEN_PROGRAM_ID, tok);
  const buyerQuote = getAssociatedTokenAddressSync(QUOTE, buyer.publicKey), sellerQuote = getAssociatedTokenAddressSync(QUOTE, seller.publicKey);
  chain.balances.set(buyerQuote.toBase58(), 1_000_000_000n);
  return { chain, rec, portfolio, nft, pda, seller, sellerTok, buyer, buyerQuote, sellerQuote };
}
const conn = (w: World) => w.chain as never;
const pins = { percolator: CORE, dex: DEX, quoteMint: QUOTE, quoteDecimals: 6 };
async function offer(w: World, price: bigint, tweak?: (tx: Transaction) => void) {
  const b = await buildSaleOffer(conn(w), PROGRAM, { rec: w.rec, seller: w.seller.publicKey, sellerTok: w.sellerTok, buyer: w.buyer.publicKey, price, quoteMint: QUOTE, quoteDecimals: 6 });
  tweak?.(b.tx);
  b.tx.partialSign(w.seller);
  return { built: b, text: encodeSaleOffer(b.tx, b.lastValidBlockHeight) };
}
const inspect = (w: World, text: string, o: Partial<Parameters<typeof inspectSaleOffer>[4]> = {}) => inspectSaleOffer(conn(w), PROGRAM, text, w.buyer.publicKey, { ...pins, ...o });

describe("planMintNft", () => {
  const owner = k(), accounts = freshMintNftAccounts();
  const plan = planMintNft({ program: PROGRAM, core: CORE, dex: DEX, owner, accounts, rent: { rec: 1, portfolio: 2, mint: 3, token: 4 } });
  it("transaction 1 creates record (custody), NFT mint (82 B) and holder token account (165 B), mint authority + freeze authority = custody PDA; it creates NO Core-owned account", () => {
    const creates = plan.prepare.instructions.filter((i) => i.programId.equals(SystemProgram.programId));
    expect(creates.map((i) => [i.data.readBigUInt64LE(12), new PublicKey(i.data.subarray(20, 52)).toBase58()])).toEqual([
      [144n, PROGRAM.toBase58()], [82n, TOKEN_PROGRAM_ID.toBase58()], [165n, TOKEN_PROGRAM_ID.toBase58()],
    ]);
    expect(plan.prepare.instructions.some((i) => i.keys.some((x) => x.pubkey.equals(accounts.portfolio.publicKey)))).toBe(false);
    const init = plan.prepare.instructions.find((i) => i.programId.equals(TOKEN_PROGRAM_ID) && i.data[0] === 20)!; // InitializeMint2: [20, decimals, authority(32), freezeOption, freeze(32)]
    expect(init.data[1]).toBe(0);
    expect(new PublicKey(init.data.subarray(2, 34)).equals(plan.custodyPda)).toBe(true);
    expect(init.data[34]).toBe(1);
    expect(new PublicKey(init.data.subarray(35, 67)).equals(plan.custodyPda)).toBe(true);
    expect(plan.prepare.signers.map((s) => s.publicKey.toBase58()).sort()).toEqual([accounts.rec, accounts.nftMint, accounts.tok].map((s) => s.publicKey.toBase58()).sort());
  });
  it("transaction 2 creates the portfolio (Core, 976 B) and runs custody Open in the same transaction, signed by the owner, the record and the portfolio", () => {
    expect(plan.open.instructions).toHaveLength(2);
    const [mk, ix] = plan.open.instructions;
    expect(mk.programId.equals(SystemProgram.programId)).toBe(true);
    expect([mk.data.readBigUInt64LE(12), new PublicKey(mk.data.subarray(20, 52)).toBase58()]).toEqual([976n, CORE.toBase58()]);
    expect(mk.keys[1].pubkey.equals(accounts.portfolio.publicKey) && mk.keys[1].isSigner).toBe(true);
    expect(ix.programId.equals(PROGRAM)).toBe(true);
    expect([...ix.data]).toEqual([0, plan.bump]);
    expect(ix.keys).toHaveLength(10);
    expect(ix.keys[9].pubkey.equals(CFG)).toBe(true);
    expect(ix.keys[1].pubkey.equals(owner) && ix.keys[1].isSigner).toBe(true);
    expect(plan.open.signers.map((s) => s.publicKey.toBase58()).sort()).toEqual([accounts.rec, accounts.portfolio].map((s) => s.publicKey.toBase58()).sort());
  });
  it("grief window: between the two transactions no Core-owned blank account exists that a third party could InitPortfolio (every key of transaction 1 is owned by custody / the token program)", () => {
    const owners = new Set(plan.prepare.instructions.filter((i) => i.programId.equals(SystemProgram.programId)).map((i) => new PublicKey(i.data.subarray(20, 52)).toBase58()));
    expect(owners.has(CORE.toBase58())).toBe(false);
  });
  it("transaction 2 fits one transaction with a compute budget and a deposit-sized Core instruction", () => {
    const dep = new TransactionInstruction({ programId: CORE, data: Buffer.alloc(9), keys: Array.from({ length: 9 }, () => ({ pubkey: k(), isSigner: false, isWritable: true })) });
    const tx = new Transaction({ feePayer: owner, recentBlockhash: PublicKey.default.toBase58() });
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...plan.open.instructions, dep);
    tx.partialSign(...plan.open.signers);
    expect(tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length).toBeLessThanOrEqual(1232);
  });
  it("replanOpen: a new portfolio keypair replaces only transaction 2; transaction 1 (record, mint, token) is reused unchanged", () => {
    const again = freshMintNftAccounts();
    const p2 = replanOpen(plan, { program: PROGRAM, core: CORE, dex: DEX, owner, accounts, rent: { rec: 1, portfolio: 2, mint: 3, token: 4 } }, again.portfolio);
    expect(p2.prepare).toBe(plan.prepare);
    expect(p2.rec.equals(plan.rec) && p2.nftMint.equals(plan.nftMint) && p2.holderTok.equals(plan.holderTok)).toBe(true);
    expect(p2.portfolio.equals(again.portfolio.publicKey) && !p2.portfolio.equals(plan.portfolio)).toBe(true);
    expect(p2.open.signers.map((s) => s.publicKey.toBase58()).sort()).toEqual([accounts.rec, again.portfolio].map((s) => s.publicKey.toBase58()).sort());
    expect(() => replanOpen(plan, { program: PROGRAM, core: CORE, dex: DEX, owner, accounts, rent: { rec: 1, portfolio: 2, mint: 3, token: 4 } }, accounts.portfolio)).toThrow(/new portfolio/);
    const base = { program: PROGRAM, core: CORE, dex: DEX, owner, accounts, rent: { rec: 1, portfolio: 2, mint: 3, token: 4 } };
    // transaction 1 is reused, so anything that would make it not match the new transaction 2 is refused here, not on chain
    for (const [what, bad] of [
      ["another record", { ...base, accounts: { ...accounts, rec: Keypair.generate() } }],
      ["another mint", { ...base, accounts: { ...accounts, nftMint: Keypair.generate() } }],
      ["another token account", { ...base, accounts: { ...accounts, tok: Keypair.generate() } }],
      ["another owner", { ...base, owner: k() }],
      ["another custody program", { ...base, program: k() }],
    ] as const) expect(() => replanOpen(plan, bad, again.portfolio), what).toThrow(/not the ones/);
    // core / dex / rent only shape transaction 2, which is rebuilt: allowed
    expect(replanOpen(plan, { ...base, rent: { ...base.rent, portfolio: 9 } }, again.portfolio).open.instructions[0].data.readBigUInt64LE(4)).toBe(9n);
  });
});

describe("wrapCoreWithdraw", () => {
  const h = { rec: k(), holder: k(), holderTok: k(), percolator: CORE, custodyPda: k() };
  const keys = [k(), k(), k(), k(), k(), k(), TOKEN_PROGRAM_ID, k()];
  const coreWithdraw = (op = 7) => new TransactionInstruction({ programId: CORE, data: Buffer.from([op, 0, 0, 0, 0, 0, 0, 0, 0]), keys: keys.map((p, i) => ({ pubkey: p, isSigner: i === 2, isWritable: true })) });
  const refresh = new TransactionInstruction({ programId: CORE, data: Buffer.from([10]), keys: [] });
  it("keeps the leg refreshes and replaces Core's withdraw by custody's Op 1 with the same accounts", () => {
    const out = wrapCoreWithdraw(PROGRAM, h, [refresh, coreWithdraw()], 123n);
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(refresh);
    expect(out[1].programId.equals(PROGRAM) && out[1].data[0] === 1 && out[1].data.readBigUInt64LE(1) === 123n).toBe(true);
    const k2 = out[1].keys.map((x) => x.pubkey.toBase58());
    expect(k2.slice(5)).toEqual([keys[0], keys[1], keys[3], keys[4], keys[5], keys[6], keys[7]].map((x) => x.toBase58()));
  });
  it("refuses anything that is not a Core WithdrawCollateral", () => {
    expect(() => wrapCoreWithdraw(PROGRAM, h, [coreWithdraw(9)], 1n)).toThrow(/WithdrawCollateral/);
    expect(() => wrapCoreWithdraw(PROGRAM, h, [], 1n)).toThrow(/WithdrawCollateral/);
  });
});

describe("saleBounds", () => {
  it("flat position: no leg, no price bound", () => expect(saleBounds({ legs: [], value: 400n })).toEqual({ maxMarkMove: 0n, maxValueDrop: 0n }));
  it("with legs: 1 % of the highest mark and of the value, rounded up, value drop at least 1", () => {
    expect(saleBounds({ legs: [{ markPrice: 100_000_000n }, { markPrice: 50_000_000n }], value: 450_000_000n })).toEqual({ maxMarkMove: 1_000_000n, maxValueDrop: 4_500_000n });
    expect(saleBounds({ legs: [{ markPrice: 1n }], value: 0n }).maxValueDrop).toBe(1n);
    expect(saleBounds({ legs: [{ markPrice: 101n }], value: 101n }, 100n)).toEqual({ maxMarkMove: 2n, maxValueDrop: 2n });
  });
  it("rejects bps outside 0..10000", () => { expect(() => saleBounds({ legs: [], value: 1n }, 10_001n)).toThrow(); expect(DEFAULT_SALE_SLIPPAGE_BPS).toBe(100n); });
});

describe("sale offer: seller builds, buyer inspects", () => {
  it("round trip: a priced sale of a flat position with capital passes the buyer's inspection", async () => {
    const w = world();
    const { built, text } = await offer(w, 400_000_000n);
    const v = await inspect(w, text);
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
    expect([v.price, v.value, v.capital, v.legCount, v.gift]).toEqual([400_000_000n, 400_000_000n, 400_000_000n, 0, false]);
    expect(v.seller?.equals(w.seller.publicKey)).toBe(true);
    expect(built.tx.instructions.at(-1)!.programId.equals(PROGRAM)).toBe(true); // Op 7 last
    expect(built.buyerNftTok.equals(getAssociatedTokenAddressSync(w.nft, w.buyer.publicKey))).toBe(true);
  });
  it("with an open leg: committed K / status / mark of the leg are the buyer's own read", async () => {
    const w = world({ legs: true });
    const { built, text } = await offer(w, 450_000_000n);
    expect(built.commit.legs).toHaveLength(1);
    const v = await inspect(w, text);
    expect(v.problems).toEqual([]);
    expect([v.legCount, v.locked]).toEqual([1, 50_000_000n]);
  });
  it("a price above the position value is refused (default cap = value) and passes with an explicit maxPrice", async () => {
    const w = world(); const { text } = await offer(w, 400_000_001n);
    expect((await inspect(w, text)).problems.join("|")).toMatch(/higher than the position's value/);
    expect((await inspect(w, text, { maxPrice: 400_000_001n })).problems).toEqual([]);
  });
  it("the portfolio changed after the offer (a deposit): the committed snapshot no longer matches the buyer's read", async () => {
    const w = world(); const { text } = await offer(w, 400_000_000n);
    const a = w.chain.accts.get(w.portfolio.toBase58())!; u64(a.data, 88, 400_000_001n);
    expect((await inspect(w, text)).problems.join("|")).toMatch(/different portfolio state/);
  });
  it("the NFT goes to another token account than the buyer's own ATA: refused", async () => {
    const w = world();
    const { text } = await offer(w, 400_000_000n, (tx) => { const op7 = tx.instructions.at(-1)!; op7.keys[7] = { ...op7.keys[7], pubkey: k() }; });
    expect((await inspect(w, text)).problems.join("|")).toMatch(/another token account/);
  });
  it("the payment goes to a third party: refused", async () => {
    const w = world();
    const { text } = await offer(w, 400_000_000n, (tx) => { const pay = tx.instructions[2]; pay.keys[2] = { ...pay.keys[2], pubkey: k() }; });
    expect((await inspect(w, text)).problems.join("|")).toMatch(/seller's token account/);
  });
  it("the payment is in another token (wrong mint) or the right mint with other decimals: refused with the quote-token sentence", async () => {
    const w = world();
    const wrongMint = await offer(w, 400_000_000n, (tx) => { const pay = tx.instructions[2]; pay.keys[1] = { ...pay.keys[1], pubkey: k() }; });
    expect((await inspect(w, wrongMint.text)).problems.join("|")).toMatch(/not in this deployment's quote token/);
    const wrongDec = await offer(w, 400_000_000n, (tx) => { const pay = tx.instructions[2]; pay.data[9] = 9; });
    expect((await inspect(w, wrongDec.text)).problems.join("|")).toMatch(/not in this deployment's quote token/);
    const ok = await offer(w, 400_000_000n);
    expect((await inspect(w, ok.text)).problems.join("|")).not.toMatch(/quote token/);
  });
  it("the payment is larger than the price in the commitment is not possible to hide: a second transfer out of the buyer is refused", async () => {
    const w = world();
    const { text } = await offer(w, 400_000_000n, (tx) => { tx.instructions.splice(3, 0, createTransferCheckedInstruction(w.buyerQuote, QUOTE, k(), w.buyer.publicKey, 1n, 6)); });
    expect(((await inspect(w, text)).problems).length).toBeGreaterThan(0);
  });
  it("Op 7 not last: refused", async () => {
    const w = world();
    const { text } = await offer(w, 400_000_000n, (tx) => { tx.add(SystemProgram.transfer({ fromPubkey: w.seller.publicKey, toPubkey: k(), lamports: 1 })); });
    expect((await inspect(w, text)).problems.join("|")).toMatch(/must be the last one/);
  });
  it("an offer whose Op 7 is signed by someone who does not hold the NFT: refused", async () => {
    const w = world();
    const stranger = Keypair.generate();
    const b = await buildSaleOffer(conn(w), PROGRAM, { rec: w.rec, seller: stranger.publicKey, sellerTok: w.sellerTok, buyer: w.buyer.publicKey, price: 1n, quoteMint: QUOTE, quoteDecimals: 6 });
    b.tx.partialSign(stranger);
    expect((await inspect(w, encodeSaleOffer(b.tx, b.lastValidBlockHeight))).problems.join("|")).toMatch(/does not hold this NFT/);
  });
  it("the buyer's inspection works through a proxy that serves no getTokenLargestAccounts: the holder is proven from the offered token account itself (owner, mint, amount 1, frozen)", async () => {
    const w = world(); const { text } = await offer(w, 400_000_000n);
    expect((await inspect(w, text)).problems).toEqual([]);
    // the offered token account is a different account of the NFT mint, not frozen / empty: refused with the holder sentence
    const tok = w.chain.accts.get(w.sellerTok.toBase58())!; tok.data[108] = 1;
    expect((await inspect(w, text)).problems.join("|")).toMatch(/does not hold this NFT right now|not hold the NFT frozen/);
    tok.data[108] = 2; u64(tok.data, 64, 0n);
    expect((await inspect(w, text)).problems.join("|")).toMatch(/does not hold this NFT right now/);
  });
  it("an unsigned offer and an expired offer are refused", async () => {
    const w = world(); const { built } = await offer(w, 400_000_000n);
    const unsigned = new Transaction({ feePayer: w.seller.publicKey, blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }).add(...built.tx.instructions);
    expect((await inspect(w, encodeSaleOffer(unsigned, built.lastValidBlockHeight))).problems.join("|")).toMatch(/not signed by the seller/);
    w.chain.height += 1000;
    expect((await inspect(w, encodeSaleOffer(built.tx, built.lastValidBlockHeight))).problems.join("|")).toMatch(/expired/);
  });
  it("the buyer cannot pay: refused before signing", async () => {
    const w = world(); w.chain.balances.set(w.buyerQuote.toBase58(), 5n); const { text } = await offer(w, 400_000_000n);
    expect((await inspect(w, text)).problems.join("|")).toMatch(/not have enough/);
  });
  it("the seller makes an offer to himself: refused at build; an offer inspected by the seller is refused", async () => {
    const w = world();
    await expect(buildSaleOffer(conn(w), PROGRAM, { rec: w.rec, seller: w.seller.publicKey, sellerTok: w.sellerTok, buyer: w.seller.publicKey, price: 1n, quoteMint: QUOTE, quoteDecimals: 6 })).rejects.toThrow(/another wallet/);
    const { text } = await offer(w, 1n);
    expect((await inspectSaleOffer(conn(w), PROGRAM, text, w.seller.publicKey, pins)).problems.join("|")).toMatch(/your own wallet/);
  });
  it("a gift (price 0) has no payment and no snapshot: it passes, is flagged as a gift, and a payment added to a gift is refused", async () => {
    const w = world(); const { built, text } = await offer(w, 0n);
    expect(built.gift).toBe(true);
    const v = await inspect(w, text);
    expect([v.ok, v.gift, v.price]).toEqual([true, true, 0n]);
    const sneaky = await offer(w, 0n, (tx) => { tx.instructions.splice(2, 0, createTransferCheckedInstruction(w.buyerQuote, QUOTE, w.sellerQuote, w.buyer.publicKey, 5n, 6)); });
    expect((await inspect(w, sneaky.text)).problems.join("|")).toMatch(/GIFT/);
  });
  it("garbage is not an offer", async () => {
    const w = world();
    expect((await inspect(w, "abc")).problems).toEqual(["This is not a position offer."]);
    expect(() => decodeSaleOffer(Buffer.from(JSON.stringify({ v: 1 })).toString("base64"))).toThrow(/not a position offer/);
  });
});

describe("reads", () => {
  it("listHeldPositions finds the frozen amount-1 NFT of this Core + Dex and nothing else; resolvePositionRecord takes a record or a mint", async () => {
    const w = world();
    const held = await listHeldPositions(conn(w), PROGRAM, w.seller.publicKey, { percolator: CORE, dex: DEX });
    expect(held).toHaveLength(1);
    expect([held[0].rec.equals(w.rec), held[0].holderTok.equals(w.sellerTok), held[0].nftMint.equals(w.nft)]).toEqual([true, true, true]);
    expect(await listHeldPositions(conn(w), PROGRAM, w.seller.publicKey, { percolator: k(), dex: DEX })).toEqual([]);
    expect(await listHeldPositions(conn(w), PROGRAM, w.buyer.publicKey, { percolator: CORE, dex: DEX })).toEqual([]);
    expect((await resolvePositionRecord(conn(w), PROGRAM, w.rec))?.rec.equals(w.rec)).toBe(true);
    expect((await resolvePositionRecord(conn(w), PROGRAM, w.nft))?.rec.equals(w.rec)).toBe(true);
    expect(await resolvePositionRecord(conn(w), PROGRAM, k())).toBeNull();
  });
});
