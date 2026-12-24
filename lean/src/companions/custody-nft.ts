/**
 * Position NFT (PositionCustody) at the level an app needs: mint, find what a wallet holds, withdraw. Everything on chain is the vendored
 * client's (`custody-public.ts`); this file only composes it. A mint is two transactions (the fresh accounts do not fit in one with Open): `planMintNft`.
 * Giving or selling a position to another wallet is not in this package: see CHANGELOG.md.
 * What the chain refuses and with which code: `CERR`; decode a code with `describeCompanionError(code, "positionCustody")` (980/981 collide with FeedRelay).
 */
import { Connection, Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { ACCOUNT_SIZE, MINT_SIZE, TOKEN_PROGRAM_ID, createInitializeAccount3Instruction, createInitializeMint2Instruction } from "@solana/spl-token";
import * as custody from "./custody-public.js";

const { CUSTODY_REC_SIZE, PORTFOLIO_BYTES } = custody;
const NFT_MINT_OFFSET = 104; // CustodyRec.nftMint
const REC_MAGIC = 0x53554350;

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
