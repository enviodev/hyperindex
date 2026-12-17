//! What the CLI reads off the process environment beyond a project's config:
//! where Docker listens, how the terminal shows colour, and whether to draw
//! progress. Read here, like everything else the environment sets, so no
//! other module can read a variable of its own.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::IsTerminal;

use super::env;
use super::run_settings::{Terminal, parse_bool, shows_progress_display};

/// How the terminal shows colour, as the environment says.
#[derive(Clone, Debug, Default)]
pub(crate) struct ColorEnv {
    pub(crate) force_color: Option<String>,
    pub(crate) no_color: Option<String>,
    pub(crate) term: Option<String>,
    pub(crate) colorterm: Option<String>,
    /// `CI` is set, and so is one of the CI services whose log viewer
    /// renders colour.
    pub(crate) colored_ci: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct ProcessEnv {
    pub(crate) home: Option<String>,
    pub(crate) path: Option<OsString>,
    pub(crate) xdg_runtime_dir: Option<String>,
    pub(crate) docker_host: Option<String>,
    pub(crate) container_host: Option<String>,
    /// Extra CA certificates Postgres connections trust, as Node.js reads
    /// them.
    pub(crate) node_extra_ca_certs: Option<OsString>,
    /// `ENVIO_CONFIG`: the config file, relative to the project root.
    pub(crate) config_path: Option<String>,
    pub(crate) color: ColorEnv,
    /// Whether to draw a progress display rather than print plain lines.
    pub(crate) shows_progress_display: bool,
    /// `ENVIO_INTERNAL_WORKER`: what a split run's supervisor told the process
    /// it forked.
    pub(crate) internal_worker: Option<String>,
}

/// What a process this one forks starts with: this process's environment,
/// with `overrides` set over it.
pub(crate) fn forked_environment(overrides: HashMap<String, String>) -> HashMap<String, String> {
    let mut environment: HashMap<String, String> = env::vars().into_iter().collect();
    environment.extend(overrides);
    environment
}

impl ProcessEnv {
    /// The environment as it is now: a command that sets variables for the
    /// config to read sets them before this.
    pub(crate) fn read() -> Self {
        ProcessEnv {
            home: env::var("HOME"),
            path: env::var_os("PATH"),
            xdg_runtime_dir: env::var("XDG_RUNTIME_DIR"),
            docker_host: env::var("DOCKER_HOST"),
            container_host: env::var("CONTAINER_HOST"),
            node_extra_ca_certs: env::var_os("NODE_EXTRA_CA_CERTS"),
            config_path: env::var("ENVIO_CONFIG"),
            color: ColorEnv {
                force_color: env::var("FORCE_COLOR"),
                no_color: env::var("NO_COLOR"),
                term: env::var("TERM"),
                colorterm: env::var("COLORTERM"),
                colored_ci: env::is_set("CI")
                    && ["GITHUB_ACTIONS", "GITLAB_CI", "CIRCLECI"]
                        .iter()
                        .any(|name| env::is_set(name)),
            },
            internal_worker: env::var("ENVIO_INTERNAL_WORKER").filter(|value| !value.is_empty()),
            shows_progress_display: shows_progress_display(
                env::var("ENVIO_TUI").as_deref().and_then(parse_bool),
                &env::var,
                &Terminal {
                    stdout_is_tty: std::io::stdout().is_terminal(),
                },
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_forked_process_inherits_the_environment_under_its_overrides() {
        let inherited: HashMap<String, String> = env::vars().into_iter().collect();
        let overrides = HashMap::from([
            ("PATH".to_string(), "/worker/bin".to_string()),
            ("ENVIO_PG_MAX_CONNECTIONS".to_string(), "3".to_string()),
        ]);
        let mut expected = inherited;
        expected.extend(overrides.clone());
        assert_eq!(forked_environment(overrides), expected);
    }
}
