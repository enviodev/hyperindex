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
            .get(name)
            .cloned()
    }
}

/// The variables the project's `.env` sets: none when it has none, and none,
/// with a warning, when it can't be read.
fn read(project_root: &Path) -> EnvMap {
    read_parsed(project_root).vars
}

fn read_parsed(project_root: &Path) -> dotenv::Parsed {
    match dotenv::from_path(project_root.join(".env")) {
        Ok(parsed) => parsed,
        Err(error) => {
            if error.source.kind() != std::io::ErrorKind::NotFound {
                eprintln!("Warning: The project's .env was not loaded: {error}");
            }
            dotenv::Parsed::default()
        }
    }
}

/// Each variable the project's `.env` sets, by name, as the process starts:
/// the one read that warns about each line read differently from how it
/// looks.
pub(crate) fn dotenv_vars(project_root: &Path) -> EnvMap {
    let parsed = read_parsed(project_root);
    let path = project_root.join(".env");
    for problem in &parsed.problems {
        eprintln!("Warning: {} {problem}", path.display());
    }
    parsed.vars
}
