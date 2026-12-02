//! The digits a `BigInt` or `BigDecimal` field's `@config` bounds it to.
//!
//! Both are bounded by what Postgres takes for `NUMERIC(precision, scale)`,
//! whatever the entity is stored in: ClickHouse stores a precision past 76 as a
//! `String`, the same column no `@config` gives, so a larger bound would mean
//! nothing there.

use std::fmt;

const MAX_DIGITS: u16 = 1000;

/// How many digits a value holds in all, from 1 to 1000.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct Precision(u16);

/// How many of a value's digits follow the point, from 0 to 1000.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct Scale(u16);

fn digits_from(argument: &str, min: u16, value: i64) -> anyhow::Result<u16> {
    u16::try_from(value)
        .ok()
        .filter(|digits| (min..=MAX_DIGITS).contains(digits))
        .ok_or_else(|| {
            anyhow::anyhow!(
                "`@config` {argument} must be an integer from {min} to {MAX_DIGITS}, got {value}. \
                 For an unbounded value, leave out `@config`."
            )
        })
}

impl Precision {
    pub(crate) fn from_directive(value: i64) -> anyhow::Result<Self> {
        digits_from("precision", 1, value).map(Self)
    }

    pub(crate) fn get(self) -> u32 {
        u32::from(self.0)
    }
}

impl Scale {
    pub(crate) fn from_directive(value: i64) -> anyhow::Result<Self> {
        digits_from("scale", 0, value).map(Self)
    }

    pub(crate) fn get(self) -> u32 {
        u32::from(self.0)
    }
}

impl fmt::Display for Precision {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

impl fmt::Display for Scale {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}
