//! An entity row as handlers read it: one value per field, each in the shape
//! JavaScript builds the field from. Text stands for every number a float
//! would lose digits of, which is how storage hands them back too.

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

/// A row's values, in the entity's field order. Shared: a layer, the loaded
/// rows and a read in flight hold the same one.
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

impl Key {
    /// The key of an id value. None for a value no id can hold.
    pub(crate) fn of(value: &Value) -> Option<Key> {
        match value {
            Value::Text(text) => Some(Key::Text(text.clone())),
            Value::Bytes(bytes) => Some(Key::Bytes(bytes.clone())),
            Value::Number(number) => Some(Key::Number(if *number == 0.0 {
                0.0f64.to_bits()
            } else {
                number.to_bits()
            })),
            Value::Null | Value::Bool(_) | Value::Timestamp(_) | Value::List(_) => None,
        }
    }
}
