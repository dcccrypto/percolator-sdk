// Builds a tiny synthetic snapshot to smoke-test diff.mts (not part of the census).
import { writeFileSync, mkdirSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
const T = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const k = () => Keypair.generate().publicKey;
const acct = (ext?: Buffer) => {
  const b = Buffer.alloc(165);
  k().toBuffer().copy(b, 0); k().toBuffer().copy(b, 32); b.writeBigUInt64LE(123n, 64); b[108] = 1;
  return ext ? Buffer.concat([b, Buffer.from([2]), ext]) : b;
};
const immut = Buffer.from([7, 0, 0, 0]);
const rows = [
  { address: k().toBase58(), reasons: ["smoke"], slot: 1, owner: T, lamports: 1, executable: false, rentEpoch: 0, dataB64: acct().toString("base64") },
  { address: k().toBase58(), reasons: ["smoke"], slot: 1, owner: T22, lamports: 1, executable: false, rentEpoch: 0, dataB64: acct(immut).toString("base64") },
  { address: k().toBase58(), reasons: ["smoke"], slot: 1, owner: T, lamports: 1, executable: false, rentEpoch: 0, dataB64: Buffer.alloc(82).toString("base64") },
  { address: k().toBase58(), reasons: ["smoke"], slot: 1, owner: null, lamports: null, executable: null, rentEpoch: null, dataB64: null },
];
mkdirSync("smoke", { recursive: true });
writeFileSync("smoke/accounts.json", JSON.stringify({ rpcHost: "smoke", at: "", minSlot: 1, maxSlot: 1, counts: {}, rows }));
