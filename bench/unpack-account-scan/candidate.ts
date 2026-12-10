// Scratch copy of src/solana/spl-token-lite.ts unpackAccount (8b1aa69) with the two changes the goal asks for:
//   A: keys built from d.subarray(...) instead of d.slice(...)
//   B: A + no per-call Buffer.alloc(0) for plain 165-byte accounts (one shared frozen-length empty Buffer) and
//      tlvData via subarray.
// Errors are the real lite classes so throw-identity checks compare like for like.
import { PublicKey } from "@solana/web3.js";
import type { AccountInfo } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  TokenAccountNotFoundError,
  TokenInvalidAccountError,
  TokenInvalidAccountOwnerError,
  TokenInvalidAccountSizeError,
  type Account,
} from "../../src/solana/spl-token-lite.js";

const ACCOUNT_SIZE = 165;
const MULTISIG_SIZE = 355;
const ACCOUNT_TYPE_SIZE = 1;
const ACCOUNT_TYPE_ACCOUNT = 2;
const STATE_UNINITIALIZED = 0;
const STATE_FROZEN = 2;

export function unpackAccountA(address: PublicKey, info: AccountInfo<Buffer> | null, programId: PublicKey = TOKEN_PROGRAM_ID): Account {
  if (!info) throw new TokenAccountNotFoundError();
  if (!info.owner.equals(programId)) throw new TokenInvalidAccountOwnerError();
  if (info.data.length < ACCOUNT_SIZE) throw new TokenInvalidAccountSizeError();
  const d = info.data;
  const dv = new DataView(d.buffer, d.byteOffset, ACCOUNT_SIZE);
  const key = (o: number) => new PublicKey(d.subarray(o, o + 32));
  const delegateOption = dv.getUint32(72, true);
  const state = d[108];
  const isNativeOption = dv.getUint32(109, true);
  const closeAuthorityOption = dv.getUint32(129, true);
  let tlvData = Buffer.alloc(0);
  if (d.length > ACCOUNT_SIZE) {
    if (d.length === MULTISIG_SIZE) throw new TokenInvalidAccountSizeError();
    if (d[ACCOUNT_SIZE] != ACCOUNT_TYPE_ACCOUNT) throw new TokenInvalidAccountError();
    tlvData = d.subarray(ACCOUNT_SIZE + ACCOUNT_TYPE_SIZE);
  }
  return {
    address,
    mint: key(0),
    owner: key(32),
    amount: dv.getBigUint64(64, true),
    delegate: delegateOption ? key(76) : null,
    delegatedAmount: dv.getBigUint64(121, true),
    isInitialized: state !== STATE_UNINITIALIZED,
    isFrozen: state === STATE_FROZEN,
    isNative: !!isNativeOption,
    rentExemptReserve: isNativeOption ? dv.getBigUint64(113, true) : null,
    closeAuthority: closeAuthorityOption ? key(133) : null,
    tlvData,
  };
}

const EMPTY = Buffer.alloc(0);
export function unpackAccountB(address: PublicKey, info: AccountInfo<Buffer> | null, programId: PublicKey = TOKEN_PROGRAM_ID): Account {
  if (!info) throw new TokenAccountNotFoundError();
  if (!info.owner.equals(programId)) throw new TokenInvalidAccountOwnerError();
  if (info.data.length < ACCOUNT_SIZE) throw new TokenInvalidAccountSizeError();
  const d = info.data;
  const dv = new DataView(d.buffer, d.byteOffset, ACCOUNT_SIZE);
  const key = (o: number) => new PublicKey(d.subarray(o, o + 32));
  const delegateOption = dv.getUint32(72, true);
  const state = d[108];
  const isNativeOption = dv.getUint32(109, true);
  const closeAuthorityOption = dv.getUint32(129, true);
  let tlvData = EMPTY;
  if (d.length > ACCOUNT_SIZE) {
    if (d.length === MULTISIG_SIZE) throw new TokenInvalidAccountSizeError();
    if (d[ACCOUNT_SIZE] != ACCOUNT_TYPE_ACCOUNT) throw new TokenInvalidAccountError();
    tlvData = d.subarray(ACCOUNT_SIZE + ACCOUNT_TYPE_SIZE);
  }
  return {
    address,
    mint: key(0),
    owner: key(32),
    amount: dv.getBigUint64(64, true),
    delegate: delegateOption ? key(76) : null,
    delegatedAmount: dv.getBigUint64(121, true),
    isInitialized: state !== STATE_UNINITIALIZED,
    isFrozen: state === STATE_FROZEN,
    isNative: !!isNativeOption,
    rentExemptReserve: isNativeOption ? dv.getBigUint64(113, true) : null,
    closeAuthority: closeAuthorityOption ? key(133) : null,
    tlvData,
  };
}

// C (extra, beyond the goal): B + mint/owner/delegate/closeAuthority as memoized enumerable getters, so a caller
// that only reads amount/flags never builds a PublicKey. Not a drop-in: the four fields become accessors.
export function unpackAccountC(address: PublicKey, info: AccountInfo<Buffer> | null, programId: PublicKey = TOKEN_PROGRAM_ID): Account {
  if (!info) throw new TokenAccountNotFoundError();
  if (!info.owner.equals(programId)) throw new TokenInvalidAccountOwnerError();
  if (info.data.length < ACCOUNT_SIZE) throw new TokenInvalidAccountSizeError();
  const d = info.data;
  const dv = new DataView(d.buffer, d.byteOffset, ACCOUNT_SIZE);
  const delegateOption = dv.getUint32(72, true);
  const state = d[108];
  const isNativeOption = dv.getUint32(109, true);
  const closeAuthorityOption = dv.getUint32(129, true);
  let tlvData = EMPTY;
  if (d.length > ACCOUNT_SIZE) {
    if (d.length === MULTISIG_SIZE) throw new TokenInvalidAccountSizeError();
    if (d[ACCOUNT_SIZE] != ACCOUNT_TYPE_ACCOUNT) throw new TokenInvalidAccountError();
    tlvData = d.subarray(ACCOUNT_SIZE + ACCOUNT_TYPE_SIZE);
  }
  let mint: PublicKey | undefined, owner: PublicKey | undefined, delegate: PublicKey | null | undefined, close: PublicKey | null | undefined;
  return {
    address,
    get mint() { return (mint ??= new PublicKey(d.subarray(0, 32))); },
    get owner() { return (owner ??= new PublicKey(d.subarray(32, 64))); },
    amount: dv.getBigUint64(64, true),
    get delegate() { return delegate === undefined ? (delegate = delegateOption ? new PublicKey(d.subarray(76, 108)) : null) : delegate; },
    delegatedAmount: dv.getBigUint64(121, true),
    isInitialized: state !== STATE_UNINITIALIZED,
    isFrozen: state === STATE_FROZEN,
    isNative: !!isNativeOption,
    rentExemptReserve: isNativeOption ? dv.getBigUint64(113, true) : null,
    get closeAuthority() { return close === undefined ? (close = closeAuthorityOption ? new PublicKey(d.subarray(133, 165)) : null) : close; },
    tlvData,
  };
}
