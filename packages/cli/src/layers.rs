use std::path::{Path, PathBuf};

/// Which `crate::` paths files under each directory, or each file, must not name, so that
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
    // The commit queue and the prune selection decide what is written, and
    // stay free of how: storage, JavaScript and the runtime are the
    // executor's.
    ("engine/commits.rs", &["crate::storage", "napi", "tokio"]),
    ("engine/prune.rs", &["crate::storage", "napi", "tokio"]),
    ("engine/history.rs", &["crate::storage", "napi", "tokio"]),
    // The engine's decisions: time comes in as an argument, and I/O is their
    // executors'.
    ("engine/tasks.rs", DECISIONS_FORBID),
    ("engine/fetch.rs", DECISIONS_FORBID),
    ("engine/chain_meta.rs", DECISIONS_FORBID),
    ("engine/contract_register.rs", DECISIONS_FORBID),
    ("engine/rollback.rs", DECISIONS_FORBID),
    ("engine/cut_off_threads.rs", DECISIONS_FORBID),
    ("engine/killed_process.rs", DECISIONS_FORBID),
    ("engine/write.rs", DECISIONS_FORBID),
    ("engine/process.rs", DECISIONS_FORBID),
    ("engine/chain.rs", DECISIONS_FORBID),
    ("engine/phases.rs", DECISIONS_FORBID),
    ("engine/handler_threads.rs", DECISIONS_FORBID),
];

/// What the engine's decisions must not name: they do no I/O, so they hold
/// no storage, JavaScript, runtime or clock, and no `Engine` to reach them.
const DECISIONS_FORBID: &[&str] = &[
    "crate::storage",
    "napi",
    "tokio",
    "crate::clock",
    "std::time",
    "host::",
    "Engine",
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
        .filter(|directory| !source_root.join(directory).exists())
        .collect();
    assert!(
        missing.is_empty(),
        "No such directories or files: {missing:?}"
    );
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
    // The threads' handles: one is added when a thread starts. Used outside the state lock.
    ("engine/mod.rs", Some(("Engine", "hosts"))),
    ("engine/host.rs", Some(("Host", "pending"))),
    // The sources' own bookkeeping: what each source is asked and answers.
    ("fetching/source_manager.rs", None),
];

/// Every field of a struct defined in `text` whose type holds a lock, as
/// (line number, struct, field, type). Only struct bodies are read: a struct
/// literal's `flag: AtomicBool::new(false),` or a signature's parameter is
/// not a field.
fn lock_fields(text: &str) -> Vec<(usize, String, String, String)> {
    let struct_start =
        regex::Regex::new(r"^(\s*)(?:pub(?:\([^)]*\))?\s+)?struct (\w+)\b[^;]*\{$").unwrap();
    let field = regex::Regex::new(r"^\s*(?:pub(?:\([^)]*\))?\s+)?(\w+):\s*(.+),$").unwrap();
    let mut fields = Vec::new();
    // The struct being read, and the indentation its closing brace has.
    let mut current: Option<(String, String)> = None;
    for (line_index, line) in text.lines().enumerate() {
        if let Some((name, indent)) = &current {
            if line == format!("{indent}}}") {
                current = None;
            } else if let Some(captures) = field.captures(line) {
                let field_type = &captures[2];
                if ["Mutex<", "RwLock<", "Atomic"]
                    .iter()
                    .any(|lock| field_type.contains(lock))
                {
                    fields.push((
                        line_index + 1,
                        name.clone(),
                        captures[1].to_string(),
                        field_type.to_string(),
                    ));
                }
            }
        } else if let Some(captures) = struct_start.captures(line) {
            current = Some((captures[2].to_string(), captures[1].to_string()));
        }
    }
    fields
}

#[test]
fn lock_fields_reads_struct_bodies_only() {
    let text = "\
pub(crate) struct Run {
    pending: Mutex<(bool, bool)>,
    count: AtomicU64,
    plain: u64,
}

fn build() -> Run {
    Run {
        pending: Mutex::new((false, false)),
        count: AtomicU64::new(0),
        plain: 0,
    }
}
";
    assert_eq!(
        lock_fields(text),
        vec![
            (
                2,
                "Run".into(),
                "pending".into(),
                "Mutex<(bool, bool)>".into()
            ),
            (3, "Run".into(), "count".into(), "AtomicU64".into()),
        ]
    );
}

#[test]
fn state_lives_in_one_lock() {
    let source_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut unlisted = Vec::new();
    for directory in ["engine", "fetching"] {
        for file in rust_files_under(&source_root.join(directory)) {
            let relative_path = file
                .strip_prefix(&source_root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let text = std::fs::read_to_string(&file).unwrap();
            for (line_number, struct_name, name, field_type) in lock_fields(&text) {
                let is_allowed = ALLOWED_LOCKS.iter().any(|(path, allowed)| {
                    *path == relative_path
                        && allowed
                            .is_none_or(|allowed| allowed == (struct_name.as_str(), name.as_str()))
                });
                if !is_allowed {
                    unlisted.push(format!(
                        "src/{relative_path}:{line_number}: {struct_name}.{name}: {field_type}"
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

/// napi runs an `async fn` on a borrow of what JavaScript holds, which is freed
/// under it when its thread ends, and settles its promise, as `Env::spawn_future`
/// does, through a channel that Node frees then too. `js_thread::spawn_future`
/// takes only what it owns and knows when the thread is gone.
#[test]
fn promises_outlive_the_thread_they_were_made_on() {
    let source_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut violations = Vec::new();
    for file in rust_files_under(&source_root) {
        let text = std::fs::read_to_string(&file).unwrap();
        let mut is_exported = false;
        for line in text.lines().map(str::trim) {
            if line.starts_with("#[napi") {
                is_exported = true;
                continue;
            }
            if line.starts_with("#[") || line.starts_with("//") {
                continue;
            }
            if (is_exported && line.contains("async fn "))
                || line.contains(concat!(".spawn_", "future("))
            {
                violations.push(format!("{}: {line}", file.display()));
            }
            is_exported = false;
        }
    }
    assert!(
        violations.is_empty(),
        "take `env: &Env`, clone what the call needs, and return `js_thread::spawn_future(env, async move {{ .. }})`:\n{}",
        violations.join("\n")
    );
}

/// See `addon_runtime::handle`.
#[test]
fn only_one_place_asks_napi_for_its_runtime() {
    let source_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let borrows = [
        concat!("within_runtime_", "if_available"),
        concat!("bindgen_prelude::", "spawn("),
        concat!("bindgen_prelude::", "block_on("),
        concat!("bindgen_prelude::", "spawn_blocking("),
    ];
    let mut violations = Vec::new();
    for file in rust_files_under(&source_root) {
        if file.ends_with("addon_runtime.rs") {
            continue;
        }
        let text = std::fs::read_to_string(&file).unwrap();
        for line in text.lines() {
            if borrows.iter().any(|borrow| line.contains(borrow)) {
                violations.push(format!("{}: {}", file.display(), line.trim()));
            }
        }
    }
    assert!(
        violations.is_empty(),
        "use `crate::addon_runtime::handle()`, which holds no lock of napi's:\n{}",
        violations.join("\n")
    );
}
