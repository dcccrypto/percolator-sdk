// Does a PDA search pay the same cold ed25519 init as the first Keypair.generate?
import { Keypair, PublicKey } from "@solana/web3.js";
import { performance } from "node:perf_hooks";
const t = (l, f) => { const t0 = performance.now(); f(); console.log(`${l}: ${(performance.now() - t0).toFixed(1)} ms`); };
const pid = new PublicKey(new Uint8Array(32).fill(7));
t("1st findProgramAddressSync (cold)", () => PublicKey.findProgramAddressSync([Buffer.from("x")], pid));
t("2nd findProgramAddressSync", () => PublicKey.findProgramAddressSync([Buffer.from("y")], pid));
t("1st Keypair.generate (after PDA)", () => Keypair.generate());
t("2nd Keypair.generate", () => Keypair.generate());
