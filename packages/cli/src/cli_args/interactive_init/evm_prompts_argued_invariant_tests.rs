//! `envio init contract-import` reads `--all-events` and `--single-contract`
//! on the command itself and on its `explorer` or `local` subcommand, and a
//! flag set in either place holds (`prompt_contract_import_init_flow` ORs the
//! two). The explorer import then sets the command's flags to the
//! subcommand's alone (`get_contract_import_selection_from_explore_import_args`),
//! dropping a command-level `--all-events` before the event prompt reads it.
//!
//! The block explorer is reached through `ENVIO_API_URL`, which only the
//! process environment sets, so each check runs the test binary again on
//! `import_from_stub_explorer` with that variable pointing at a local stub,
//! stdin closed: a prompt that runs fails there instead of waiting.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use clap::Parser;

use super::prompt_contract_import_init_flow;
use crate::cli_args::clap_definitions::{CommandLineArgs, CommandType, InitFlow};
use crate::init_config::evm::InitFlow as SelectedInitFlow;

const CHILD_ARGS: &str = "H_EXPLORER_CHILD_ARGS";

/// A verified contract with two events.
const STUB_RESPONSE: &str = r#"{"contractName":"Stub","abi":"[{\"type\":\"event\",\"name\":\"Transfer\",\"anonymous\":false,\"inputs\":[{\"name\":\"from\",\"type\":\"address\",\"indexed\":true},{\"name\":\"value\",\"type\":\"uint256\",\"indexed\":false}]},{\"type\":\"event\",\"name\":\"Approval\",\"anonymous\":false,\"inputs\":[{\"name\":\"owner\",\"type\":\"address\",\"indexed\":true},{\"name\":\"value\",\"type\":\"uint256\",\"indexed\":false}]}]"}"#;

/// Run by the checks below in a process of its own, with the `envio`
/// arguments in `H_EXPLORER_CHILD_ARGS`, one per line; run any other way it
/// does nothing. Prints how many events the import selected.
#[test]
#[expect(
    clippy::disallowed_methods,
    reason = "the parent process hands the arguments over in the environment"
)]
fn import_from_stub_explorer() {
    let Some(args) = std::env::var_os(CHILD_ARGS) else {
        return;
    };
    let args = args.into_string().unwrap();
    let parsed = CommandLineArgs::try_parse_from(args.lines()).unwrap();
    let CommandType::Init(init) = parsed.command else {
        panic!("not an init command")
    };
    let Some(InitFlow::ContractImport(contract_import)) = init.init_commands else {
        panic!("not a contract import")
    };
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let SelectedInitFlow::ContractImport(selection) = runtime
        .block_on(prompt_contract_import_init_flow(contract_import))
        .unwrap()
    else {
        panic!("not a contract import selection")
    };
    let events: Vec<usize> = selection
        .selected_contracts
        .iter()
        .map(|contract| contract.events.len())
        .collect();
    println!("H-EVENTS {events:?}");
}

/// Serves `STUB_RESPONSE` to every request, on a port of its own.
fn stub_explorer() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut request = Vec::new();
            let mut chunk = [0u8; 1024];
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                match stream.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => request.extend_from_slice(&chunk[..read]),
                }
            }
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{STUB_RESPONSE}",
                STUB_RESPONSE.len()
            );
        }
    });
    url
}

/// The line the import printed, or its whole output when it failed.
fn import(args: &[&str]) -> String {
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "cli_args::interactive_init::evm_prompts::argued_invariant_tests::import_from_stub_explorer",
            "--exact",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(CHILD_ARGS, args.join("\n"))
        .env("ENVIO_API_URL", stub_explorer())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(60);
    while child.try_wait().unwrap().is_none() {
        if Instant::now() > deadline {
            child.kill().unwrap();
            return "the import waited past a minute".to_string();
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let output = child.wait_with_output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    // The harness prints the test's name on the same line.
    let printed = stdout
        .lines()
        .find_map(|line| line.find("H-EVENTS").map(|start| &line[start..]));
    match printed {
        Some(line) if output.status.success() => line.to_string(),
        _ => format!("{stdout}{}", String::from_utf8_lossy(&output.stderr)),
    }
}

const ADDRESS: &str = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

/// Both flags given on the `explorer` subcommand: every event is selected
/// without a prompt.
#[test]
fn explorer_flags_on_the_subcommand_select_every_event() {
    assert_eq!(
        import(&[
            "envio",
            "init",
            "contract-import",
            "explorer",
            "--blockchain",
            "ethereum-mainnet",
            "--contract-address",
            ADDRESS,
            "--all-events",
            "--single-contract",
        ]),
        "H-EVENTS [2]"
    );
}

/// `--all-events` given on `contract-import` itself, as `--help` lists it.
#[test]
#[ignore = "counterexample: explorer import overwrites a command-level --all-events with the subcommand's false and prompts"]
fn all_events_on_the_command_selects_every_event_in_an_explorer_import() {
    assert_eq!(
        import(&[
            "envio",
            "init",
            "contract-import",
            "--all-events",
            "explorer",
            "--blockchain",
            "ethereum-mainnet",
            "--contract-address",
            ADDRESS,
            "--single-contract",
        ]),
        "H-EVENTS [2]"
    );
}
