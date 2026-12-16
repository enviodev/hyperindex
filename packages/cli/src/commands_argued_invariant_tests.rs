//! What `execute_command` forwards of a child's output: the bytes the child
//! wrote, unchanged. It reads the pipe 4096 bytes at a time and prints each
//! read through `String::from_utf8_lossy`, so a character the read splits
//! prints as two replacement characters.
//!
//! The forwarded output goes to this process's own stdout, so each check runs
//! the test binary again on `forward_child_output`, which forwards one shell
//! script, and reads what that process printed.

use std::path::Path;
use std::process::{Command, Stdio};

use super::execute_command;

const CHILD_SCRIPT: &str = "H_COMMANDS_CHILD_SCRIPT";
const BEGIN: &str = "H-BEGIN\n";
const END: &str = "H-END\n";

/// Run by the checks below in a process of its own, with the script in
/// `H_COMMANDS_CHILD_SCRIPT`; run any other way it does nothing.
#[test]
#[expect(
    clippy::disallowed_methods,
    reason = "the parent process hands the script over in the environment"
)]
fn forward_child_output() {
    let Some(script) = std::env::var_os(CHILD_SCRIPT) else {
        return;
    };
    let script = script.into_string().unwrap();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    print!("{BEGIN}");
    let exit = runtime
        .block_on(execute_command("sh", vec!["-c", &script], Path::new(".")))
        .unwrap();
    print!("{END}");
    std::io::Write::flush(&mut std::io::stdout()).unwrap();
    assert!(exit.success());
}

/// What `execute_command` printed of `script`'s output.
fn forwarded(script: &str) -> String {
    let output = Command::new(std::env::current_exe().unwrap())
        .args([
            "commands::argued_invariant_tests::forward_child_output",
            "--exact",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(CHILD_SCRIPT, script)
        .stdin(Stdio::null())
        .output()
        .unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    let start = stdout
        .find(BEGIN)
        .expect("the child printed its begin marker")
        + BEGIN.len();
    let end = stdout[start..]
        .find(END)
        .expect("the child printed its end marker")
        + start;
    stdout[start..end].to_string()
}

/// ASCII output of several reads' worth is forwarded unchanged.
#[test]
fn ascii_output_across_reads_is_forwarded_unchanged() {
    let expected = format!("{}\n", "a".repeat(10_000));
    assert_eq!(forwarded("printf '%10000s\\n' '' | tr ' ' a"), expected);
}

/// A two-byte character whose first byte ends one read and whose second
/// starts the next: the child writes 4095 spaces and the first byte of "é",
/// then, after a pause that lets the first read return, the second byte.
#[test]
#[ignore = "counterexample: a UTF-8 character split across two pipe reads is printed as two U+FFFD"]
fn a_character_split_across_reads_is_forwarded_unchanged() {
    let output = forwarded("printf '%4095s\\303' ''; sleep 0.5; printf '\\251\\n'");
    // The 4095 leading spaces, counted rather than printed on a failure.
    let spaces = output.len() - output.trim_start_matches(' ').len();
    assert_eq!((spaces, output.trim_start_matches(' ')), (4095, "\u{e9}\n"));
}
