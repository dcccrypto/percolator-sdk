#!/usr/bin/env node
/**
 * Extracts the percolator-prog source lines that src/solana/close-slab-aux-v22.ts mirrors, with file:line, into
 * test/fixtures/close-slab-aux-prog-pins.json. Reads the prog repo with `git show` only (no cargo).
 *
 *   node scripts/close-slab-aux-parity/prog-pins.mjs ~/agent-work/percolator-prog origin/feat/v22-rc23-2026-10-22
 *
 * Each pin is found by a literal substring, optionally the first match after an anchor line (to pick the line inside
 * one function). A pin that matches no line, or more than one line without an anchor, fails the run.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const [repo, rev] = process.argv.slice(2);
if (!repo || !rev) throw new Error("usage: prog-pins.mjs <prog repo> <rev>");
const sha = execFileSync("git", ["-C", repo, "rev-parse", rev], { encoding: "utf8" }).trim();
const files = {};
const src = (f) => (files[f] ??= execFileSync("git", ["-C", repo, "show", `${sha}:${f}`], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\n"));

const V = "src/v16_program.rs";
const CFP = "src/creator_fee_payee_v22.rs";
/** [id, file, needle, anchor?] */
const PINS = [
  ["profile.nextPortfolioId", V, "pub next_portfolio_id: u64,"],
  ["profile.padding2", V, "pub _padding2: [u8; 8],"],
  ["profile.insuranceTopUp", V, "pub insurance_top_up: u64,"],
  ["profile.backingTopUp", V, "pub backing_top_up: u64,"],
  ["profile.structEnd", V, "}", "pub backing_top_up: u64,"],
  ["profile.len", V, "pub const ASSET_ORACLE_PROFILE_LEN: usize ="],
  ["profile.sizeAssert", V, "assert!(core::mem::size_of::<AssetOracleProfileV16>() == ASSET_ORACLE_PROFILE_LEN);"],
  ["profile.atSlotStart", V, "Ok(start..start + ASSET_ORACLE_PROFILE_LEN)"],
  ["marker.readsAsset0", V, "let profile0 = state::read_asset_oracle_profile(&data, 0)?;", "fn close_slab_close_aux_pdas"],
  ["marker.insUnitsBit", V, "pub const AUX_RENT_INS_UNITS_BIT: u8 ="],
  ["marker.registryBit", V, "pub const AUX_RENT_LP_VAULT_REGISTRY_BIT: u8 ="],
  ["marker.insDecode", V, "ins_units_open: b[0] & AUX_RENT_INS_UNITS_BIT != 0,"],
  ["marker.registryDecode", V, "lp_vault_registry_open: b[0] & AUX_RENT_LP_VAULT_REGISTRY_BIT != 0,"],
  ["marker.cfpCount", V, "creator_fee_payee_open: u32::from_le_bytes([b[1], b[2], b[3], b[4]]),"],
  ["marker.reserved", V, "b[0] & !(AUX_RENT_INS_UNITS_BIT | AUX_RENT_LP_VAULT_REGISTRY_BIT) == 0 && b[5..] == [0u8; 3]"],
  ["error.variant", V, "CloseSlabAuxRentOpen = 137,"],
  ["error.assert", V, "assert!(PercolatorError::CloseSlabAuxRentOpen as u32 == 137);"],
  ["error.raised", V, "return Err(PercolatorError::CloseSlabAuxRentOpen.into());"],
  ["seed.insUnits", V, "pub const INS_UNITS_SEED: &[u8] ="],
  ["seed.registry", V, "pub const LP_VAULT_REGISTRY_SEED: &[u8] ="],
  ["seed.creatorFeePayee", CFP, "pub const CREATOR_FEE_PAYEE_SEED: &[u8] ="],
  ["derive.insUnits", V, "&[crate::constants::INS_UNITS_SEED, market_group.as_ref()],"],
  ["derive.registry", V, "&[LP_VAULT_REGISTRY_SEED, market_group.as_ref()],"],
  ["derive.cfpSeed", V, "crate::creator_fee_payee_v22::CREATOR_FEE_PAYEE_SEED,", "pub fn derive_creator_fee_payee("],
  ["derive.cfpMarket", V, "market.as_ref(),", "pub fn derive_creator_fee_payee("],
  ["derive.cfpIndex", V, "&asset_index.to_le_bytes(),", "pub fn derive_creator_fee_payee("],
  ["derive.cfpIndexType", V, "asset_index: u16,", "pub fn derive_creator_fee_payee("],
  ["order.insUnits", V, "derive_insurance_units(program_id, market).0,", "pub fn close_slab_aux_accounts("],
  ["order.registry", V, "derive_lp_vault_registry(program_id, market).0,", "pub fn close_slab_aux_accounts("],
  ["order.cfpBound", V, "for i in 0..configured_slots.min(u16::MAX as usize) {", "pub fn close_slab_aux_accounts("],
  ["order.cfp", V, "out.push(derive_creator_fee_payee(program_id, market, i as u16).0);", "pub fn close_slab_aux_accounts("],
  ["tail.afterSix", V, "for ai in accounts.iter().skip(6) {", "fn close_slab_close_aux_pdas"],
  ["tail.insForeignOk", V, "if ai.owner == program_id {", "fn close_slab_close_aux_pdas"],
  ["tail.registryForeignOk", V, "if ai.owner != program_id {", "fn close_slab_close_aux_pdas"],
  ["tail.cfpLive", V, "&& ai.lamports() != 0", "fn close_slab_close_aux_pdas"],
  ["tail.writable", V, "expect_writable(ai)?;", "fn close_slab_drain_aux_pda"],
  ["cfp.createBound", V, "if idx >= group.header.config.max_market_slots.get() as usize {", "fn handle_set_creator_fee_payee"],
  ["cfp.createPhysical", V, "|| asset_index >= group.markets.len()", "fn require_asset_generation_view"],
  ["cfp.createCallsPhysical", V, "require_asset_generation_view(&group, idx, market_id)?;", "fn handle_set_creator_fee_payee"],
  ["cfp.configuredLeCapacity", V, "if configured == 0 || configured > capacity {", "pub fn market_view_mut("],
  ["cfp.countOnCreate", V, ".creator_fee_payee_open", "fn handle_set_creator_fee_payee"],
  ["tag80.tag", V, "pub const TAG_CLOSE_LP_VAULT: u8 ="],
  ["tag80.admin", V, "let admin = account(accounts, 0)?;", "fn handle_close_lp_vault"],
  ["tag80.market", V, "let market_ai = account(accounts, 1)?;", "fn handle_close_lp_vault"],
  ["tag80.registry", V, "let registry_ai = account(accounts, 2)?;", "fn handle_close_lp_vault"],
  ["tag80.lpMint", V, "let lp_mint = account(accounts, 3)?;", "fn handle_close_lp_vault"],
  ["tag80.adminSigner", V, "expect_signer(admin)?;", "fn handle_close_lp_vault"],
  ["tag80.adminWritable", V, "expect_writable(admin)?;", "fn handle_close_lp_vault"],
  ["tag80.registryWritable", V, "expect_writable(registry_ai)?;", "fn handle_close_lp_vault"],
  ["tag80.registryKey", V, "let (registry_pda, _) = state::derive_lp_vault_registry(program_id, &market_key);", "fn handle_close_lp_vault"],
  ["tag80.marketWritableClears", V, "if market_ai.is_writable {", "fn handle_close_lp_vault"],
  ["tag80.wireLen", V, "Self::CloseLpVault => out.push(80),"],
];

const pins = PINS.map(([id, file, needle, anchor]) => {
  const lines = src(file);
  let from = 0;
  if (anchor) {
    const a = lines.findIndex((l) => l.includes(anchor));
    if (a < 0) throw new Error(`${id}: anchor not found: ${anchor}`);
    from = a;
  }
  const hits = [];
  for (let i = from; i < lines.length; i++) if (lines[i].includes(needle)) hits.push(i);
  if (hits.length === 0) throw new Error(`${id}: not found: ${needle}`);
  if (!anchor && hits.length > 1) throw new Error(`${id}: ${hits.length} matches: ${needle}`);
  const i = hits[0];
  return { id, file, line: i + 1, text: lines[i].trim() };
});
const out = new URL("../../test/fixtures/close-slab-aux-prog-pins.json", import.meta.url);
writeFileSync(out, JSON.stringify({ repo: "dcccrypto/percolator-prog", rev, sha, pins }, null, 1) + "\n");
console.log(`${pins.length} pins at ${sha.slice(0, 8)}`);
