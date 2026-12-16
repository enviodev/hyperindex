use crate::{
    cli_args::clap_definitions::{DbMigrateSubcommands, LocalCommandTypes, LocalDockerSubcommands},
    config_parsing::indexer_config::IndexerConfig,
    docker_env,
    executor::{HostWork, Migration, MigrationAction},
    indexer::config::RunConfig,
    project_paths::ParsedProjectPaths,
};
use anyhow::{Context, Result};

pub(super) async fn run_local(
    local_commands: &LocalCommandTypes,
    project_paths: &ParsedProjectPaths,
    project_flags: &str,
) -> Result<Option<HostWork>> {
    let config =
        IndexerConfig::parse_from_project_files(project_paths).context("Failed parsing config")?;

    match local_commands {
        LocalCommandTypes::Docker(subcommand) => match subcommand {
            LocalDockerSubcommands::Up => {
                // local docker up intentionally doesn't propagate its settings
                // since it doesn't spawn the indexer; callers are expected
                // to run `envio start`/`envio dev` afterwards, which will
                // read the settings fresh.
                docker_env::up(docker_env::UpOptions {
                    project_root: &config.parsed_project_paths.project_root,
                    clickhouse: config.storage.clickhouse.is_some(),
                })
                .await?;
                Ok(None)
            }
            LocalDockerSubcommands::Down => {
                docker_env::down().await?;
                Ok(None)
            }
        },
        LocalCommandTypes::DbMigrate(subcommand) => {
            let run_config = RunConfig::for_run(&config, |settings| {
                settings.project_flags = project_flags.to_string();
            })?;
            let action = match subcommand {
                DbMigrateSubcommands::Up => MigrationAction::Up,
                DbMigrateSubcommands::Setup => MigrationAction::Setup,
                DbMigrateSubcommands::Down => MigrationAction::Down,
            };
            Ok(Some(HostWork::Migrate(Box::new(Migration {
                config: run_config,
                action,
                cache_dir: crate::indexer::run::cache_dir_of(
                    &config.parsed_project_paths.project_root,
                ),
            }))))
        }
    }
}
