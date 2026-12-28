//! How a run goes, apart from what the project's files say: every
//! environment variable the indexer runtime reads, parsed and validated in
//! one pass, and what the command line decided. The runtime gets this as
//! config and never reads the environment itself: what a run changes, such
//! as its command or `envio dev`'s ClickHouse, it sets on these values.

use serde::{Deserialize, Serialize};

use crate::fetching::fetch_state::MAX_CHAIN_CONCURRENCY;

/// Each costs memory, and they all wait for the same storage.
const MAX_HANDLER_THREADS: u32 = 4;

/// The command that started the run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RunCommand {
    /// `envio start`, and what runs without a command: a migration, a test.
    Start,
    /// `envio dev`.
    Dev,
}

impl RunCommand {
    /// What the operator types to run it again.
    pub(crate) fn name(self) -> &'static str {
        match self {
            RunCommand::Start => "envio start",
            RunCommand::Dev => "envio dev",
        }
    }

    /// Keeps the process up once every chain has reached its end block, for
    /// the operator to look at.
    pub(crate) fn keeps_running_when_done(self) -> bool {
        self == RunCommand::Dev
    }

    /// Serves the dev console and links to it.
    pub(crate) fn serves_dev_console(self) -> bool {
        self == RunCommand::Dev
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct RunSettings {
    pub command: RunCommand,
    /// The chains an `envio start --chain` process drives. None drives every
    /// configured chain.
    pub isolated_chains: Option<Vec<i64>>,
    /// The operator's `--directory` / `--config` flags, repeated in every command
    /// printed for them to run next.
    pub project_flags: String,
    /// How many JavaScript threads a test makes the handlers run on,
    /// `ENVIO_DEV_HANDLER_THREADS`. A user's run decides itself (None).
    pub handler_threads: Option<u32>,
    /// `ENVIO_EXPERIMENTAL_MAX_HANDLER_THREADS`: how many threads may run
    /// handlers at once, where the chains and the memory are enough for them.
    pub max_handler_threads: u32,
    /// The memory a test makes the run stay within, `ENVIO_DEV_MEMORY_LIMIT_MB`.
    /// A user's run has what the machine or container gives it (None).
    pub memory_limit_mb: Option<u32>,
    pub indexing_max_buffer_size: u32,
    pub max_partition_size: u32,
    /// Per-contract registered-address count past which a contract switches to
    /// client-side filtering. By default a fifth of a chain's concurrency
    /// budget, so one busy contract can't monopolise the query slots whatever
    /// the partition size.
    pub client_filter_address_threshold: u32,
    pub in_memory_objects_target: u32,
    /// How close to the head, in blocks, a chain still counts as ready to
    /// enter the reorg threshold, absorbing head advances between catching up
    /// and the check. Not read from the environment: only a test changes it.
    pub reorg_threshold_ready_tolerance: u32,
    pub server_port: u16,
    pub tui: bool,
    pub envio_app_url: String,
    pub envio_api_token: Option<String>,
    pub hyper_sync: HyperSyncSettings,
    pub rpc_sync: RpcSyncSettings,
    pub logger: LoggerSettings,
    pub db: DbSettings,
    pub click_house: ClickHouseSettings,
    pub hasura: HasuraSettings,
    pub throttle: ThrottleSettings,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct HyperSyncSettings {
    pub client_timeout_millis: u32,
    pub serialization_format: &'static str,
    pub enable_query_caching: bool,
    pub log_filter: String,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct RpcSyncSettings {
    pub initial_block_interval: Option<u32>,
    pub backoff_multiplicative: Option<f64>,
    pub acceleration_additive: Option<u32>,
    pub interval_ceiling: Option<u32>,
}

/// Also what a test indexer makes its own logger from.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LoggerSettings {
    pub strategy: String,
    pub file: String,
    /// Unset means the entry point's own default: info for a run, silent for a
    /// test indexer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<&'static str>,
    pub file_level: &'static str,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct DbSettings {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: String,
    pub database: String,
    pub schema: String,
    pub ssl_mode: &'static str,
    /// The size of the run's one pool, whatever number of threads its handlers
    /// run on.
    pub max_connections: u32,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct ClickHouseSettings {
    pub host: Option<String>,
    pub database: Option<String>,
    pub username: Option<String>,
    /// Empty is a valid, passwordless ClickHouse user, so only unset is `None`.
    pub password: Option<String>,
    pub replicated: bool,
    pub database_engine: Option<String>,
}

/// Also what the storage is handed to track a new schema in Hasura with.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct HasuraSettings {
    pub enabled: bool,
    pub response_limit: Option<u32>,
    pub graphql_endpoint: String,
    pub role: String,
    pub secret: String,
    pub aggregate_entities: Vec<String>,
}

impl HasuraSettings {
    /// Where Hasura is, without the metadata API's path.
    pub(crate) fn url(&self) -> &str {
        self.graphql_endpoint
            .strip_suffix("/v1/metadata")
            .unwrap_or(&self.graphql_endpoint)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ThrottleSettings {
    pub chain_metadata_interval_millis: u32,
    pub prune_stale_data_interval_millis: u32,
}

/// What the process can tell about its terminal, which the environment alone
/// doesn't say.
pub(crate) struct Terminal {
    pub stdout_is_tty: bool,
}

const LOG_LEVELS: [&str; 11] = [
    "trace", "debug", "info", "warn", "error", "fatal", "udebug", "uinfo", "uwarn", "uerror",
    "silent",
];
const HYPERSYNC_LOG_LEVELS: [&str; 5] = ["trace", "debug", "info", "warn", "error"];
const SSL_MODES: [&str; 4] = ["require", "allow", "prefer", "verify-full"];

/// Collects every problem before failing, so one start names all of them.
struct Reader<'a> {
    lookup: &'a dyn Fn(&str) -> Option<String>,
    is_production: bool,
    invalid: Vec<String>,
    missing: Vec<String>,
}

impl Reader<'_> {
    /// An empty value counts as unset.
    fn raw(&self, name: &str) -> Option<String> {
        (self.lookup)(name).filter(|value| !value.is_empty())
    }

    fn parsed<T>(&mut self, name: &str, parse: impl Fn(&str) -> Result<T, String>) -> Option<T> {
        let value = self.raw(name)?;
        match parse(&value) {
            Ok(parsed) => Some(parsed),
            Err(expected) => {
                self.invalid.push(format!(
                    "    {name}: Expected {expected}, received \"{value}\""
                ));
                None
            }
        }
    }

    /// For a value with a default only outside production: a production run has
    /// to say it.
    fn dev_default<T>(&mut self, name: &str, value: Option<T>, dev_default: T) -> T {
        match value {
            Some(value) => value,
            None => {
                // A value that is set but failed to parse is already invalid.
                if self.is_production && self.raw(name).is_none() {
                    self.missing.push(format!(
                        "    {name}: {}",
                        if (self.lookup)(name).is_some() {
                            "Disallowed empty string"
                        } else {
                            "Missing value"
                        }
                    ));
                }
                dev_default
            }
        }
    }

    fn positive_u32(&mut self, name: &str) -> Option<u32> {
        self.parsed(name, |value| {
            javascript_integer(value)
                .and_then(|number| u32::try_from(number).ok())
                .filter(|&number| number > 0)
                .ok_or_else(|| "a whole number from 1".to_string())
        })
    }

    fn u32(&mut self, name: &str) -> Option<u32> {
        self.parsed(name, |value| {
            javascript_integer(value)
                .and_then(|number| u32::try_from(number).ok())
                .ok_or_else(|| "a non-negative integer".to_string())
        })
    }

    fn f64(&mut self, name: &str) -> Option<f64> {
        self.parsed(name, |value| {
            value
                .parse::<f64>()
                .ok()
                .filter(|number| number.is_finite())
                .ok_or_else(|| "a number".to_string())
        })
    }

    fn port(&mut self, name: &str) -> Option<u16> {
        self.parsed(name, |value| {
            javascript_integer(value)
                .and_then(|number| u16::try_from(number).ok())
                .filter(|port| *port > 0)
                .ok_or_else(|| "a port between 1 and 65535".to_string())
        })
    }

    /// The port the indexer serves metrics, health and the console on.
    fn server_port(&mut self) -> u16 {
        let metrics_port = self.port("METRICS_PORT").unwrap_or(DEFAULT_SERVER_PORT);
        self.port("ENVIO_INDEXER_PORT").unwrap_or(metrics_port)
    }

    fn bool(&mut self, name: &str) -> Option<bool> {
        self.parsed(name, |value| {
            parse_bool(value).ok_or_else(|| "true or false".to_string())
        })
    }

    fn one_of(&mut self, name: &str, allowed: &'static [&'static str]) -> Option<&'static str> {
        self.parsed(name, |value| {
            allowed
                .iter()
                .find(|candidate| **candidate == value)
                .copied()
                .ok_or_else(|| format!("one of {}", allowed.join(", ")))
        })
    }

    fn finish<T>(self, value: T) -> Result<T, String> {
        if self.invalid.is_empty() && self.missing.is_empty() {
            return Ok(value);
        }
        let line = "========================================";
        let mut output = vec![line.to_string()];
        if !self.invalid.is_empty() {
            output.push("❌ Invalid environment variables:".to_string());
            output.extend(self.invalid);
        }
        if !self.missing.is_empty() {
            output.push("💨 Missing environment variables:".to_string());
            output.extend(self.missing);
        }
        output.push(line.to_string());
        Err(output.join("\n"))
    }
}

/// An integer as JavaScript's `+value` reads one: surrounding whitespace,
/// `5000.0` and `1e3` included.
fn javascript_integer(value: &str) -> Option<i64> {
    crate::js_number::exact_integer(value.trim().parse::<f64>().ok()?)
}

pub(super) fn parse_bool(value: &str) -> Option<bool> {
    match value {
        "true" | "t" | "1" => Some(true),
        "false" | "f" | "0" => Some(false),
        _ => None,
    }
}

/// Whether a process draws the progress display: `ENVIO_TUI` when it says,
/// else only when someone is watching. Piped output, CI, coding agents
/// (`CLAUDECODE`) and terminals without ANSI support (`TERM=dumb`) aren't.
pub(super) fn shows_progress_display(
    explicit: Option<bool>,
    lookup: &dyn Fn(&str) -> Option<String>,
    terminal: &Terminal,
) -> bool {
    explicit.unwrap_or_else(|| {
        terminal.stdout_is_tty
            && lookup("CLAUDECODE").is_none()
            && lookup("CI").is_none()
            && lookup("TERM").as_deref() != Some("dumb")
    })
}

fn aggregate_entities(value: &str) -> Result<Vec<String>, String> {
    const EXPECTED: &str = "an array of entities in the JSON format";
    if let Ok(entities) = serde_json::from_str::<Vec<String>>(value) {
        return Ok(entities);
    }
    // Hosted Service can't put commas in an environment variable, so it joins
    // the entities with `&` instead.
    let entities: Vec<String> = value.split('&').map(str::to_string).collect();
    if entities.len() < 2 {
        return Err(EXPECTED.to_string());
    }
    Ok(entities)
}

const DEFAULT_SERVER_PORT: u16 = 9898;

/// The port the indexer serves on, read the way the indexer reads it, for a
/// command that talks to a running indexer.
pub(crate) fn server_port(lookup: &dyn Fn(&str) -> Option<String>) -> Result<u16, String> {
    let mut env = Reader {
        lookup,
        is_production: false,
        invalid: vec![],
        missing: vec![],
    };
    let port = env.server_port();
    env.finish(port)
}

impl RunSettings {
    /// Every variable the indexer runtime uses, read off the process and
    /// validated once.
    pub(crate) fn from_process() -> Result<Self, String> {
        use std::io::IsTerminal;
        Self::read(
            &super::env::var,
            Terminal {
                stdout_is_tty: std::io::stdout().is_terminal(),
            },
        )
    }

    pub(crate) fn read(
        lookup: &dyn Fn(&str) -> Option<String>,
        terminal: Terminal,
    ) -> Result<Self, String> {
        let mut env = Reader {
            lookup,
            is_production: lookup("NODE_ENV").as_deref() == Some("production"),
            invalid: vec![],
            missing: vec![],
        };

        let max_partition_size = env.u32("MAX_PARTITION_SIZE").unwrap_or(5_000);

        let server_port = env.server_port();

        let tui = shows_progress_display(env.bool("ENVIO_TUI"), lookup, &terminal);

        let hyper_sync = HyperSyncSettings {
            client_timeout_millis: env
                .u32("ENVIO_HYPERSYNC_CLIENT_TIMEOUT_MILLIS")
                .unwrap_or(120_000),
            serialization_format: env
                .one_of(
                    "ENVIO_HYPERSYNC_CLIENT_SERIALIZATION_FORMAT",
                    &["Json", "CapnProto"],
                )
                .unwrap_or("CapnProto"),
            enable_query_caching: env
                .bool("ENVIO_HYPERSYNC_CLIENT_ENABLE_QUERY_CACHING")
                .unwrap_or(true),
            log_filter: {
                let level = env
                    .one_of("ENVIO_HYPERSYNC_LOG_LEVEL", &HYPERSYNC_LOG_LEVELS)
                    .unwrap_or("info");
                env.raw("RUST_LOG").unwrap_or_else(|| level.to_string())
            },
        };

        let rpc_sync = RpcSyncSettings {
            initial_block_interval: env.u32("ENVIO_RPC_INITIAL_BLOCK_INTERVAL"),
            backoff_multiplicative: env.f64("ENVIO_RPC_BACKOFF_MULTIPLICATIVE"),
            acceleration_additive: env.u32("ENVIO_RPC_ACCELERATION_ADDITIVE"),
            interval_ceiling: env.u32("ENVIO_RPC_INTERVAL_CEILING"),
        };

        let logger = LoggerSettings {
            // Checked by the Rust logger, which knows what each value means.
            strategy: env
                .raw("LOG_STRATEGY")
                .unwrap_or_else(|| "console-pretty".to_string()),
            file: env
                .raw("LOG_FILE")
                .unwrap_or_else(|| "logs/envio.log".to_string()),
            level: env.one_of("LOG_LEVEL", &LOG_LEVELS),
            file_level: env.one_of("FILE_LOG_LEVEL", &LOG_LEVELS).unwrap_or("trace"),
        };

        let db = {
            let host = env.raw("ENVIO_PG_HOST");
            let port = env.port("ENVIO_PG_PORT");
            let user = env.raw("ENVIO_PG_USER");
            let database = env.raw("ENVIO_PG_DATABASE");
            let ssl_mode = env.parsed("ENVIO_PG_SSL_MODE", |value| match parse_bool(value) {
                Some(true) => Ok("true"),
                Some(false) => Ok("false"),
                None => SSL_MODES
                    .iter()
                    .find(|mode| **mode == value)
                    .copied()
                    .ok_or_else(|| format!("true, false or one of {}", SSL_MODES.join(", "))),
            });
            DbSettings {
                host: env.dev_default("ENVIO_PG_HOST", host, "localhost".to_string()),
                port: env.dev_default("ENVIO_PG_PORT", port, 5433),
                user: env.dev_default("ENVIO_PG_USER", user, "postgres".to_string()),
                password: env
                    .raw("ENVIO_PG_PASSWORD")
                    .or_else(|| env.raw("ENVIO_POSTGRES_PASSWORD"))
                    .unwrap_or_else(|| "testing".to_string()),
                database: env.dev_default("ENVIO_PG_DATABASE", database, "envio-dev".to_string()),
                schema: env
                    .raw("ENVIO_PG_SCHEMA")
                    .or_else(|| env.raw("ENVIO_PG_PUBLIC_SCHEMA"))
                    .unwrap_or_else(|| "public".to_string()),
                ssl_mode: env.dev_default("ENVIO_PG_SSL_MODE", ssl_mode, "false"),
                // Enough for a write beside the handlers' reads.
                max_connections: env.u32("ENVIO_PG_MAX_CONNECTIONS").unwrap_or(2),
            }
        };

        let click_house = ClickHouseSettings {
            host: env.raw("ENVIO_CLICKHOUSE_HOST"),
            database: env.raw("ENVIO_CLICKHOUSE_DATABASE"),
            username: env.raw("ENVIO_CLICKHOUSE_USERNAME"),
            password: lookup("ENVIO_CLICKHOUSE_PASSWORD"),
            replicated: env
                .parsed("ENVIO_CLICKHOUSE_REPLICATED", |value| match value {
                    "true" => Ok(true),
                    _ => Err("\"true\", the only accepted value".to_string()),
                })
                .unwrap_or(false),
            database_engine: env.raw("ENVIO_CLICKHOUSE_DATABASE_ENGINE"),
        };

        let hasura = {
            // An indexer run without Hasura credentials, like the Hosted
            // Service's, turns it off.
            let enabled = env.bool("ENVIO_HASURA").unwrap_or(true);
            let response_limit = match env.u32("ENVIO_HASURA_RESPONSE_LIMIT") {
                Some(limit) => Some(limit),
                None => env.u32("HASURA_RESPONSE_LIMIT"),
            };
            let graphql_endpoint = env.raw("HASURA_GRAPHQL_ENDPOINT");
            let graphql_endpoint = env.dev_default(
                "HASURA_GRAPHQL_ENDPOINT",
                graphql_endpoint,
                "http://localhost:8080/v1/metadata".to_string(),
            );
            let role = env.raw("HASURA_GRAPHQL_ROLE");
            let secret = env.raw("HASURA_GRAPHQL_ADMIN_SECRET");
            HasuraSettings {
                enabled,
                response_limit,
                graphql_endpoint,
                role: env.dev_default("HASURA_GRAPHQL_ROLE", role, "admin".to_string()),
                secret: env.dev_default(
                    "HASURA_GRAPHQL_ADMIN_SECRET",
                    secret,
                    "testing".to_string(),
                ),
                aggregate_entities: env
                    .parsed("ENVIO_HASURA_PUBLIC_AGGREGATE", aggregate_entities)
                    .unwrap_or_default(),
            }
        };

        let throttle = {
            let chain_metadata = env.u32("ENVIO_THROTTLE_CHAIN_METADATA_INTERVAL_MILLIS");
            let prune_stale_data = env.u32("ENVIO_THROTTLE_PRUNE_STALE_DATA_INTERVAL_MILLIS");
            ThrottleSettings {
                chain_metadata_interval_millis: env.dev_default(
                    "ENVIO_THROTTLE_CHAIN_METADATA_INTERVAL_MILLIS",
                    chain_metadata,
                    500,
                ),
                prune_stale_data_interval_millis: env.dev_default(
                    "ENVIO_THROTTLE_PRUNE_STALE_DATA_INTERVAL_MILLIS",
                    prune_stale_data,
                    30_000,
                ),
            }
        };

        let value = RunSettings {
            command: RunCommand::Start,
            isolated_chains: None,
            project_flags: String::new(),
            handler_threads: env.u32("ENVIO_DEV_HANDLER_THREADS"),
            max_handler_threads: env
                .positive_u32("ENVIO_EXPERIMENTAL_MAX_HANDLER_THREADS")
                .unwrap_or(MAX_HANDLER_THREADS),
            memory_limit_mb: env.u32("ENVIO_DEV_MEMORY_LIMIT_MB"),
            indexing_max_buffer_size: env.u32("ENVIO_INDEXING_MAX_BUFFER_SIZE").unwrap_or(300_000),
            max_partition_size,
            client_filter_address_threshold: env
                .u32("ENVIO_CLIENT_FILTER_ADDRESS_THRESHOLD")
                .unwrap_or_else(|| {
                    (i64::from(max_partition_size) * MAX_CHAIN_CONCURRENCY / 5)
                        .try_into()
                        .unwrap_or(u32::MAX)
                }),
            in_memory_objects_target: env.u32("ENVIO_IN_MEMORY_OBJECTS_TARGET").unwrap_or(100_000),
            reorg_threshold_ready_tolerance: 100,
            server_port,
            tui,
            envio_app_url: env
                .raw("ENVIO_APP")
                .unwrap_or_else(|| "https://envio.dev".to_string()),
            envio_api_token: env.raw("ENVIO_API_TOKEN"),
            hyper_sync,
            rpc_sync,
            logger,
            db,
            click_house,
            hasura,
            throttle,
        };
        env.finish(value)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn read(vars: &[(&str, &str)]) -> Result<RunSettings, String> {
        let vars: HashMap<String, String> = vars
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect();
        RunSettings::read(
            &|name| vars.get(name).cloned(),
            Terminal {
                stdout_is_tty: true,
            },
        )
    }

    #[test]
    fn an_empty_environment_reads_as_the_dev_defaults() {
        assert_eq!(
            read(&[]).unwrap(),
            RunSettings {
                command: RunCommand::Start,
                isolated_chains: None,
                project_flags: String::new(),
                handler_threads: None,
                max_handler_threads: 4,
                memory_limit_mb: None,
                indexing_max_buffer_size: 300_000,
                max_partition_size: 5_000,
                client_filter_address_threshold: 100_000,
                in_memory_objects_target: 100_000,
                reorg_threshold_ready_tolerance: 100,
                server_port: 9898,
                tui: true,
                envio_app_url: "https://envio.dev".to_string(),
                envio_api_token: None,
                hyper_sync: HyperSyncSettings {
                    client_timeout_millis: 120_000,
                    serialization_format: "CapnProto",
                    enable_query_caching: true,
                    log_filter: "info".to_string(),
                },
                rpc_sync: RpcSyncSettings::default(),
                logger: LoggerSettings {
                    strategy: "console-pretty".to_string(),
                    file: "logs/envio.log".to_string(),
                    level: None,
                    file_level: "trace",
                },
                db: DbSettings {
                    host: "localhost".to_string(),
                    port: 5433,
                    user: "postgres".to_string(),
                    password: "testing".to_string(),
                    database: "envio-dev".to_string(),
                    schema: "public".to_string(),
                    ssl_mode: "false",
                    max_connections: 2,
                },
                click_house: ClickHouseSettings::default(),
                hasura: HasuraSettings {
                    enabled: true,
                    response_limit: None,
                    graphql_endpoint: "http://localhost:8080/v1/metadata".to_string(),
                    role: "admin".to_string(),
                    secret: "testing".to_string(),
                    aggregate_entities: vec![],
                },
                throttle: ThrottleSettings {
                    chain_metadata_interval_millis: 500,
                    prune_stale_data_interval_millis: 30_000,
                },
            }
        );
    }

    #[test]
    fn a_variable_falls_back_to_its_older_name() {
        let env = read(&[
            ("METRICS_PORT", "9000"),
            ("ENVIO_POSTGRES_PASSWORD", "old"),
            ("ENVIO_PG_PUBLIC_SCHEMA", "indexer"),
            ("HASURA_RESPONSE_LIMIT", "50"),
            ("ENVIO_PG_PASSWORD", ""),
        ])
        .unwrap();
        assert_eq!(
            (
                env.server_port,
                env.db.password,
                env.db.schema,
                env.hasura.response_limit
            ),
            (9000, "old".to_string(), "indexer".to_string(), Some(50))
        );
    }

    // The values the JavaScript reader this replaced took: a number is anything
    // `+value` reads as an integer, and the SSL mode's booleans take the same
    // spellings as every other boolean.
    #[test]
    fn a_number_reads_as_javascript_reads_it() {
        let env = read(&[
            ("MAX_PARTITION_SIZE", " 2000 "),
            ("ENVIO_IN_MEMORY_OBJECTS_TARGET", "5000.0"),
            ("ENVIO_INDEXING_MAX_BUFFER_SIZE", "1e3"),
            ("ENVIO_PG_PORT", "5432.0"),
            ("ENVIO_PG_SSL_MODE", "1"),
        ])
        .unwrap();
        assert_eq!(
            (
                env.max_partition_size,
                env.in_memory_objects_target,
                env.indexing_max_buffer_size,
                env.db.port,
                env.db.ssl_mode,
            ),
            (2000, 5000, 1000, 5432, "true")
        );
    }

    #[test]
    fn the_client_filter_threshold_follows_the_partition_size_unless_set() {
        let threshold_of =
            |vars: &[(&str, &str)]| read(vars).unwrap().client_filter_address_threshold;
        assert_eq!(
            (
                threshold_of(&[("MAX_PARTITION_SIZE", "2000")]),
                threshold_of(&[
                    ("MAX_PARTITION_SIZE", "2000"),
                    ("ENVIO_CLIENT_FILTER_ADDRESS_THRESHOLD", "7")
                ]),
            ),
            (40_000, 7)
        );
    }

    #[test]
    fn a_fraction_or_a_negative_is_not_a_count() {
        assert_eq!(
            read(&[
                ("MAX_PARTITION_SIZE", "1.5"),
                ("ENVIO_PG_MAX_CONNECTIONS", "-1")
            ])
            .unwrap_err(),
            "========================================
❌ Invalid environment variables:
    MAX_PARTITION_SIZE: Expected a non-negative integer, received \"1.5\"
    ENVIO_PG_MAX_CONNECTIONS: Expected a non-negative integer, received \"-1\"
========================================"
        );
    }

    #[test]
    fn a_production_run_names_every_setting_it_has_no_default_for() {
        assert_eq!(
            read(&[
                ("NODE_ENV", "production"),
                ("ENVIO_PG_HOST", ""),
                ("ENVIO_PG_PORT", "70000"),
                ("ENVIO_TUI", "maybe"),
            ])
            .unwrap_err(),
            "========================================
❌ Invalid environment variables:
    ENVIO_TUI: Expected true or false, received \"maybe\"
    ENVIO_PG_PORT: Expected a port between 1 and 65535, received \"70000\"
💨 Missing environment variables:
    ENVIO_PG_HOST: Disallowed empty string
    ENVIO_PG_USER: Missing value
    ENVIO_PG_DATABASE: Missing value
    ENVIO_PG_SSL_MODE: Missing value
    HASURA_GRAPHQL_ENDPOINT: Missing value
    HASURA_GRAPHQL_ROLE: Missing value
    HASURA_GRAPHQL_ADMIN_SECRET: Missing value
    ENVIO_THROTTLE_CHAIN_METADATA_INTERVAL_MILLIS: Missing value
    ENVIO_THROTTLE_PRUNE_STALE_DATA_INTERVAL_MILLIS: Missing value
========================================"
        );
    }

    #[test]
    fn the_progress_display_follows_the_terminal_unless_asked() {
        let tui = |vars: &[(&str, &str)], stdout_is_tty| {
            let vars: HashMap<String, String> = vars
                .iter()
                .map(|(name, value)| (name.to_string(), value.to_string()))
                .collect();
            RunSettings::read(&|name| vars.get(name).cloned(), Terminal { stdout_is_tty })
                .unwrap()
                .tui
        };
        assert_eq!(
            [
                tui(&[], true),
                tui(&[], false),
                tui(&[("CI", "1")], true),
                tui(&[("TERM", "dumb")], true),
                tui(&[("CI", "1"), ("ENVIO_TUI", "true")], false),
                tui(&[("ENVIO_TUI", "0")], true),
            ],
            [true, false, false, false, true, false]
        );
    }

    #[test]
    fn hasura_aggregate_entities_take_json_or_an_ampersand_list() {
        assert_eq!(
            [
                aggregate_entities(r#"["A","B"]"#),
                aggregate_entities("A&B"),
                aggregate_entities("A"),
            ],
            [
                Ok(vec!["A".to_string(), "B".to_string()]),
                Ok(vec!["A".to_string(), "B".to_string()]),
                Err("an array of entities in the JSON format".to_string()),
            ]
        );
    }
}
