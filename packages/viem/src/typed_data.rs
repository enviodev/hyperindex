//! EIP-712 hashing as one batch program. JS walks the message (it reads JS
//! objects far faster than Node-API can) and writes a flat program of hash
//! jobs; each job's inputs are literal words, addresses or earlier jobs'
//! hashes, so jobs fall into dependency levels, and every level is hashed
//! as one batch (`keccak_many`), eight lanes at a time.
//!
//! The program is a string of UTF-16 code units, read as such:
//! - `s` n u1..un: keccak256 of the UTF-8 of n code units (lone surrogates
//!   as U+FFFD, as TextEncoder writes them);
//! - `t` h1..h64 n f1..fn: keccak256 of a type hash (64 hex digits) and n
//!   fields, each `w` and 64 hex digits (a word), `a` and 40 hex digits (an
//!   address, which must pass viem's strict isAddress), or `r` j (job j's
//!   hash);
//! - `h` n f1..fn: as `t` with no type hash (an array's items);
//! - `F` j k, last: keccak256 of `0x1901`, job j's hash and job k's hash.
//!
//! The result is `None` for a malformed program or an address that fails.

use crate::hash::{apply_checksum_hash, keccak};
use crate::hex::DIGIT;
use crate::keccak_x::keccak_many;

/// One job of a program: rows of parallel arrays in `Work`.
#[derive(Clone, Copy)]
enum Kind {
    String,
    Struct,
    Array,
}

/// The arrays a run fills, kept between runs so a run allocates nothing.
#[derive(Default)]
pub(crate) struct Work {
    // Per job: its kind, dependency level, the program offset of its body
    // (a string's units, or a struct's type hash or first field) and its
    // unit or field count.
    kinds: Vec<Kind>,
    levels: Vec<u8>,
    bodies: Vec<u32>,
    counts: Vec<u16>,
    hashes: Vec<[u8; 32]>,
    // Program offsets of the digits of each address with an uppercase digit,
    // checked against its checksum.
    checks: Vec<u32>,
    // One level's inputs, end to end, and the end of each, then which job
    // each is.
    arena: Vec<u8>,
    ends: Vec<usize>,
    batch: Vec<usize>,
    out: Vec<[u8; 32]>,
}

const WORD: u16 = b'w' as u16;
const ADDRESS: u16 = b'a' as u16;
const REFERENCE: u16 = b'r' as u16;

fn nibble(unit: u16) -> Option<u8> {
    let digit = DIGIT[usize::from(u8::try_from(unit).ok()?)];
    (digit != 0xff).then_some(digit)
}

/// A unit that the parse pass checked is ASCII, as its byte.
#[expect(
    clippy::cast_possible_truncation,
    reason = "the parse pass checked the unit is ASCII"
)]
fn ascii(unit: u16) -> u8 {
    unit as u8
}

/// `digits.len() / 2` bytes from hex digit units that `run`'s parse pass
/// checked, onto `out`.
fn push_hex(digits: &[u16], out: &mut Vec<u8>) {
    out.extend(
        digits.as_chunks::<2>().0.iter().map(|pair| {
            DIGIT[usize::from(ascii(pair[0]))] << 4 | DIGIT[usize::from(ascii(pair[1]))]
        }),
    );
}

/// Checks a struct or array job's fields (from `at`) and returns the
/// offset past them and the job's level.
fn parse_fields(
    program: &[u16],
    mut at: usize,
    count: u16,
    work: &mut Work,
) -> Option<(usize, u8)> {
    let mut level = 0u8;
    for _ in 0..count {
        match *program.get(at)? {
            WORD => {
                let digits = program.get(at + 1..at + 65)?;
                if !digits.iter().all(|&u| nibble(u).is_some()) {
                    return None;
                }
                at += 65;
            }
            ADDRESS => {
                let digits = program.get(at + 1..at + 41)?;
                let mut upper = false;
                for &unit in digits {
                    nibble(unit)?;
                    upper |= (b'A' as u16..=b'F' as u16).contains(&unit);
                }
                if upper {
                    work.checks.push(u32::try_from(at + 1).ok()?);
                }
                at += 41;
            }
            REFERENCE => {
                let job = usize::from(*program.get(at + 1)?);
                level = level.max(*work.levels.get(job)?);
                at += 2;
            }
            _ => return None,
        }
    }
    Some((at, level.checked_add(1)?))
}

/// The hash of one program, or `None` where it is malformed or an address
/// in it fails its checksum.
pub(crate) fn run(program: &[u16], work: &mut Work) -> Option<[u8; 32]> {
    work.kinds.clear();
    work.levels.clear();
    work.bodies.clear();
    work.counts.clear();
    work.checks.clear();
    let mut at = 0;
    let (domain, message) = loop {
        let head = *program.get(at)?;
        let count = *program.get(at + 1)?;
        let body = u32::try_from(at + 2).ok()?;
        let (kind, level) = match head {
            0x73 => {
                // `s`: its units, any of them.
                at += 2 + usize::from(count);
                if at > program.len() {
                    return None;
                }
                (Kind::String, 0)
            }
            0x74 => {
                // `t`: a type hash, then the field count.
                let type_hash = program.get(at + 1..at + 65)?;
                if !type_hash.iter().all(|&u| nibble(u).is_some()) {
                    return None;
                }
                let count = *program.get(at + 65)?;
                let (next, level) = parse_fields(program, at + 66, count, work)?;
                at = next;
                work.kinds.push(Kind::Struct);
                work.levels.push(level);
                work.bodies.push(body - 1);
                work.counts.push(count);
                continue;
            }
            0x68 => {
                // `h`
                let (next, level) = parse_fields(program, at + 2, count, work)?;
                at = next;
                (Kind::Array, level)
            }
            0x46 => {
                // `F`, last.
                let message = usize::from(*program.get(at + 2)?);
                if at + 3 != program.len()
                    || usize::from(count) >= work.levels.len()
                    || message >= work.levels.len()
                {
                    return None;
                }
                break (usize::from(count), message);
            }
            _ => return None,
        };
        work.kinds.push(kind);
        work.levels.push(level);
        work.bodies.push(body);
        work.counts.push(count);
    };

    let jobs = work.levels.len();
    work.hashes.clear();
    work.hashes.resize(jobs, [0; 32]);
    let top = work.levels.iter().copied().max().unwrap_or(0);
    for level in 0..=top {
        work.arena.clear();
        work.ends.clear();
        work.batch.clear();
        for job in 0..jobs {
            if work.levels[job] != level {
                continue;
            }
            let body = work.bodies[job] as usize;
            let count = usize::from(work.counts[job]);
            match work.kinds[job] {
                Kind::String => {
                    let units = &program[body..body + count];
                    if units.iter().all(|&u| u < 0x80) {
                        work.arena.extend(units.iter().map(|&u| ascii(u)));
                    } else {
                        let mut bytes = [0u8; 4];
                        for c in char::decode_utf16(units.iter().copied()) {
                            let c = c.unwrap_or(char::REPLACEMENT_CHARACTER);
                            work.arena
                                .extend_from_slice(c.encode_utf8(&mut bytes).as_bytes());
                        }
                    }
                }
                kind => {
                    let mut at = body;
                    if let Kind::Struct = kind {
                        push_hex(&program[body..body + 64], &mut work.arena);
                        at += 65;
                    }
                    for _ in 0..count {
                        match program[at] {
                            WORD => {
                                push_hex(&program[at + 1..at + 65], &mut work.arena);
                                at += 65;
                            }
                            ADDRESS => {
                                work.arena.extend_from_slice(&[0; 12]);
                                push_hex(&program[at + 1..at + 41], &mut work.arena);
                                at += 41;
                            }
                            _ => {
                                let hash = work.hashes[usize::from(program[at + 1])];
                                work.arena.extend_from_slice(&hash);
                                at += 2;
                            }
                        }
                    }
                }
            }
            work.ends.push(work.arena.len());
            work.batch.push(job);
        }
        // The checksum checks ride along with the first level.
        if level == 0 {
            for &digits in &work.checks {
                let digits = digits as usize;
                work.arena.extend(
                    program[digits..digits + 40]
                        .iter()
                        .map(|&u| ascii(u).to_ascii_lowercase()),
                );
                work.ends.push(work.arena.len());
            }
        }
        let mut refs = [&[][..]; 64];
        let mut start = 0;
        let mut done = 0;
        work.out.clear();
        work.out.resize(work.ends.len(), [0; 32]);
        // In groups of up to 64 inputs, so the slices live on the stack.
        for group in work.ends.chunks(64) {
            for (slot, &end) in refs.iter_mut().zip(group) {
                *slot = &work.arena[start..end];
                start = end;
            }
            keccak_many(
                &refs[..group.len()],
                &mut work.out[done..done + group.len()],
            );
            done += group.len();
        }
        for (&job, hash) in work.batch.iter().zip(&work.out) {
            work.hashes[job] = *hash;
        }
        if level == 0 {
            for (&digits, hash) in work.checks.iter().zip(&work.out[work.batch.len()..]) {
                let digits = digits as usize;
                let written = &program[digits..digits + 40];
                let mut lower = [0u8; 40];
                for (l, &u) in lower.iter_mut().zip(written) {
                    *l = ascii(u).to_ascii_lowercase();
                }
                let mut checksummed = [0u8; 42];
                apply_checksum_hash(&lower, hash, &mut checksummed);
                if !checksummed[2..]
                    .iter()
                    .zip(written)
                    .all(|(&c, &u)| u16::from(c) == u)
                {
                    return None;
                }
            }
        }
    }
    let mut last = [0u8; 66];
    last[..2].copy_from_slice(&[0x19, 0x01]);
    last[2..34].copy_from_slice(&work.hashes[domain]);
    last[34..].copy_from_slice(&work.hashes[message]);
    Some(keccak(&last))
}
