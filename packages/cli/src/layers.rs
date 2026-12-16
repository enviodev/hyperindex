use std::path::{Path, PathBuf};

/// Which `crate::` paths files under each directory must not name, so that
/// imports point down: ecosystem modules, then the address store and the chain
/// buffer, then the sources, then fetch planning, then the engine. None of
/// them reads the environment: only `config_parsing` can, and the indexer
/// passes what it read in as config.
const FORBIDDEN_IMPORTS: &[(&str, &[&str])] = &[
    (
        "ecosystems/",
        &[
            "crate::chain_buffer",
            "crate::address_store",
            "crate::sources",
            "crate::fetching",
            "crate::engine",
            "crate::config_parsing::process_env",
        ],
    ),
    (
        "chain_buffer/",
        &[
            "crate::sources",
            "crate::fetching",
            "crate::engine",
            "crate::config_parsing::process_env",
        ],
    ),
    (
        "address_store/",
        &[
            "crate::sources",
            "crate::fetching",
            "crate::engine",
            "crate::config_parsing::process_env",
        ],
    ),
    (
        "sources/",
        &[
            "crate::fetching",
            "crate::engine",
            "crate::config_parsing::process_env",
        ],
    ),
    (
        "fetching/",
        &["crate::engine", "crate::config_parsing::process_env"],
    ),
    ("engine/", &["crate::config_parsing::process_env"]),
];

pub(crate) fn rust_files_under(directory: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for entry in std::fs::read_dir(directory).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            files.extend(rust_files_under(&path));
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            files.push(path);
        }
    }
    files
}

#[test]
fn layer_imports_point_down() {
    let source_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    // A moved directory would otherwise leave its rule matching nothing.
    let missing: Vec<&str> = FORBIDDEN_IMPORTS
        .iter()
        .map(|(directory, _)| *directory)
        .filter(|directory| !source_root.join(directory).is_dir())
        .collect();
    assert!(missing.is_empty(), "No such directories: {missing:?}");
    let mut violations = Vec::new();
    for file in rust_files_under(&source_root) {
        let relative_path = file
            .strip_prefix(&source_root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        let forbidden: Vec<&str> = FORBIDDEN_IMPORTS
            .iter()
            .filter(|(directory, _)| relative_path.starts_with(directory))
            .flat_map(|(_, paths)| paths.iter().copied())
            .collect();
        if forbidden.is_empty() {
            continue;
        }
        let text = std::fs::read_to_string(&file).unwrap();
        for (line_index, line) in text.lines().enumerate() {
            for path in &forbidden {
                if line.contains(path) {
                    violations.push(format!("src/{relative_path}:{}: {path}", line_index + 1));
                }
            }
        }
    }
    assert!(
        violations.is_empty(),
        "imports pointing up a layer:\n{}",
        violations.join("\n")
    );
}

/// The locks allowed under `engine/` and `fetching/`, as (file, struct,
/// field): run state lives in the engine's one `IndexerState`, so a new lock
/// there is either a data-plane handle's own or state that belongs in it.
/// `None` allows every lock of the file.
const ALLOWED_LOCKS: &[(&str, Option<(&str, &str)>)] = &[
    ("engine/mod.rs", Some(("Engine", "state"))),
    ("engine/host.rs", Some(("Host", "pending"))),
    // The sources' own bookkeeping: what each source is asked and answers.
    ("fetching/source_manager.rs", None),
];

#[test]
fn state_lives_in_one_lock() {
    let source_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let field = regex::Regex::new(r"^\s*(?:pub(?:\([^)]*\))?\s+)?(\w+):\s*([^(]*),$").unwrap();
    let struct_name = regex::Regex::new(r"^\s*(?:pub(?:\([^)]*\))?\s+)?struct (\w+)").unwrap();
    let mut unlisted = Vec::new();
    for directory in ["engine", "fetching"] {
        for file in rust_files_under(&source_root.join(directory)) {
            let relative_path = file
                .strip_prefix(&source_root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let text = std::fs::read_to_string(&file).unwrap();
            let mut current_struct = "";
            for (line_index, line) in text.lines().enumerate() {
                if let Some(captures) = struct_name.captures(line) {
                    current_struct = captures.get(1).unwrap().as_str();
                    continue;
                }
                let Some(captures) = field.captures(line) else {
                    continue;
                };
                let (name, field_type) = (&captures[1], &captures[2]);
                let is_lock = ["Mutex<", "RwLock<", "Atomic"]
                    .iter()
                    .any(|lock| field_type.contains(lock));
                let is_allowed = ALLOWED_LOCKS.iter().any(|(path, allowed)| {
                    *path == relative_path
                        && allowed.is_none_or(|allowed| allowed == (current_struct, name))
                });
                if is_lock && !is_allowed {
                    unlisted.push(format!(
                        "src/{relative_path}:{}: {current_struct}.{name}: {field_type}",
                        line_index + 1
                    ));
                }
            }
        }
    }
    assert!(
        unlisted.is_empty(),
        "locks outside the engine's one state lock (put the state in `IndexerState`, or list \
         a data-plane handle's own lock in ALLOWED_LOCKS):\n{}",
        unlisted.join("\n")
    );
}
