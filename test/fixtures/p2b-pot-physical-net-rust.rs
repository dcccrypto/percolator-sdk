//! Differential oracle for percolator-sdk test/p2b-pot-physical-net-rust-diff.test.ts.
//!
//! Reference: percolator-prog feat/v22-rc23-2026-10-22 @ 7e9c1b65eb8afc991a98d15b7d4565f4c67eccde
//!   src/vault_lp_v18.rs:845  pot_physical_net_atoms            (copied verbatim below)
//!   src/v16_program.rs:40017 nonbound_pot_physical_parts       (the ins_cover expression, copied verbatim)
//!   BOUND_SCALE = 1_000_000_000_000 (percolator engine)
//!
//! Inputs come from splitmix64 (seed below); the TS test regenerates the identical rows with the
//! same generator. Output (stdout, JSON): per function the row count, an FNV-1a-64 digest of every
//! output, the digest of the rows whose u128 sum does not overflow, the overflow row indices'
//! digest and count, and sample rows.

const BOUND_SCALE: u128 = 1_000_000_000_000;
const SEED: u64 = 0x5EED_0912_2026_0845;
const N_RANDOM: usize = 20_000;

// ── copied from src/vault_lp_v18.rs:845 @ 7e9c1b65 ───────────────────────────────────────────
pub fn pot_physical_net_atoms(
    fresh_unliened_num: u128,
    valid_liened_num: u128,
    claim_bound_num: u128,
    insurance_cover_num: u128,
    scale: u128,
) -> u128 {
    if scale == 0 {
        return 0;
    }
    let held = fresh_unliened_num.saturating_add(valid_liened_num) / scale;
    let uncovered = claim_bound_num.saturating_sub(insurance_cover_num);
    held.saturating_sub(uncovered.div_ceil(scale))
}

// ── copied from src/v16_program.rs:40017 nonbound_pot_physical_parts @ 7e9c1b65 (field reads
//    replaced by arguments) ───────────────────────────────────────────────────────────────────
pub fn insurance_cover_num(
    insurance_credit_reserved_num: u128,
    valid_liened_insurance_num: u128,
    impaired_liened_insurance_num: u128,
) -> u128 {
    insurance_credit_reserved_num.saturating_sub(
        valid_liened_insurance_num.saturating_add(impaired_liened_insurance_num),
    )
}

// ── generator (mirrored in the TS test) ─────────────────────────────────────────────────────
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn full(&mut self) -> u128 {
        let hi = self.next() as u128;
        let lo = self.next() as u128;
        (hi << 64) | lo
    }
    fn edge(&mut self) -> u128 {
        let e = edges();
        e[(self.next() % e.len() as u64) as usize]
    }
    fn amount(&mut self) -> u128 {
        match self.next() % 8 {
            0 => self.edge(),
            1 => {
                let e = self.edge();
                let d = (self.next() % 4) as u128;
                if self.next() & 1 == 1 { e.saturating_add(d) } else { e.saturating_sub(d) }
            }
            2 | 3 => self.full(),
            4 | 5 => {
                // a real account value: u64 atoms scaled to `_num`, plus a sub-atom remainder
                let atoms = self.next() as u128;
                let rem = (self.next() as u128) % BOUND_SCALE;
                atoms * BOUND_SCALE + rem
            }
            6 => (self.next() % (1 << 20)) as u128,
            _ => u128::MAX - self.next() as u128,
        }
    }
    fn scale(&mut self) -> u128 {
        match self.next() % 10 {
            0 => 0,
            1 => 1,
            2..=5 => BOUND_SCALE,
            6 => 2,
            7 => self.next() as u128,
            8 => self.full(),
            _ => self.edge(),
        }
    }
}

fn edges() -> [u128; 8] {
    [0, 1, BOUND_SCALE - 1, BOUND_SCALE, BOUND_SCALE + 1, 1u128 << 127, u128::MAX - 1, u128::MAX]
}
fn scales() -> [u128; 6] {
    [0, 1, 2, BOUND_SCALE - 1, BOUND_SCALE, u128::MAX]
}

struct Fnv(u64);
impl Fnv {
    fn new() -> Self { Fnv(0xcbf2_9ce4_8422_2325) }
    fn push(&mut self, s: &str) {
        for b in s.bytes().chain(std::iter::once(b'\n')) {
            self.0 ^= b as u64;
            self.0 = self.0.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    fn hex(&self) -> String { format!("{:016x}", self.0) }
}

fn pot_rows() -> Vec<[u128; 5]> {
    let mut rows = Vec::new();
    for &f in edges().iter() {
        for &v in edges().iter() {
            for &c in edges().iter() {
                for &i in edges().iter() {
                    for &s in scales().iter() {
                        rows.push([f, v, c, i, s]);
                    }
                }
            }
        }
    }
    let mut r = Rng(SEED);
    for _ in 0..N_RANDOM {
        let f = r.amount();
        let v = r.amount();
        let c = r.amount();
        let i = match r.next() % 10 {
            0 => c,                                                // claims == cover
            1 => c.saturating_add(1 + (r.next() % 1000) as u128), // cover > claims
            _ => r.amount(),
        };
        let s = r.scale();
        rows.push([f, v, c, i, s]);
    }
    rows
}

fn ins_rows() -> Vec<[u128; 3]> {
    let mut rows = Vec::new();
    for &a in edges().iter() {
        for &b in edges().iter() {
            for &c in edges().iter() {
                rows.push([a, b, c]);
            }
        }
    }
    let mut r = Rng(SEED ^ 0xFFFF_FFFF_FFFF_FFFF);
    for _ in 0..N_RANDOM {
        let a = r.amount();
        let (b, c) = match r.next() % 10 {
            0 => (a, 0),                         // liens == reserved
            1 => {
                let b = r.amount();
                (b, a.saturating_sub(b))        // liens sum to reserved when b <= a
            }
            _ => (r.amount(), r.amount()),
        };
        rows.push([a, b, c]);
    }
    rows
}

fn json_row(idx: usize, inputs: &[u128], out: u128) -> String {
    let ins: Vec<String> = inputs.iter().map(|x| format!("\"{x}\"")).collect();
    format!("{{\"i\":{idx},\"in\":[{}],\"out\":\"{out}\"}}", ins.join(","))
}

fn report(name: &str, rows: &[Vec<u128>], f: impl Fn(&[u128]) -> u128, overflows: impl Fn(&[u128]) -> bool) -> String {
    let (mut all, mut ok, mut ovf) = (Fnv::new(), Fnv::new(), Fnv::new());
    let mut n_ovf = 0usize;
    let mut samples = Vec::new();
    let mut ovf_samples = Vec::new();
    for (idx, row) in rows.iter().enumerate() {
        let out = f(row);
        let s = out.to_string();
        all.push(&s);
        if overflows(row) {
            n_ovf += 1;
            ovf.push(&idx.to_string());
            if ovf_samples.len() < 12 && idx >= rows.len() - N_RANDOM { ovf_samples.push(json_row(idx, row, out)); }
        } else {
            ok.push(&s);
        }
        if idx % 997 == 0 { samples.push(json_row(idx, row, out)); }
    }
    format!(
        "\"{name}\":{{\"rows\":{},\"digestAll\":\"{}\",\"digestNoOverflow\":\"{}\",\"overflowRows\":{},\"digestOverflowIdx\":\"{}\",\"samples\":[{}],\"overflowSamples\":[{}]}}",
        rows.len(), all.hex(), ok.hex(), n_ovf, ovf.hex(), samples.join(","), ovf_samples.join(",")
    )
}

fn main() {
    let pot: Vec<Vec<u128>> = pot_rows().iter().map(|r| r.to_vec()).collect();
    let ins: Vec<Vec<u128>> = ins_rows().iter().map(|r| r.to_vec()).collect();
    let a = report(
        "potPhysicalNetAtoms",
        &pot,
        |r| pot_physical_net_atoms(r[0], r[1], r[2], r[3], r[4]),
        |r| r[0].checked_add(r[1]).is_none(),
    );
    let b = report(
        "insuranceCoverNum",
        &ins,
        |r| insurance_cover_num(r[0], r[1], r[2]),
        |r| r[1].checked_add(r[2]).is_none(),
    );
    println!(
        "{{\"prog\":\"percolator-prog feat/v22-rc23-2026-10-22 7e9c1b65eb8afc991a98d15b7d4565f4c67eccde\",\"fns\":{{\"potPhysicalNetAtoms\":\"src/vault_lp_v18.rs:845\",\"insuranceCoverNum\":\"src/v16_program.rs:40017\"}},\"rustc\":\"{}\",\"seed\":\"{}\",\"nRandom\":{},{},{}}}",
        option_env!("RUSTC_VERSION").unwrap_or("rustc 1.93.1"), SEED, N_RANDOM, a, b
    );
}
