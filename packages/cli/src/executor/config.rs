use crate::{config_parsing::indexer_config::IndexerConfig, project_paths::ParsedProjectPaths};
use anyhow::{Context, Result};

pub(super) fn run_view(parsed_project_paths: &ParsedProjectPaths) -> Result<()> {
    let config = IndexerConfig::parse_from_project_files(parsed_project_paths)
        .context("Failed parsing config")?;
    println!(
        "{}",
        serde_json::to_string_pretty(&config.config_record()?)?
    );
    Ok(())
}
