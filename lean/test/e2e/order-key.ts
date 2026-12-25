/** a signature over any bytes with web3's Ed25519, as WebCrypto would give it */
import { Ed25519Program, type Keypair } from "@solana/web3.js";
export { companions } from "../../src/index.js";
export const signOrderBytes = (key: Keypair, message: Uint8Array): Uint8Array => Ed25519Program.createInstructionWithPrivateKey({ privateKey: key.secretKey, message }).data.subarray(48, 112);
