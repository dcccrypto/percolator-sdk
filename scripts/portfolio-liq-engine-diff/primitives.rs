// Scratch differential harness for src/math/portfolio-liq.ts (no cargo, no workspace).
//
// Engine percolator feat/v22-engine-rc23-2026-10-22 @ e474de3d693218c37b0cbbc0b279630df776c899.
// The function bodies below are copied VERBATIM (attributes and doc comments dropped) from src/v16.rs at that SHA (byte-identical at 514e416d,
// the SHA the TS header cites; line numbers for 514e416d in brackets):
//   liquidation_risk_notional_ceil           v16.rs:713   [514e416d :741]
//   liquidation_leg_maintenance_requirement  v16.rs:727   [514e416d :755]
//   V16Core::target_effective_lag_adverse_delta  v16.rs:5366  [514e416d :5515]
//   margin_requirement                       v16.rs:31060 [514e416d :33150]
//   V16Core::mul_div_ceil_u128_or_wide       v16.rs:1155  [514e416d :1183]
//   mul_div_cancelled_factor                 v16.rs:91    [514e416d :110]
// Constants: src/lib.rs:15,18,34,39. `wide_math.rs` is the engine's src/wide_math.rs, copied whole
// by run.sh (pure core, no deps). Only V16Error / V16Config / SideV16 are reduced stand-ins.
//
// stdin : one case per line, `<op> <args...>`, decimal integers, side as L|S.
//   rn  abs_q price
//   mr  notional bps floor
//   lag side eff raw
//   leg abs_q side eff raw mm_bps min_nonzero_mm_req
// stdout: the input line followed by ` <u128>` or ` ERR:<V16Error variant>` (`#` lines are echoed).

#![allow(dead_code)]

#[path = "wide_math.rs"]
mod wide_math;
use wide_math::{checked_mul_div_ceil_u256, U256};

use std::io::{BufRead, Write};

// src/lib.rs:15,18,34,39
pub const POS_SCALE: u128 = 1_000_000;
pub const MAX_ORACLE_PRICE: u64 = 1_000_000_000_000;
pub const MAX_POSITION_ABS_Q: u128 = 100_000_000_000_000;
pub const MAX_MARGIN_BPS: u64 = 10_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum V16Error {
    InvalidConfig,
    ArithmeticOverflow,
}
pub type V16Result<T> = Result<T, V16Error>;

#[derive(Clone, Copy)]
pub enum SideV16 {
    Long,
    Short,
}

#[derive(Clone, Copy)]
pub struct V16Config {
    pub maintenance_margin_bps: u64,
    pub min_nonzero_mm_req: u128,
}

pub struct V16Core;

// ---- verbatim: v16.rs:91 ----
fn mul_div_cancelled_factor(a: u128, b: u128, denominator: u128) -> Option<u128> {
    if b == denominator {
        Some(a)
    } else if a == denominator {
        Some(b)
    } else {
        None
    }
}

impl V16Core {
    // ---- verbatim: v16.rs:1155 ----
    fn mul_div_ceil_u128_or_wide(a: u128, b: u128, denominator: u128) -> V16Result<u128> {
        if denominator == 0 {
            return Err(V16Error::InvalidConfig);
        }
        // The common case is an unscaled ADL index (current_a == a_basis): no software divide.
        if let Some(value) = mul_div_cancelled_factor(a, b, denominator) {
            return Ok(value);
        }
        if let Some(product) = a.checked_mul(b) {
            let quotient = product / denominator;
            // quotient * denominator <= product, so the multiply is exact; comparing it with the
            // product is the remainder test without a second software divide (`__umodti3`).
            return quotient
                .checked_add(u128::from(quotient.wrapping_mul(denominator) != product))
                .ok_or(V16Error::ArithmeticOverflow);
        }
        checked_mul_div_ceil_u256(
            U256::from_u128(a),
            U256::from_u128(b),
            U256::from_u128(denominator),
        )
        .and_then(|value| value.try_into_u128())
        .ok_or(V16Error::ArithmeticOverflow)
    }

    // ---- verbatim: v16.rs:5366 ----
    fn target_effective_lag_adverse_delta(
        side: SideV16,
        effective_price: u64,
        raw_target_price: u64,
    ) -> u64 {
        match side {
            SideV16::Long if raw_target_price < effective_price => {
                effective_price - raw_target_price
            }
            SideV16::Short if raw_target_price > effective_price => {
                raw_target_price - effective_price
            }
            _ => 0,
        }
    }
}

// ---- verbatim: v16.rs:713 ----
fn liquidation_risk_notional_ceil(abs_pos_q: u128, price: u64) -> V16Result<u128> {
    if abs_pos_q == 0 {
        return Ok(0);
    }
    if abs_pos_q > MAX_POSITION_ABS_Q || price > MAX_ORACLE_PRICE {
        return Err(V16Error::InvalidConfig);
    }
    let product = abs_pos_q * price as u128;
    let q = product / POS_SCALE;
    let r = product % POS_SCALE;
    q.checked_add(u128::from(r != 0))
        .ok_or(V16Error::ArithmeticOverflow)
}

// ---- verbatim: v16.rs:727 ----
fn liquidation_leg_maintenance_requirement(
    config: V16Config,
    abs_q: u128,
    side: SideV16,
    effective_price: u64,
    raw_target_price: u64,
) -> V16Result<u128> {
    if abs_q == 0 {
        return Ok(0);
    }
    if config.maintenance_margin_bps > MAX_MARGIN_BPS {
        return Err(V16Error::InvalidConfig);
    }
    let risk_notional = liquidation_risk_notional_ceil(abs_q, effective_price)?;
    let adverse_delta =
        V16Core::target_effective_lag_adverse_delta(side, effective_price, raw_target_price);
    let target_lag_penalty = liquidation_risk_notional_ceil(abs_q, adverse_delta)?;
    let base = margin_requirement(
        risk_notional,
        config.maintenance_margin_bps,
        config.min_nonzero_mm_req,
    )?;
    base.checked_add(target_lag_penalty)
        .ok_or(V16Error::ArithmeticOverflow)
}

// ---- verbatim: v16.rs:31060 ----
fn margin_requirement(notional: u128, bps: u64, floor: u128) -> V16Result<u128> {
    if notional == 0 {
        return Ok(0);
    }
    let raw = V16Core::mul_div_ceil_u128_or_wide(notional, bps as u128, MAX_MARGIN_BPS as u128)?;
    Ok(raw.max(floor))
}

// ---- harness (not engine code) ----
fn side(s: &str) -> SideV16 {
    match s {
        "L" => SideV16::Long,
        "S" => SideV16::Short,
        _ => panic!("bad side {s}"),
    }
}

fn main() {
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut out = std::io::BufWriter::new(stdout.lock());
    for line in stdin.lock().lines() {
        let line = line.unwrap();
        let t: Vec<&str> = line.split_whitespace().collect();
        if t.is_empty() {
            continue;
        }
        if t[0].starts_with('#') {
            writeln!(out, "{line}").unwrap();
            continue;
        }
        let u128_ = |i: usize| t[i].parse::<u128>().expect("u128");
        let u64_ = |i: usize| t[i].parse::<u64>().expect("u64");
        let r: V16Result<u128> = match t[0] {
            "rn" => liquidation_risk_notional_ceil(u128_(1), u64_(2)),
            "mr" => margin_requirement(u128_(1), u64_(2), u128_(3)),
            "lag" => Ok(V16Core::target_effective_lag_adverse_delta(side(t[1]), u64_(2), u64_(3)) as u128),
            "leg" => liquidation_leg_maintenance_requirement(
                V16Config { maintenance_margin_bps: u64_(5), min_nonzero_mm_req: u128_(6) },
                u128_(1),
                side(t[2]),
                u64_(3),
                u64_(4),
            ),
            op => panic!("bad op {op}"),
        };
        match r {
            Ok(v) => writeln!(out, "{line} {v}").unwrap(),
            Err(e) => writeln!(out, "{line} ERR:{e:?}").unwrap(),
        }
    }
}
