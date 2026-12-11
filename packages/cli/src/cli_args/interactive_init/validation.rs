use alloy_json_abi::Event as AlloyEvent;
use colored::Colorize;
use inquire::validator::CustomTypeValidator;
use inquire::{validator::Validation, CustomUserError};
use std::collections::BTreeMap;
use std::fmt::Display;

pub(crate) fn is_valid_folder_name(name: &str) -> bool {
    // Disallow invalid characters in folder names.
    let invalid_chars = ['/', '\\', ':', '*', '?', '"', '\'', '<', '>', '|'];
    if name.chars().any(|c| invalid_chars.contains(&c)) {
        return false;
    }

    // Ensure the folder name is not empty.
    if name.is_empty() {
        return false;
    }

    true
}

#[expect(
    clippy::unnecessary_wraps,
    reason = "the signature inquire's `with_validator` takes"
)]
pub(crate) fn is_valid_foldername_inquire_validator(
    name: &str,
) -> Result<Validation, CustomUserError> {
    if !is_valid_folder_name(name) {
        Ok(Validation::Invalid(
            "Invalid folder name. The folder name cannot contain any of the following special \
             characters: / \\ : * ? \" ' < > |"
                .into(),
        ))
    } else {
        Ok(Validation::Valid)
    }
}

/// What `envio init` does with a file the project folder already holds.
#[derive(Clone, Copy)]
pub(crate) enum ExistingFile {
    /// The user's file stays as it is; the template's is not added.
    Keep,
    /// The user's file gets the lines init writes to it.
    Merge,
}

/// The files a folder may already hold for `envio init` to add a project to
/// it. Any other file, or any folder, could be one init writes or one that
/// belongs to another project.
pub(crate) fn existing_file_handling(name: &str) -> Option<ExistingFile> {
    match name {
        "README.md" => Some(ExistingFile::Keep),
        ".gitignore" => Some(ExistingFile::Merge),
        name if name.starts_with(".env") => Some(ExistingFile::Merge),
        _ => None,
    }
}

/// Checked before any prompt, so a folder init can't use is refused before
/// the user answers anything.
pub(crate) fn check_folder_can_hold_project(directory: &str) -> Result<(), String> {
    let path = std::path::Path::new(directory);
    if !path.exists() {
        return Ok(());
    }
    if !path.is_dir() {
        return Err(format!(
            "{directory:?} is a file. Pick a folder for the indexer, then run envio init again."
        ));
    }
    let entries = std::fs::read_dir(path).map_err(|error| {
        format!("Could not read the folder {directory:?}: {error}. Check its permissions.")
    })?;
    let mut others: Vec<String> = entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| {
            let is_file = entry.file_type().is_ok_and(|file_type| file_type.is_file());
            !(is_file && existing_file_handling(&entry.file_name().to_string_lossy()).is_some())
        })
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    if others.is_empty() {
        return Ok(());
    }
    others.sort();
    Err(format!(
        "envio init adds to an existing folder only when it holds nothing but README.md, \
         .gitignore and .env files, and {directory:?} also has: {}. Pick a new folder or move \
         those out, then run envio init again.",
        others.join(", ")
    ))
}

#[expect(
    clippy::unnecessary_wraps,
    reason = "the signature inquire's `with_validator` takes"
)]
pub(crate) fn folder_can_hold_project_validator(
    directory: &str,
) -> Result<Validation, CustomUserError> {
    Ok(match check_folder_can_hold_project(directory) {
        Ok(()) => Validation::Valid,
        Err(message) => Validation::Invalid(message.into()),
    })
}

#[derive(Clone)]
pub(crate) struct UniqueValueValidator<T> {
    other_values: Vec<T>,
}

impl<T: Clone + Display + PartialEq> CustomTypeValidator<T> for UniqueValueValidator<T> {
    fn validate(&self, input: &T) -> Result<Validation, CustomUserError> {
        if self.other_values.contains(input) {
            Ok(Validation::Invalid(
                format!("{input} has already been added").into(),
            ))
        } else {
            Ok(Validation::Valid)
        }
    }
}

impl<T> UniqueValueValidator<T> {
    pub(crate) fn new(other_values: Vec<T>) -> UniqueValueValidator<T> {
        Self { other_values }
    }
}

#[expect(
    clippy::unnecessary_wraps,
    reason = "the signature inquire's `with_validator` takes"
)]
pub(crate) fn contains_no_whitespace_validator(s: &str) -> Result<Validation, CustomUserError> {
    if s.contains(char::is_whitespace) {
        Ok(Validation::Invalid(
            "Invalid input cannot contain spaces".into(),
        ))
    } else {
        Ok(Validation::Valid)
    }
}

#[expect(
    clippy::unnecessary_wraps,
    reason = "the signature inquire's `with_validator` takes"
)]
pub(crate) fn is_only_alpha_numeric_characters_validator(
    s: &str,
) -> Result<Validation, CustomUserError> {
    if !s.chars().all(|s| s.is_ascii_alphanumeric()) {
        Ok(Validation::Invalid(
            "Invalid input, must use alpha-numeric characters".into(),
        ))
    } else {
        Ok(Validation::Valid)
    }
}

#[expect(
    clippy::unnecessary_wraps,
    reason = "the signature inquire's `with_validator` takes"
)]
pub(crate) fn first_char_is_alphabet_validator(s: &str) -> Result<Validation, CustomUserError> {
    match s.chars().next() {
        Some(c) if c.is_ascii_alphabetic() => Ok(Validation::Valid),
        _ => Ok(Validation::Invalid(
            "Invalid input, first character must be alphabetic".into(),
        )),
    }
}

mod tests {
    #[test]
    fn valid_folder_name() {
        let valid_name = "my_folder";
        let is_valid = super::is_valid_folder_name(valid_name);
        assert!(is_valid);
    }
    #[test]
    fn invalid_folder_name() {
        let invalid_name_star = "my*folder";
        let invalid_name_colon = "my:folder";
        let invalid_name_quote = "alice's";
        let invalid_name_empty = "";

        let is_invalid_star = super::is_valid_folder_name(invalid_name_star);
        let is_invalid_colon = super::is_valid_folder_name(invalid_name_colon);
        let is_invalid_quote = super::is_valid_folder_name(invalid_name_quote);
        let is_invalid_empty = super::is_valid_folder_name(invalid_name_empty);

        assert!(!is_invalid_star);
        assert!(!is_invalid_colon);
        assert!(!is_invalid_quote);
        assert!(!is_invalid_empty);
    }
}

fn are_events_equivalent(event1: &AlloyEvent, event2: &AlloyEvent) -> bool {
    event1.name == event2.name
        && event1.inputs.len() == event2.inputs.len()
        && event1
            .inputs
            .iter()
            .zip(&event2.inputs)
            .all(|(input1, input2)| {
                input1.selector_type() == input2.selector_type() && input1.indexed == input2.indexed
            })
}

pub(crate) fn filter_duplicate_events(
    events: BTreeMap<String, Vec<AlloyEvent>>,
) -> BTreeMap<String, Vec<AlloyEvent>> {
    let mut filtered_events: BTreeMap<String, Vec<AlloyEvent>> = BTreeMap::new();

    for (event_name, event_list) in events {
        if event_list.len() > 1 {
            let first_event = event_list[0].clone();
            for event in event_list.iter().skip(1) {
                if !are_events_equivalent(&first_event, event) {
                    let warning_message = "Note: this is unimplemented! The code might behave \
                                           unexpectedly.\n"
                        .red()
                        .bold();
                    println!("{}", warning_message);
                    println!(
                        "Found duplicate event: {} in contract abi. This event will be ignored. However, this second ignored event has the same name as the first event, but different inputs. Handling this is currently unimplemented. Please ask the team on discord, or comment on our github issue if this is affecting you.\n\nhttps://github.com/enviodev/envio-hyperindexer-issues/issues/1\n",
                        event_name
                    );
                }
            }

            filtered_events.insert(event_name, vec![first_event]);
        } else {
            filtered_events.insert(event_name, event_list);
            continue;
        }
    }

    filtered_events
}
