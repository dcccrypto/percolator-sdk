/**
 * Position NFT (PositionCustody) at the level an app needs: mint, find what a wallet holds, redeem, and the sale of a position as ONE
 * transaction the seller builds and signs first and the buyer inspects before signing.
 *
 * Everything on chain is the vendored client's (`custody.ts`: Op 0 Open, Op 1 Withdraw, Op 5 Close, Op 7 Transfer with its
 * sale commitment, `verifyPosition`, `checkSaleTransaction`). This file only composes it:
 *   - mint        two transactions (fresh accounts do not fit in one with Open): `planMintNft`
 *   - sale        [ComputeBudget, buyer's NFT ATA (CreateIdempotent), buyer's payment (SPL TransferChecked), Op 7 LAST]; the seller is the fee payer and
 *                 the holder (signs Op 7), the buyer signs as payer of the price and as destination owner. A price of 0 is a gift (`giftCommit`).
 *   - buyer       `inspectSaleOffer` re-reads the position itself (snapshot, legs, mark prices), builds the commitment it is willing to accept
 *                 from its OWN read and hands the compiled message to `checkSaleTransaction`; it never trusts numbers carried by the offer.
 * What the chain refuses and with which code (993 snapshot, 994 expired, 995 Op 7 not last, 996 leg market, 997 value drift, 982 not holder, ...):
 * `CERR` in the vendored client; decode a code with `describeCompanionError(code, "positionCustody")` (980/981 collide with FeedRelay).
 */
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction,
} from "@solana/web3.js";
import {
  ACCOUNT_SIZE, MINT_SIZE, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createInitializeAccount3Instruction, createInitializeMint2Instruction,
  createTransferCheckedInstruction, getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import * as custody from "./custody.js";
import { loadMarkets } from "../core2/reads.js";
import { parsePortfolio } from "../core2/accounts.js";
import { portfolioHealth } from "../core2/health.js";

const { CUSTODY_REC_SIZE, PORTFOLIO_BYTES, SALE_WINDOW_SLOTS } = custody;
const NFT_MINT_OFFSET = 104; // CustodyRec.nftMint
const REC_MAGIC = 0x53554350;
/** browser-safe little-endian u64 read (older Buffer polyfills lack the BigInt accessors) */
const u64le = (b: Uint8Array, o: number): bigint => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(o, true);

// ------------------------------------------------------------------------------------------------------------------ mint

export interface MintNftAccounts { rec: Keypair; portfolio: Keypair; nftMint: Keypair; tok: Keypair }
export const freshMintNftAccounts = (): MintNftAccounts => ({ rec: Keypair.generate(), portfolio: Keypair.generate(), nftMint: Keypair.generate(), tok: Keypair.generate() });
export interface TxPlan { instructions: TransactionInstruction[]; signers: Keypair[] }
export interface MintNftPlan {
  /** transaction 1: create the record, the NFT mint (authority + freeze authority = custody PDA) and the holder's NFT token account. The position's Core account is NOT created here. */
  prepare: TxPlan;
  /** transaction 2: create the position's Core trading account (904 B, owned by Core, signs Open) and custody Open in ONE transaction (birth: the portfolio is initialised with the custody PDA as owner,
   *  the NFT is minted, supply fixed at 1, and frozen). Creating the portfolio here, not in transaction 1, leaves no Core-owned blank account that a third party could InitPortfolio under
   *  its own owner between the two transactions. The only remaining grief is pre-funding the not-yet-published portfolio address,
   *  which fails transaction 2 atomically (nothing is locked): rebuild it with `replanOpen` and a new portfolio keypair; rec, mint and token account are reused. */
  open: TxPlan;
  rec: PublicKey; portfolio: PublicKey; nftMint: PublicKey; holderTok: PublicKey; custodyPda: PublicKey; bump: number;
}
/** `rent` = rent-exempt lamports for each account size (the caller reads them once: `getMinimumBalanceForRentExemption`). */
export function planMintNft(a: {
  program: PublicKey; core: PublicKey; dex: PublicKey; owner: PublicKey; accounts: MintNftAccounts;
  rent: { rec: number; portfolio: number; mint: number; token: number };
}): MintNftPlan {
  const { accounts: x } = a, k = (kp: Keypair) => kp.publicKey;
  const [pda, bump] = custody.deriveCustodyPda(a.program, k(x.rec));
  return {
    rec: k(x.rec), portfolio: k(x.portfolio), nftMint: k(x.nftMint), holderTok: k(x.tok), custodyPda: pda, bump,
    prepare: {
      signers: [x.rec, x.nftMint, x.tok],
      instructions: [
        SystemProgram.createAccount({ fromPubkey: a.owner, newAccountPubkey: k(x.rec), lamports: a.rent.rec, space: CUSTODY_REC_SIZE, programId: a.program }),
        SystemProgram.createAccount({ fromPubkey: a.owner, newAccountPubkey: k(x.nftMint), lamports: a.rent.mint, space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
        createInitializeMint2Instruction(k(x.nftMint), 0, pda, pda, TOKEN_PROGRAM_ID),
        SystemProgram.createAccount({ fromPubkey: a.owner, newAccountPubkey: k(x.tok), lamports: a.rent.token, space: ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
        createInitializeAccount3Instruction(k(x.tok), k(x.nftMint), a.owner, TOKEN_PROGRAM_ID),
      ],
    },
    open: {
      signers: [x.rec, x.portfolio],
      instructions: [
        SystemProgram.createAccount({ fromPubkey: a.owner, newAccountPubkey: k(x.portfolio), lamports: a.rent.portfolio, space: PORTFOLIO_BYTES, programId: a.core }),
        custody.open(a.program, {
          rec: k(x.rec), opener: a.owner, percolator: a.core, custodyPda: pda, dex: a.dex, portfolio: k(x.portfolio), nftMint: k(x.nftMint), openerTok: k(x.tok),
          tokenProgram: TOKEN_PROGRAM_ID, bump, cfg: custody.deriveCfgPda(a.program)[0],
        }),
      ],
    },
  };
}

/** Transaction 2 again with a NEW portfolio keypair, after the first attempt failed (see `MintNftPlan.open`). Transaction 1 stays as it is: it did not touch the portfolio. */
export function replanOpen(plan: MintNftPlan, a: Parameters<typeof planMintNft>[0], portfolio: Keypair): MintNftPlan {
  if (portfolio.publicKey.equals(plan.portfolio)) throw new Error("replanOpen: use a new portfolio keypair");
  const next = planMintNft({ ...a, accounts: { ...a.accounts, portfolio } });
  // transaction 1 is reused, so everything it created or bound must be what `a` describes: record (via the custody PDA), mint, token account, and the token account's owner
  const same = next.nftMint.equals(plan.nftMint) && next.holderTok.equals(plan.holderTok) && next.custodyPda.equals(plan.custodyPda) && next.bump === plan.bump; // custodyPda + bump are derived from the record
  const initTok = plan.prepare.instructions.find((i) => i.programId.equals(TOKEN_PROGRAM_ID) && i.data[0] === 18); // InitializeAccount3: [18, owner(32)]
  if (!same || !initTok || !new PublicKey(initTok.data.subarray(1, 33)).equals(a.owner))
    throw new Error("replanOpen: the accounts, owner or program are not the ones this plan was made from");
  return { ...next, prepare: plan.prepare };
}

// ------------------------------------------------------------------------------------------------------------------ redeem / withdraw

/** The accounts custody's Op 1 needs, from a Core `WithdrawCollateral` instruction built for the custody PDA as owner (`LeanClient.withdraw`:
 *  [Core RefreshPortfolio, Core op 7]). Returns the same list with the Core withdraw replaced by custody's own wrapper (holder signs). */
export function wrapCoreWithdraw(program: PublicKey, holder: custody.Holder, coreIxs: TransactionInstruction[], amount: bigint): TransactionInstruction[] {
  const core = coreIxs[coreIxs.length - 1];
  if (!core || core.data[0] !== 7) throw new Error("withdraw: the last instruction must be a Core WithdrawCollateral (op 7)");
  const k = core.keys.map((x) => x.pubkey);
  if (k.length < 7) throw new Error("withdraw: a Core WithdrawCollateral has at least 7 accounts");
  const w = custody.withdraw(program, holder, { dex: k[0], portfolio: k[1], destTok: k[3], mint: k[4], vault: k[5], tokenProgram: k[6], amount, markets: k.slice(7) });
  return [...coreIxs.slice(0, -1), w];
}

// ------------------------------------------------------------------------------------------------------------------ reads

export interface HeldPosition { rec: PublicKey; record: custody.CustodyRec; nftMint: PublicKey; holderTok: PublicKey }

async function recordsOfMints(conn: Connection, program: PublicKey, mints: PublicKey[]): Promise<{ rec: PublicKey; record: custody.CustodyRec }[]> {
  const rows = mints.length <= 8
    ? (await Promise.all(mints.map((m) => conn.getProgramAccounts(program, { commitment: "confirmed", filters: [{ dataSize: CUSTODY_REC_SIZE }, { memcmp: { offset: NFT_MINT_OFFSET, bytes: m.toBase58() } }] })))).flat()
    : await conn.getProgramAccounts(program, { commitment: "confirmed", filters: [{ dataSize: CUSTODY_REC_SIZE }] });
  const want = new Set(mints.map((m) => m.toBase58()));
  const out: { rec: PublicKey; record: custody.CustodyRec }[] = [];
  for (const r of rows) {
    const d = Buffer.from(r.account.data);
    if (d.length !== CUSTODY_REC_SIZE || d.readUInt32LE(0) !== REC_MAGIC) continue;
    const record = custody.parseCustodyRec(d);
    if (want.has(record.nftMint.toBase58())) out.push({ rec: r.pubkey, record });
  }
  return out;
}

/** Position NFTs `owner` holds right now: frozen, amount 1, 0 decimals token accounts, whose mint is the NFT of a custody record of this Core + Dex. */
export async function listHeldPositions(conn: Connection, program: PublicKey, owner: PublicKey, pins: { percolator: PublicKey; dex: PublicKey }): Promise<HeldPosition[]> {
  const toks = await conn.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }, "confirmed");
  const cand = new Map<string, PublicKey>();
  for (const t of toks.value) {
    const i = (t.account.data as { parsed?: { info?: { mint: string; state: string; tokenAmount?: { amount: string; decimals: number } } } }).parsed?.info;
    if (i && i.tokenAmount?.amount === "1" && i.tokenAmount.decimals === 0 && i.state === "frozen") cand.set(i.mint, t.pubkey);
  }
  if (!cand.size) return [];
  const recs = await recordsOfMints(conn, program, [...cand.keys()].map((m) => new PublicKey(m)));
  return recs.filter((r) => r.record.percolator.equals(pins.percolator) && r.record.dex.equals(pins.dex))
    .map((r) => ({ rec: r.rec, record: r.record, nftMint: r.record.nftMint, holderTok: cand.get(r.record.nftMint.toBase58())! }))
    .sort((a, b) => a.rec.toBase58().localeCompare(b.rec.toBase58()));
}

/** What a buyer pasted: a record address or an NFT mint address. null = neither. */
export async function resolvePositionRecord(conn: Connection, program: PublicKey, address: PublicKey): Promise<{ rec: PublicKey; record: custody.CustodyRec } | null> {
  const info = await conn.getAccountInfo(address, "confirmed");
  if (info?.owner.equals(program)) {
    const d = Buffer.from(info.data);
    return d.length === CUSTODY_REC_SIZE && d.readUInt32LE(0) === REC_MAGIC ? { rec: address, record: custody.parseCustodyRec(d) } : null;
  }
  return (await recordsOfMints(conn, program, [address]))[0] ?? null;
}

/** Does `tok` hold the position NFT now: an SPL token account of `nftMint` owned by `owner` with amount 1, frozen (what custody makes and keeps)? One plain account read:
 *  nothing here needs `getTokenLargestAccounts`, which an app's RPC proxy may not serve. The NFT mint has supply 1 (`verifyPosition` checks it), so the account that
 *  holds the one token IS the holder. */
export async function holdsPositionNft(conn: Connection, tok: PublicKey, nftMint: PublicKey, owner: PublicKey): Promise<boolean> {
  const i = await conn.getAccountInfo(tok, "confirmed");
  if (!i || !i.owner.equals(TOKEN_PROGRAM_ID) || i.data.length !== 165) return false;
  const d = Buffer.from(i.data);
  return new PublicKey(d.subarray(0, 32)).equals(nftMint) && new PublicKey(d.subarray(32, 64)).equals(owner) && u64le(d, 64) === 1n && d[108] === 2;
}

// ------------------------------------------------------------------------------------------------------------------ sale terms

/** Default tolerance of a sale: 1 % (100 bps) of the mark per leg and of the position value, both ways in time (window = SALE_WINDOW_SLOTS). */
export const DEFAULT_SALE_SLIPPAGE_BPS = 100n;
/** `maxMarkMove` (E6 price units, one bound for every leg: the largest `mark * bps` of the legs, rounded up) and `maxValueDrop` (quote atoms: `value * bps`, rounded up, at least 1 when the position has legs). */
export function saleBounds(sn: { legs: { markPrice: bigint }[]; value: bigint }, slippageBps: bigint = DEFAULT_SALE_SLIPPAGE_BPS): { maxValueDrop: bigint; maxMarkMove: bigint } {
  if (slippageBps < 0n || slippageBps > 10_000n) throw new RangeError("slippageBps must be 0..10000");
  const mark = sn.legs.reduce((m, l) => (l.markPrice > m ? l.markPrice : m), 0n);
  const ceil = (x: bigint) => (x * slippageBps + 9_999n) / 10_000n;
  const drop = sn.legs.length ? ceil(sn.value > 0n ? sn.value : 0n) : 0n;
  return { maxMarkMove: ceil(mark), maxValueDrop: sn.legs.length && drop === 0n ? 1n : drop };
}

// ------------------------------------------------------------------------------------------------------------------ the offer

export const OFFER_COMPUTE_UNITS = 400_000;
export interface SaleOfferEnvelope { v: 2; tx: string; lastValidBlockHeight: number }

export interface BuiltSaleOffer {
  /** unsigned legacy transaction: fee payer = seller, buyer signs too. The seller signs it (`wallet.signTransaction`) and hands `encodeSaleOffer(signed, ...)` to the buyer. */
  tx: Transaction;
  lastValidBlockHeight: number;
  rec: PublicKey; nftMint: PublicKey; buyerNftTok: PublicKey;
  commit: custody.SaleCommit; gift: boolean; price: bigint;
  snapshotSlot: bigint; value: bigint;
}
/** SELLER side. Reads the position once (`snapshotPosition`), commits to those exact bytes with the default (or given) tolerance and builds the transaction.
 *  `price` 0 = a gift (the commitment of a gift carries no snapshot; spec: Gift). The caller must have the seller refresh the portfolio first (Pending claims). */
export async function buildSaleOffer(conn: Connection, program: PublicKey, a: {
  rec: PublicKey; seller: PublicKey; sellerTok: PublicKey; buyer: PublicKey; price: bigint; quoteMint: PublicKey; quoteDecimals: number;
  slippageBps?: bigint; windowSlots?: bigint; computeUnits?: number;
}): Promise<BuiltSaleOffer> {
  if (a.price < 0n) throw new RangeError("price must be >= 0");
  if (a.buyer.equals(a.seller)) throw new Error("the buyer must be another wallet");
  const sn = await custody.snapshotPosition(conn, program, a.rec);
  const gift = a.price === 0n;
  const commit = gift ? custody.giftCommit(sn.slot + (a.windowSlots ?? SALE_WINDOW_SLOTS)) : custody.saleCommit(sn, { ...saleBounds(sn, a.slippageBps), window: a.windowSlots });
  const [pda] = custody.deriveCustodyPda(program, a.rec);
  const buyerNftTok = getAssociatedTokenAddressSync(sn.rec.nftMint, a.buyer);
  const sellerQuote = getAssociatedTokenAddressSync(a.quoteMint, a.seller), buyerQuote = getAssociatedTokenAddressSync(a.quoteMint, a.buyer);
  const bh = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: a.seller, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight });
  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: a.computeUnits ?? OFFER_COMPUTE_UNITS }),
    createAssociatedTokenAccountIdempotentInstruction(a.seller, buyerNftTok, a.buyer, sn.rec.nftMint),
    ...(gift ? [] : [createTransferCheckedInstruction(buyerQuote, a.quoteMint, sellerQuote, a.buyer, a.price, a.quoteDecimals)]),
    custody.transfer(program, { rec: a.rec, holder: a.seller, holderTok: a.sellerTok, percolator: sn.rec.percolator, custodyPda: pda },
      { portfolio: sn.portfolio, nftMint: sn.rec.nftMint, destTok: buyerNftTok, destOwner: a.buyer, commit }),
  );
  return { tx, lastValidBlockHeight: bh.lastValidBlockHeight, rec: a.rec, nftMint: sn.rec.nftMint, buyerNftTok, commit, gift, price: a.price, snapshotSlot: sn.slot, value: sn.value };
}

export const encodeSaleOffer = (tx: Transaction, lastValidBlockHeight: number): string =>
  Buffer.from(JSON.stringify({ v: 2, tx: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), lastValidBlockHeight } satisfies SaleOfferEnvelope)).toString("base64");
export function decodeSaleOffer(text: string): { tx: Transaction; lastValidBlockHeight: number } {
  let env: SaleOfferEnvelope;
  try { env = JSON.parse(Buffer.from(text.trim(), "base64").toString("utf8")); } catch { throw new Error("This is not a position offer."); }
  if (env?.v !== 2 || typeof env.tx !== "string" || typeof env.lastValidBlockHeight !== "number") throw new Error("This is not a position offer.");
  try { return { tx: Transaction.from(Buffer.from(env.tx, "base64")), lastValidBlockHeight: env.lastValidBlockHeight }; } catch { throw new Error("This is not a position offer."); }
}

export interface SaleOfferView {
  /** no problem found: it is reasonable to sign */
  ok: boolean;
  /** reasons NOT to sign */
  problems: string[];
  /** things to know that do not forbid signing */
  warnings: string[];
  seller: PublicKey | null; rec: PublicKey | null; nftMint: PublicKey | null;
  price: bigint; gift: boolean;
  /** position value from the buyer's own read (capital + locked margin + PnL, `positionValue`) */
  value: bigint | null;
  /** capital + legs as the buyer's own read shows them */
  capital: bigint | null; locked: bigint | null; legCount: number | null;
  blocksLeft: number | null;
}

/** The price, insurance and buffer keys of the given markets, for `inspectSaleOffer`. Give it only markets you trust: those of your own manifest (address and number, `Object.values(deployment.markets)`),
 *  never those of the offer. Throws when the market at an address is not that one: a closed market's address can be made again with somebody else's price key. */
export async function trustedMarketAuths(conn: Connection, o: { percolator: PublicKey; dex: PublicKey }, markets: readonly { market: PublicKey; marketId: bigint }[]): Promise<PublicKey[]> {
  const all = await loadMarkets(conn, o.percolator, markets.map((x) => x.market)), keys = new Map<string, PublicKey>();
  for (const { market, marketId } of markets) {
    const m = all.get(market.toBase58())!;
    if (!m.dex.equals(o.dex)) throw new Error(`market ${market.toBase58()} belongs to another dex (${m.dex.toBase58()})`);
    if (m.marketId !== marketId) throw new Error(`market ${market.toBase58()} has number ${m.marketId}, the manifest says ${marketId}: it was closed and made again`);
  }
  for (const m of all.values()) for (const k of [m.oracleAuth, m.insuranceAuth, m.bufferAuth]) if (k && !k.equals(PublicKey.default)) keys.set(k.toBase58(), k);
  return [...keys.values()];
}

/** BUYER side. Everything is read again from the chain; the offer supplies only the transaction. `maxPrice` = the most the buyer wants to pay (default: the position value of the buyer's own read).
 *  Needs: the Core + Dex pins of this deployment, the quote mint (the payment must be that), and `trustedOracleAuths`: the keys that may set a price of,
 *  or hold the insurance or buffer of, a market the position is in (`trustedMarketAuths` reads them from the markets of your manifest). Whoever holds such a
 *  key can move the price after the sale and take what the buyer paid (spec: R-7), and he need not be the seller's own wallet. So a position in a market
 *  whose keys are not in the list is a problem, and without a list every position with a leg is. */
export async function inspectSaleOffer(conn: Connection, program: PublicKey, text: string, buyer: PublicKey, o: {
  percolator: PublicKey; dex: PublicKey; quoteMint: PublicKey; quoteDecimals: number;
  slippageBps?: bigint; maxPrice?: bigint; trustedOracleAuths: PublicKey[];
}): Promise<SaleOfferView> {
  const problems: string[] = [], warnings: string[] = [];
  const view: SaleOfferView = { ok: false, problems, warnings, seller: null, rec: null, nftMint: null, price: 0n, gift: false, value: null, capital: null, locked: null, legCount: null, blocksLeft: null };
  let dec: ReturnType<typeof decodeSaleOffer>;
  try { dec = decodeSaleOffer(text); } catch (e) { problems.push((e as Error).message); return view; }
  const { tx } = dec;
  const msg = tx.compileMessage();
  const ixs = msg.compiledInstructions.map((c) => ({ prog: msg.staticAccountKeys[c.programIdIndex], acc: c.accountKeyIndexes.map((i) => msg.staticAccountKeys[i]), data: Buffer.from(c.data) }));
  const op7 = ixs.find((x) => x.prog.equals(program) && x.data[0] === 7);
  if (!op7 || op7.acc.length < 12) { problems.push("the offer does not transfer a position NFT of this deployment"); return view; }
  const seller = op7.acc[1], rec = op7.acc[0];
  view.seller = seller; view.rec = rec; view.nftMint = op7.acc[6];
  if (seller.equals(buyer)) problems.push("this offer was made by your own wallet");
  const height = await conn.getBlockHeight("confirmed");
  view.blocksLeft = dec.lastValidBlockHeight - height;
  if (view.blocksLeft <= 0) problems.push("this offer has expired: ask the seller for a new one");
  else if (view.blocksLeft < 20) warnings.push("this offer is about to expire");

  const found = await resolvePositionRecord(conn, program, rec);
  if (!found) { problems.push("this is not a position NFT of this deployment"); return view; }
  const holderTok = op7.acc[2];
  const holds = await holdsPositionNft(conn, holderTok, found.record.nftMint, seller);
  if (!holds) problems.push("the sender does not hold this NFT right now");

  let sn: Awaited<ReturnType<typeof custody.snapshotPosition>>;
  try { sn = await custody.snapshotPosition(conn, program, rec); } catch (e) { problems.push(`could not read the position: ${(e as Error).message}`); return view; }
  view.value = sn.value; view.capital = sn.capital; view.locked = sn.totalLockedMm; view.legCount = sn.activeLegs;

  problems.push(...await custody.verifyPosition(conn, program, rec, { percolator: o.percolator, dex: o.dex, sellerTok: holderTok, seller, snapshot: sn.snapshot, trustedOracleAuths: o.trustedOracleAuths ?? [] }));

  if (sn.legs.length) {
    const h = portfolioHealth(parsePortfolio(sn.data), await loadMarkets(conn, o.percolator, sn.legs.map((l) => l.market)), sn.slot);
    if (h.state === "takeover" || h.state === "broke") problems.push(h.state === "broke" ? "the position owes more than it has: anybody may close it" : "the position is below its maintenance margin: anybody may take it over right now, and its holder pays the fee");
    else if (h.state === "belowMaintenance") warnings.push("the position is below its maintenance margin");
  }

  let commit: custody.SaleCommit | null = null;
  try { commit = custody.parseTransfer(op7.data, op7.acc.slice(12)); } catch (e) { problems.push((e as Error).message); }
  const gift = commit ? custody.isGiftCommit(commit) : false;
  view.gift = gift;
  const want = gift && commit ? custody.giftCommit(sn.slot + SALE_WINDOW_SLOTS) : custody.saleCommit(sn, { ...saleBounds(sn, o.slippageBps), deadlineSlot: sn.slot + SALE_WINDOW_SLOTS });

  // the payment: found by shape; the price is what it says, the check below pins source, destination, mint and signer
  const buyerQuote = getAssociatedTokenAddressSync(o.quoteMint, buyer), sellerQuote = getAssociatedTokenAddressSync(o.quoteMint, seller);
  const payIx = ixs.find((x) => x.prog.equals(TOKEN_PROGRAM_ID) && x.data[0] === 12 && x.acc.length === 4 && x.acc[3].equals(buyer));
  let price = 0n;
  if (payIx) {
    price = u64le(payIx.data, 1);
    if (!payIx.acc[1].equals(o.quoteMint) || payIx.data[9] !== o.quoteDecimals) problems.push("the payment is not in this deployment's quote token");
    if (!payIx.acc[0].equals(buyerQuote)) problems.push("the payment would not come from your own token account of the quote token");
    if (!payIx.acc[2].equals(sellerQuote)) problems.push("the payment would not go to the seller's token account of the quote token");
  }
  view.price = price;
  const buyerNft = getAssociatedTokenAddressSync(found.record.nftMint, buyer);
  problems.push(...custody.checkSaleTransaction(tx, {
    program, rec, buyer, destTok: buyerNft, commit: want,
    payment: payIx ? { kind: "spl", source: buyerQuote, dest: sellerQuote, amount: price } : undefined,
  }));
  if (payIx) {
    const bal = await conn.getTokenAccountBalance(buyerQuote, "confirmed").then((r) => BigInt(r.value.amount), () => 0n);
    if (bal < price) problems.push("you do not have enough of the quote token for this offer");
  }
  const cap = o.maxPrice ?? sn.value;
  if (price > cap) problems.push(`the price ${price} is higher than ${o.maxPrice !== undefined ? "the most you agreed to pay" : "the position's value"} (${cap})`);
  if (!tx.signatures.some((s) => s.publicKey.equals(seller) && s.signature)) problems.push("the offer is not signed by the seller");
  if (sn.unbackedClaims > 0n) warnings.push(`the position has ${sn.unbackedClaims} of profit that the market has not paid into its capital yet`);
  view.ok = problems.length === 0;
  return view;
}
