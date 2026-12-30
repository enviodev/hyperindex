//! An entity row as handlers read it: one value per field, each in the shape
//! JavaScript builds the field from. Text stands for every number a float
//! would lose digits of, which is how storage hands them back too.

use std::borrow::Cow;
use std::sync::Arc;

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Value {
    Null,
    Bool(bool),
    Number(f64),
    Text(Box<str>),
    Bytes(Box<[u8]>),
    /// Milliseconds since the Unix epoch.
    Timestamp(f64),
    List(Box<[Value]>),
}

/// What the allocator keeps beside a small allocation.
const ALLOCATION_BYTES: usize = 16;

impl Value {
    /// The memory it takes, roughly.
    fn bytes(&self) -> usize {
        size_of::<Self>()
            + match self {
                Value::Null | Value::Bool(_) | Value::Number(_) | Value::Timestamp(_) => 0,
                Value::Text(text) => text.len() + ALLOCATION_BYTES,
                Value::Bytes(bytes) => bytes.len() + ALLOCATION_BYTES,
                Value::List(values) => row_bytes(values),
            }
    }
}

/// The memory a row takes, roughly.
pub(crate) fn row_bytes(row: &[Value]) -> usize {
    row.iter().map(Value::bytes).sum::<usize>() + ALLOCATION_BYTES
}

/// A row's values, in the entity's field order. Shared: the rows
/// kept and a read in flight hold the same one.
pub(crate) type Row = Arc<[Value]>;

/// What names one row of an entity: its id, by value. Two rows are the same
/// entity exactly when their keys are equal.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) enum Key {
    Text(Box<str>),
    Bytes(Box<[u8]>),
    /// The bits of a number, with -0 read as 0.
    Number(u64),
}

/// The bits a number is a key by, -0 read as 0.
pub(crate) fn number_bits(number: f64) -> u64 {
    if number == 0.0 { 0.0f64 } else { number }.to_bits()
}

/// A [`Key`] read where it is, not copied out.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum KeyRef<'a> {
    Text(Cow<'a, str>),
    Bytes(Cow<'a, [u8]>),
    Number(u64),
}

impl KeyRef<'_> {
    pub(crate) fn into_static(self) -> KeyRef<'static> {
        match self {
            KeyRef::Text(text) => KeyRef::Text(Cow::Owned(text.into_owned())),
            KeyRef::Bytes(bytes) => KeyRef::Bytes(Cow::Owned(bytes.into_owned())),
            KeyRef::Number(bits) => KeyRef::Number(bits),
        }
    }

    pub(crate) fn into_owned(self) -> Key {
        match self {
            KeyRef::Text(text) => Key::Text(text.into()),
            KeyRef::Bytes(bytes) => Key::Bytes(bytes.into()),
            KeyRef::Number(bits) => Key::Number(bits),
        }
    }
}

impl Key {
    /// The memory it takes past its own size, roughly.
    pub(crate) fn heap_bytes(&self) -> usize {
        match self {
            Key::Text(text) => text.len() + ALLOCATION_BYTES,
            Key::Bytes(bytes) => bytes.len() + ALLOCATION_BYTES,
            Key::Number(_) => 0,
        }
    }

    /// As a filter spells the id.
    pub(crate) fn text(&self) -> String {
        match self {
            Key::Text(text) => text.to_string(),
            Key::Bytes(bytes) => format!("0x{}", crate::hex::encode(bytes)),
            Key::Number(bits) => f64::from_bits(*bits).to_string(),
        }
    }

    pub(crate) fn as_ref(&self) -> KeyRef<'_> {
        match self {
            Key::Text(text) => KeyRef::Text(Cow::Borrowed(text)),
            Key::Bytes(bytes) => KeyRef::Bytes(Cow::Borrowed(bytes)),
            Key::Number(bits) => KeyRef::Number(*bits),
        }
    }

    /// The key of an id value. None for a value no id can hold.
    pub(crate) fn of(value: &Value) -> Option<Key> {
        match value {
            Value::Text(text) => Some(Key::Text(text.clone())),
            Value::Bytes(bytes) => Some(Key::Bytes(bytes.clone())),
            Value::Number(number) => Some(Key::Number(number_bits(*number))),
            Value::Null | Value::Bool(_) | Value::Timestamp(_) | Value::List(_) => None,
        }
    }
}
