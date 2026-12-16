//! What the indexer wants an index to be, and the DDL for it.
//!
//! A table, its ordered key columns with their directions, the columns it
//! carries without keying on them, the rows it is restricted to, and an access
//! method. That tuple is the index's identity; the name is derived from it
//! rather than being part of it, so the catalog can always be matched on what
//! an index actually covers.

pub(crate) const BTREE: &str = "btree";

use crate::storage::schema::Direction;

#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) struct IndexColumn {
    pub name: String,
    pub direction: Direction,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) struct IndexDefinition {
    pub table_name: String,
    pub columns: Vec<IndexColumn>,
    /// Columns stored in the index's leaf entries but never searched or
    /// sorted by, so a query reading only them and the key is answered from
    /// the index alone. Sorted: Postgres keeps no meaning in their order, and
    /// two spellings of one set have to be one identity.
    pub include: Vec<String>,
    /// The condition a partial index is restricted to, as the SQL its WHERE
    /// clause is written with. `None` indexes every row.
    pub predicate: Option<String>,
    pub method: String,
}

/// 2166136261, the FNV offset basis, as a signed 32-bit integer.
const FNV_OFFSET_BASIS: i32 = -2128831035;
const FNV_PRIME: i32 = 16777619;
const HASH_LENGTH: usize = 10;
const PG_MAX_IDENTIFIER_LENGTH: usize = 63;
const MAX_PREFIX_LENGTH: usize = PG_MAX_IDENTIFIER_LENGTH - HASH_LENGTH - 1;

/// Hashes the UTF-16 code units of `input`: deployed index names were built
/// that way. Every key is ASCII in practice (table and column names come from
/// GraphQL), but the encoding is part of the identity either way.
fn fnv1a(input: &str, seed: i32) -> i32 {
    let mut hash = seed;
    for unit in input.encode_utf16() {
        hash = (hash ^ i32::from(unit)).wrapping_mul(FNV_PRIME);
    }
    hash
}

fn to_base36(value: u32, length: usize) -> String {
    let mut digits = Vec::new();
    let mut value = value;
    if value == 0 {
        digits.push(b'0');
    }
    while value > 0 {
        let digit = (value % 36) as u8;
        digits.push(if digit < 10 {
            b'0' + digit
        } else {
            b'a' + digit - 10
        });
        value /= 36;
    }
    digits.reverse();
    let rendered = String::from_utf8(digits).expect("base36 digits are ASCII");
    if rendered.len() >= length {
        rendered
    } else {
        format!("{}{rendered}", "0".repeat(length - rendered.len()))
    }
}

impl IndexDefinition {
    pub(super) fn column_key(column: &IndexColumn) -> String {
        match column.direction {
            Direction::Asc => column.name.clone(),
            Direction::Desc => format!("{} DESC", column.name),
        }
    }

    /// The index's identity. Two definitions covering the same thing share it,
    /// which is how a list of them is deduped.
    ///
    /// The included columns and the predicate are appended only when there
    /// are some: an index without them has to keep the key, and with it the
    /// name, every deployed schema already holds.
    pub(crate) fn key(&self) -> String {
        let mut key = format!(
            "{}|{}|{}",
            self.table_name,
            self.method,
            self.columns
                .iter()
                .map(Self::column_key)
                .collect::<Vec<_>>()
                .join(",")
        );
        if !self.include.is_empty() {
            key.push_str(&format!("|include:{}", self.include.join(",")));
        }
        if let Some(predicate) = &self.predicate {
            key.push_str(&format!("|where:{predicate}"));
        }
        key
    }

    pub(crate) fn describe(&self) -> String {
        let include = if self.include.is_empty() {
            String::new()
        } else {
            format!(" include ({})", self.include.join(", "))
        };
        let predicate = match &self.predicate {
            None => String::new(),
            Some(predicate) => format!(" where {predicate}"),
        };
        format!(
            "{}({}){include}{predicate} using {}",
            self.table_name,
            self.columns
                .iter()
                .map(Self::column_key)
                .collect::<Vec<_>>()
                .join(", "),
            self.method
        )
    }

    /// 50 bits of the identity, base36-encoded. Two indexes sharing a hash would
    /// share an identifier, so the width matters: 50 bits is far past the number
    /// of indexes a schema can hold, while still fitting in 10 characters. The
    /// halves are hashed separately because combining them would overflow the
    /// 32-bit arithmetic.
    fn identity_hash(&self) -> String {
        let key = self.key();
        let low = fnv1a(&key, FNV_OFFSET_BASIS).cast_unsigned() >> 2;
        let high = fnv1a(&key, FNV_OFFSET_BASIS ^ 0x27d4eb2f).cast_unsigned() >> 12;
        format!("{}{}", to_base36(low, 6), to_base36(high, 4))
    }

    /// `<Entity>_<column>`, with each further column appended in order. Only
    /// there so a human reading `\d` output can tell what the index is for.
    fn readable_prefix(&self) -> String {
        let mut prefix = self.table_name.clone();
        for column in &self.columns {
            prefix.push('_');
            prefix.push_str(&column.name);
            if column.direction == Direction::Desc {
                prefix.push_str("_desc");
            }
        }
        prefix
    }

    /// Postgres truncates identifiers past 63 bytes on its own, and two long
    /// field names would then collapse onto one name. Truncating only the
    /// readable half and keeping the hash whole makes every generated name
    /// distinct by construction. Prefixes are ASCII (GraphQL names are), so
    /// characters and Postgres' byte limit line up.
    pub(crate) fn name(&self) -> String {
        let prefix = self.readable_prefix();
        let prefix = if prefix.chars().count() > MAX_PREFIX_LENGTH {
            prefix.chars().take(MAX_PREFIX_LENGTH).collect()
        } else {
            prefix
        };
        format!("{prefix}_{}", self.identity_hash())
    }

    fn columns_sql(&self) -> String {
        self.columns
            .iter()
            .map(|column| match column.direction {
                Direction::Asc => format!("\"{}\"", column.name),
                Direction::Desc => format!("\"{}\" DESC", column.name),
            })
            .collect::<Vec<_>>()
            .join(", ")
    }

    /// Plain DDL, not CONCURRENTLY: it builds from a single table scan instead
    /// of two, and the SHARE lock it takes blocks writes but not reads, so
    /// queries keep being served while it runs. The indexer is the only writer,
    /// and every caller is happy to wait on it.
    ///
    /// No `IF NOT EXISTS` either: a skipped create is indistinguishable from a
    /// successful one, and the whole point of the generated name is that nothing
    /// else can hold it.
    pub(crate) fn create_query(&self, pg_schema: &str) -> String {
        let using = if self.method == BTREE {
            String::new()
        } else {
            format!(" USING {}", self.method)
        };
        let include = if self.include.is_empty() {
            String::new()
        } else {
            format!(
                " INCLUDE ({})",
                self.include
                    .iter()
                    .map(|column| format!("\"{column}\""))
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        };
        let predicate = match &self.predicate {
            None => String::new(),
            Some(predicate) => format!(" WHERE {predicate}"),
        };
        format!(
            "CREATE INDEX \"{}\" ON \"{pg_schema}\".\"{}\"{using}({}){include}{predicate};",
            self.name(),
            self.table_name,
            self.columns_sql()
        )
    }
}

pub(crate) fn drop_query(pg_schema: &str, index_name: &str) -> String {
    format!("DROP INDEX IF EXISTS \"{pg_schema}\".\"{index_name}\";")
}

#[cfg(test)]
#[path = "index_definition_name_proof_tests.rs"]
mod name_proof_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn asc(name: &str) -> IndexColumn {
        IndexColumn {
            name: name.to_string(),
            direction: Direction::Asc,
        }
    }

    fn desc(name: &str) -> IndexColumn {
        IndexColumn {
            name: name.to_string(),
            direction: Direction::Desc,
        }
    }

    fn definition(table_name: &str, columns: Vec<IndexColumn>, method: &str) -> IndexDefinition {
        IndexDefinition {
            table_name: table_name.to_string(),
            columns,
            include: Vec::new(),
            predicate: None,
            method: method.to_string(),
        }
    }

    fn including(definition: IndexDefinition, include: &[&str]) -> IndexDefinition {
        IndexDefinition {
            include: include.iter().map(|column| column.to_string()).collect(),
            ..definition
        }
    }

    /// An index has to keep the name it already has in every deployed schema.
    /// A drifting hash would silently build a second copy of an index that is
    /// already there.
    #[test]
    fn names_stay_as_deployed_schemas_have_them() {
        let cases = [
            (
                definition("A", vec![asc("b_id")], BTREE),
                "A|btree|b_id",
                "A_b_id_556h9mdu8a",
                "CREATE INDEX \"A_b_id_556h9mdu8a\" ON \"test_schema\".\"A\"(\"b_id\");",
            ),
            (
                definition("A", vec![desc("b_id")], BTREE),
                "A|btree|b_id DESC",
                "A_b_id_desc_f17av6bu2y",
                "CREATE INDEX \"A_b_id_desc_f17av6bu2y\" ON \"test_schema\".\"A\"(\"b_id\" DESC);",
            ),
            (
                definition("Token", vec![asc("owner"), desc("created_at")], BTREE),
                "Token|btree|owner,created_at DESC",
                "Token_owner_created_at_desc_2baizzlj79",
                "CREATE INDEX \"Token_owner_created_at_desc_2baizzlj79\" ON \"test_schema\".\"Token\"(\"owner\", \"created_at\" DESC);",
            ),
            (
                definition("Token", vec![asc("owner")], "gin"),
                "Token|gin|owner",
                "Token_owner_4efnblhbrx",
                "CREATE INDEX \"Token_owner_4efnblhbrx\" ON \"test_schema\".\"Token\" USING gin(\"owner\");",
            ),
            (
                definition(
                    "EntityWith63LenghtName______________________________________one",
                    vec![asc("some_quite_long_column_name_here")],
                    BTREE,
                ),
                "EntityWith63LenghtName______________________________________one|btree|some_quite_long_column_name_here",
                "EntityWith63LenghtName_______________________________14qj9chwtd",
                "CREATE INDEX \"EntityWith63LenghtName_______________________________14qj9chwtd\" ON \"test_schema\".\"EntityWith63LenghtName______________________________________one\"(\"some_quite_long_column_name_here\");",
            ),
            (
                definition("e", vec![asc("x")], BTREE),
                "e|btree|x",
                "e_x_drfgb2iklc",
                "CREATE INDEX \"e_x_drfgb2iklc\" ON \"test_schema\".\"e\"(\"x\");",
            ),
            (
                definition("Token", vec![asc("owner_id")], BTREE),
                "Token|btree|owner_id",
                "Token_owner_id_548uhmhvrh",
                "CREATE INDEX \"Token_owner_id_548uhmhvrh\" ON \"test_schema\".\"Token\"(\"owner_id\");",
            ),
            (
                definition("Multi", vec![asc("a"), asc("b"), desc("c")], BTREE),
                "Multi|btree|a,b,c DESC",
                "Multi_a_b_c_desc_er4sbpbz9k",
                "CREATE INDEX \"Multi_a_b_c_desc_er4sbpbz9k\" ON \"test_schema\".\"Multi\"(\"a\", \"b\", \"c\" DESC);",
            ),
        ];

        let actual = cases
            .iter()
            .map(|(definition, ..)| {
                (
                    definition.key(),
                    definition.name(),
                    definition.create_query("test_schema"),
                )
            })
            .collect::<Vec<_>>();
        let expected = cases
            .iter()
            .map(|(_, key, name, create)| (key.to_string(), name.to_string(), create.to_string()))
            .collect::<Vec<_>>();
        assert_eq!(actual, expected);
    }

    /// The included columns are part of what the index is, so they are part of
    /// its identity and its name, without disturbing either for an index that
    /// has none.
    #[test]
    fn included_columns_make_another_identity_under_the_same_readable_name() {
        let plain = definition("Token", vec![asc("owner"), desc("created_at")], BTREE);
        let covering = including(plain.clone(), &["balance", "tokenId"]);
        assert_eq!(
            (
                covering.key(),
                covering.describe(),
                covering.create_query("test_schema"),
                plain.name(),
                including(plain, &["balance"]).name(),
            ),
            (
                "Token|btree|owner,created_at DESC|include:balance,tokenId".to_string(),
                "Token(owner, created_at DESC) include (balance, tokenId) using btree"
                    .to_string(),
                "CREATE INDEX \"Token_owner_created_at_desc_8p0rq3huq3\" ON \"test_schema\".\"Token\"(\"owner\", \"created_at\" DESC) INCLUDE (\"balance\", \"tokenId\");".to_string(),
                "Token_owner_created_at_desc_2baizzlj79".to_string(),
                "Token_owner_created_at_desc_8wytdmk5to".to_string(),
            )
        );
    }

    /// A partial index is another index than the one over the whole table,
    /// and than one restricted to other rows, so the predicate is part of the
    /// identity and the name. Neither moves for an index that has none.
    #[test]
    fn a_predicate_makes_another_identity_under_the_same_readable_name() {
        let whole = including(
            definition("Token", vec![asc("owner"), desc("created_at")], BTREE),
            &["balance"],
        );
        let restricted_to = |predicate: &str| IndexDefinition {
            predicate: Some(predicate.to_string()),
            ..whole.clone()
        };
        let partial = restricted_to("\"isBurned\" = false");
        assert_eq!(
            (
                partial.key(),
                partial.describe(),
                partial.create_query("test_schema"),
                whole.name(),
                restricted_to("\"isBurned\" = true").name(),
            ),
            (
                "Token|btree|owner,created_at DESC|include:balance|where:\"isBurned\" = false"
                    .to_string(),
                "Token(owner, created_at DESC) include (balance) where \"isBurned\" = false using btree"
                    .to_string(),
                "CREATE INDEX \"Token_owner_created_at_desc_83ma771ktv\" ON \"test_schema\".\"Token\"(\"owner\", \"created_at\" DESC) INCLUDE (\"balance\") WHERE \"isBurned\" = false;".to_string(),
                "Token_owner_created_at_desc_8wytdmk5to".to_string(),
                "Token_owner_created_at_desc_0euhz3eow7".to_string(),
            )
        );
    }

    /// The readable half is truncated; the identity hash is always kept whole.
    #[test]
    fn a_generated_name_always_fits_postgres() {
        let long = "x".repeat(200);
        let lengths = [
            definition("Token", vec![asc("owner_id")], BTREE),
            definition(&long, vec![asc(&long)], BTREE),
            definition(&long, vec![desc(&long), asc(&long)], BTREE),
        ]
        .map(|definition| definition.name().len());
        assert_eq!(
            lengths,
            [25, PG_MAX_IDENTIFIER_LENGTH, PG_MAX_IDENTIFIER_LENGTH]
        );
    }

    /// `<table>_<column>` alone can't tell these apart, and Postgres would
    /// truncate two long names onto one; the hash over the structured identity
    /// keeps them apart.
    #[test]
    fn identities_that_read_alike_get_distinct_names() {
        let table = format!("Entity{}", "x".repeat(50));
        assert_eq!(
            (
                definition("A_B", vec![asc("C")], BTREE).name()
                    == definition("A", vec![asc("B_C")], BTREE).name(),
                definition(&table, vec![asc("some_long_column_one")], BTREE).name()
                    == definition(&table, vec![asc("some_long_column_two")], BTREE).name(),
            ),
            (false, false)
        );
    }

    #[test]
    fn the_hash_is_always_its_full_width() {
        // Nothing may shorten it: the truncated prefix is what keeps a name
        // under the limit, and a short hash would let two collide.
        let widths = (0..500)
            .map(|index| {
                definition("T", vec![asc(&format!("column_{index}"))], BTREE)
                    .identity_hash()
                    .len()
            })
            .collect::<std::collections::HashSet<_>>();
        assert_eq!(widths, std::collections::HashSet::from([HASH_LENGTH]));
    }

    #[test]
    fn column_order_direction_and_method_each_make_another_identity() {
        let keys = [
            definition("T", vec![asc("a"), asc("b")], BTREE),
            definition("T", vec![asc("b"), asc("a")], BTREE),
            definition("T", vec![desc("a"), asc("b")], BTREE),
            definition("T", vec![asc("a"), asc("b")], "hash"),
        ]
        .map(|definition| definition.key());
        assert_eq!(
            keys.iter().collect::<std::collections::HashSet<_>>().len(),
            keys.len()
        );
    }

    #[test]
    fn dropping_an_index_names_it_in_its_schema() {
        assert_eq!(
            drop_query("test_schema", "A_b_id_556h9mdu8a"),
            "DROP INDEX IF EXISTS \"test_schema\".\"A_b_id_556h9mdu8a\";"
        );
    }
}
