use super::dotenv::{self, EnvMap};
use std::{
    cell::OnceCell,
    path::{Path, PathBuf},
};

/// Resolves environment variables the way the indexer runtime does: the process
/// environment wins, and anything unset there falls back to the project's
/// `.env`. The file is read at most once, on the first miss.
#[derive(Debug)]
pub(crate) struct ProjectEnv {
    dotenv: OnceCell<EnvMap>,
    project_root: PathBuf,
}

impl ProjectEnv {
    pub(crate) fn new(project_root: &Path) -> Self {
        ProjectEnv {
            dotenv: OnceCell::new(),
            project_root: PathBuf::from(project_root),
        }
    }

    pub(crate) fn var(&self, name: &str) -> Option<String> {
        if let Some(val) = super::env::var(name) {
            return Some(val);
        }
        self.dotenv
            .get_or_init(|| read(&self.project_root))
            .var(name)
            .ok()
    }
}

/// The variables the project's `.env` sets: none when it has no `.env`, and
/// none, with a warning, when it can't be parsed.
fn read(project_root: &Path) -> EnvMap {
    match dotenv::from_path(project_root.join(".env")) {
        Ok(env_map) => env_map,
        Err(err) => {
            if !matches!(err, dotenv::Error::Io(..)) {
                eprintln!("Warning: Failed loading .env file with unexpected error: {err}");
            }
            EnvMap::new()
        }
    }
}

/// Each variable the project's `.env` sets, by name.
pub(crate) fn dotenv_vars(project_root: &Path) -> std::collections::BTreeMap<String, String> {
    read(project_root).into_iter().collect()
}
