use crate::{
    clap_definitions::{ConfigSubcommand, JsonSchema, MetricsSubcommand, Script, SkillsSubcommand},
    cli_args::clap_definitions::{CommandLineArgs, CommandType, ProjectPaths, StartArgs},
    commands,
    config_parsing::{
        human_config,
        indexer_config::{IndexerConfig, VERSION},
    },
    constants::project_paths::DEFAULT_CONFIG_PATH,
    docker_env,
    project_paths::ParsedProjectPaths,
    scripts,
};

mod codegen;
mod config;
mod dev;
pub(crate) mod init;
mod local;
mod metrics;
mod skills;
mod tools;

use crate::config_parsing::run_settings::RunCommand;
use anyhow::{Context, Result};
use clap::{CommandFactory, FromArgMatches};
use schemars::schema_for;

/// What a command leaves to the process's Node host once Rust has done its
/// part: what runs on the host's logger, and for a run, on its handlers.
pub(crate) enum HostWork {
    /// `envio start` and `envio dev`.
    Run(Box<StartRun>),
    /// `envio local db-migrate`.
    Migrate(Box<Migration>),
}

/// `envio local db-migrate up`, `setup` or `down`.
pub(crate) struct Migration {
    pub(crate) config: crate::indexer::config::RunConfig,
    pub(crate) action: MigrationAction,
    /// The project's effect cache, which `setup` reloads into the fresh
    /// schema. A migration doesn't enter the project directory, so it is
    /// found from the project root rather than the working directory.
    pub(crate) cache_dir: std::path::PathBuf,
}

pub(crate) enum MigrationAction {
    /// Makes the storage fit the config.
    Up,
    /// Wipes the storage, then makes it fit the config.
    Setup,
    /// Drops the indexer's schema.
    Down,
}

/// A run of the indexer, `envio start` or `envio dev`, which Rust starts
/// once the command's own part is done.
pub(crate) struct StartRun {
    pub(crate) config: IndexerConfig,
    /// Wipes the schema before the indexer's first init call, or under
    /// `--chain` only what it holds of those chains; the runtime makes the
    /// storage fit the config either way (see `indexer::startup`).
    pub(crate) reset: bool,
    pub(crate) command: RunCommand,
    /// Where `envio dev` has the run reach ClickHouse, in place of the
    /// environment's.
    pub(crate) click_house: Option<crate::docker_env::ClickHouseConnection>,
    /// `--chain`: the chains this process drives. Empty drives every chain.
    pub(crate) chains: Vec<u64>,
    /// The operator's `-d` / `--config` flags, repeated in every command the
    /// runtime prints for them to run next.
    pub(crate) project_flags: String,
}

/// `envio_package_dir` is only consumed by `get_envio_version` on dev builds
/// (to stamp the `envio` `file:{dir}` dep into generated / init
/// `package.json`s). Commands that don't call it (`script` subcommands)
/// may pass `None`; init/codegen/dev/start on a dev build without it will
/// error out of `get_envio_version`.
///
/// Returns `None` for commands that finish entirely in Rust, and what is left
/// to the host for the rest.
pub(crate) async fn execute(
    command_line_args: CommandLineArgs,
    envio_package_dir: Option<&str>,
) -> Result<Option<HostWork>> {
    let project_flags = project_flags(&command_line_args.project_paths);
    execute_command(command_line_args, envio_package_dir, &project_flags).await
}

/// Runs a `script` subcommand named by the process arguments. Those finish in
/// Rust, so they need no Node host; every other command hands work to the
/// host's JS dispatch and is refused.
pub async fn run_script_from_process_args() -> Result<()> {
    let command_line_args = CommandLineArgs::from_arg_matches(
        &CommandLineArgs::command().version(VERSION).get_matches(),
    )
    .context("Failed parsing command line arguments")?;

    if !matches!(command_line_args.command, CommandType::Script(_)) {
        anyhow::bail!(
            "This example only supports `script` subcommands. Run envio via the NAPI host \
             (packages/envio/bin.mjs) for init/codegen/dev/start/etc."
        );
    }

    execute(command_line_args, None)
        .await
        .context("Failed cli execution")?;

    Ok(())
}

/// The flags the operator gave to find the project, which every command the
/// runtime prints for them to run next has to repeat.
fn project_flags(project_paths: &ProjectPaths) -> String {
    let directory = project_paths
        .directory
        .iter()
        .map(|directory| format!("-d {directory}"));
    let config = (project_paths.config != DEFAULT_CONFIG_PATH)
        .then(|| format!("--config {}", project_paths.config));
    directory.chain(config).collect::<Vec<_>>().join(" ")
}

async fn execute_command(
    command_line_args: CommandLineArgs,
    envio_package_dir: Option<&str>,
    project_flags: &str,
) -> Result<Option<HostWork>> {
    let global_project_paths = command_line_args.project_paths;
    let parsed_project_paths = ParsedProjectPaths::try_from(global_project_paths.clone())
        .context("Failed parsing project paths")?;

    match command_line_args.command {
        CommandType::Init(init_args) => {
            init::run_init_args(init_args, &global_project_paths, envio_package_dir).await?;
            Ok(None)
        }

        CommandType::Codegen => {
            codegen::run_codegen(&parsed_project_paths)?;
            Ok(None)
        }

        CommandType::Dev(dev_args) => Ok(Some(HostWork::Run(Box::new(
            dev::run_dev(parsed_project_paths, dev_args.restart, project_flags).await?,
        )))),

        CommandType::Stop => {
            docker_env::down().await?;
            Ok(None)
        }

        CommandType::Metrics(metrics_args) => {
            let runtime = matches!(metrics_args.subcommand, Some(MetricsSubcommand::Runtime));
            metrics::run(runtime, &parsed_project_paths.project_root).await?;
            Ok(None)
        }

        CommandType::Skills(SkillsSubcommand::Update) => {
            skills::run_update(&parsed_project_paths)?;
            Ok(None)
        }

        CommandType::Tools(tools_subcommand) => {
            tools::run(tools_subcommand).await?;
            Ok(None)
        }

        CommandType::Config(ConfigSubcommand::View) => {
            config::run_view(&parsed_project_paths)?;
            Ok(None)
        }

        CommandType::Start(start_args) => {
            let config = IndexerConfig::parse_from_project_files(&parsed_project_paths)
                .context("Failed parsing config")?;

            // Before codegen, so a mistyped `--chain` fails in the moment rather
            // than after a full regeneration.
            validate_chain_selection(&config, &start_args)?;

            // Always regenerate so the runtime never boots against stale
            // codegen output (e.g. after an `envio` package upgrade).
            // Mirrors `envio dev`; the run compares the config with the
            // database's `envio_info` itself.
            commands::codegen::run_codegen(&config).context("Failed running codegen")?;

            // `envio start` doesn't manage Docker; users are expected to
            // have their own services and env vars set up (e.g. via .env).
            Ok(Some(HostWork::Run(Box::new(StartRun {
                config,
                reset: start_args.restart || start_args.reset,
                command: RunCommand::Start,
                click_house: None,
                chains: start_args.chains,
                project_flags: project_flags.to_string(),
            }))))
        }

        CommandType::Local(local_commands) => {
            local::run_local(&local_commands, &parsed_project_paths, project_flags).await
        }

        CommandType::Script(Script::PrintCliHelpMd) => {
            println!("{}", CommandLineArgs::generate_markdown_help());
            Ok(None)
        }
        CommandType::Script(Script::PrintConfigJsonSchema(json_schema)) => {
            match json_schema {
                JsonSchema::Evm => {
                    let schema = schema_for!(human_config::evm::HumanConfig);
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&schema)
                            .context("Failed serializing evm json schema")?
                    );
                }
                JsonSchema::Fuel => {
                    let schema = schema_for!(human_config::fuel::HumanConfig);
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&schema)
                            .context("Failed serializing fuel json schema")?
                    );
                }
                JsonSchema::Svm => {
                    let schema = schema_for!(human_config::svm::HumanConfig);
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&schema)
                            .context("Failed serializing svm json schema")?
                    );
                }
            };
            Ok(None)
        }
        CommandType::Script(Script::PrintMissingNetworks) => {
            scripts::print_missing_networks::run()
                .await
                .context("Failed print missing networks script")?;
            Ok(None)
        }
    }
}

/// `--chain` splits one schema's chains across processes. Two things have to
/// hold, and both are cheaper to reject here than to discover at runtime: every
/// id has to name a configured chain, and no entity may be shared across chains,
/// since separate processes each advance their own checkpoint sequence.
///
/// Clap could reject the flags that don't go together, but its generic message
/// wouldn't say what to run instead.
fn validate_chain_selection(config: &IndexerConfig, args: &StartArgs) -> Result<()> {
    let StartArgs {
        restart,
        ref chains,
        reset,
    } = *args;
    if chains.is_empty() {
        if reset {
            anyhow::bail!(
                "`--reset` starts single chains over, so it needs `--chain` to name them: `envio \
                 start --chain <CHAIN_ID> --reset`. To delete every chain's data and start over, \
                 run `envio start --restart`."
            );
        }
        return Ok(());
    }

    if restart {
        let named = chains
            .iter()
            .map(|chain| format!("--chain {chain}"))
            .collect::<Vec<_>>()
            .join(" ");
        anyhow::bail!(
            "`-r` (`--restart`) deletes every chain's data, so it can't be used with `--chain`. \
             To delete and index again only the named chains, run `envio start {named} --reset`. \
             To start every chain over, stop every chain's process, run `envio local db-migrate \
             setup` once with the full config, then start them again."
        );
    }

    let mut shared: Vec<&str> = config
        .schema
        .entities
        .values()
        .filter(|entity| entity.is_cross_chain(config.default_chain_scope))
        .map(|entity| entity.name.as_str())
        .collect();
    if !shared.is_empty() {
        shared.sort_unstable();
        // Naming all of them is only useful when some are per-chain. Without
        // `disable_default_cross_chain` every entity is shared, and the list is
        // just the schema read back.
        let remedy = if shared.len() == config.schema.entities.len() {
            "Every entity in this schema is cross-chain, because config.yaml doesn't set \
             `disable_default_cross_chain: true`. Set it, then run every chain in its own process."
                .to_string()
        } else {
            format!(
                "Entities shared across chains: {}. Drop `@crossChain` from them, or run every \
                 chain in one process.",
                shared.join(", ")
            )
        };
        anyhow::bail!(
            "`envio start --chain` needs every entity to be per-chain, because chains indexed in \
             separate processes can't share a checkpoint sequence. {remedy}"
        );
    }

    for chain in chains {
        if !config.chains.contains_key(chain) {
            let mut configured: Vec<u64> = config.chains.keys().copied().collect();
            configured.sort_unstable();
            anyhow::bail!(
                "Chain {chain} is not configured, so `envio start --chain {chain}` has nothing to \
                 index. Configured chains: {}.",
                configured
                    .iter()
                    .map(|id| id.to_string())
                    .collect::<Vec<_>>()
                    .join(", ")
            );
        }
    }

    Ok(())
}

#[cfg(test)]
mod chain_selection_tests {
    use crate::cli_args::clap_definitions::{CommandLineArgs, CommandType};
    use crate::config_parsing::indexer_config::IndexerConfig;
    use clap::Parser;
    use std::collections::HashMap;

    /// What `envio start` with `flags` is refused with, if it is.
    fn refusal(config: &IndexerConfig, flags: &str) -> Option<String> {
        let args = format!("envio start {flags}");
        let CommandType::Start(start_args) =
            CommandLineArgs::parse_from(args.split_whitespace()).command
        else {
            panic!("`{args}` is not a start");
        };
        super::validate_chain_selection(config, &start_args)
            .err()
            .map(|error| error.to_string())
    }

    const PER_CHAIN_SCHEMA: &str = r#"
type Counter {
  id: ID!
  count: BigInt!
}
"#;

    fn config(disable_default_cross_chain: bool) -> IndexerConfig {
        let yaml = format!(
            r#"
name: chain-selection
{}
contracts:
  - name: Counters
    events:
      - event: Bumped(uint256 amount)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Counters
        address: "0x1111111111111111111111111111111111111111"
  - id: 137
    start_block: 0
    contracts:
      - name: Counters
        address: "0x2222222222222222222222222222222222222222"
"#,
            if disable_default_cross_chain {
                "disable_default_cross_chain: true"
            } else {
                ""
            }
        );
        // The same schema either way: without the flag every entity is
        // cross-chain by default, which is the case `--chain` has to reject.
        IndexerConfig::parse_yaml(
            &yaml,
            Some(PER_CHAIN_SCHEMA),
            &HashMap::new(),
            &HashMap::new(),
        )
        .expect("config should parse")
    }

    #[test]
    fn accepts_configured_chains_of_a_per_chain_schema() {
        let config = config(true);
        assert_eq!(
            [
                "--chain 137",
                "--chain 1 --chain 137",
                "--chain 137 --reset",
                "--chain 1 --chain 137 --reset",
            ]
            .map(|flags| refusal(&config, flags)),
            [None, None, None, None]
        );
    }

    #[test]
    fn accepts_a_run_without_the_flag_whatever_the_schema() {
        assert_eq!(
            ["", "-r", "--restart"].map(|flags| refusal(&config(false), flags)),
            [None, None, None]
        );
    }

    #[test]
    fn rejects_restarting_every_chain_under_chain_and_says_what_to_run_instead() {
        let expected = Some(
            "`-r` (`--restart`) deletes every chain's data, so it can't be used with `--chain`. \
             To delete and index again only the named chains, run `envio start --chain 1 --chain \
             137 --reset`. To start every chain over, stop every chain's process, run `envio local \
             db-migrate setup` once with the full config, then start them again."
                .to_string(),
        );
        assert_eq!(
            [
                "-r --chain 1 --chain 137",
                "--restart --reset --chain 1 --chain 137",
            ]
            .map(|flags| refusal(&config(true), flags)),
            [expected.clone(), expected]
        );
    }

    #[test]
    fn rejects_a_reset_that_names_no_chain() {
        assert_eq!(
            refusal(&config(true), "--reset").as_deref(),
            Some(
                "`--reset` starts single chains over, so it needs `--chain` to name them: `envio \
                 start --chain <CHAIN_ID> --reset`. To delete every chain's data and start over, \
                 run `envio start --restart`."
            )
        );
    }

    #[test]
    fn rejects_a_chain_the_config_does_not_declare() {
        assert_eq!(
            refusal(&config(true), "--chain 42").as_deref(),
            Some(
                "Chain 42 is not configured, so `envio start --chain 42` has nothing to index. \
                 Configured chains: 1, 137."
            )
        );
    }

    #[test]
    fn rejects_a_schema_that_shares_entities_across_chains() {
        assert_eq!(
            refusal(&config(false), "--chain 1 --reset").as_deref(),
            Some(
                "`envio start --chain` needs every entity to be per-chain, because chains indexed \
                 in separate processes can't share a checkpoint sequence. Every entity in this \
                 schema is cross-chain, because config.yaml doesn't set \
                 `disable_default_cross_chain: true`. Set it, then run every chain in its own \
                 process."
            )
        );
    }
}

#[cfg(test)]
mod project_flags_tests {
    use crate::cli_args::clap_definitions::CommandLineArgs;
    use clap::Parser;

    fn project_flags(args: &[&str]) -> serde_json::Value {
        super::project_flags(&CommandLineArgs::parse_from(args).project_paths).into()
    }

    // The runtime prints commands for the operator to run next, and they have to
    // find the same project the operator's own command did.
    #[test]
    fn carries_the_flags_that_locate_the_project() {
        let directory = format!("{}/../../scenarios/split_test", env!("CARGO_MANIFEST_DIR"));
        assert_eq!(
            (
                project_flags(&["envio", "local", "db-migrate", "up", "-d", &directory]),
                project_flags(&[
                    "envio",
                    "local",
                    "db-migrate",
                    "up",
                    "-d",
                    &directory,
                    "--config",
                    "config.head.yaml",
                ]),
            ),
            (
                serde_json::json!(format!("-d {directory}")),
                serde_json::json!(format!("-d {directory} --config config.head.yaml")),
            )
        );
    }
}
