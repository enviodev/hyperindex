use crate::config_parsing::project_env::ProjectEnv;
use anyhow::{Context, Result, anyhow};
use std::{path::Path, time::Duration};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

fn resolve_port(project_root: &Path) -> Result<u16> {
    let env = ProjectEnv::new(project_root);
    // An empty value is unset, as the indexer reads it.
    let var = |name: &str| env.var(name).filter(|value| !value.is_empty());
    if var("METRICS_PORT").is_some() && var("ENVIO_INDEXER_PORT").is_none() {
        return Err(anyhow!(
            "`envio metrics` doesn't read METRICS_PORT, an old name the indexer still \
             listens on. Rename METRICS_PORT to ENVIO_INDEXER_PORT, and both the indexer \
             and `envio metrics` will use it."
        ));
    }
    crate::config_parsing::run_settings::server_port(&|name| env.var(name))
        .map_err(|message| anyhow!(message))
}

pub(super) async fn run(runtime: bool, project_root: &Path) -> Result<()> {
    let port = resolve_port(project_root)?;
    let path = if runtime {
        "/metrics/runtime"
    } else {
        "/metrics"
    };
    let url = format!("http://127.0.0.1:{port}{path}");

    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .context("Failed building HTTP client")?;

    let response = client.get(&url).send().await.map_err(|e| {
        anyhow!(
            "Failed to fetch metrics from {url}: {e}. Is the indexer running? Set \
             ENVIO_INDEXER_PORT if it's listening on a different port."
        )
    })?;

    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|e| anyhow!("Failed to read metrics response body from {url} ({status}): {e}"))?;

    if !status.is_success() {
        return Err(anyhow!("Metrics endpoint {url} returned {status}: {body}"));
    }

    print!("{body}");
    Ok(())
}

#[cfg(test)]
mod test {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    fn project_with_env(contents: &str) -> TempDir {
        let tmp = TempDir::with_prefix("envio_metrics_port").expect("tempdir");
        fs::write(tmp.path().join(".env"), contents).expect("write .env");
        tmp
    }

    #[test]
    fn reads_the_port_from_the_project_dotenv() {
        let project = project_with_env("ENVIO_INDEXER_PORT=9899\n");
        assert_eq!(resolve_port(project.path()).unwrap(), 9899);
    }

    // METRICS_PORT is the old name the indexer still listens on, so that
    // deployments keep working; new features read ENVIO_INDEXER_PORT only.
    #[test]
    fn refuses_metrics_port_and_names_the_variable_to_set() {
        let project = project_with_env("METRICS_PORT=9899\n");
        assert_eq!(
            resolve_port(project.path()).unwrap_err().to_string(),
            "`envio metrics` doesn't read METRICS_PORT, an old name the indexer still \
             listens on. Rename METRICS_PORT to ENVIO_INDEXER_PORT, and both the indexer \
             and `envio metrics` will use it."
        );
    }

    // An empty value is unset, as the indexer reads it.
    #[test]
    fn treats_an_empty_port_variable_as_unset() {
        let empty_metrics_port = project_with_env("METRICS_PORT=\n");
        let empty_indexer_port = project_with_env("METRICS_PORT=9899\nENVIO_INDEXER_PORT=\n");
        assert_eq!(
            (
                resolve_port(empty_metrics_port.path()).ok(),
                resolve_port(empty_indexer_port.path()).ok(),
            ),
            (Some(9898), None)
        );
    }

    #[test]
    fn reads_envio_indexer_port_over_metrics_port_as_the_indexer_does() {
        let project = project_with_env("METRICS_PORT=9899\nENVIO_INDEXER_PORT=9900\n");
        assert_eq!(resolve_port(project.path()).unwrap(), 9900);
    }

    #[test]
    fn falls_back_to_the_default_port_without_a_dotenv() {
        let project = TempDir::with_prefix("envio_metrics_port").expect("tempdir");
        assert_eq!(resolve_port(project.path()).unwrap(), 9898);
    }

    #[test]
    fn rejects_a_dotenv_port_that_is_not_a_port() {
        let project = project_with_env("ENVIO_INDEXER_PORT=not-a-port\n");
        assert_eq!(
            resolve_port(project.path()).unwrap_err().to_string(),
            "========================================\n\
             ❌ Invalid environment variables:\n    \
             ENVIO_INDEXER_PORT: Expected a port between 1 and 65535, received \"not-a-port\"\n\
             ========================================"
        );
    }
}
