use crate::{
    config_parsing::{indexer_config::IndexerConfig, older_versions::EnvioVersion},
    project_paths::ParsedProjectPaths,
};
use anyhow::{Context, Result};

pub(super) fn run_view(
    written_for: Option<EnvioVersion>,
    parsed_project_paths: &ParsedProjectPaths,
) -> Result<()> {
    let config = IndexerConfig::parse_project_written_for(written_for, parsed_project_paths)
        .with_context(|| {
            written_for
                .and_then(EnvioVersion::newer_project_hint)
                .unwrap_or_else(|| "Failed parsing config".to_string())
        })?;
    println!(
        "{}",
        serde_json::to_string_pretty(&config.config_record()?)?
    );
    // stdout is the record alone.
    if let Some(tip) = written_for.and_then(EnvioVersion::upgrade_tip) {
        eprintln!("{tip}");
    }
    Ok(())
}
