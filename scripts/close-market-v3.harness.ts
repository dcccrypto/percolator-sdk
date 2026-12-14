// Offline harness for scripts/close-market-v3.ts against the v2.2 (rc23) wire. No RPC, no keys: every pubkey is
// synthetic and the script's main() does not run on import. Follows the report harness
// (~/agent-worker/reports/SDK-REPORT-CLOSEMARKETV3STATIC/harness.ts), but builds every instruction with the SCRIPT's
// own exported builders instead of an inline copy, so it measures the script as it is.
//
//   npx tsx scripts/close-market-v3.harness.ts [out.json]
//
// Exit 0 only if all 4 instructions build with the exact rc23 lengths, the CAS values the script read from the
// synthetic market/portfolio are the ones encoded, and every account list equals the SDK spec.
import { writeFileSync } from "node:fs";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  buildCloseSlabIxV22,
  buildResolveMarketIxV22,
  buildWithdrawInsuranceIxV22,
  isMarketClosed,
  parseCliArgs,
  planClosePortfolioV22,
  readCloseMarketStateV22,
} from "./close-market-v3.js";
import {
  ACCOUNTS_CLOSE_ACCOUNT,
  ACCOUNTS_CLOSE_SLAB,
  ACCOUNTS_CLOSE_SLAB_SECONDARY,
  ACCOUNTS_RESOLVE_MARKET,
  ACCOUNTS_WITHDRAW_INSURANCE,
  buildAccountMetas,
} from "../src/abi/accounts.js";
import { LAYOUT_V21, LAYOUT_V22_VARIANT_B, LAYOUT_V22_VARIANT_C, type LayoutTable } from "../src/abi/layout.js";
import { deriveMarketVaultAccounts } from "../src/solana/pda.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "../src/solana/spl-token-lite.js";
import { V17_MAGIC } from "../src/solana/slab.js";
import { deriveInsuranceUnitsV22, P4_FLAG_INS_UNITS_REQUIRED_V22 } from "../src/abi/v22-wire.js";

// rc23 `Instruction::decode` (v16_program.rs :10298-10327, :10525-10527; trailing bytes rejected :10979-10981).
const RC23_LEN: Record<number, number> = { 8: 25, 13: 9, 19: 17, 41: 17 };

const k = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
const PROGRAM_ID = k(1), MARKET = k(2), ADMIN = k(3), MINT = k(4), MINT2 = k(5), PORTFOLIO = k(6), OWNER = k(7);
const EPOCH = 0x0102030405n, FRONTIER = 0x0a0b0c0dn, INSURANCE = 9876n, MODE = 0;
const PORTFOLIO_ID = 41n, SEQUENCE = 17n, POSITION_EPOCH = 5n;

function makeMarket(L: LayoutTable, secondary: boolean): Uint8Array {
  const buf = new Uint8Array(L.marketGroupOff + L.marketGroupLen + 2 * L.assetSlotStride);
  const dv = new DataView(buf.buffer);
  dv.setBigUint64(0, V17_MAGIC, true);
  dv.setUint16(8, L.version, true);
  buf[10] = 1; // kind Market
  buf.set(ADMIN.toBytes(), 16); // WrapperConfig.marketauth
  buf.set(MINT.toBytes(), 48); // collateral_mint
  if (secondary) buf.set(MINT2.toBytes(), 80); // secondary_collateral_mint
  const g = L.marketGroupOff;
  buf[g + L.group.mode] = MODE;
  dv.setBigUint64(g + L.group.insurance, INSURANCE, true);
  dv.setBigUint64(g + L.group.currentSlot - 32, FRONTIER, true); // next_market_id
  dv.setBigUint64(g + L.group.currentSlot - 24, 0xdeadn, true); // oracle_epoch: must NOT be read as the frontier
  dv.setBigUint64(g + L.marketGroupLen + L.wrapperSlot.controlSequences + 72, EPOCH, true); // asset-0 authority_epoch
  dv.setBigUint64(g + L.marketGroupLen + L.assetSlotStride + L.wrapperSlot.controlSequences + 72, 999n, true); // asset 1: not read
  return buf;
}

function makePortfolio(L: LayoutTable, opts: { capital?: bigint } = {}): Uint8Array {
  const P = L.portfolio;
  const buf = new Uint8Array(P.accountLen);
  const dv = new DataView(buf.buffer);
  dv.setBigUint64(0, V17_MAGIC, true);
  dv.setUint16(8, L.version, true);
  buf[10] = 2; // kind Portfolio
  buf.set(MARKET.toBytes(), 16); // provenance market_group_id
  buf.set(PORTFOLIO.toBytes(), 48); // provenance account id
  buf.set(OWNER.toBytes(), 80); // provenance owner
  dv.setUint16(P.provenanceVersionOff, 1, true);
  dv.setUint16(P.provenanceDiscriminatorOff, L.engineDiscriminator, true);
  buf.set(OWNER.toBytes(), 116); // body owner
  if (opts.capital) dv.setBigUint64(116 + 32, opts.capital, true);
  dv.setBigUint64(P.matcherConfigOff + 96, (POSITION_EPOCH << 1n) | 1n, true); // control: enabled + position epoch
  dv.setBigUint64(P.matcherConfigOff + 104, PORTFOLIO_ID, true);
  dv.setBigUint64(P.matcherConfigOff + 112, SEQUENCE, true);
  return buf;
}

const fmt = (keys: TransactionInstruction["keys"]) =>
  keys.map((m) => `${m.pubkey.toBase58().slice(0, 6)}${m.isSigner ? "s" : ""}${m.isWritable ? "w" : ""}`);
const u64 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(o, true);

const out: Record<string, unknown> = {};
let failures = 0;
function check(label: string, build: () => TransactionInstruction | undefined, refKeys: TransactionInstruction["keys"], fields: [number, bigint][]) {
  let row: Record<string, unknown>;
  try {
    const ix = build();
    if (!ix) throw new Error("no instruction built");
    const tag = ix.data[0];
    const lenOk = ix.data.length === RC23_LEN[tag];
    const fieldsOk = fields.every(([o, v]) => u64(ix.data, o) === v);
    const acctOk = JSON.stringify(fmt(ix.keys)) === JSON.stringify(fmt(refKeys));
    row = { tag, data_len: ix.data.length, rc23_len: RC23_LEN[tag], len_ok: lenOk, cas_fields_ok: fieldsOk, accounts_ok: acctOk, accounts: fmt(ix.keys) };
    if (!(lenOk && fieldsOk && acctOk)) failures++;
  } catch (e) {
    row = { build: `THROWS: ${(e as Error).message}` };
    failures++;
  }
  out[label] = row;
  console.log(label, JSON.stringify(row));
}

for (const [name, L] of [["v22C", LAYOUT_V22_VARIANT_C], ["v22B", LAYOUT_V22_VARIANT_B], ["v21", LAYOUT_V21]] as const) {
  for (const secondary of [false, true]) {
    const tagLabel = `${name}${secondary ? "+secondary" : ""}`;
    const s = readCloseMarketStateV22(makeMarket(L, secondary));
    const readsOk = s.mode === MODE && s.authorityEpoch === EPOCH && s.assetGenerationFrontier === FRONTIER
      && s.insurance === INSURANCE && s.marketauth.equals(ADMIN) && s.collateralMint.equals(MINT)
      && (secondary ? s.secondaryCollateralMint?.equals(MINT2) === true : s.secondaryCollateralMint === null);
    if (!readsOk) failures++;
    out[`${tagLabel} reads`] = { ok: readsOk, mode: s.mode, authorityEpoch: String(s.authorityEpoch), frontier: String(s.assetGenerationFrontier) };
    console.log(`${tagLabel} reads`, readsOk);

    const v = deriveMarketVaultAccounts(PROGRAM_ID, MARKET, MINT);
    const adminAta = getAssociatedTokenAddressSync(MINT, ADMIN);
    if (!secondary) {
      check(`${tagLabel} ResolveMarket(19)`, () => buildResolveMarketIxV22(PROGRAM_ID, MARKET, ADMIN, s),
        buildAccountMetas(ACCOUNTS_RESOLVE_MARKET, { admin: ADMIN, market: MARKET }), [[1, FRONTIER], [9, EPOCH]]);
      check(`${tagLabel} ClosePortfolio(8)`, () => planClosePortfolioV22(PROGRAM_ID, MARKET, ADMIN, PORTFOLIO, makePortfolio(L.version === 19 ? L : LAYOUT_V21)).ix,
        buildAccountMetas(ACCOUNTS_CLOSE_ACCOUNT, { owner: ADMIN, market: MARKET, portfolio: PORTFOLIO }),
        [[1, PORTFOLIO_ID], [9, SEQUENCE], [17, POSITION_EPOCH]]);
      check(`${tagLabel} WithdrawInsurance(41)`, () => buildWithdrawInsuranceIxV22(PROGRAM_ID, MARKET, ADMIN, adminAta, s.collateralMint, INSURANCE),
        buildAccountMetas(ACCOUNTS_WITHDRAW_INSURANCE, { authority: ADMIN, market: MARKET, destToken: adminAta, vaultToken: v.vaultToken, vaultAuthority: v.vaultAuthority, tokenProgram: TOKEN_PROGRAM_ID }),
        [[1, INSURANCE], [9, 0n]]);
    }
    const ref = secondary
      ? buildAccountMetas(ACCOUNTS_CLOSE_SLAB_SECONDARY, {
        dest: ADMIN, slab: MARKET, vault: v.vaultToken, vaultAuthority: v.vaultAuthority, destAta: adminAta, tokenProgram: TOKEN_PROGRAM_ID,
        secondaryVault: deriveMarketVaultAccounts(PROGRAM_ID, MARKET, MINT2).vaultToken, secondaryDestAta: getAssociatedTokenAddressSync(MINT2, ADMIN),
      })
      : buildAccountMetas(ACCOUNTS_CLOSE_SLAB, { dest: ADMIN, slab: MARKET, vault: v.vaultToken, vaultAuthority: v.vaultAuthority, destAta: adminAta, tokenProgram: TOKEN_PROGRAM_ID });
    check(`${tagLabel} CloseSlab(13)`, () => buildCloseSlabIxV22(PROGRAM_ID, MARKET, ADMIN, s), ref, [[1, EPOCH]]);
  }
}

// Units market (asset-0 p4 flag INS_UNITS_REQUIRED): tag 41 carries the writable ["ins_units", market] account at [6].
{
  const L = LAYOUT_V22_VARIANT_C;
  const m = makeMarket(L, false);
  m[L.marketGroupOff + L.marketGroupLen + L.wrapperSlot.oracleProfile + L.wrapperSlot.profileP4Flags] = P4_FLAG_INS_UNITS_REQUIRED_V22;
  const s = readCloseMarketStateV22(m);
  const v = deriveMarketVaultAccounts(PROGRAM_ID, MARKET, MINT);
  const adminAta = getAssociatedTokenAddressSync(MINT, ADMIN);
  check("v22C+units WithdrawInsurance(41)", () => buildWithdrawInsuranceIxV22(PROGRAM_ID, MARKET, ADMIN, adminAta, s.collateralMint, INSURANCE, s.insuranceUnitsRequired),
    [...buildAccountMetas(ACCOUNTS_WITHDRAW_INSURANCE, { authority: ADMIN, market: MARKET, destToken: adminAta, vaultToken: v.vaultToken, vaultAuthority: v.vaultAuthority, tokenProgram: TOKEN_PROGRAM_ID }),
      { pubkey: deriveInsuranceUnitsV22(PROGRAM_ID, MARKET)[0], isSigner: false, isWritable: true }],
    [[1, INSURANCE], [9, 0n]]);
  if (readCloseMarketStateV22(makeMarket(L, false)).insuranceUnitsRequired) failures++;
}

// A funded portfolio is skipped (no ClosePortfolio built), a foreign-market portfolio throws.
const funded = planClosePortfolioV22(PROGRAM_ID, MARKET, ADMIN, PORTFOLIO, makePortfolio(LAYOUT_V22_VARIANT_C, { capital: 1n }));
const fundedOk = !funded.empty && funded.ix === undefined;
let foreignOk = false;
try { planClosePortfolioV22(PROGRAM_ID, k(9), ADMIN, PORTFOLIO, makePortfolio(LAYOUT_V22_VARIANT_C)); } catch { foreignOk = true; }
// Tombstone: 16-byte header, kind 8. CLI: --send is off unless passed.
const tomb = new Uint8Array(16); tomb[10] = 8;
const closedOk = isMarketClosed(null) && isMarketClosed(tomb) && !isMarketClosed(makeMarket(LAYOUT_V22_VARIANT_C, false));
const base = ["--program", PROGRAM_ID.toBase58(), "--market", MARKET.toBase58()];
const sendDefaultOff = parseCliArgs(base).send === false && parseCliArgs([...base, "--send"]).send === true;
const extra = { funded_portfolio_skipped: fundedOk, foreign_portfolio_throws: foreignOk, tombstone_detected: closedOk, send_off_by_default: sendDefaultOff };
for (const ok of Object.values(extra)) if (!ok) failures++;
out.extra = extra;
console.log("extra", JSON.stringify(extra));
out.failures = failures;
console.log(failures === 0 ? "PASS: 4/4 instructions built with rc23 lengths, CAS values and spec account lists" : `FAIL: ${failures} check(s)`);
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(out, null, 2));
process.exit(failures === 0 ? 0 : 1);
