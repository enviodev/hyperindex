use std::path::{Path, PathBuf};

/// Which `crate::` paths files under each directory must not name, so that
/// imports point down: ecosystem modules, then the address store and the chain
/// buffer, then the sources, then fetch planning, then processing. None of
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
            "crate::processing",
            "crate::config_parsing::process_env",
        ],
    ),
    (
        "chain_buffer/",
        &[
            "crate::sources",
            "crate::fetching",
            "crate::processing",
            "crate::config_parsing::process_env",
        ],
    ),
    (
        "address_store/",
        &[
            "crate::sources",
            "crate::fetching",
            "crate::processing",
            "crate::config_parsing::process_env",
        ],
    ),
    (
        "sources/",
        &[
            "crate::fetching",
            "crate::processing",
            "crate::config_parsing::process_env",
        ],
    ),
    (
        "fetching/",
        &["crate::processing", "crate::config_parsing::process_env"],
    ),
    ("processing/", &["crate::config_parsing::process_env"]),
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
