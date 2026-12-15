use crate::{
    cli_args::clap_definitions::{DbMigrateSubcommands, LocalCommandTypes, LocalDockerSubcommands},
    config_parsing::{indexer_env::IndexerEnv, system_config::SystemConfig},
    docker_env, indexer,
    indexer::config::{CommandFields, IndexerConfig},
    logger::Logger,
    project_paths::ParsedProjectPaths,
};
use anyhow::{Context, Result};
use std::sync::Arc;

pub(super) async fn run_local(
    local_commands: &LocalCommandTypes,
    project_paths: &ParsedProjectPaths,
    project_flags: &str,
) -> Result<()> {
    let config =
        SystemConfig::parse_from_project_files(project_paths).context("Failed parsing config")?;

    match local_commands {
        LocalCommandTypes::Docker(subcommand) => match subcommand {
            LocalDockerSubcommands::Up => {
                // local docker up intentionally doesn't propagate indexer_env
                // since it doesn't spawn the indexer; callers are expected
                // to run `envio start`/`envio dev` afterwards, which will
                // compute the indexer_env fresh.
                docker_env::up(docker_env::UpOptions {
                    project_root: &config.parsed_project_paths.project_root,
                    clickhouse: config.storage.clickhouse.is_some(),
                })
                .await
                .map(|_| ())?;
                Ok(())
            }
            LocalDockerSubcommands::Down => {
                docker_env::down().await?;
                Ok(())
            }
        },
        LocalCommandTypes::DbMigrate(subcommand) => {
            let env = IndexerEnv::from_process().map_err(anyhow::Error::msg)?;
            let config = IndexerConfig::new(
                &config,
                &CommandFields {
                    project_flags: Some(project_flags.to_string()),
                    ..CommandFields::default()
                },
                Arc::new(env),
            )?;
            let logger = Logger::from_environment()
                .map_err(|error| anyhow::Error::msg(error.reason.clone()))?;
            let bound_logger = logger.bind(vec![]);
            // Where the indexer keeps its effect cache, from where the
            // command runs.
            let cache_dir = std::env::current_dir()
                .context("Failed reading the working directory")?
                .join(".envio")
                .join("cache");
            let done = match subcommand {
                DbMigrateSubcommands::Up => {
                    indexer::migrate(&config, false, cache_dir, &bound_logger).await
                }
                DbMigrateSubcommands::Setup => {
                    indexer::migrate(&config, true, cache_dir, &bound_logger).await
                }
                DbMigrateSubcommands::Down => indexer::drop_schema(&config, &bound_logger).await,
            };
            logger.flush();
            done.map_err(anyhow::Error::msg)
        }
    }
}
