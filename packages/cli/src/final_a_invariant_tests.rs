//! Final-wave executable proofs, and ignored counterexamples, of the
//! invariants of the CLI's crate-visible helpers: the reserved names, log
//! levels, file writing, the `.env` and `package.json` init writes, the test
//! workflow, `git init`, the folder check and duplicate-event filter, and the
//! name `envio init` gives a project. The `A<n>` ids name each invariant in
//! the audit report; the modules' private items are tested in each one's
//! `final_invariant_tests` child.

use std::collections::{BTreeMap, BTreeSet};

use alloy_json_abi::Event as AlloyEvent;
use proptest::prelude::*;

use crate::cli_args::clap_definitions::{self, InitArgs, ProjectPaths};
use crate::cli_args::init_config::PackageManager;
use crate::cli_args::interactive_init::prompt_missing_init_args;
use crate::cli_args::interactive_init::validation::{
    check_folder_can_hold_project, existing_file_handling, filter_duplicate_events,
};
use crate::codegen::env_template;
use crate::codegen::init_templates::{InitTemplates, render_test_workflow};
use crate::constants::project_paths::{
    DEFAULT_CONFIG_PATH, DEFAULT_SCHEMA_PATH, ENVIO_DIR, ENVIO_ENV_DTS_FILE, ENVIO_TYPES_FILE,
};
use crate::constants::reserved_keywords::{
    ENVIO_TYPE_EXPORTS, GENERATED_GLOBAL_TYPE_REFERENCES, RESERVED_NAMES,
};
use crate::logger::Level;
use crate::utils::file_system::write_file_string_to_system;

fn block_on<T>(future: impl std::future::Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("a runtime builds")
        .block_on(future)
}

// ── A1: constants.rs ─────────────────────────────────────────────────────

/// A1: the reserved names are exactly the own properties of
/// `Object.prototype`, as the comment says, read from Node itself; each name
/// list holds no name twice; every envio export is capitalized, as the
/// alias filter compares it against capitalized entity names; and the
/// project path constants are single relative file names.
#[test]
fn reserved_names_are_the_prototype_properties() {
    let output = std::process::Command::new("node")
        .arg("-e")
        .arg("console.log(Object.getOwnPropertyNames(Object.prototype).join('\\n'))")
        .output()
        .expect("node runs, as the project's tests do");
    let node: BTreeSet<String> = String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(str::to_string)
        .collect();
    let distinct = |names: &[&str]| names.iter().collect::<BTreeSet<_>>().len() == names.len();
    let single_file_name = |name: &str| {
        let path = std::path::Path::new(name);
        path.is_relative() && path.components().count() == 1 && !name.contains(['/', '\\'])
    };
    assert_eq!(
        (
            RESERVED_NAMES
                .iter()
                .map(|name| (*name).to_string())
                .collect::<BTreeSet<_>>(),
            distinct(RESERVED_NAMES),
            distinct(ENVIO_TYPE_EXPORTS),
            distinct(GENERATED_GLOBAL_TYPE_REFERENCES),
            ENVIO_TYPE_EXPORTS
                .iter()
                .chain(GENERATED_GLOBAL_TYPE_REFERENCES)
                .all(|name| name.starts_with(|c: char| c.is_ascii_uppercase())),
            [
                ENVIO_DIR,
                ENVIO_ENV_DTS_FILE,
                ENVIO_TYPES_FILE,
                DEFAULT_CONFIG_PATH,
                DEFAULT_SCHEMA_PATH
            ]
            .iter()
            .all(|name| single_file_name(name)),
        ),
        (node, true, true, true, true, true)
    );
}

// ── A2: logger/level.rs ──────────────────────────────────────────────────

/// A2: a level number reads back only when it is one of the listed levels,
/// over every number up to 1000 and around the silent level.
#[test]
fn only_listed_level_numbers_read_back() {
    let listed: BTreeSet<u32> = Level::ALL.iter().map(|level| level.value()).collect();
    let silent = Level::SILENT.value();
    let numbers = (0..=1000).chain([silent - 1, silent, silent + 1, u32::MAX]);
    let disagreements: Vec<u32> = numbers
        .filter(|&value| Level::from_value(value).is_some() != listed.contains(&value))
        .collect();
    assert_eq!(disagreements, Vec::<u32>::new());
}

// ── A3: utils/file_system.rs ─────────────────────────────────────────────

proptest! {
    #![proptest_config(ProptestConfig::with_cases(32))]

    /// A3: a file written under folders that don't exist yet reads back as
    /// written, and a second write replaces it.
    #[test]
    fn written_file_reads_back(
        folders in prop::collection::vec("[a-z]{1,4}", 0..4),
        first in ".{0,40}",
        second in ".{0,40}",
    ) {
        let root = tempfile::tempdir().unwrap();
        let path = folders.iter().fold(root.path().to_path_buf(), |path, folder| path.join(folder)).join("file.txt");
        write_file_string_to_system(first.clone(), path.clone()).unwrap();
        let after_first = std::fs::read_to_string(&path).unwrap();
        write_file_string_to_system(second.clone(), path.clone()).unwrap();
        prop_assert_eq!((after_first, std::fs::read_to_string(&path).unwrap()), (first, second));
    }
}

// ── A4: codegen/env_template.rs ──────────────────────────────────────────

/// The value dotenv reads for `key` from `text`: a double-quoted value ends
/// at the next quote.
fn dotenv_value(text: &str, key: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let value = line.strip_prefix(key)?.strip_prefix('=')?;
        match value.strip_prefix('"') {
            Some(quoted) => quoted.split('"').next().map(str::to_string),
            None => Some(value.to_string()),
        }
    })
}

proptest! {
    /// A4: a token of the characters API tokens use reads back from the
    /// `.env` as written, and without one the file assigns nothing.
    #[test]
    fn env_token_reads_back(token in "[A-Za-z0-9_-]{1,40}") {
        prop_assert_eq!(
            (
                dotenv_value(&env_template::render(Some(&token)), "ENVIO_API_TOKEN"),
                dotenv_value(&env_template::render(None), "ENVIO_API_TOKEN"),
            ),
            (Some(token), None)
        );
    }
}

/// A4 (counterexample): the token is written between quotes unescaped.
#[test]
#[ignore = "counterexample: --api-token 'ab\"cd' is read back from .env as `ab`"]
fn env_token_with_a_quote_reads_back() {
    let token = "ab\"cd";
    assert_eq!(
        dotenv_value(&env_template::render(Some(token)), "ENVIO_API_TOKEN"),
        Some(token.to_string())
    );
}

// ── A5: codegen/init_templates.rs ────────────────────────────────────────

fn package_json(name: &str, deps: &[(String, String)]) -> Option<serde_json::Value> {
    let rendered = InitTemplates::new(name.to_string(), "1.2.3".to_string(), None, deps.to_vec())
        .render_package_json();
    serde_json::from_str(&rendered).ok()
}

proptest! {
    /// A5: `package.json` is JSON that names the project and depends on
    /// envio and every extra dependency.
    #[test]
    fn package_json_names_the_project_and_its_dependencies(
        name in "[a-z0-9][a-z0-9-]{0,20}",
        deps in prop::collection::vec(("[a-z][a-z0-9-]{0,8}", "[0-9]\\.[0-9]\\.[0-9]"), 0..3),
    ) {
        let mut expected_deps = vec![("envio".to_string(), "1.2.3".to_string())];
        let mut seen = BTreeSet::from(["envio".to_string()]);
        prop_assume!(deps.iter().all(|(dep, _)| seen.insert(dep.clone())));
        expected_deps.extend(deps.iter().cloned());
        let json = package_json(&name, &deps).expect("valid JSON");
        let actual_deps: Vec<(String, String)> = json["dependencies"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(dep, version)| (dep.clone(), version.as_str().unwrap().to_string()))
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let mut expected_sorted = expected_deps.clone();
        expected_sorted.sort();
        prop_assert_eq!(
            (json["name"].as_str().map(str::to_string), actual_deps),
            (Some(name), expected_sorted)
        );
    }
}

/// A5 (counterexample): the name is written between quotes unescaped.
#[test]
#[ignore = "counterexample: envio init --name 'my\"indexer' writes a package.json that is not JSON"]
fn package_json_with_a_quoted_name_is_json() {
    assert_eq!(
        package_json("my\"indexer", &[]).map(|json| json["name"].clone()),
        Some(serde_json::json!("my\"indexer"))
    );
}

/// A5: the test workflow is YAML whose install, codegen and test steps run
/// the package manager's own commands, for every package manager.
#[test]
fn test_workflow_runs_the_package_managers_commands() {
    let managers = [
        PackageManager::Pnpm,
        PackageManager::Npm,
        PackageManager::Yarn,
        PackageManager::Bun,
    ];
    let runs = |pm: PackageManager| -> Vec<String> {
        let workflow: serde_yaml::Value =
            serde_yaml::from_str(&render_test_workflow(pm)).expect("valid YAML");
        workflow["jobs"]["test"]["steps"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|step| step["run"].as_str().map(str::to_string))
            .collect()
    };
    assert_eq!(
        managers.map(runs),
        managers.map(|pm| vec![
            pm.install_command(),
            pm.run_script_command("codegen"),
            pm.run_script_command("test"),
        ])
    );
}

// ── A6: commands.rs ──────────────────────────────────────────────────────

/// A6: `git init` in a folder outside any repository creates one and says
/// so, and asked again finds it and says it created nothing.
#[test]
fn git_init_reports_whether_it_created_a_repository() {
    let folder = tempfile::tempdir().unwrap();
    let inside_a_repository = std::process::Command::new("git")
        .args(["rev-parse", "--is-inside-work-tree"])
        .current_dir(folder.path())
        .output()
        .expect("git runs")
        .status
        .success();
    assert!(
        !inside_a_repository,
        "the temporary folder is outside any repository"
    );
    let first = block_on(crate::commands::git::init(folder.path())).unwrap();
    let second = block_on(crate::commands::git::init(folder.path())).unwrap();
    assert_eq!(
        (first, second, folder.path().join(".git").is_dir()),
        (true, false, true)
    );
}

// ── A7: cli_args/interactive_init/validation.rs ──────────────────────────

/// A7: a folder can hold a new project exactly when every entry in it is a
/// file `existing_file_handling` knows, over every subset of a set of
/// entries holding each kind.
#[test]
fn folder_check_accepts_exactly_known_files() {
    let candidates: [(&str, bool); 8] = [
        ("README.md", false),
        (".gitignore", false),
        (".env", false),
        (".env.local", false),
        ("package.json", false),
        ("readme.md", false),
        ("src", true),
        (".envs", true),
    ];
    let mut disagreements = Vec::new();
    for mask in 0u32..(1 << candidates.len()) {
        let folder = tempfile::tempdir().unwrap();
        let mut expected = true;
        for (i, (name, is_dir)) in candidates.iter().enumerate() {
            if mask & (1 << i) == 0 {
                continue;
            }
            let path = folder.path().join(name);
            if *is_dir {
                std::fs::create_dir(path).unwrap();
            } else {
                std::fs::write(path, "").unwrap();
            }
            expected &= !is_dir && existing_file_handling(name).is_some();
        }
        let accepted = check_folder_can_hold_project(folder.path().to_str().unwrap()).is_ok();
        if accepted != expected {
            disagreements.push(mask);
        }
    }
    assert_eq!(disagreements, Vec::<u32>::new());
}

fn event(signature: &str) -> AlloyEvent {
    AlloyEvent::parse(signature).expect("a valid event signature")
}

proptest! {
    /// A7: filtering duplicate events keeps every event name and, for each,
    /// only the first event declared under it.
    #[test]
    fn duplicate_event_filter_keeps_the_first_event_per_name(
        events in prop::collection::btree_map(
            prop::sample::select(vec!["Transfer", "Approval"]),
            prop::collection::vec(
                prop::sample::select(vec![
                    "(address indexed from, uint256 value)",
                    "(address from, uint256 value)",
                    "(uint8 value)",
                ]),
                0..4,
            ),
            0..3,
        ),
    ) {
        let input: BTreeMap<String, Vec<AlloyEvent>> = events
            .iter()
            .map(|(name, params)| {
                (
                    (*name).to_string(),
                    params.iter().map(|params| event(&format!("event {name}{params}"))).collect(),
                )
            })
            .collect();
        let expected: BTreeMap<String, Vec<AlloyEvent>> = input
            .iter()
            .map(|(name, list)| (name.clone(), list.iter().take(1).cloned().collect()))
            .collect();
        prop_assert_eq!(filter_duplicate_events(input), expected);
    }
}

// ── A8: the name `envio init` gives a project ────────────────────────────

/// A `package.json` name npm accepts: lowercase URL-safe characters, not
/// starting with `.` or `_`, optionally under one `@scope/`.
fn is_npm_package_name(name: &str) -> bool {
    let unscoped = match name.strip_prefix('@') {
        Some(scoped) => match scoped.split_once('/') {
            Some((scope, rest)) if !scope.is_empty() => {
                if !scope
                    .chars()
                    .all(|c| matches!(c, 'a'..='z' | '0'..='9' | '-' | '.' | '_' | '~'))
                {
                    return false;
                }
                rest
            }
            _ => return false,
        },
        None => name,
    };
    !unscoped.is_empty()
        && name.len() <= 214
        && !unscoped.starts_with(['.', '_'])
        && unscoped
            .chars()
            .all(|c| matches!(c, 'a'..='z' | '0'..='9' | '-' | '.' | '_' | '~'))
}

fn default_project_name(directory: Option<&str>) -> String {
    let config = block_on(prompt_missing_init_args(
        InitArgs {
            name: None,
            init_commands: Some(clap_definitions::InitFlow::Template(
                clap_definitions::evm::TemplateArgs { template: None },
            )),
            language: None,
            package_manager: Some(PackageManager::Pnpm),
            api_token: Some("token".to_string()),
        },
        &ProjectPaths {
            directory: directory.map(str::to_string),
            config: DEFAULT_CONFIG_PATH.to_string(),
        },
        true,
    ))
    .expect("every answer comes from a flag");
    config.name
}

/// A8: with no `--name`, a project in a plain folder name is named after
/// it, a name npm accepts. (The current folder, named `envio-indexer`, can't
/// be checked here: the test's working folder is not empty.)
#[test]
fn default_project_name_is_an_npm_name() {
    let name = default_project_name(Some("final-a-missing-folder"));
    assert_eq!(
        (is_npm_package_name(&name), name),
        (true, "final-a-missing-folder".to_string())
    );
}

/// A8 (counterexample): `-d` is a path, and the whole path becomes the
/// package name.
#[test]
#[ignore = "counterexample: envio init -d indexers/usdc names the package `indexers/usdc`"]
fn default_project_name_of_a_nested_folder_is_an_npm_name() {
    let name = default_project_name(Some("final-a-missing-folder/usdc"));
    assert!(is_npm_package_name(&name), "{name:?}");
}
