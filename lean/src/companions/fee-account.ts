/**
 * Which token account takes the creator's part of `launcher.distribute`.
 *
 * The program takes any token account of the classic Token program with the right mint, owned by the recorded creator and not frozen
 * (Launcher.lean `checkDestTok`). A creator can hand their usual (associated) account to another key: it is then refused (908) for as long as it stays so,
 * the fees wait, and whoever leaves the market's buffer meanwhile leaves without a share of them. So another account of the creator's is
 * taken then. The payer can make one without the creator, at an address that follows from the payer and the creator and is found again.
 * SOL that somebody sent to such an address is no hindrance.
 *
 * Put `setup` in front of `distribute`, in the same transaction, and pass `account` as `creatorTok`. The payer signs both and pays the rent.
 */
import { PublicKey, SystemProgram, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createInitializeAccount3Instruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { rentAt, rentExempt } from "../core2/create.js";
import { inTime } from "../core2/wait.js";

const TOKEN_ACCOUNT_SIZE = 165;
/** how many further accounts one payer tries for one creator */
export const OTHER_FEE_ACCOUNTS = 4;
/** so long the list of the creator's accounts is waited for */
const LIST_MS = 5_000;
/** so long the rent is waited for: the known price does as well */
const RENT_MS = 5_000;

type Info = { owner: PublicKey; data: Uint8Array; lamports: number } | null | undefined;

/** can `distribute` pay into this account? */
export function canTakeFees(a: Pick<NonNullable<Info>, "owner" | "data"> | null | undefined, mint: PublicKey, owner: PublicKey): boolean {
  return !!a && a.owner.equals(TOKEN_PROGRAM_ID) && a.data.length >= TOKEN_ACCOUNT_SIZE
    && mint.equals(new PublicKey(a.data.subarray(0, 32))) && owner.equals(new PublicKey(a.data.subarray(32, 64))) && a.data[108] === 1;
}
/** no account here yet: it can be made, also when somebody has sent SOL to the address */
const nothingThere = (a: Info): boolean => !a || (a.owner.equals(SystemProgram.programId) && a.data.length === 0);

export interface CreatorFeeAccount {
  account: PublicKey;
  /** what makes the account, in front of `distribute`. For the usual account it is always there and does nothing when the account is; empty when another one is there already */
  setup: TransactionInstruction[];
  /** set when `setup` makes a further account, which can be made only once: a second transaction with the same `setup` fails after the first has landed */
  once?: PublicKey;
}

/** may only its owner close it? A stranger can make an account, name themselves as the one who may close it and hand it to the creator: the Token program keeps that, and they could close it under a payout */
const onlyTheOwnerCloses = (d: Uint8Array, owner: PublicKey): boolean => d[129] === 0 || owner.equals(new PublicKey(d.subarray(133, 165)));
/** an account of the creator's that takes the fees already, whoever made it (a helper, another staker, the creator): the fullest. `null` also when the node does not list them */
async function held(connection: Pick<Connection, "getTokenAccountsByOwner">, mint: PublicKey, owner: PublicKey): Promise<PublicKey | null> {
  try {
    const amount = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset + 64, 8).getBigUint64(0, true);
    const { value } = await inTime(connection.getTokenAccountsByOwner(owner, { mint }, "confirmed"), LIST_MS);
    const best = value.filter((x) => canTakeFees(x.account, mint, owner) && onlyTheOwnerCloses(x.account.data, owner))
      .sort((a, b) => { const d = amount(b.account.data) - amount(a.account.data); return d ? (d > 0n ? 1 : -1) : a.pubkey.toBase58() < b.pubkey.toBase58() ? -1 : 1; })[0];
    return best?.pubkey ?? null;
  } catch { return null; }
}

/**
 * The creator's usual account when it can take the fees or is not there yet, else another of theirs that can take them, else the first of
 * `payer`'s further ones for this creator that can be made. `null`: none of them can; the fees wait, and another payer can still pay them out.
 */
export async function creatorFeeAccount(
  connection: Pick<Connection, "getMultipleAccountsInfo" | "getMinimumBalanceForRentExemption" | "getTokenAccountsByOwner">,
  a: { payer: PublicKey; creator: PublicKey; mint: PublicKey },
): Promise<CreatorFeeAccount | null> {
  const usual = getAssociatedTokenAddressSync(a.mint, a.creator, true);
  const [at] = await inTime(connection.getMultipleAccountsInfo([usual], "confirmed"));
  // made in front also when it is there: the creator can close an empty one between this read and the payout, which the program then refuses (908)
  if (canTakeFees(at, a.mint, a.creator) || nothingThere(at)) return { account: usual, setup: [createAssociatedTokenAccountIdempotentInstruction(a.payer, usual, a.creator, a.mint)] };
  const theirs = await held(connection, a.mint, a.creator);
  if (theirs) return { account: theirs, setup: [] };

  const others = await Promise.all(Array.from({ length: OTHER_FEE_ACCOUNTS }, async (_, i) => {
    const seed = `fees${i}:${a.creator.toBase58()}`.slice(0, 32);
    return { seed, address: await PublicKey.createWithSeed(a.payer, seed, TOKEN_PROGRAM_ID) };
  }));
  const there = await inTime(connection.getMultipleAccountsInfo(others.map((x) => x.address), "confirmed"));
  const ready = others.find((_, i) => canTakeFees(there[i], a.mint, a.creator));
  if (ready) return { account: ready.address, setup: [] };
  const i = there.findIndex(nothingThere);
  if (i < 0) return null;
  const { seed, address } = others[i]!;
  // (`rentAt` refuses a node that names more than twice the known price: what is sent here goes into an account that the creator can close.
  // No answer, an error (web3.js says 0 then) or 0: the known price, or the account would be left without its rent and the transaction refused)
  // (the balance is the node's word too: one below nothing is refused as `readSnapshot` does; what is there only makes the sum smaller than the rent)
  const has = there[i]?.lamports ?? 0;
  if (!(has >= 0)) throw new Error(`the node says that ${address.toBase58()} holds ${has} lamports: ask another node`);
  const said = await rentAt({ getMinimumBalanceForRentExemption: (size: number) => inTime(connection.getMinimumBalanceForRentExemption(size), RENT_MS).catch(() => 0) }, TOKEN_ACCOUNT_SIZE);
  const short = (said || rentExempt(TOKEN_ACCOUNT_SIZE)) - Math.max(0, has);
  return {
    account: address, once: address,
    setup: [
      ...(short > 0 ? [SystemProgram.transfer({ fromPubkey: a.payer, toPubkey: address, lamports: short })] : []),
      SystemProgram.allocate({ accountPubkey: address, basePubkey: a.payer, seed, space: TOKEN_ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
      createInitializeAccount3Instruction(address, a.mint, a.creator, TOKEN_PROGRAM_ID),
    ],
  };
}
