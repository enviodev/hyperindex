//! Final-wave invariants of `envio init`'s file handling and printed text,
//! and of `envio local`'s mapping onto runtime commands: the quoted `cd`,
//! the merge of a file the folder already held, the staged tree's walk, and
//! the agent prompt's numbering.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use proptest::prelude::*;

use super::{
    agentic_init_prompt, list_entries, merge_lines, move_staged_project, next_steps_message,
    shell_quote,
};
use crate::cli_args::clap_definitions::{DbMigrateSubcommands, LocalCommandTypes};
use crate::cli_args::init_config::PackageManager;
use crate::cli_args::interactive_init::validation::is_valid_folder_name;
use crate::project_paths::ParsedProjectPaths;

// ── I1: shell_quote ──────────────────────────────────────────────────────

/// How a POSIX shell reads one word made only of unquoted characters with
/// no special meaning, or of one single-quoted string.
fn shell_word(word: &str) -> Option<String> {
    if let Some(inner) = word.strip_prefix('\'').and_then(|w| w.strip_suffix('\'')) {
        return (!inner.contains('\'')).then(|| inner.to_string());
    }
    let literal = !word.is_empty()
        && word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'));
    literal.then(|| word.to_string())
}

proptest! {
    /// I1: every path whose folder names pass init's validation is quoted
    /// into one word the shell reads back unchanged.
    #[test]
    fn quoted_path_reads_back_as_the_path(
        names in prop::collection::vec("[a-z .$`&;~()!#é*\"'-]{1,5}", 1..4),
        absolute in any::<bool>(),
    ) {
        prop_assume!(names.iter().all(|name| is_valid_folder_name(name)));
        let path = format!("{}{}", if absolute { "/" } else { "" }, names.join("/"));
        prop_assert_eq!(shell_word(&shell_quote(&path)), Some(path));
    }
}

/// I1 (counterexample): a folder name starting with `-` passes validation
/// and is printed as `cd -indexer`, which `cd` reads as options.
#[test]
#[ignore = "counterexample: the folder `-indexer` is printed as `cd -indexer && ...`"]
fn printed_cd_argument_is_not_an_option() {
    let paths = ParsedProjectPaths::default_with_root("-indexer").unwrap();
    let message = next_steps_message(&paths.project_root, PackageManager::Pnpm);
    let argument = message
        .split("cd ")
        .nth(1)
        .and_then(|rest| rest.split(" && ").next())
        .expect("a cd step");
    assert_eq!(
        (is_valid_folder_name("-indexer"), argument.starts_with('-')),
        (true, false)
    );
}

// ── I2: merge_lines ──────────────────────────────────────────────────────

fn assigned_key(line: &str) -> Option<String> {
    let key = line.split_once('=')?.0.trim();
    let key = key
        .strip_prefix("export")
        .filter(|rest| rest.starts_with(char::is_whitespace))
        .map_or(key, str::trim_start);
    (!key.is_empty() && !key.starts_with('#')).then(|| key.to_string())
}

fn file_lines() -> impl Strategy<Value = Vec<&'static str>> {
    prop::collection::vec(
        prop::sample::select(vec![
            "A=1",
            "A=2",
            "export A=3",
            " A =4",
            "B=1",
            "B=2",
            "# a comment",
            "#A=5",
            "",
            "node_modules",
            ".envio",
        ]),
        0..6,
    )
}

fn text(lines: &[&str], trailing_newline: bool) -> String {
    let mut text = lines.join("\n");
    if trailing_newline && !lines.is_empty() {
        text.push('\n');
    }
    text
}

proptest! {
    /// I2: for a written file with at most one line per key (as init's
    /// `.env` and `.gitignore` are), merging keeps every user line that
    /// assigns no written key in order, holds every written line that is no
    /// comment or blank, gives each written key the written value, leaves a
    /// file that already had it all byte for byte, and merging again changes
    /// nothing.
    #[test]
    fn merge_keeps_user_lines_and_adds_written_ones_once(
        existing in file_lines(),
        written in file_lines(),
        trailing in any::<bool>(),
    ) {
        let written_keys: Vec<String> = written.iter().filter_map(|l| assigned_key(l)).collect();
        prop_assume!(written_keys.iter().collect::<BTreeSet<_>>().len() == written_keys.len());
        let existing_text = text(&existing, trailing);
        let written_text = text(&written, true);
        // The lines as the files hold them: a lone empty line is no line.
        let existing: Vec<&str> = existing_text.lines().collect();
        let written: Vec<&str> = written_text.lines().collect();
        let merged = merge_lines(&existing_text, &written_text);
        let merged_lines: Vec<&str> = merged.lines().collect();
        let kept_user_lines: Vec<&str> = existing
            .iter()
            .copied()
            .filter(|line| assigned_key(line).is_none_or(|key| !written_keys.contains(&key)))
            .collect();
        let merged_user_lines: Vec<&str> = merged_lines
            .iter()
            .copied()
            .filter(|line| kept_user_lines.contains(line) && !written.contains(line))
            .collect();
        let expected_user_lines: Vec<&str> = kept_user_lines
            .iter()
            .copied()
            .filter(|line| !written.contains(line))
            .collect();
        let has_everything = written.iter().all(|line| existing.contains(line))
            && existing.iter().all(|line| {
                assigned_key(line)
                    .is_none_or(|key| written.contains(line) || !written_keys.contains(&key))
            });
        prop_assert_eq!(
            (
                merged_user_lines,
                written
                    .iter()
                    .filter(|line| !line.trim().is_empty() && !line.starts_with('#'))
                    .all(|line| merged_lines.contains(line)),
                merged_lines
                    .iter()
                    .filter_map(|line| assigned_key(line).filter(|key| written_keys.contains(key)).map(|_| *line))
                    .all(|line| written.contains(&line)),
                !has_everything || merged == existing_text,
                merge_lines(&merged, &written_text) == merged,
            ),
            (expected_user_lines, true, true, true, true)
        );
    }
}

/// I2 (counterexample, unreachable): a written file assigning one key twice
/// grows the merged file on every merge.
#[test]
#[ignore = "counterexample: written `A=1\\nA=2` merged into `A=0` keeps growing on each merge"]
fn merge_with_a_key_written_twice_is_idempotent() {
    let once = merge_lines("A=0\n", "A=1\nA=2\n");
    assert_eq!(merge_lines(&once, "A=1\nA=2\n"), once);
}

// ── I3: list_entries ─────────────────────────────────────────────────────

proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]

    /// I3: the walk lists every file and folder under the root once, each
    /// folder before what it holds.
    #[test]
    fn walk_lists_each_entry_once_after_its_folder(
        files in prop::collection::btree_set(prop::collection::vec("[ab]", 1..4), 1..6),
    ) {
        let root = tempfile::tempdir().unwrap();
        let mut expected = BTreeSet::new();
        for components in &files {
            let path: PathBuf = components.iter().collect();
            let mut prefix = PathBuf::new();
            for component in &components[..components.len() - 1] {
                prefix.push(component);
                expected.insert((prefix.clone(), true));
            }
            expected.insert((path, false));
        }
        // A path both a file and a folder's prefix can't exist on disk.
        prop_assume!(expected.iter().all(|(path, is_dir)| *is_dir
            || !expected.contains(&(path.clone(), true))));
        for (path, is_dir) in &expected {
            if *is_dir {
                std::fs::create_dir_all(root.path().join(path)).unwrap();
            }
        }
        for (path, is_dir) in &expected {
            if !*is_dir {
                std::fs::write(root.path().join(path), "").unwrap();
            }
        }
        let listed = list_entries(root.path()).unwrap();
        let parents_first = listed.iter().enumerate().all(|(i, (path, _))| {
            path.parent().is_none_or(|parent| {
                parent == Path::new("") || listed[..i].iter().any(|(earlier, _)| earlier == parent)
            })
        });
        prop_assert_eq!(
            (listed.len(), listed.into_iter().collect::<BTreeSet<_>>(), parents_first),
            (expected.len(), expected, true)
        );
    }
}

// ── I4: move_staged_project ──────────────────────────────────────────────

/// I4: over every combination of the files a folder may already hold, the
/// move keeps the user's README, merges the written lines into their `.env`
/// and `.gitignore`, and adds every other staged file.
#[test]
fn staged_project_moves_without_losing_user_files() {
    let staged = [
        ("README.md", "# Template\n"),
        (".env", "# token\nENVIO_API_TOKEN=\"new\"\n"),
        (".gitignore", "node_modules\n.envio\n"),
        ("src/index.ts", "export {};\n"),
    ];
    let users = [
        ("README.md", "# Mine\n"),
        (".env", "ENVIO_API_TOKEN=old\nOTHER=1\n"),
        (".gitignore", "dist\n"),
    ];
    let expected_merge = [
        ("README.md", "# Mine\n"),
        (".env", "ENVIO_API_TOKEN=\"new\"\nOTHER=1\n"),
        (".gitignore", "dist\nnode_modules\n.envio\n"),
    ];
    let mut failures = Vec::new();
    for mask in 0..(1 << users.len()) {
        let staging = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        for (name, content) in staged {
            let path = staging.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, content).unwrap();
        }
        for (i, (name, content)) in users.iter().enumerate() {
            if mask & (1 << i) != 0 {
                std::fs::write(project.path().join(name), content).unwrap();
            }
        }
        move_staged_project(staging.path(), project.path()).unwrap();
        let read = |name: &str| std::fs::read_to_string(project.path().join(name)).unwrap();
        for (i, (name, merged)) in expected_merge.iter().enumerate() {
            let expected = if mask & (1 << i) != 0 {
                *merged
            } else {
                staged[i].1
            };
            if read(name) != expected {
                failures.push(format!("mask {mask}: {name} is {:?}", read(name)));
            }
        }
        if read("src/index.ts") != "export {};\n" {
            failures.push(format!("mask {mask}: src/index.ts"));
        }
    }
    assert_eq!(failures, Vec::<String>::new());
}

// ── I5: agentic_init_prompt ──────────────────────────────────────────────

/// I5: the agent prompt numbers its steps 1, 2, 3... with or without a
/// token, and asks for a token exactly when none was given.
#[test]
fn agent_prompt_steps_are_numbered_in_order() {
    let steps = |has_api_token: bool| -> (Vec<usize>, bool) {
        let prompt = agentic_init_prompt(has_api_token);
        let numbers = prompt
            .lines()
            .filter_map(|line| line.trim_start().split_once(". "))
            .filter_map(|(number, _)| number.parse().ok())
            .collect();
        (numbers, prompt.contains("ENVIO_API_TOKEN is not set"))
    };
    assert_eq!(
        (steps(false), steps(true)),
        ((vec![1, 2, 3, 4], true), (vec![1, 2, 3], false))
    );
}

// ── L1: local.rs ─────────────────────────────────────────────────────────

/// L1: `envio local db-migrate up` migrates without a reset, `setup` with
/// one, and `down` drops the schema, each for the project's config.
#[test]
fn db_migrate_subcommands_map_onto_their_runtime_commands() {
    let project = tempfile::tempdir().unwrap();
    std::fs::write(
        project.path().join("config.yaml"),
        "name: final-a\nchains:\n  - id: 1\n    start_block: 0\n    contracts:\n      - name: \
         Token\n        address: \"0x2E645469f354BB4F5c8a05B3b30A929361cf77eC\"\n        \
         events:\n          - event: Transfer(address indexed from, address indexed to, \
         uint256 value)\n",
    )
    .unwrap();
    std::fs::write(
        project.path().join("schema.graphql"),
        "type Unused {\n  id: ID!\n}\n",
    )
    .unwrap();
    let paths = ParsedProjectPaths::default_with_root(project.path().to_str().unwrap()).unwrap();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let commands: Vec<(String, Option<bool>, String)> = [
        DbMigrateSubcommands::Up,
        DbMigrateSubcommands::Setup,
        DbMigrateSubcommands::Down,
    ]
    .into_iter()
    .map(|subcommand| {
        let command = runtime
            .block_on(super::super::local::run_local(
                &LocalCommandTypes::DbMigrate(subcommand),
                &paths,
            ))
            .unwrap()
            .expect("a command for the runtime");
        let json = serde_json::to_value(command).unwrap();
        (
            json["kind"].as_str().unwrap().to_string(),
            json["reset"].as_bool(),
            json["config"]["configPath"].as_str().unwrap().to_string(),
        )
    })
    .collect();
    assert_eq!(
        commands,
        vec![
            (
                "migrate".to_string(),
                Some(false),
                "config.yaml".to_string()
            ),
            ("migrate".to_string(), Some(true), "config.yaml".to_string()),
            ("drop-schema".to_string(), None, "config.yaml".to_string()),
        ]
    );
}
