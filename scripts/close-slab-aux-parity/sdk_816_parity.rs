//! prog#816 (merged 6814fad9) SDK parity oracle: CloseSlab aux-PDA tail. Error 137, the asset-0 aux-rent marker in
//! `AssetOracleProfileV16::_padding2` (offset, bits, codec), and the aux PDA derivations in
//! `state::close_slab_aux_accounts` order (InsuranceUnits, LP-vault registry, CreatorFeePayee per asset).
//! Copy into a checkout of percolator-prog (feat/v22-rc23-2026-10-22 at or after 6814fad9, engine sibling at
//! ENGINE_CI_SIBLING) as `src/bin/sdk_816_parity.rs` (never commit it there) and run:
//!   CARGO_BUILD_JOBS=3 cargo run --quiet --bin sdk_816_parity -- <prog sha> > test/fixtures/close-slab-aux-parity.json
//! Uses the REAL crate only: `state::{aux_rent_marker, set_aux_rent_marker, aux_rent_marker_bytes_ok,
//! derive_insurance_units, derive_lp_vault_registry, derive_creator_fee_payee, AUX_RENT_*}` and `PercolatorError as u32`.
use percolator_prog::error::PercolatorError as E;
use percolator_prog::state::{self, AssetOracleProfileV16, AuxRentMarker};
use solana_program::pubkey::Pubkey;

fn hex(x: &[u8]) -> String { x.iter().map(|v| format!("{v:02x}")).collect() }

fn main() {
    let sha = std::env::args().nth(1).expect("prog sha");
    let mut out = Vec::new();
    out.push(format!("\"prog\":\"{sha}\""));
    out.push(format!(
        "\"constants\":{{\"errorAuxRentOpen\":{},\"insUnitsBit\":{},\"registryBit\":{},\"padding2Off\":{},\"profileLen\":{}}}",
        E::CloseSlabAuxRentOpen as u32,
        state::AUX_RENT_INS_UNITS_BIT,
        state::AUX_RENT_LP_VAULT_REGISTRY_BIT,
        core::mem::offset_of!(AssetOracleProfileV16, _padding2),
        core::mem::size_of::<AssetOracleProfileV16>(),
    ));
    // Encode: set_aux_rent_marker -> bytes; decode back.
    let markers = [
        (false, false, 0u32), (true, false, 0), (false, true, 0), (false, false, 1),
        (true, true, 2), (true, true, 0x0102_0304), (false, false, u32::MAX),
    ];
    let mut enc = Vec::new();
    for (i, r, c) in markers {
        let mut p = AssetOracleProfileV16::default();
        state::set_aux_rent_marker(&mut p, &AuxRentMarker { ins_units_open: i, lp_vault_registry_open: r, creator_fee_payee_open: c });
        let d = state::aux_rent_marker(&p);
        enc.push(format!(
            "{{\"insUnitsOpen\":{i},\"lpVaultRegistryOpen\":{r},\"creatorFeePayeeOpen\":{c},\"hex\":\"{}\",\"ok\":{},\"empty\":{},\"roundTrip\":{}}}",
            hex(&p._padding2), state::aux_rent_marker_bytes_ok(&p._padding2), d.is_empty(),
            d == AuxRentMarker { ins_units_open: i, lp_vault_registry_open: r, creator_fee_payee_open: c }
        ));
    }
    out.push(format!("\"markers\":[{}]", enc.join(",")));
    // Raw decode incl. bytes the validator refuses (reserved bits / tail).
    let raws: [[u8; 8]; 6] = [
        [0; 8], [3, 5, 0, 0, 0, 0, 0, 0], [4, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 1, 0, 0],
        [0xff, 0xff, 0xff, 0xff, 0xff, 0, 0, 0], [1, 0, 0, 0, 0x80, 0, 0, 0],
    ];
    let mut dec = Vec::new();
    for b in raws {
        let mut p = AssetOracleProfileV16::default();
        p._padding2 = b;
        let d = state::aux_rent_marker(&p);
        dec.push(format!(
            "{{\"hex\":\"{}\",\"insUnitsOpen\":{},\"lpVaultRegistryOpen\":{},\"creatorFeePayeeOpen\":{},\"ok\":{}}}",
            hex(&b), d.ins_units_open, d.lp_vault_registry_open, d.creator_fee_payee_open, state::aux_rent_marker_bytes_ok(&b)
        ));
    }
    out.push(format!("\"raw\":[{}]", dec.join(",")));
    // PDAs in close_slab_aux_accounts order for a few (program, market) pairs.
    let pairs = [
        (Pubkey::new_from_array([7u8; 32]), Pubkey::new_from_array([9u8; 32])),
        (solana_program::pubkey!("6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM"), Pubkey::new_from_array([1u8; 32])),
        (solana_program::pubkey!("ESa89R5Es3rJ5mnwGybVRG1GrNt9etP11Z5V2QWD4edv"), Pubkey::new_from_array([0xabu8; 32])),
    ];
    let mut pdas = Vec::new();
    for (prog, market) in pairs {
        let mut keys = vec![
            state::derive_insurance_units(&prog, &market).0.to_string(),
            state::derive_lp_vault_registry(&prog, &market).0.to_string(),
        ];
        for i in [0u16, 1, 2, 3, 255, 256, 65535] {
            keys.push(format!("{}:{}", i, state::derive_creator_fee_payee(&prog, &market, i).0));
        }
        pdas.push(format!(
            "{{\"program\":\"{prog}\",\"market\":\"{market}\",\"insUnits\":\"{}\",\"registry\":\"{}\",\"creatorFeePayees\":[{}]}}",
            keys[0], keys[1],
            keys[2..].iter().map(|k| { let (i, p) = k.split_once(':').unwrap(); format!("{{\"assetIndex\":{i},\"pda\":\"{p}\"}}") }).collect::<Vec<_>>().join(",")
        ));
    }
    out.push(format!("\"pdas\":[{}]", pdas.join(",")));
    println!("{{{}}}", out.join(","));
}
