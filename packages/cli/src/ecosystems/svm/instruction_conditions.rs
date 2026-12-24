//! What a `where` asks of an instruction itself: whether another one invoked
//! it, its accounts and its args. All of it is checked on the instruction as
//! the source sends it, before anything is decoded.

use std::sync::Arc;

use anyhow::{Context, Result, bail, ensure};
use hypersync_client_solana::decode::{EnumVariant, FieldType, NamedField};
use serde_json::{Map, Value};

use crate::ecosystems::field_conditions::parse_value_filter;
use crate::ecosystems::svm::borsh_decoder::{ArgsSchema, DefinedTypes, Input};
use crate::ecosystems::svm::value_type::{Base58Form, SvmValueType, signed_word, unsigned_word};
use crate::ecosystems::value_filter::ValueFilter;

/// A query filters accounts through `a0` to `a9`.
pub(crate) const FILTERABLE_ACCOUNT_COUNT: usize = 10;

/// The account at a position must be one of these pubkeys, base58 as the rows
/// hold them.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct AccountCondition {
    pub(crate) account_position: usize,
    pub(crate) allowed_pubkeys: Vec<String>,
}

/// All must hold. Never empty.
pub(crate) type AccountConditionGroup = Vec<AccountCondition>;

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) enum AccountConditions {
    #[default]
    AnyAccounts,
    MatchingOneGroup(Vec<AccountConditionGroup>),
}

/// Where an argument starts in an instruction's data.
#[derive(Clone, Debug, PartialEq)]
enum ArgumentLocation {
    AtFixedOffset(usize),
    /// Reached from `known_byte_offset` by these steps, as the data itself says
    /// how far some of them go.
    AfterSteps {
        known_byte_offset: usize,
        steps: Vec<Step>,
    },
}

#[derive(Clone, Debug, PartialEq)]
enum Step {
    Skip(FieldType),
    /// To the value an option holds. A none holds nothing to find.
    EnterOption,
}

#[derive(Clone, Debug, PartialEq)]
struct ArgumentCondition {
    location: ArgumentLocation,
    layout: FieldType,
    allowed_values: ValueFilter,
}

/// Conditions on the arguments of an instruction. All must hold.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct ArgumentConditions {
    conditions: Vec<ArgumentCondition>,
    /// The program's own types, which the layouts name.
    defined_types: Arc<DefinedTypes>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct InstructionConditions {
    /// `None` takes an instruction the transaction holds itself and one another
    /// instruction invoked alike.
    pub(crate) is_inner: Option<bool>,
    pub(crate) accounts: AccountConditions,
    pub(crate) arguments: ArgumentConditions,
}

/// How many bytes a value takes, when that is the same for every value.
fn fixed_size(layout: &FieldType, defined_types: &DefinedTypes) -> Option<usize> {
    Some(match layout {
        FieldType::Bool | FieldType::U8 | FieldType::I8 => 1,
        FieldType::U16 | FieldType::I16 => 2,
        FieldType::U32 | FieldType::I32 | FieldType::F32 => 4,
        FieldType::U64 | FieldType::I64 | FieldType::F64 => 8,
        FieldType::U128 | FieldType::I128 => 16,
        FieldType::Pubkey => 32,
        FieldType::String | FieldType::Bytes | FieldType::Option(_) | FieldType::Vec(_) => {
            return None;
        }
        // Whatever its type, it takes no bytes for a loop over many to end at.
        FieldType::Array { len: 0, .. } => 0,
        FieldType::Array { ty, len } => fixed_size(ty, defined_types)?.checked_mul(*len)?,
        FieldType::Struct(fields) => fields.iter().try_fold(0usize, |size, field| {
            size.checked_add(fixed_size(&field.ty, defined_types)?)
        })?,
        FieldType::Enum(variants) => {
            if !variants.iter().all(has_no_fields) {
                return None;
            }
            1
        }
        FieldType::Defined(name) => fixed_size(defined_types.get(name)?, defined_types)?,
    })
}

fn has_no_fields(variant: &EnumVariant) -> bool {
    variant.fields.as_ref().is_none_or(Vec::is_empty)
}

/// Moves past a value without reading it. `None` when the data ends first or
/// can't be of this layout: decoding rejects it too.
fn skip(layout: &FieldType, defined_types: &DefinedTypes, input: &mut Input) -> Option<()> {
    if let Some(size) = fixed_size(layout, defined_types) {
        input.take(size)?;
        return Some(());
    }
    match layout {
        FieldType::String | FieldType::Bytes => {
            let length = input.len()?;
            input.take(length)?;
        }
        FieldType::Vec(ty) => {
            let length = input.len()?;
            match fixed_size(ty, defined_types) {
                Some(size) => {
                    input.take(size.checked_mul(length)?)?;
                }
                // Each takes a byte at least, so the data bounds the loop.
                None => (0..length).try_for_each(|_| skip(ty, defined_types, input))?,
            }
        }
        FieldType::Option(ty) => match input.byte()? {
            0 => {}
            1 => skip(ty, defined_types, input)?,
            _ => return None,
        },
        FieldType::Array { ty, len } => {
            (0..*len).try_for_each(|_| skip(ty, defined_types, input))?;
        }
        FieldType::Struct(fields) => fields
            .iter()
            .try_for_each(|field| skip(&field.ty, defined_types, input))?,
        FieldType::Enum(variants) => variants
            .get(usize::from(input.byte()?))?
            .fields
            .iter()
            .flatten()
            .try_for_each(|field| skip(&field.ty, defined_types, input))?,
        FieldType::Defined(name) => skip(defined_types.get(name)?, defined_types, input)?,
        FieldType::Bool
        | FieldType::U8
        | FieldType::U16
        | FieldType::U32
        | FieldType::U64
        | FieldType::U128
        | FieldType::I8
        | FieldType::I16
        | FieldType::I32
        | FieldType::I64
        | FieldType::I128
        | FieldType::F32
        | FieldType::F64
        | FieldType::Pubkey => unreachable!("its size is fixed"),
    }
    Some(())
}

/// The type a layout's values are written as, `None` for one no filter can
/// test. An option is written as the value it holds.
fn value_type(layout: &FieldType, defined_types: &DefinedTypes) -> Option<SvmValueType> {
    let unsigned = |name, bits| SvmValueType::UnsignedInteger { name, bits };
    let signed = |name, bits| SvmValueType::SignedInteger { name, bits };
    Some(match layout {
        FieldType::Bool => SvmValueType::Bool,
        FieldType::U8 => unsigned("u8", 8),
        FieldType::U16 => unsigned("u16", 16),
        FieldType::U32 => unsigned("u32", 32),
        FieldType::U64 => unsigned("u64", 64),
        FieldType::U128 => unsigned("u128", 128),
        FieldType::I8 => signed("i8", 8),
        FieldType::I16 => signed("i16", 16),
        FieldType::I32 => signed("i32", 32),
        FieldType::I64 => signed("i64", 64),
        FieldType::I128 => signed("i128", 128),
        FieldType::Pubkey => SvmValueType::Pubkey(Base58Form::RawBytes),
        FieldType::String => SvmValueType::Text,
        FieldType::Bytes => SvmValueType::Bytes { length: None },
        FieldType::Vec(ty) if **ty == FieldType::U8 => SvmValueType::Bytes { length: None },
        FieldType::Array { ty, len } if **ty == FieldType::U8 => {
            SvmValueType::Bytes { length: Some(*len) }
        }
        FieldType::Enum(variants) if variants.iter().all(has_no_fields) => {
            SvmValueType::Variant(variants.iter().map(|it| it.name.clone()).collect())
        }
        FieldType::Option(ty) => value_type(ty, defined_types)?,
        FieldType::Defined(name) => value_type(defined_types.get(name)?, defined_types)?,
        FieldType::F32
        | FieldType::F64
        | FieldType::Vec(_)
        | FieldType::Array { .. }
        | FieldType::Struct(_)
        | FieldType::Enum(_) => return None,
    })
}

/// Whether the value `input` starts with is one `allowed` lets through. A
/// `none` is no value.
fn allows_next(
    allowed: &ValueFilter,
    layout: &FieldType,
    defined_types: &DefinedTypes,
    input: &mut Input,
) -> Option<bool> {
    let word = match layout {
        FieldType::Bool => match input.byte()? {
            bool @ (0 | 1) => unsigned_word(bool.into()),
            _ => return None,
        },
        FieldType::U8 | FieldType::Enum(_) => unsigned_word(input.byte()?.into()),
        FieldType::U16 => unsigned_word(u16::from_le_bytes(input.array()?).into()),
        FieldType::U32 => unsigned_word(u32::from_le_bytes(input.array()?).into()),
        FieldType::U64 => unsigned_word(u64::from_le_bytes(input.array()?).into()),
        FieldType::U128 => unsigned_word(u128::from_le_bytes(input.array()?)),
        FieldType::I8 => signed_word(i8::from_le_bytes(input.array()?).into()),
        FieldType::I16 => signed_word(i16::from_le_bytes(input.array()?).into()),
        FieldType::I32 => signed_word(i32::from_le_bytes(input.array()?).into()),
        FieldType::I64 => signed_word(i64::from_le_bytes(input.array()?).into()),
        FieldType::I128 => signed_word(i128::from_le_bytes(input.array()?)),
        FieldType::Pubkey => input.array()?,
        FieldType::String | FieldType::Bytes | FieldType::Vec(_) => {
            let length = input.len()?;
            return Some(allowed.matches_bytes(input.take(length)?));
        }
        FieldType::Array { len, .. } => return Some(allowed.matches_bytes(input.take(*len)?)),
        FieldType::Option(ty) => {
            return match input.byte()? {
                1 => allows_next(allowed, ty, defined_types, input),
                _ => None,
            };
        }
        FieldType::Defined(name) => {
            return allows_next(allowed, defined_types.get(name)?, defined_types, input);
        }
        FieldType::F32 | FieldType::F64 | FieldType::Struct(_) => {
            unreachable!("no filter tests one")
        }
    };
    Some(allowed.matches_bytes(&word))
}

impl ArgumentCondition {
    fn holds(&self, data: &[u8], defined_types: &DefinedTypes) -> Option<bool> {
        let (start, steps) = match &self.location {
            ArgumentLocation::AtFixedOffset(byte_offset) => (*byte_offset, &[][..]),
            ArgumentLocation::AfterSteps {
                known_byte_offset,
                steps,
            } => (*known_byte_offset, &steps[..]),
        };
        let mut input = Input::new(data.get(start..)?);
        for step in steps {
            match step {
                Step::Skip(layout) => skip(layout, defined_types, &mut input)?,
                Step::EnterOption => {
                    if input.byte()? != 1 {
                        return None;
                    }
                }
            }
        }
        allows_next(
            &self.allowed_values,
            &self.layout,
            defined_types,
            &mut input,
        )
    }
}

impl ArgumentConditions {
    /// Reads the `args` of a `where` against the instruction's layout. A
    /// struct's fields are named inside it.
    pub(crate) fn parse(given: &Value, schema: &ArgsSchema) -> Result<Self> {
        let given = given
            .as_object()
            .context("Expected `args` to be an object of the instruction's args")?;
        let mut conditions = Vec::new();
        let start = ArgumentLocation::AtFixedOffset(schema.prefix_len);
        parse_struct(
            given,
            &schema.fields,
            "args",
            start,
            schema,
            &mut conditions,
        )?;
        Ok(ArgumentConditions {
            conditions,
            defined_types: Arc::clone(&schema.defined_types),
        })
    }

    /// `data` is the instruction's whole data, its discriminator included.
    fn all_hold(&self, data: &[u8]) -> bool {
        self.conditions
            .iter()
            .all(|condition| condition.holds(data, &self.defined_types) == Some(true))
    }
}

impl ArgumentLocation {
    fn then(self, step: Step) -> Self {
        let (known_byte_offset, mut steps) = match self {
            ArgumentLocation::AtFixedOffset(byte_offset) => (byte_offset, Vec::new()),
            ArgumentLocation::AfterSteps {
                known_byte_offset,
                steps,
            } => (known_byte_offset, steps),
        };
        steps.push(step);
        ArgumentLocation::AfterSteps {
            known_byte_offset,
            steps,
        }
    }

    /// Where the value after one of `layout`, which starts here, starts.
    fn after(self, layout: &FieldType, defined_types: &DefinedTypes) -> Self {
        match (&self, fixed_size(layout, defined_types)) {
            (ArgumentLocation::AtFixedOffset(byte_offset), Some(size)) => {
                ArgumentLocation::AtFixedOffset(byte_offset + size)
            }
            _ => self.then(Step::Skip(layout.clone())),
        }
    }
}

fn parse_struct(
    given: &Map<String, Value>,
    fields: &[NamedField],
    path: &str,
    start: ArgumentLocation,
    schema: &ArgsSchema,
    conditions: &mut Vec<ArgumentCondition>,
) -> Result<()> {
    let defined_types = &schema.defined_types;
    if let Some(unknown) = given
        .keys()
        .find(|key| !fields.iter().any(|field| &field.name == *key))
    {
        let names: Vec<&str> = fields.iter().map(|field| field.name.as_str()).collect();
        bail!(
            "`{path}` has no \"{unknown}\" to filter by. It has: {}",
            if names.is_empty() {
                "none".to_string()
            } else {
                names.join(", ")
            }
        );
    }
    let mut location = start;
    for field in fields {
        if let Some(filter) = given.get(&field.name) {
            let path = format!("{path}.{}", field.name);
            if let Some((start, nested)) = struct_fields(&field.ty, defined_types, location.clone())
            {
                let filter = filter.as_object().with_context(|| {
                    format!("`{path}` is a struct. Name its fields to filter by them")
                })?;
                parse_struct(filter, nested, &path, start, schema, conditions)?;
            } else {
                let value_type = value_type(&field.ty, defined_types).with_context(|| {
                    format!("`{path}` can't be filtered by. Check it in the handler instead")
                })?;
                conditions.push(ArgumentCondition {
                    location: location.clone(),
                    layout: field.ty.clone(),
                    allowed_values: parse_value_filter(&value_type, filter)
                        .with_context(|| format!("The filter of `{path}` can't be used"))?,
                });
            }
        }
        location = location.after(&field.ty, defined_types);
    }
    Ok(())
}

/// The fields of a struct, or of one an option holds, and where they start.
/// `start` is where the value itself does.
fn struct_fields<'a>(
    layout: &'a FieldType,
    defined_types: &'a DefinedTypes,
    start: ArgumentLocation,
) -> Option<(ArgumentLocation, &'a [NamedField])> {
    if let FieldType::Struct(fields) = layout {
        return Some((start, fields));
    }
    if let FieldType::Option(ty) = layout {
        return struct_fields(ty, defined_types, start.then(Step::EnterOption));
    }
    if let FieldType::Defined(name) = layout {
        return struct_fields(defined_types.get(name)?, defined_types, start);
    }
    None
}

impl AccountConditions {
    /// Reads the `accounts` of a `where`. `names` are the instruction's account
    /// names by position.
    pub(crate) fn parse(given: &Value, names: &[Option<String>]) -> Result<Self> {
        let not_groups = "Expected `accounts` to be an object or an array of objects";
        let given = if given.is_object() {
            std::slice::from_ref(given)
        } else {
            given.as_array().context(not_groups)?
        };
        ensure!(
            !given.is_empty(),
            "`accounts` lists nothing, so no instruction could match it. Leave it out to match any"
        );
        let groups = given
            .iter()
            .map(|group| {
                group
                    .as_object()
                    .context("Each entry in `accounts` must be an object")?
                    .iter()
                    .map(|(name, filter)| AccountCondition::parse(name, filter, names))
                    .collect()
            })
            .collect::<Result<Vec<AccountConditionGroup>>>()?;
        // A group without conditions takes every instruction, so with it the
        // others decide nothing.
        Ok(if groups.iter().any(Vec::is_empty) {
            AccountConditions::AnyAccounts
        } else {
            AccountConditions::MatchingOneGroup(groups)
        })
    }

    fn hold<'a>(&self, account_at: impl Fn(usize) -> Option<&'a str>) -> bool {
        match self {
            AccountConditions::AnyAccounts => true,
            AccountConditions::MatchingOneGroup(groups) => groups.iter().any(|group| {
                group.iter().all(|condition| {
                    account_at(condition.account_position).is_some_and(|account| {
                        condition.allowed_pubkeys.iter().any(|it| it == account)
                    })
                })
            }),
        }
    }
}

impl AccountCondition {
    fn parse(name: &str, filter: &Value, names: &[Option<String>]) -> Result<Self> {
        let account_position = names
            .iter()
            .position(|known| known.as_deref() == Some(name))
            .with_context(|| {
                let named: Vec<String> = names
                    .iter()
                    .flatten()
                    .map(|it| format!("\"{it}\""))
                    .collect();
                if named.is_empty() {
                    "The instruction has no named accounts to filter on. Add `accounts` to it in \
                     config.yaml, or attach an IDL"
                        .to_string()
                } else {
                    format!(
                        "The instruction has no account named \"{name}\" to filter on. Named \
                         accounts: {}",
                        named.join(", ")
                    )
                }
            })?;
        ensure!(
            account_position < FILTERABLE_ACCOUNT_COUNT,
            "Account \"{name}\" is at position {account_position}, and only the first \
             {FILTERABLE_ACCOUNT_COUNT} accounts of an instruction can be filtered"
        );
        let parsed = parse_value_filter(&SvmValueType::Pubkey(Base58Form::Text), filter)
            .with_context(|| format!("The filter of the account \"{name}\" can't be used"))?;
        let ValueFilter::BytesOneOf(pubkeys) = parsed else {
            unreachable!("a pubkey's text is compared as bytes");
        };
        Ok(AccountCondition {
            account_position,
            allowed_pubkeys: pubkeys
                .into_iter()
                .map(|pubkey| String::from_utf8(pubkey).expect("it was given as text"))
                .collect(),
        })
    }
}

impl InstructionConditions {
    pub(crate) fn hold<'a>(
        &self,
        is_inner: bool,
        account_at: impl Fn(usize) -> Option<&'a str>,
        data: &[u8],
    ) -> bool {
        self.is_inner.is_none_or(|expected| expected == is_inner)
            && self.accounts.hold(account_at)
            && self.arguments.all_hold(data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_parsing::human_config::svm::ArgDef;
    use crate::ecosystems::svm::borsh_decoder::parse_defined_types;
    use serde_json::json;

    /// Args after each kind of value whose size the data decides, and one inside
    /// a type of the program's own.
    fn schema() -> ArgsSchema {
        let args: Vec<ArgDef> = serde_json::from_value(json!([
            {"name": "first", "type": "u16"},
            {"name": "memo", "type": "string"},
            {"name": "maybe", "type": {"option": "u64"}},
            {"name": "prices", "type": {"vec": "u64"}},
            {"name": "names", "type": {"vec": "string"}},
            {"name": "order", "type": {"defined": "Order"}},
            {"name": "empties", "type": {"vec": {"array": [{"option": "u8"}, 0]}}},
            {"name": "last", "type": "u8"},
            {"name": "ratio", "type": "f64"},
        ]))
        .unwrap();
        let defined_types = parse_defined_types(Some(
            &json!({
                "Order": {"struct": [
                    {"name": "kind", "type": {"enum": [
                        {"name": "Market"},
                        {"name": "Limit", "fields": [{"name": "price", "type": "u32"}]},
                    ]}},
                    {"name": "amount", "type": "i64"},
                ]},
            })
            .to_string(),
        ))
        .unwrap();
        ArgsSchema::new(1, &args, Arc::new(defined_types)).unwrap()
    }

    fn data() -> Vec<u8> {
        let mut data = vec![0x09];
        data.extend(7u16.to_le_bytes());
        data.extend([2, 0, 0, 0, b'h', b'i']);
        data.push(1);
        data.extend(5u64.to_le_bytes());
        data.extend(2u32.to_le_bytes());
        data.extend([0; 16]);
        data.extend(1u32.to_le_bytes());
        data.extend([1, 0, 0, 0, b'x']);
        data.push(1);
        data.extend(99u32.to_le_bytes());
        data.extend((-4i64).to_le_bytes());
        // As many values of no bytes as a length can say.
        data.extend(u32::MAX.to_le_bytes());
        data.push(3);
        data.extend(0.5f64.to_le_bytes());
        data
    }

    #[test]
    fn an_argument_is_found_past_values_of_any_size() {
        let holds = |given: Value, data: &[u8]| {
            ArgumentConditions::parse(&given, &schema())
                .unwrap()
                .all_hold(data)
        };
        let whole = data();
        let cut = &whole[..whole.len() - 16];
        let mut none = whole.clone();
        // `maybe` becomes a none, whose eight bytes go with it.
        none[9] = 0;
        none.drain(10..18);
        assert_eq!(
            [
                holds(json!({"first": 7}), &whole),
                holds(json!({"memo": "hi"}), &whole),
                holds(json!({"maybe": "5"}), &whole),
                holds(json!({"order": {"amount": {"_lt": 0}}}), &whole),
                holds(json!({"last": 3}), &whole),
                holds(json!({"last": 4}), &whole),
                holds(json!({"first": 7, "last": 4}), &whole),
                holds(json!({"maybe": {"_gte": 0}}), &none),
                holds(json!({"last": 3}), &none),
                // The data ends before the argument, or inside it.
                holds(json!({"first": 7}), cut),
                holds(json!({"order": {"amount": -4}}), cut),
                holds(json!({"last": 3}), cut),
                holds(json!({"first": 7}), &[0x09, 7]),
            ],
            [
                true, true, true, true, true, false, false, false, true, true, false, false, false
            ]
        );
    }

    #[test]
    fn an_argument_no_filter_can_test_is_named() {
        let errors: Vec<String> = [
            json!([]),
            json!({"frist": 7}),
            json!({"ratio": 0.5}),
            json!({"prices": ["1"]}),
            json!({"order": 1}),
            json!({"order": {"kind": "Market"}}),
            json!({"order": {"size": 1}}),
            json!({"order": {"amount": {"_gt": 5, "_lt": 5}}}),
        ]
        .iter()
        .map(|given| {
            format!(
                "{:#}",
                ArgumentConditions::parse(given, &schema()).unwrap_err()
            )
        })
        .collect();
        assert_eq!(
            errors,
            [
                "Expected `args` to be an object of the instruction's args",
                "`args` has no \"frist\" to filter by. It has: first, memo, maybe, prices, names, \
                 order, empties, last, ratio",
                "`args.ratio` can't be filtered by. Check it in the handler instead",
                "`args.prices` can't be filtered by. Check it in the handler instead",
                "`args.order` is a struct. Name its fields to filter by them",
                "`args.order.kind` can't be filtered by. Check it in the handler instead",
                "`args.order` has no \"size\" to filter by. It has: kind, amount",
                "The filter of `args.order.amount` can't be used: no value can match it, so the \
                 handler would never run. Leave it out to match any value, or return `false` from \
                 the `where` callback to skip a chain",
            ]
        );
    }
}
