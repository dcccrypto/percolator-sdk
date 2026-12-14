/**
 * Re-capture fixtures/accounts/devnet-ata-token-accounts.json for test/ata-derive-spl-diff.test.ts.
 *
 * Read-only: one getMultipleAccountsInfo call on the public devnet RPC. No signing, no writes.
 *   npx tsx test/helpers/ata-devnet-capture.ts [rpcUrl]
 *
 * Address list (from the 2026-12-11 spl-token-lite real-account census): 6 market canonical vaults
 * (6kpg + 5NGg, owner = vault-authority PDA), 3 stake-pool vaults (owner = stake PDA), 5 wallet
 * ATAs (collateral + LP mints), 6 PYUSD devnet Token-2022 accounts (TransferFee/TransferHook/
 * ImmutableOwner), plus two negatives: the PYUSD Token-2022 mint and a never-created address.
 */
import { writeFileSync } from "node:fs";
import { Connection, PublicKey } from "@solana/web3.js";

export const ATA_DEVNET_ADDRESSES: [string, string][] = [
  ["7AjyymNPigb4cs1nefGRYQVdoxEYt2EedDMQtuaZJHYM", "canonical-vault(6kpg)"],
  ["DrUhaizQnQtQNqbSmK84a1APCu6rEdp4XgQ2X6iumiu", "canonical-vault(6kpg)"],
  ["ChnSCinex8dUdzURXmaj5QVoxpw8byXArCx7oV3sLiVW", "canonical-vault(6kpg)"],
  ["WAiQDJBJsRdfAeoe6TxT3gGimk73m7c8UvXDopdH9dC", "canonical-vault(6kpg)"],
  ["2wqAKsEv72pjvQnyHfrN4T4mrTTEcvTa67cbkkz5rrG3", "canonical-vault(5NGg)"],
  ["CwsSmVfp2quX5ad8dkgyWHwmsiWHzqTJkC4tULiznMTu", "canonical-vault(5NGg)"],
  ["525Zjj8QUG2yXJbE8oyGgPJCyQXA8Ae1kovgFTC41zD8", "stake-vault(7Jrg)"],
  ["Eh1hs5JzWJCJumW5tbpGYMQjqgYz5fN1nGqUBckPZCcW", "stake-vault(7Jrg)"],
  ["FEwSctbLrQ9RDnqxxJqj86MjQ5kVDDneDQX6pisRnWtP", "stake-vault(7Jrg)"],
  ["47n6hqtCa7RKiifNyFjzjPfKXtEgcZ51KEJSGjJSMQDh", "collateral-holder-ata"],
  ["7LBePvEgSjwpB7qrQ2tij6F5E7WX7mt9EMhqUep5XYFZ", "collateral-holder-ata"],
  ["HViHxvREyeY2V83TUF4KAYM5AKuq7wyMQLKiFSiXCkKN", "collateral-holder-ata"],
  ["FnJj2kDThuHWY4BxZAtbYGyXKnryiS6Ed78x6tPJJk1T", "lp-holder-ata"],
  ["36dbT7qP6ZsqgoRCpvb7YgPYLAw62QH4egCw8kSko3zF", "lp-holder-ata"],
  ["BRZJbt3M7W48w6j3CQRdxCq2P7aBk5FT5ErTxPbQKrqs", "t22-pyusd"],
  ["54MgjoGNEbTE3MFH7NVPF2ubSz52nxET6UgSxZ74YLmw", "t22-pyusd"],
  ["9rVGhf5xACymko6E9q3Vj924EdxacLnkWevoXZEFnYSG", "t22-pyusd"],
  ["HeqLGVXQtmEB5Db2EQu3AKPXidj7vgyzw85RkEiffCYh", "t22-pyusd"],
  ["BdQGqHu26MGueyURnDH9tiW4yWJSvFG1JbkfAsSuexUG", "t22-pyusd"],
  ["H7js6XiMpghkgWMm6Xeo246VmSpTEyWNC9H7G28wShqc", "t22-pyusd"],
  ["CXk2AMBfi3TwaEL2468s6zP8xq9NxTXjp9gjMgzeUynM", "t22-mint(negative)"],
  ["4ZyXZeoih5HejmcEwtmq55EAihL7rhtvNZGv7jiCoNu6", "missing(negative)"], // System PDA of ["percolator-ata-diff-missing"]; absent at capture
];

async function main() {
  const rpc = process.argv[2] ?? "https://api.devnet.solana.com";
  const conn = new Connection(rpc, "confirmed");
  const keys = ATA_DEVNET_ADDRESSES.map(([a]) => new PublicKey(a));
  const res = await conn.getMultipleAccountsInfoAndContext(keys);
  const rows = ATA_DEVNET_ADDRESSES.map(([address, kind], i) => {
    const info = res.value[i];
    return {
      address,
      kind,
      account: info
        ? { owner: info.owner.toBase58(), lamports: info.lamports, executable: info.executable, dataB64: Buffer.from(info.data).toString("base64") }
        : null,
    };
  });
  const out = { cluster: "devnet", rpcHost: new URL(rpc).host, slot: res.context.slot, capturedAt: new Date().toISOString(), rows };
  writeFileSync(new URL("../../fixtures/accounts/devnet-ata-token-accounts.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
  console.log(`slot ${res.context.slot}: ${rows.filter((r) => r.account).length}/${rows.length} accounts present`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) await main();
