//! Final-wave invariants of `envio skills update`: every skill it ships
//! carries the marker a later update removes it by, the marker reads the
//! same with either line ending, and the command rewrite touches only
//! Markdown files.

use super::{MANAGED_BY_ENVIO, read_managed_by, rewrite_commands_in_markdown};
use crate::cli_args::init_config::PackageManager;
use crate::template_dirs::TemplateDirs;

/// S1: every shipped skill declares `metadata.managed-by: envio`, so the
/// next update removes it once a later version stops shipping it.
#[test]
fn every_shipped_skill_carries_the_envio_marker() {
    let folder = tempfile::tempdir().unwrap();
    let shipped = TemplateDirs::new().get_shared_skills_dir().unwrap();
    shipped.extract(folder.path()).unwrap();
    let mut unmarked = Vec::new();
    let mut count = 0;
    for entry in std::fs::read_dir(folder.path()).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_dir() {
            count += 1;
            if read_managed_by(&entry.path()).as_deref() != Some(MANAGED_BY_ENVIO) {
                unmarked.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
    }
    assert_eq!((unmarked, count > 0), (Vec::<String>::new(), true));
}

/// S2: the marker is read the same whatever the line ending and whatever
/// follows the frontmatter, and a skill without one is not managed.
#[test]
fn marker_reads_the_same_with_any_line_ending() {
    let mut read = Vec::new();
    for newline in ["\n", "\r\n"] {
        for body in ["", "body", "---\nmore"] {
            for (marker, expected) in [
                ("metadata:{n}  managed-by: envio{n}", Some("envio")),
                ("metadata:{n}  managed-by: someone{n}", Some("someone")),
                ("", None),
            ] {
                let folder = tempfile::tempdir().unwrap();
                let content = format!("---{newline}name: x{newline}{marker}---{newline}{body}")
                    .replace("{n}", newline);
                std::fs::write(folder.path().join("SKILL.md"), content).unwrap();
                read.push((read_managed_by(folder.path()), expected.map(str::to_string)));
            }
        }
    }
    let (actual, expected): (Vec<_>, Vec<_>) = read.into_iter().unzip();
    assert_eq!(actual, expected);
}

/// S3: the rewrite changes every Markdown file below the folder, nested
/// ones included, to the package manager's commands, and no other file.
#[test]
fn command_rewrite_touches_only_markdown() {
    let folder = tempfile::tempdir().unwrap();
    let text = "Run `pnpm dev` and `pnpm test`.\n";
    for path in [
        "a.md",
        "nested/b.md",
        "nested/deeper/c.md",
        "d.txt",
        "e.md.bak",
    ] {
        let path = folder.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    rewrite_commands_in_markdown(folder.path(), PackageManager::Npm).unwrap();
    let read = |path: &str| std::fs::read_to_string(folder.path().join(path)).unwrap() == text;
    assert_eq!(
        [
            "a.md",
            "nested/b.md",
            "nested/deeper/c.md",
            "d.txt",
            "e.md.bak"
        ]
        .map(read),
        [false, false, false, true, true]
    );
}
