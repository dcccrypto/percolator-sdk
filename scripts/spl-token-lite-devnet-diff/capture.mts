/**
 * Capture the fixed devnet account set for test/spl-token-lite-devnet-diff.test.ts.
 *
 *   PERCOLATOR_RPC_URL=https://api.devnet.solana.com npx tsx scripts/spl-token-lite-devnet-diff/capture.mts
 *
 * Read-only: one getMultipleAccountsInfo call for a fixed address list. Writes test/fixtures/spl-token-lite-devnet-<date>.json.
 *
 * The fixed list comes from the 2026-12-11 spl-token-lite real-account census
 * (v2.2 slab headers on 6kpg + 5NGg, stake pools on 7Jrg, wallet ATAs, PYUSD Token-2022).
 */
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync } from "node:fs";

const FIXED: [string, string, string][] = [
  [
    "market-vault",
    "7AjyymNPigb4cs1nefGRYQVdoxEYt2EedDMQtuaZJHYM",
    "v2.2 market collateral vault (6kpg)",
  ],
  [
    "market-vault",
    "DrUhaizQnQtQNqbSmK84a1APCu6rEdp4XgQ2X6iumiu",
    "v2.2 market collateral vault (6kpg)",
  ],
  [
    "market-vault",
    "2wqAKsEv72pjvQnyHfrN4T4mrTTEcvTa67cbkkz5rrG3",
    "v2.2 market collateral vault (5NGg)",
  ],
  [
    "market-vault",
    "CwsSmVfp2quX5ad8dkgyWHwmsiWHzqTJkC4tULiznMTu",
    "v2.2 market collateral vault (5NGg)",
  ],
  [
    "market-vault",
    "DYXWq6htuBQ6YkbhQ6axaBqnwXvYj2Ze5XChLqV5hH8b",
    "v2.2 market collateral vault, native wSOL (5NGg)",
  ],
  [
    "stake-vault",
    "8enZF4iDrqJMEBJi6La8aqZSDshEaLmDAwqmg1euedPU",
    "stake pool vault (7Jrg)",
  ],
  [
    "stake-vault",
    "E8eAN7j6Be1CSzVbCPmTBjSbixAjFTXV2WwDfr736eiT",
    "stake pool vault (7Jrg)",
  ],
  [
    "stake-vault",
    "9tHEFYGv6nsm2KntmKGjkAh8JiUq4skbxoFAYoX42ztC",
    "stake pool vault (7Jrg)",
  ],
  [
    "user-ata",
    "47n6hqtCa7RKiifNyFjzjPfKXtEgcZ51KEJSGjJSMQDh",
    "collateral ATA of a v2.2 wallet",
  ],
  [
    "user-ata",
    "7LBePvEgSjwpB7qrQ2tij6F5E7WX7mt9EMhqUep5XYFZ",
    "collateral ATA of a v2.2 wallet",
  ],
  [
    "user-ata",
    "HViHxvREyeY2V83TUF4KAYM5AKuq7wyMQLKiFSiXCkKN",
    "collateral ATA of a v2.2 wallet",
  ],
  [
    "lp-ata",
    "FnJj2kDThuHWY4BxZAtbYGyXKnryiS6Ed78x6tPJJk1T",
    "LP-mint ATA of a v2.2 wallet",
  ],
  [
    "lp-ata",
    "36dbT7qP6ZsqgoRCpvb7YgPYLAw62QH4egCw8kSko3zF",
    "LP-mint ATA of a v2.2 wallet",
  ],
  [
    "t22-account",
    "BRZJbt3M7W48w6j3CQRdxCq2P7aBk5FT5ErTxPbQKrqs",
    "PYUSD devnet Token-2022 account",
  ],
  [
    "t22-account",
    "54MgjoGNEbTE3MFH7NVPF2ubSz52nxET6UgSxZ74YLmw",
    "PYUSD devnet Token-2022 account",
  ],
  [
    "t22-account",
    "9rVGhf5xACymko6E9q3Vj924EdxacLnkWevoXZEFnYSG",
    "PYUSD devnet Token-2022 account",
  ],
  [
    "t22-account",
    "3TK3MheTpayaHoZQ62hZHfGVucaoDeYE9dDsPVyqqstZ",
    "PYUSD devnet Token-2022 account (no ImmutableOwner)",
  ],
  [
    "mint",
    "CXk2AMBfi3TwaEL2468s6zP8xq9NxTXjp9gjMgzeUynM",
    "PYUSD devnet Token-2022 mint (must be refused)",
  ],
  [
    "mint",
    "ERe2nVetnKFH4Am7hh1cVWXd52s7uhWjorwFkU61kwan",
    "v2.2 collateral mint (6kpg) (must be refused)",
  ],
  [
    "mint",
    "AQGmHYBByh8K7PeHNAEYxTwgK7b8ofB6ikHqTamRrK3k",
    "stake LP mint (7Jrg) (must be refused)",
  ],
  // Found by find-multisig.mts (authorities of well-known devnet mints; mint-scoped frozen scans).
  [
    "multisig",
    "GrNg1XM2ctzeE2mXxXCfhcTUbejM8Z4z4wNVTy2FjMEz",
    "Token multisig, USDC devnet mint authority (must be refused)",
  ],
  [
    "multisig",
    "CJtyoKSLrktozQzjERTiK3btQtiTK3nN4QrqGHLidyCT",
    "Token multisig, USDC devnet freeze authority (must be refused)",
  ],
  [
    "multisig",
    "A7Gfpja2PainfhxwLVqXuzH7AYAM7eaTdkNirSox4YJM",
    "Token-2022 multisig, PYUSD devnet mint authority (must be refused)",
  ],
  [
    "frozen",
    "2FnvNuJukuWLpZLRjfR4hDaXj7mrKBHCEdKxwinrDMqp",
    "frozen USDC devnet token account",
  ],
  [
    "frozen",
    "5JJHixCXVUApUBMhh5KRJsWL3qmmNATq4vCDWwGEvDzQ",
    "frozen USDC devnet token account",
  ],
  [
    "frozen",
    "HF6MX1KreBSh5PCWSVfaoVzs4jRTMp7QcNKRymeyW49Q",
    "frozen EURC devnet token account",
  ],
  [
    "missing",
    "DbB5fFazFzangQvGGxPmoCuyzeXeApNihsGMSWodVDr",
    "closed v2.2 vault (5NGg)",
  ],
];

const url = process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(url, "confirmed");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function retry<T>(f: () => Promise<T>, tries = 5): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i + 1 >= tries) throw e;
      await sleep(4000 * (i + 1));
    }
  }
}

const rowsIn = FIXED;
const got = await retry(() =>
  conn.getMultipleAccountsInfoAndContext(
    rowsIn.map(([, a]) => new PublicKey(a)),
    "confirmed",
  ),
);
const rows = rowsIn.map(([category, address, note], i) => {
  const info = got.value[i];
  return {
    category,
    address,
    note,
    account: info
      ? {
          owner: info.owner.toBase58(),
          lamports: info.lamports,
          executable: info.executable,
          rentEpoch: Number.isSafeInteger(info.rentEpoch)
            ? info.rentEpoch
            : String(info.rentEpoch),
          dataBase64: info.data.toString("base64"),
        }
      : null,
  };
});

const date = new Date().toISOString();
const out = {
  source: `devnet ${process.env.PERCOLATOR_RPC_URL ? "custom RPC" : "public RPC (api.devnet.solana.com)"}, getMultipleAccountsInfo, commitment confirmed`,
  capturedAt: date,
  slot: got.context.slot,
  script: "scripts/spl-token-lite-devnet-diff/capture.mts",
  rows,
};
const path = `test/fixtures/spl-token-lite-devnet-${date.slice(0, 10)}.json`;
writeFileSync(path, JSON.stringify(out, null, 1) + "\n");
console.log(`wrote ${path}: ${rows.length} rows, slot ${got.context.slot}`);
for (const r of rows)
  console.log(
    r.category,
    r.address,
    r.account
      ? `${r.account.owner.slice(0, 6)} ${Buffer.from(r.account.dataBase64, "base64").length}B`
      : "missing",
  );
