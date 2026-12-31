/**
 * Which token account takes the creator's part of `launcher.distribute`.
 *
 * The program takes any token account of the classic Token program with the right mint, owned by the recorded creator and not frozen
 * (Launcher.lean `checkDestTok`). A creator can hand their usual (associated) account to another key: it is then refused for good (908),
 * the fees wait, and whoever leaves the market's buffer meanwhile leaves without a share of them. So another account of the creator's is
 * taken then. The payer can make one without the creator, at an address that follows from the payer and the creator and is found again.
 * SOL that somebody sent to such an address is no hindrance.
 *
 * Put `setup` in front of `distribute`, in the same transaction, and pass `account` as `creatorTok`. The payer signs both and pays the rent.
 */
import { PublicKey, SystemProgram, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createInitializeAccount3Instruction, getAssociatedTokenAddressSync } from "@solana/spl-token";

const TOKEN_ACCOUNT_SIZE = 165;
/** how many further accounts one payer tries for one creator */
export const OTHER_FEE_ACCOUNTS = 4;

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
  /** what makes the account, in front of `distribute`; empty when it is there */
  setup: TransactionInstruction[];
  /** set when `setup` makes a further account, which can be made only once: a second transaction with the same `setup` fails after the first has landed */
  once?: PublicKey;
}

/**
 * The creator's usual account when it can take the fees or is not there yet, else one of `payer`'s further ones for this creator: the first
 * that can take them, else the first that can be made. `null`: none of them can; the fees wait, and another payer can still pay them out.
 */
export async function creatorFeeAccount(
  connection: Pick<Connection, "getMultipleAccountsInfo" | "getMinimumBalanceForRentExemption">,
  a: { payer: PublicKey; creator: PublicKey; mint: PublicKey },
): Promise<CreatorFeeAccount | null> {
  const usual = getAssociatedTokenAddressSync(a.mint, a.creator, true);
  const [at] = await connection.getMultipleAccountsInfo([usual], "confirmed");
  if (canTakeFees(at, a.mint, a.creator)) return { account: usual, setup: [] };
  if (nothingThere(at)) return { account: usual, setup: [createAssociatedTokenAccountIdempotentInstruction(a.payer, usual, a.creator, a.mint)] };

  const others = await Promise.all(Array.from({ length: OTHER_FEE_ACCOUNTS }, async (_, i) => {
    const seed = `fees${i}:${a.creator.toBase58()}`.slice(0, 32);
    return { seed, address: await PublicKey.createWithSeed(a.payer, seed, TOKEN_PROGRAM_ID) };
  }));
  const there = await connection.getMultipleAccountsInfo(others.map((x) => x.address), "confirmed");
  const ready = others.find((_, i) => canTakeFees(there[i], a.mint, a.creator));
  if (ready) return { account: ready.address, setup: [] };
  const i = there.findIndex(nothingThere);
  if (i < 0) return null;
  const { seed, address } = others[i]!;
  const short = (await connection.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_SIZE)) - (there[i]?.lamports ?? 0);
  return {
    account: address, once: address,
    setup: [
      ...(short > 0 ? [SystemProgram.transfer({ fromPubkey: a.payer, toPubkey: address, lamports: short })] : []),
      SystemProgram.allocate({ accountPubkey: address, basePubkey: a.payer, seed, space: TOKEN_ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
      createInitializeAccount3Instruction(address, a.mint, a.creator, TOKEN_PROGRAM_ID),
    ],
  };
}
