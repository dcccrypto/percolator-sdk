import { bench, describe } from "vitest";
import { Keypair } from "@solana/web3.js";
import {
  parsePositionNftAccount,
  deriveNftPda,
  deriveMintAuthority,
  deriveExtraAccountMetas,
  type PositionNftState,
} from "../src/abi/nft.js";

function mk(len: number, version: number, seed: number): Uint8Array {
  const d = new Uint8Array(len);
  const v = new DataView(d.buffer);
  v.setBigUint64(0, 0x5045_5243_4e46_5400n, true);
  d[8] = version;
  d[9] = 250;
  for (let i = 10; i < len; i++) d[i] = (i * 7 + seed) & 0xff;
  d[78] = seed & 1;
  return d;
}

const accounts: Uint8Array[] = [];
for (let i = 0; i < 1000; i++) accounts.push(i % 2 ? mk(239, 3, i) : mk(199, 2, i));

// 200 v3 accounts with realistic i128 fields: basis and fSnap fit in 64 bits (high half 0 or sign-extended).
const realistic: Uint8Array[] = [];
for (let i = 0; i < 200; i++) {
  const d = mk(239, 3, i);
  const v = new DataView(d.buffer);
  v.setBigInt64(79, BigInt((i - 100) * 1_000_003), true);
  v.setBigInt64(87, i < 100 ? -1n : 0n, true);
  v.setBigInt64(95, BigInt(i) * 12_345n, true);
  v.setBigInt64(103, 0n, true);
  realistic.push(d);
}

const kept1000: PositionNftState[] = new Array(accounts.length);
const kept200: PositionNftState[] = new Array(realistic.length);

const owners = Array.from({ length: 1000 }, () => Keypair.generate().publicKey);
const mints = Array.from({ length: 1000 }, () => Keypair.generate().publicKey);

describe("nft parse (1000 accounts)", () => {
  bench("parsePositionNftAccount x1000", () => {
    for (let i = 0; i < accounts.length; i++) parsePositionNftAccount(accounts[i]);
  });
  // The cases below keep every result, as the portfolio / NFT pages do. A loop that discards results lets V8
  // drop allocations it can prove never escape, which flatters any change to how the objects are built.
  bench("parsePositionNftAccount x1000, results kept", () => {
    for (let i = 0; i < accounts.length; i++) kept1000[i] = parsePositionNftAccount(accounts[i]);
  });
  bench("parsePositionNftAccount x200 (v3, i128 fits 64 bits), results kept", () => {
    for (let i = 0; i < realistic.length; i++) kept200[i] = parsePositionNftAccount(realistic[i]);
  });
});

describe("nft PDA derivation (1000 keys)", () => {
  bench("deriveNftPda x1000", () => {
    for (let i = 0; i < owners.length; i++) deriveNftPda(owners[i], i);
  });
  bench("deriveExtraAccountMetas x1000", () => {
    for (let i = 0; i < mints.length; i++) deriveExtraAccountMetas(mints[i]);
  });
  bench("deriveMintAuthority x1000", () => {
    for (let i = 0; i < 1000; i++) deriveMintAuthority();
  });
});
