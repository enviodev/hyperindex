use crate::{
    commands, config_parsing::indexer_config::IndexerConfig, project_paths::ParsedProjectPaths,
};
use anyhow::{Context, Result};

pub(super) fn run_codegen(project_paths: &ParsedProjectPaths) -> Result<()> {
    let config =
        IndexerConfig::parse_from_project_files(project_paths).context("Failed parsing config")?;
    commands::codegen::run_codegen(&config).context("Failed running codegen")?;
    Ok(())
}
