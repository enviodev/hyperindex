//! What only tests call on an indexer: a run makes its own indexer in Rust,
//! releases realtime and reads its worker snapshot there too.

use napi::Env;
use napi::bindgen_prelude::{Function, Promise};
use napi_derive::napi;

use super::*;
use crate::indexer::metrics::HostReport;

/// The indexer of the chains `config` declares, kept in the stores the
/// environment names: connects them, makes them fit the config, and resumes
/// where each chain starts. What reads the head of a chain whose
/// `start_block` is `latest`: the sources config.yaml names, or a test's
/// `scriptedSources` for it, in their place. Logs through
/// `logger`, with `boundFieldsJson` as the JavaScript logger binds them.
#[napi(namespace = "testing", ts_return_type = "Promise<Indexer>")]
pub(crate) fn make_indexer<'env>(
    env: &'env Env,
    config: &config::RunConfigHandle,
    options: MakeOptions,
    scripted_sources: Vec<&ScriptedSource>,
    logger: &Logger,
    bound_fields_json: Vec<String>,
    clock: &ClockHandle,
) -> napi::Result<PromiseRaw<'env, Indexer>> {
    let started = Indexer::prepare(
        *env,
        config.inner.clone(),
        options,
        scripted_sources_by_chain(&scripted_sources),
        logger.bind(bound_fields_json),
        clock,
    )?;
    env.spawn_future_with_callback(started, |env, indexer| {
        // A supervisor's run starts once it is made.
        indexer.start_supervising(*env);
        Ok(indexer)
    })
}

/// The indexer of `config`'s entities kept in the stores the environment
/// names, made only for its storage: it runs no chain. Without `config`
/// it keeps no entities, in Postgres alone.
#[napi(namespace = "testing")]
pub(crate) fn open_indexer(
    config: Option<&config::RunConfigHandle>,
    overrides: Option<StorageOverrides>,
    logger: &Logger,
    bound_fields_json: Vec<String>,
) -> napi::Result<Indexer> {
    let overrides = overrides.unwrap_or_default();
    let (options, schema) = match config {
        Some(config) => (
            StorageOptions::of(
                &config.inner.settings,
                Some(&config.inner.startup),
                overrides,
            ),
            config.inner.schema.clone(),
        ),
        None => (
            RunSettings::from_process()
                .and_then(|settings| StorageOptions::of(&settings, None, overrides)),
            Arc::new(crate::storage::schema::Schema::empty(
                crate::config_parsing::indexer_config::ChainIdMode::Int32,
            )),
        ),
    };
    let options = options.map_err(napi::Error::from_reason)?;
    let storage = StorageHandle::connect(options, schema, logger.bind(bound_fields_json))?;
    Ok(Indexer {
        staging: Staging::new(storage.inner.schema.clone()),
        memory: None,
        storage_hook: Mutex::default(),
        storage: Some(storage),
        chains: IndexerChains::None,
        readings: Readings::new(),
        server: None,
        draws_progress: false,
        display_logger: Mutex::new(None),
    })
}

/// The supervisor's go-ahead to `indexer`'s run: every chain reached the
/// head.
#[napi(namespace = "testing")]
pub(crate) fn release_realtime(env: Env, indexer: &Indexer) -> napi::Result<()> {
    indexer.release_realtime(env)
}

/// Writes `indexer`'s chain metadata without waiting out its throttle, as a
/// stop that drains the run would. `activity().isCommitting` says when it
/// landed.
#[napi(namespace = "testing")]
pub(crate) fn flush_chain_meta(env: Env, indexer: &Indexer) -> napi::Result<()> {
    indexer.flush_chain_meta(env)
}

/// What a split run's worker would report to its supervisor: `indexer`'s
/// snapshot with JavaScript's counters and runtime, `host`.
#[napi(namespace = "testing")]
pub(crate) fn metrics_snapshot(indexer: &Indexer, host: HostReport) -> napi::Result<String> {
    indexer.metrics_snapshot(host)
}

/// Hands every storage call the engine makes to `hook`, before it runs and
/// after, as `{operation, phase, error, ...details}`. A call waits for the
/// promise `hook` returns, and one whose start the promise rejects fails
/// with its message. Set before the start.
#[napi(namespace = "testing")]
pub(crate) fn intercept_storage(
    indexer: &Indexer,
    hook: Function<serde_json::Value, Promise<()>>,
) -> napi::Result<()> {
    let hook = hook
        .build_threadsafe_function::<serde_json::Value>()
        .callee_handled::<false>()
        .weak::<true>()
        .build()?;
    let hook = Arc::new(hook);
    let engine_hook: crate::engine::StorageHook = Arc::new(move |call| {
        let hook = hook.clone();
        Box::pin(async move {
            let mut value = call.details;
            if let serde_json::Value::Object(fields) = &mut value {
                fields.insert("operation".into(), call.operation.into());
                fields.insert("phase".into(), call.phase.into());
                fields.insert("error".into(), call.error.into());
            }
            match hook.call_async(value).await {
                Ok(promise) => promise.await.map_err(|error| error.reason.clone()),
                Err(error) => Err(error.reason.clone()),
            }
        })
    });
    *indexer.storage_hook.lock() = Some(engine_hook);
    Ok(())
}
