//! What a restart reports when the config it runs under can't continue what
//! storage holds, and what the operator can do about it.

use std::collections::BTreeSet;
use std::fmt::Write as _;

use serde_json::Value;

/// Equal as JSON: keys in any order, and a number by its value.
fn json_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| json_eq(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, a)| b.get(key).is_some_and(|b| json_eq(a, b)))
        }
        _ => a == b,
    }
}

fn collect_paths(stored: &Value, current: &Value, prefix: &str, paths: &mut Vec<String>) {
    if json_eq(stored, current) {
        return;
    }
    match (stored, current) {
        (Value::Object(stored), Value::Object(current)) => {
            let keys: BTreeSet<&String> = stored.keys().chain(current.keys()).collect();
            for key in keys {
                let path = if prefix.is_empty() {
                    key.clone()
                } else {
                    format!("{prefix}.{key}")
                };
                match (stored.get(key), current.get(key)) {
                    (Some(stored), Some(current)) => collect_paths(stored, current, &path, paths),
                    _ => paths.push(path),
                }
            }
        }
        (Value::Array(stored), Value::Array(current)) => {
            for index in 0..stored.len().max(current.len()) {
                let path = format!("{prefix}[{index}]");
                match (stored.get(index), current.get(index)) {
                    (Some(stored), Some(current)) => collect_paths(stored, current, &path, paths),
                    _ => paths.push(path),
                }
            }
        }
        _ => paths.push(if prefix.is_empty() {
            "<root>".to_string()
        } else {
            prefix.to_string()
        }),
    }
}

/// The top-level keys in the order their changes are reported. `chainIdMode`
/// sits right after `version`: it decides the physical type of every chain-id
/// column, so a change to it is reported on its own rather than buried under
/// the chain diffs that always accompany it.
const TIERS: [&[&str]; 6] = [
    &["version"],
    &["chainIdMode"],
    &["name"],
    &["storage"],
    &["evm", "fuel", "svm", "chains"],
    &["entities"],
];

/// The dotted leaf paths (`a.b[i].c`) where `stored` differs from `current`,
/// from the first tier with a difference only, so one noisy section doesn't
/// bury the actionable change. Keys no tier names come last.
pub(crate) fn diff_paths(stored: &Value, current: &Value) -> Vec<String> {
    let mut paths = Vec::new();
    let (Value::Object(stored_fields), Value::Object(current_fields)) = (stored, current) else {
        collect_paths(stored, current, "", &mut paths);
        return paths;
    };
    let differs = |key: &str| match (stored_fields.get(key), current_fields.get(key)) {
        (None, None) => false,
        (Some(stored), Some(current)) => !json_eq(stored, current),
        _ => true,
    };
    let run_tier = |keys: Vec<&str>, paths: &mut Vec<String>| {
        for key in keys {
            match (stored_fields.get(key), current_fields.get(key)) {
                (None, None) => {}
                (Some(stored), Some(current)) => collect_paths(stored, current, key, paths),
                _ => paths.push(key.to_string()),
            }
        }
    };
    let first_hit = TIERS.iter().find_map(|tier| {
        let hits: Vec<&str> = tier.iter().copied().filter(|key| differs(key)).collect();
        (!hits.is_empty()).then_some(hits)
    });
    match first_hit {
        Some(hits) => run_tier(hits, &mut paths),
        None => {
            let known: BTreeSet<&str> =
                TIERS.iter().flat_map(|tier| tier.iter().copied()).collect();
            let extras: BTreeSet<&str> = stored_fields
                .keys()
                .chain(current_fields.keys())
                .map(String::as_str)
                .filter(|key| !known.contains(key) && differs(key))
                .collect();
            run_tier(extras.into_iter().collect(), &mut paths);
        }
    }
    paths
}

const RESUME: &str = "resume indexing where it left off";
const START_OVER: &str = "delete all indexed data and start over";

/// A way forward: one command with its effect beside it, or a title over
/// several lines to run.
enum Way {
    Command(String, String),
    Steps(String, Vec<String>),
}

fn pick_one_of(ways: &[Way]) -> String {
    let column = ways
        .iter()
        .map(|way| match way {
            Way::Command(command, _) => command.len(),
            Way::Steps(..) => 0,
        })
        .max()
        .unwrap_or(0)
        + 2;
    ways.iter()
        .enumerate()
        .map(|(index, way)| {
            let number = format!("  {}. ", index + 1);
            match way {
                Way::Command(command, effect) => {
                    format!("{number}{command:<column$}# {effect}")
                }
                Way::Steps(title, lines) => format!(
                    "{number}{title}:{}",
                    lines.iter().fold(String::new(), |mut text, line| {
                        let _ = write!(text, "\n       {line}");
                        text
                    })
                ),
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// What a change confined to some chains can run instead of starting every
/// chain over.
pub(crate) enum PerChainCommands {
    /// One `envio start --chain` per chain new to the storage.
    AddChains(Vec<String>),
    /// The `envio start --chain --restart` that names every changed chain.
    ResetChains(String),
}

fn command(command: &str, effect: &str) -> Way {
    Way::Command(command.to_string(), effect.to_string())
}

/// `run_command` adds the parallel indexer recipe; a migration leaves it out,
/// since running a second indexer doesn't apply. `has_clickhouse` adds the line
/// that points a second indexer at a ClickHouse database of its own.
pub(crate) fn incompatible_message(
    changed_paths: &[String],
    reset_command: &str,
    run_command: Option<&str>,
    has_clickhouse: bool,
    per_chain_commands: Option<&PerChainCommands>,
) -> String {
    let bullets = changed_paths
        .iter()
        .map(|path| format!("    - {path}"))
        .collect::<Vec<_>>()
        .join("\n");
    let revert = command("Revert the changes above", RESUME);
    let mut ways = match per_chain_commands {
        None => vec![revert],
        Some(PerChainCommands::AddChains(add_chains)) => vec![
            match add_chains.as_slice() {
                [add_chain] => command(
                    add_chain,
                    "add the chain to this database, keeping what's already indexed",
                ),
                add_chains => Way::Steps(
                    "Add the new chains to this database, keeping what's already indexed, one \
                     process per chain"
                        .to_string(),
                    add_chains.to_vec(),
                ),
            },
            revert,
        ],
        // After the way that deletes nothing.
        Some(PerChainCommands::ResetChains(reset_chains)) => vec![
            revert,
            command(
                reset_chains,
                "delete the data of only the chains it names and index them again",
            ),
        ],
    };
    ways.push(command(reset_command, START_OVER));
    if let Some(run_command) = run_command {
        let mut lines = vec!["ENVIO_PG_SCHEMA=<new_schema> \\".to_string()];
        if has_clickhouse {
            lines.push("ENVIO_CLICKHOUSE_DATABASE=<new_db> \\".to_string());
        }
        lines.push("ENVIO_INDEXER_PORT=<new_port> \\".to_string());
        lines.push(run_command.to_string());
        ways.push(Way::Steps(
            "Run a second indexer alongside this one to keep both datasets".to_string(),
            lines,
        ));
    }
    format!(
        "The following config changes are incompatible with the existing indexer \
         data:\n\n{bullets}\n\nPick one:\n{}",
        pick_one_of(&ways)
    )
}

pub(crate) fn stranded_message(reset_command: &str) -> String {
    format!(
        "ClickHouse holds indexed data that Postgres has none of: ENVIO_PG_SCHEMA names another \
         schema than the one it was indexed alongside, or that schema was dropped.\n\nPick \
         one:\n{}",
        pick_one_of(&[
            command(
                "Point ENVIO_PG_SCHEMA at the schema it was indexed alongside",
                RESUME
            ),
            command(
                reset_command,
                "delete what ClickHouse holds, whichever indexer wrote it, and start over"
            ),
            command(
                "Point ENVIO_CLICKHOUSE_DATABASE at a new database",
                "keep the existing data and index from scratch"
            ),
        ])
    )
}

pub(crate) const SET_UP_MEANWHILE_MESSAGE: &str = "Another indexer set up this storage while \
     this one waited on an RPC for a \"latest\" start block, so this one stops rather than build \
     over it. Stop that indexer before starting this one, or point ENVIO_PG_SCHEMA (and \
     ENVIO_CLICKHOUSE_DATABASE) at storage of this one's own.";

pub(crate) fn diverged_message(reset_command: &str) -> String {
    format!(
        "ClickHouse doesn't hold the indexed data that Postgres does: ENVIO_CLICKHOUSE_DATABASE \
         names another database than the one indexed alongside this ENVIO_PG_SCHEMA, or setting \
         it up didn't finish.\n\nPick one:\n{}",
        pick_one_of(&[
            command(
                "Point ENVIO_CLICKHOUSE_DATABASE at the database indexed alongside it",
                RESUME
            ),
            command(reset_command, START_OVER),
        ])
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reports_only_the_first_tier_that_changed() {
        let stored = json!({
            "name": "a",
            "storage": {"clickhouse": false},
            "entities": [{"name": "Token"}],
            "rawEvents": false,
        });
        let current = json!({
            "name": "a",
            "storage": {"clickhouse": true},
            "entities": [{"name": "Token"}, {"name": "Pool"}],
            "rawEvents": true,
        });
        assert_eq!(diff_paths(&stored, &current), vec!["storage.clickhouse"]);
    }

    #[test]
    fn an_earlier_tier_hides_every_later_one() {
        let cases = [
            (
                json!({"name": "old", "entities": [{"name": "A"}]}),
                json!({"name": "new", "entities": [{"name": "B"}]}),
            ),
            (
                json!({"storage": {"a": 1}, "evm": {"chains": {"1": {"id": 1}}}}),
                json!({"storage": {"a": 2}, "evm": {"chains": {"1": {"id": 2}}}}),
            ),
            (
                json!({"evm": {"addressFormat": "checksum"}, "entities": [{"name": "A"}]}),
                json!({"evm": {"addressFormat": "lowercase"}, "entities": [{"name": "B"}]}),
            ),
            (
                json!({"version": "1.0", "name": "old", "storage": {"a": 1},
                       "evm": {"chains": {}}, "entities": [{"name": "A"}]}),
                json!({"version": "2.0", "name": "new", "storage": {"b": 2},
                       "fuel": {"chains": {}}, "entities": [{"name": "B"}]}),
            ),
        ];
        assert_eq!(
            cases
                .iter()
                .map(|(stored, current)| diff_paths(stored, current))
                .collect::<Vec<_>>(),
            vec![
                vec!["name"],
                vec!["storage.a"],
                vec!["evm.addressFormat"],
                vec!["version"],
            ]
        );
    }

    #[test]
    fn reports_keys_no_tier_names_once_every_tier_matches() {
        let stored = json!({"name": "a", "rawEvents": false, "list": [1, {"b": 1}]});
        let current = json!({"name": "a", "rawEvents": true, "list": [1.0, {"b": 2}, 3]});
        assert_eq!(
            diff_paths(&stored, &current),
            vec!["list[1].b", "list[2]", "rawEvents"]
        );
    }

    #[test]
    fn names_each_changed_leaf_in_key_order() {
        let cases = [
            (
                json!({"a": {"x": 1, "y": 2}, "b": [1, 2, 3]}),
                json!({"b": [1, 2, 3], "a": {"y": 2, "x": 1}}),
            ),
            (
                json!({"evm": {"chains": {"1": {"startBlock": 0}}}}),
                json!({"evm": {"chains": {"1": {"startBlock": 100}}}}),
            ),
            (
                json!({"contracts": [{"name": "A"}, {"name": "B"}]}),
                json!({"contracts": [{"name": "A"}, {"name": "C"}]}),
            ),
            (
                json!({"contracts": [{"name": "A"}]}),
                json!({"contracts": [{"name": "A"}, {"name": "B"}]}),
            ),
            (json!({"a": 1, "b": 2}), json!({"a": 1, "c": 3})),
            (
                json!({"z": {"q": 0}, "a": 0, "m": 0}),
                json!({"z": {"q": 1}, "a": 1, "m": 0}),
            ),
            // Int32 leaves the key out, so widening shows up as an added key.
            (
                json!({"version": "1.0.0", "name": "demo"}),
                json!({"version": "1.0.0", "chainIdMode": "int64", "name": "old"}),
            ),
        ];
        assert_eq!(
            cases
                .iter()
                .map(|(stored, current)| diff_paths(stored, current))
                .collect::<Vec<_>>(),
            vec![
                vec![],
                vec!["evm.chains.1.startBlock"],
                vec!["contracts[1].name"],
                vec!["contracts[1]"],
                vec!["b", "c"],
                vec!["a", "z.q"],
                vec!["chainIdMode"],
            ]
        );
    }

    #[test]
    fn lines_commands_up_beside_their_effects() {
        assert_eq!(
            incompatible_message(
                &["chains.137".to_string()],
                "envio start --restart",
                Some("envio start"),
                true,
                Some(&PerChainCommands::AddChains(vec![
                    "envio start --chain 137".to_string()
                ])),
            ),
            "The following config changes are incompatible with the existing indexer data:\n\n    \
             - chains.137\n\nPick one:\n  1. envio start --chain 137   # add the chain to this \
             database, keeping what's already indexed\n  2. Revert the changes above  # resume \
             indexing where it left off\n  3. envio start --restart     # delete all indexed \
             data and start over\n  4. Run a second indexer alongside this one to keep both \
             datasets:\n       ENVIO_PG_SCHEMA=<new_schema> \\\n       \
             ENVIO_CLICKHOUSE_DATABASE=<new_db> \\\n       ENVIO_INDEXER_PORT=<new_port> \\\n       \
             envio start"
        );
    }
}
