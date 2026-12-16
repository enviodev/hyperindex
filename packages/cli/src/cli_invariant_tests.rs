//! Executable proofs, and ignored counterexamples, of the invariants the CLI
//! side relies on: the terminal display's number formatting, log levels and
//! fields, project paths, the flags a printed command repeats, the TypeScript
//! loader's candidates, the package manager names and the template tree.

#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test values stay far inside the ranges the casts cover"
)]

// The display's and the logger's formatting helpers are private to their
// modules; compiling the same source here makes them reachable unchanged.
#[expect(
    clippy::duplicate_mod,
    reason = "compiled again so its private helpers are reachable from this file"
)]
#[path = "tui/format.rs"]
mod tui_format;

#[expect(
    clippy::duplicate_mod,
    reason = "compiled again so its private helpers are reachable from this file"
)]
#[path = "logger/fields.rs"]
mod logger_fields;

use std::path::{Path, PathBuf};

use clap::{CommandFactory, Parser, ValueEnum};
use proptest::prelude::*;
use strum::IntoEnumIterator;

use crate::clap_definitions::CommandLineArgs;
use crate::clap_definitions::evm::NetworkOrChainId;
use crate::config_parsing::chain_helpers::Network;
use crate::init_config::PackageManager;
use crate::logger::Level;
use crate::project_paths::ParsedProjectPaths;
use crate::project_paths::path_utils::normalize_path;
use crate::template_dirs::TemplateDirs;
use crate::utils::normalized_list::NormalizedList;
use crate::utils::text::Capitalize;
use crate::utils::unique_map::from_vec_no_duplicates;

// ---------------------------------------------------------------------------
// T1-T4: tui/format.rs
// ---------------------------------------------------------------------------

/// The comma-separated groups of a formatted number: the first one to three
/// digits, every later one exactly three.
fn well_grouped(formatted: &str) -> bool {
    let digits = formatted.strip_prefix('-').unwrap_or(formatted);
    let groups: Vec<&str> = digits.split(',').collect();
    groups
        .iter()
        .all(|group| group.bytes().all(|b| b.is_ascii_digit()))
        && (1..=3).contains(&groups[0].len())
        && groups[1..].iter().all(|group| group.len() == 3)
        && (groups.len() == 1 || !groups[0].starts_with('0'))
}

fn boundary_values() -> impl Strategy<Value = f64> {
    prop_oneof![
        -1e16..1e16f64,
        -20_000.0..20_000.0f64,
        999_000.0..1_001_000.0f64,
        999_000_000.0..1_001_000_000.0f64,
        (-2_000_000i64..2_000_000).prop_map(|i| i as f64 * 50.),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(20_000))]

    /// T1: `number` prints the value rounded to a whole number, with commas
    /// between groups of three digits, so stripping them reads it back.
    #[test]
    fn number_round_trips_through_its_commas(value in boundary_values()) {
        let formatted = tui_format::number(value);
        let read_back: Option<i64> = formatted.replace(',', "").parse().ok();
        prop_assert_eq!(
            (well_grouped(&formatted), read_back),
            (true, Some(value.round() as i64))
        );
    }

    /// T2: `compact` prints in full below ten thousand; above it, the
    /// mantissa is the value in its unit to one decimal, below 1000 unless the
    /// unit is the largest, and the unit is the smallest that keeps it so.
    #[test]
    fn compact_mantissa_stays_below_a_thousand(value in boundary_values()) {
        let formatted = tui_format::compact(value);
        let ok = if value.abs() < 10_000. {
            formatted == tui_format::number(value)
        } else {
            let (mantissa, unit) = formatted.split_at(formatted.len() - 1);
            let scale = match unit {
                "K" => 1e3,
                "M" => 1e6,
                _ => 1e9,
            };
            let mantissa: f64 = mantissa.parse().unwrap_or(f64::NAN);
            let one_unit_down = format!("{:.1}", value / scale * 1000.)
                .parse::<f64>()
                .unwrap_or(f64::NAN);
            (unit == "B" || mantissa.abs() < 1000.)
                && (mantissa * scale - value).abs() <= 0.05 * scale * (1. + 1e-9)
                && (unit == "K" || one_unit_down.abs() >= 1000.)
        };
        prop_assert!(ok, "{} -> {}", value, formatted);
    }

    /// T3: `duration` shows the two largest of hours, minutes and seconds of
    /// the whole seconds elapsed, the second unit two digits and below 60;
    /// anything that isn't a positive number of milliseconds shows as 0s.
    #[test]
    fn duration_shows_the_two_largest_units(
        ms in prop_oneof![
            0.0..1e12f64,
            -1e6..0.0f64,
            Just(f64::NAN),
            Just(f64::NEG_INFINITY),
        ]
    ) {
        let formatted = tui_format::duration(ms);
        let elapsed = if ms > 0. { (ms / 1000.).floor() as i64 } else { 0 };
        let parse = |text: &str, unit: char| text.strip_suffix(unit).and_then(|n| n.parse::<i64>().ok());
        let parts: Vec<&str> = formatted.split(' ').collect();
        let consistent = match parts.as_slice() {
            [hours, minutes] if hours.ends_with('h') => {
                let (h, m) = (parse(hours, 'h'), parse(minutes, 'm'));
                minutes.len() == 3
                    && h.zip(m).is_some_and(|(h, m)| {
                        h > 0 && m < 60 && h * 3600 + m * 60 <= elapsed && elapsed < h * 3600 + (m + 1) * 60
                    })
            }
            [minutes, seconds] => {
                let (m, s) = (parse(minutes, 'm'), parse(seconds, 's'));
                seconds.len() == 3
                    && m.zip(s).is_some_and(|(m, s)| (1..60).contains(&m) && s < 60 && m * 60 + s == elapsed)
            }
            [seconds] => parse(seconds, 's').is_some_and(|s| s < 60 && s == elapsed),
            _ => false,
        };
        prop_assert!(consistent, "{} -> {}", ms, formatted);
    }
}

/// T4: `home_relative` replaces the home directory with `~` only where the
/// path is the home directory or under it, so putting home back where the `~`
/// is gives the path again. Exhaustive over paths and homes of up to four
/// characters from `/`, `a` and `b`.
#[test]
fn home_relative_round_trips() {
    let strings: Vec<String> = (0..=4u32)
        .flat_map(|len| {
            (0..3usize.pow(len)).map(move |mut code| {
                (0..len)
                    .map(|_| {
                        let c = ['/', 'a', 'b'][code % 3];
                        code /= 3;
                        c
                    })
                    .collect()
            })
        })
        .collect();
    let mut wrong = Vec::new();
    for path in &strings {
        for home in &strings {
            let shown = tui_format::home_relative(path, home);
            let home_trimmed = home.trim_end_matches('/');
            let under_home = !home_trimmed.is_empty()
                && (path == home_trimmed || path.starts_with(&format!("{home_trimmed}/")));
            let expected = if under_home {
                format!("~{}", &path[home_trimmed.len()..])
            } else {
                path.clone()
            };
            let restored = shown
                .strip_prefix('~')
                .map_or_else(|| shown.clone(), |rest| format!("{home_trimmed}{rest}"));
            if shown != expected || restored != *path {
                wrong.push((path.clone(), home.clone(), shown));
            }
        }
    }
    assert_eq!(wrong, Vec::<(String, String, String)>::new());
}

// ---------------------------------------------------------------------------
// L1-L6: logger/level.rs
// ---------------------------------------------------------------------------

/// L1-L5 over every level, pair and triple of levels.
#[test]
fn levels_round_trip_order_and_filter_consistently() {
    let standard = [
        Level::TRACE,
        Level::DEBUG,
        Level::INFO,
        Level::WARN,
        Level::ERROR,
        Level::FATAL,
        Level::SILENT,
    ];
    let mut names: Vec<&str> = Level::ALL.iter().map(|level| level.name()).collect();
    names.sort_unstable();
    names.dedup();
    let passes = |record: Level, threshold: Level| record.severity() >= threshold.severity();
    let filters_agree = Level::ALL.iter().all(|&a| {
        Level::ALL.iter().all(|&b| {
            let both = a.at_least(b);
            both.severity() == a.severity().max(b.severity())
                && Level::ALL
                    .iter()
                    .all(|&record| passes(record, both) == (passes(record, a) && passes(record, b)))
        })
    });
    assert_eq!(
        (
            // L1: name and value each read back as the level.
            Level::ALL
                .iter()
                .all(|&level| Level::parse(level.name()) == Some(level)
                    && Level::from_value(level.value()) == Some(level)),
            names.len(),
            // L2: `ALL` is in ascending number order.
            Level::ALL.windows(2).all(|pair| pair[0] < pair[1]),
            // L3: every level ranks as a standard level, and a standard one as itself.
            Level::ALL.iter().all(|level| {
                standard
                    .iter()
                    .any(|standard| standard.value() == level.severity())
            }) && standard
                .iter()
                .all(|level| level.severity() == level.value()),
            // L4: `at_least` is the stricter threshold for every record.
            filters_agree,
            // L5: every level but silent fits the batch's level byte and reads back from it.
            Level::ALL
                .iter()
                .filter(|&&level| level != Level::SILENT)
                .all(|&level| u8::try_from(level.value())
                    .is_ok_and(|byte| Level::from_value(u32::from(byte)) == Some(level))),
            Level::parse("SILENT"),
        ),
        (true, Level::ALL.len(), true, true, true, true, None)
    );
}

/// L6: ReScript filters lines before they cross into Rust with its own copy
/// of the numbers and the ranking; both copies have to agree.
#[test]
fn rescript_level_table_matches_rust() {
    let source = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../envio/src/utils/Logger.res"
    ))
    .expect("Logger.res is in the repo");
    let table = |function: &str| -> Vec<(String, u32)> {
        let start = source
            .find(&format!("let {function} = "))
            .expect("the function is defined");
        source[start..]
            .lines()
            .skip(2)
            .take_while(|line| line.trim() != "}")
            .filter_map(|line| {
                let (name, number) = line.trim().strip_prefix("| #")?.split_once(" => ")?;
                Some((name.to_string(), number.parse().ok()?))
            })
            .collect()
    };
    let numbers = table("levelNumber");
    let severities = table("levelSeverity");
    let rescript_severity = |name: &str| {
        severities
            .iter()
            .chain(&numbers)
            .find(|(candidate, _)| candidate == name)
            .map(|(_, number)| *number)
    };
    let rust: Vec<(String, u32, Option<u32>)> = Level::ALL
        .iter()
        .map(|level| {
            (
                level.name().to_string(),
                level.value(),
                Some(level.severity()),
            )
        })
        .collect();
    let rescript: Vec<(String, u32, Option<u32>)> = numbers
        .iter()
        .map(|(name, number)| (name.clone(), *number, rescript_severity(name)))
        .collect();
    assert_eq!(rescript, rust);
}

// ---------------------------------------------------------------------------
// F1-F3: logger/fields.rs
// ---------------------------------------------------------------------------

fn object_entries() -> impl Strategy<Value = Vec<(String, String)>> {
    prop::collection::vec(
        (
            prop::sample::select(vec!["a", "b", "c", "chainId"]),
            prop::sample::select(vec!["1", "\"x\"", "null", "[1,2]", "{\"d\":[3]}", "-2.5e3"]),
        ),
        0..6,
    )
    .prop_map(|entries| {
        entries
            .into_iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect()
    })
}

fn object_text(entries: &[(String, String)]) -> String {
    let body: Vec<String> = entries
        .iter()
        .map(|(key, value)| format!("\"{key}\":{value}"))
        .collect();
    format!(" {{{}}}", body.join(","))
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(5_000))]

    /// F1: an object's entries come back in the order written, duplicates
    /// included, each value as the exact text it arrived as.
    #[test]
    fn object_fields_keep_order_and_text(entries in object_entries()) {
        let parsed = logger_fields::parse_object_fields(&object_text(&entries))
            .map(|fields| fields.into_iter().map(|(key, value)| (key, value.get().to_string())).collect::<Vec<_>>())
            .ok();
        prop_assert_eq!(parsed, Some(entries));
    }

    /// F2: merging keeps each key once, where it was first given, with the
    /// last value given for it. Checked against a map-free reference model.
    #[test]
    fn merge_later_wins_matches_model(layers in prop::collection::vec(object_entries(), 0..4)) {
        let parsed: Vec<logger_fields::Fields> = layers
            .iter()
            .map(|entries| logger_fields::parse_object_fields(&object_text(entries)).expect("valid object"))
            .collect();
        let slices: Vec<&[(String, Box<serde_json::value::RawValue>)]> = parsed.iter().map(Vec::as_slice).collect();
        let merged: Vec<(String, String)> = logger_fields::merge_later_wins(&slices)
            .into_iter()
            .map(|(key, value)| (key.to_string(), value.get().to_string()))
            .collect();
        let all: Vec<&(String, String)> = layers.iter().flatten().collect();
        let mut expected: Vec<(String, String)> = Vec::new();
        for (i, (key, _)) in all.iter().enumerate() {
            if all[..i].iter().all(|(earlier, _)| earlier != key) {
                let last = all.iter().rev().find(|(later, _)| later == key).map(|(_, value)| value.clone());
                expected.push((key.clone(), last.unwrap_or_default()));
            }
        }
        prop_assert_eq!(merged, expected);
    }
}

/// F3: `null` is no fields, any other non-object is kept under `params`.
#[test]
fn non_objects_are_kept_under_params() {
    let read = |json: &str| {
        logger_fields::parse_object_fields(json).map(|fields| {
            fields
                .into_iter()
                .map(|(key, value)| (key, value.get().to_string()))
                .collect::<Vec<_>>()
        })
    };
    let params = |text: &str| vec![("params".to_string(), text.to_string())];
    assert_eq!(
        ["null", " null", "1", "\"x\"", "[1]", "true", "{"].map(|json| read(json).ok()),
        [
            Some(vec![]),
            Some(vec![]),
            Some(params("1")),
            Some(params("\"x\"")),
            Some(params("[1]")),
            Some(params("true")),
            None
        ]
    );
}

// ---------------------------------------------------------------------------
// P1-P4: project_paths
// ---------------------------------------------------------------------------

/// A lexically resolved path: how many `..` it starts with and the names
/// after them. `None` for an absolute path that climbs above the root.
fn resolve(absolute: bool, components: &[&str]) -> Option<(usize, Vec<String>)> {
    let mut ups = 0;
    let mut names: Vec<String> = Vec::new();
    for component in components {
        match *component {
            "." => {}
            ".." => {
                if names.pop().is_none() {
                    if absolute {
                        return None;
                    }
                    ups += 1;
                }
            }
            name => names.push(name.to_string()),
        }
    }
    Some((ups, names))
}

fn resolved_path(absolute: bool, (ups, names): &(usize, Vec<String>)) -> PathBuf {
    let mut path = PathBuf::from(if absolute { "/" } else { "" });
    for _ in 0..*ups {
        path.push("..");
    }
    for name in names {
        path.push(name);
    }
    path
}

fn sequences<'a>(alphabet: &[&'a str], max_len: u32) -> Vec<Vec<&'a str>> {
    (0..=max_len)
        .flat_map(|len| {
            let alphabet = alphabet.to_vec();
            (0..alphabet.len().pow(len)).map(move |mut code| {
                (0..len)
                    .map(|_| {
                        let component = alphabet[code % alphabet.len()];
                        code /= alphabet.len();
                        component
                    })
                    .collect()
            })
        })
        .collect()
}

/// P1, P2: `normalize_path` is lexical resolution, and resolving twice
/// changes nothing. Exhaustive over up to six components from `a`, `b`, `.`
/// and `..`, relative and absolute (an absolute one that climbs above the root
/// panics by design: `normalize_path_root_parent`).
#[test]
fn normalize_path_is_lexical_resolution() {
    let mut wrong = Vec::new();
    for components in sequences(&["a", "b", ".", ".."], 6) {
        for absolute in [false, true] {
            let Some(model) = resolve(absolute, &components) else {
                continue;
            };
            let input = PathBuf::from(format!(
                "{}{}",
                if absolute { "/" } else { "" },
                components.join("/")
            ));
            let normalized = normalize_path(input.clone());
            let expected = resolved_path(absolute, &model);
            let again = normalize_path(normalized.clone());
            if !normalized.components().eq(expected.components())
                || !again.components().eq(normalized.components())
            {
                wrong.push((input, normalized));
            }
        }
    }
    assert_eq!(wrong, Vec::<(PathBuf, PathBuf)>::new());
}

/// P3: `ParsedProjectPaths::new` accepts a relative config exactly when it
/// resolves inside a relative project root, and then
/// `config_relative_to_root` (which `expect`s) is the path below the root.
/// Exhaustive over roots of up to three of `a`, `.`, `..` and configs of up
/// to three of `a`, `b`, `.`, `..` before the file name.
#[test]
fn relative_config_is_accepted_exactly_inside_the_root() {
    let mut wrong = Vec::new();
    for root in sequences(&["a", ".", ".."], 3) {
        for config_dirs in sequences(&["a", "b", ".", ".."], 3) {
            let root_text = if root.is_empty() {
                ".".to_string()
            } else {
                root.join("/")
            };
            let mut config = config_dirs.clone();
            config.push("c.yaml");
            let config_text = config.join("/");
            let joined: Vec<&str> = root.iter().chain(&config).copied().collect();
            let (root_ups, root_names) = resolve(false, &root).expect("relative");
            let (config_ups, config_names) = resolve(false, &joined).expect("relative");
            let inside = root_ups == config_ups && config_names.starts_with(&root_names);
            let expected = inside
                .then(|| resolved_path(false, &(0, config_names[root_names.len()..].to_vec())));
            let observed = std::panic::catch_unwind(|| {
                ParsedProjectPaths::new(&root_text, &config_text)
                    .ok()
                    .map(|paths| paths.config_relative_to_root())
            })
            .map_err(|_| "panicked");
            if observed != Ok(expected) {
                wrong.push((root_text, config_text, format!("{observed:?}")));
            }
        }
    }
    assert_eq!(wrong, Vec::<(String, String, String)>::new());
}

/// P4 counterexample: an absolute config path passes the containment check
/// against a relative project root, however far outside it the file is.
#[test]
#[ignore = "counterexample: --config /elsewhere/config.yaml with the default -d . is accepted"]
fn absolute_config_outside_a_relative_root_is_refused() {
    let observed = ParsedProjectPaths::new(".", "/elsewhere/config.yaml")
        .map(|paths| paths.config_relative_to_root());
    assert_eq!(observed.ok(), None);
}

/// P5 counterexample: a config that climbs above the filesystem root from an
/// absolute project root panics in `normalize_path` instead of getting the
/// "must be in project directory" error.
#[test]
#[ignore = "counterexample: -d / --config ../config.yaml panics instead of returning an error"]
fn config_above_the_filesystem_root_is_an_error() {
    let observed =
        std::panic::catch_unwind(|| ParsedProjectPaths::new("/", "../config.yaml").is_err());
    assert_eq!(observed.ok(), Some(true));
}

// ---------------------------------------------------------------------------
// C1-C4: clap definitions and the flags a printed command repeats
// ---------------------------------------------------------------------------

/// C1: clap's own consistency check over every subcommand: no two arguments
/// (globals included, as they propagate) share a short or long name, and
/// every default and value hint is well formed.
#[test]
fn command_line_definitions_are_consistent() {
    CommandLineArgs::command().debug_assert();
}

/// C2: a network name and its chain id read as the same id. Exhaustive over
/// every network.
#[test]
fn network_name_and_chain_id_agree() {
    let mismatched: Vec<String> = Network::iter()
        .filter_map(|network| {
            let name = serde_json::to_value(network)
                .ok()?
                .as_str()
                .map(str::to_string)?;
            let id = network as u64;
            let by_name = name.parse::<NetworkOrChainId>().ok().map(u64::from);
            let by_id = id
                .to_string()
                .parse::<NetworkOrChainId>()
                .ok()
                .map(u64::from);
            (by_name != Some(id) || by_id != Some(id)).then_some(name)
        })
        .collect();
    assert_eq!(mismatched, Vec::<String>::new());
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).expect("create directory");
    for entry in std::fs::read_dir(from).expect("read directory").flatten() {
        let target = to.join(entry.file_name());
        let file_type = entry.file_type().expect("file type");
        if file_type.is_dir() {
            if entry.file_name() != "node_modules" {
                copy_dir(&entry.path(), &target);
            }
        } else if file_type.is_file() {
            std::fs::copy(entry.path(), &target).expect("copy file");
        }
    }
}

/// C3 counterexample: the `-d` / `--config` flags a printed command repeats
/// (`StartupConfig::command`) aren't shell-quoted, so a project directory
/// with a space reads back as two words.
#[tokio::test]
#[ignore = "counterexample: project_flags prints `-d <dir with space>` unquoted"]
async fn printed_project_flags_find_the_same_project() {
    let scratch = tempfile::tempdir().expect("temp dir");
    let directory = scratch.path().join("my project");
    copy_dir(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scenarios/split_test"),
        &directory,
    );
    let directory = directory.to_string_lossy().into_owned();
    let command = crate::executor::execute(
        CommandLineArgs::parse_from(["envio", "local", "db-migrate", "up", "-d", &directory]),
        None,
    )
    .await
    .expect("the command runs")
    .expect("the command hands work to the runtime");
    let json = serde_json::to_value(&command).expect("serializes");
    let printed = json["config"]["command"]["projectFlags"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    // What a shell does with unquoted words.
    let reread = CommandLineArgs::try_parse_from(
        ["envio", "local", "db-migrate", "up"]
            .into_iter()
            .chain(printed.split_whitespace()),
    )
    .ok()
    .and_then(|args| args.project_paths.directory);
    assert_eq!(reread, Some(directory));
}

/// C4: every name a package manager goes by agrees: the `--package-manager`
/// value, its `Display` and `FromStr`, and the command run. (Its derived
/// serde form is the variant name, `Pnpm`, but nothing serializes it.)
#[test]
fn package_manager_names_agree() {
    let mismatched: Vec<PackageManager> = PackageManager::iter()
        .filter(|pm| {
            let clap_name = pm
                .to_possible_value()
                .map(|value| value.get_name().to_string());
            let cmd = Some(pm.cmd().to_string());
            !(clap_name == cmd
                && Some(pm.to_string()) == cmd
                && pm.cmd().parse::<PackageManager>().ok() == Some(*pm))
        })
        .collect();
    assert_eq!(mismatched, Vec::<PackageManager>::new());
}

fn template_text() -> impl Strategy<Value = String> {
    prop::collection::vec(
        prop::sample::select(vec![
            "pnpm ", "pnpm", "build", "install", "tsc", "dev", " ", "-", "x", ":", "\n", "_",
            "npm ", "`",
        ]),
        0..14,
    )
    .prop_map(|tokens| tokens.concat())
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(10_000))]

    /// C5: rewriting the templates' pnpm commands leaves them as they are for
    /// pnpm, leaves text without `pnpm ` alone, and a second rewrite changes
    /// nothing.
    #[test]
    fn rewrite_commands_is_identity_for_pnpm_and_idempotent(text in template_text()) {
        let rewritten: Vec<String> = PackageManager::iter().map(|pm| pm.rewrite_commands(&text)).collect();
        let twice: Vec<String> = PackageManager::iter()
            .zip(&rewritten)
            .map(|(pm, once)| pm.rewrite_commands(once))
            .collect();
        let untouched = !text.contains("pnpm ");
        prop_assert_eq!(
            (
                PackageManager::Pnpm.rewrite_commands(&text) == text,
                twice == rewritten,
                !untouched || rewritten.iter().all(|once| *once == text),
            ),
            (true, true, true)
        );
    }
}

// ---------------------------------------------------------------------------
// U1-U3: utils
// ---------------------------------------------------------------------------

proptest! {
    #![proptest_config(ProptestConfig::with_cases(5_000))]

    /// U1: `from_vec_no_duplicates` fails exactly when a key repeats, and
    /// otherwise holds every pair.
    #[test]
    fn from_vec_no_duplicates_matches_model(pairs in prop::collection::vec((0u8..6, any::<u8>()), 0..6)) {
        let mut keys: Vec<u8> = pairs.iter().map(|(key, _)| *key).collect();
        keys.sort_unstable();
        let unique = keys.windows(2).all(|pair| pair[0] != pair[1]);
        let expected = unique.then(|| pairs.iter().copied().collect::<std::collections::BTreeMap<_, _>>());
        prop_assert_eq!(from_vec_no_duplicates(pairs).ok(), expected);
    }

    /// U2: a list of addresses serializes and reads back unchanged, and a
    /// single value reads as a list of one.
    #[test]
    fn normalized_list_round_trips(items in prop::collection::vec("[a-z0-9]{0,4}", 0..4)) {
        let list: NormalizedList<String> = items.clone().into();
        let reread: Option<NormalizedList<String>> = serde_json::to_string(&list)
            .ok()
            .and_then(|json| serde_json::from_str(&json).ok());
        let single: Option<NormalizedList<String>> = items
            .first()
            .and_then(|first| serde_json::from_value(serde_json::json!(first)).ok());
        prop_assert_eq!(
            (reread.map(Vec::from), single.map(Vec::from)),
            (Some(items.clone()), items.first().map(|first| vec![first.clone()]))
        );
    }

    /// U3: on an identifier, capitalizing changes only the first letter, so
    /// both forms uncapitalize to the same name.
    #[test]
    fn capitalize_changes_only_the_first_letter(name in "[A-Za-z_][A-Za-z0-9_]{0,8}") {
        let capitalized = name.capitalize();
        let uncapitalized = name.uncapitalize();
        prop_assert_eq!(
            (
                capitalized.len() == name.len() && capitalized[1..] == name[1..],
                capitalized.uncapitalize() == uncapitalized,
                uncapitalized.capitalize() == capitalized,
            ),
            (true, true, true)
        );
    }
}

// ---------------------------------------------------------------------------
// R1-R2: ts_loader
// ---------------------------------------------------------------------------

fn file_url(path: &Path) -> String {
    url::Url::from_file_path(path)
        .expect("absolute path")
        .to_string()
}

/// R1: after Node misses a module, the retry candidates are the files that
/// exist among tsx's, in tsx's order: an extensionless project path tries
/// `.ts`, `.tsx`, `.js`, `.json`; a `.js` one tries `.ts`, `.tsx`, `.js`.
/// Exhaustive over which of the four files exist.
#[test]
fn not_found_candidates_are_the_existing_files_in_order() {
    let extensions = [".ts", ".tsx", ".js", ".json"];
    let mut wrong = Vec::new();
    for present in 0..16u32 {
        let dir = tempfile::tempdir().expect("temp dir");
        let exists = |i: usize| present & (1 << i) != 0;
        for (i, extension) in extensions.iter().enumerate() {
            if exists(i) {
                std::fs::write(dir.path().join(format!("x{extension}")), "").expect("write");
            }
        }
        let expected = |offered: &[usize]| -> Vec<String> {
            offered
                .iter()
                .filter(|&&i| exists(i))
                .map(|&i| file_url(&dir.path().join(format!("x{}", extensions[i]))))
                .collect()
        };
        let observed = (
            crate::ts_loader::not_found_candidates(
                "ERR_MODULE_NOT_FOUND",
                Some(&file_url(&dir.path().join("x"))),
                "",
            ),
            crate::ts_loader::not_found_candidates(
                "ERR_MODULE_NOT_FOUND",
                Some(&file_url(&dir.path().join("x.js"))),
                "",
            ),
        );
        if observed != (expected(&[0, 1, 2, 3]), expected(&[0, 1, 2])) {
            wrong.push((present, observed));
        }
    }
    assert_eq!(wrong, Vec::new());
}

/// R2 counterexample: tsx maps a `.jsx` specifier onto `.tsx` and `.ts`, as it
/// maps `.js`; this loader maps only `.js` and `.mjs`.
#[test]
#[ignore = "counterexample: import \"./View.jsx\" with only View.tsx on disk finds no candidate"]
fn jsx_specifier_finds_its_typescript_file() {
    let dir = tempfile::tempdir().expect("temp dir");
    std::fs::write(dir.path().join("View.tsx"), "").expect("write");
    assert_eq!(
        crate::ts_loader::not_found_candidates(
            "ERR_MODULE_NOT_FOUND",
            Some(&file_url(&dir.path().join("View.jsx"))),
            "",
        ),
        vec![file_url(&dir.path().join("View.tsx"))]
    );
}

// ---------------------------------------------------------------------------
// D1-D2: template_dirs
// ---------------------------------------------------------------------------

/// D1: every entry of the shared static tree extracts to a relative path with
/// no `..`, so extraction stays inside the project root.
#[test]
fn shared_template_entries_stay_inside_the_target() {
    fn escaping(dir: &crate::template_dirs::RelativeDir<'_>, out: &mut Vec<PathBuf>) {
        for entry in dir.entries() {
            let relative = dir
                .diff_path_from_parent(entry.path())
                .unwrap_or_else(|_| entry.path().to_path_buf());
            if relative.is_absolute()
                || relative
                    .components()
                    .any(|component| component == std::path::Component::ParentDir)
            {
                out.push(relative);
            }
            if let Some(child) = entry.as_dir() {
                escaping(&dir.new_child(child), out);
            }
        }
    }
    let mut out = Vec::new();
    escaping(
        &TemplateDirs::new()
            .get_shared_static_dir()
            .expect("shared dir"),
        &mut out,
    );
    assert_eq!(out, Vec::<PathBuf>::new());
}

/// D2 counterexample: `RelativeDir::extract` documents "Fails if some files
/// already exist", but `fs::write` overwrites them, which `envio skills
/// update` relies on.
#[test]
#[ignore = "counterexample: extract's doc says it fails on existing files; it overwrites them"]
fn extract_refuses_existing_files() {
    let target = tempfile::tempdir().expect("temp dir");
    let shared = TemplateDirs::new()
        .get_shared_static_dir()
        .expect("shared dir");
    let first = shared.extract(target.path()).is_ok();
    let second = shared.extract(target.path()).is_ok();
    assert_eq!((first, second), (true, false));
}
