// Find token mints referenced inside market accounts: every 32-byte window that is an account owned by a token program
// with 82+ bytes (mint). Read-only. Usage: MARKETS=a,b npx tsx bench/unpack-account-scan/mints.mts
import { Connection, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "../../src/solana/spl-token-lite.js";

const conn = new Connection(process.env.RPC ?? "https://api.devnet.solana.com", "confirmed");
const known = ["So11111111111111111111111111111111111111112", "DJ54k4wH92NTtNP8RuHAwG8si1bevXEknzctDdqYN8eC", "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"];
for (const m of (process.env.MARKETS ?? "").split(",").filter(Boolean)) {
  const ai = await conn.getAccountInfo(new PublicKey(m));
  if (!ai) continue;
  const hits: string[] = [];
  for (const k of known) {
    const kb = new PublicKey(k).toBuffer();
    const i = ai.data.indexOf(kb);
    if (i >= 0) hits.push(`${k}@${i}`);
  }
  console.log(m, ai.owner.toBase58(), ai.data.length, hits.join(" ") || "no known mint");
}
// Token-2022 samples via getTokenLargestAccounts (GPA on Token-2022 is excluded on public devnet).
for (const mint of (process.env.T22_MINTS ?? "").split(",").filter(Boolean)) {
  try {
    const mi = await conn.getAccountInfo(new PublicKey(mint));
    console.log("t22 mint", mint, mi?.owner.toBase58(), mi?.data.length, mi?.owner.equals(TOKEN_2022_PROGRAM_ID));
  } catch (e) { console.log("t22", mint, (e as Error).message); }
}
void TOKEN_PROGRAM_ID;
