//! What JavaScript does for a run the CLI starts: it loads the handlers and
//! runs them, and type-checks them. Everything else about the process, from
//! the config to the exit code, is the CLI's.

use napi::bindgen_prelude::{ClassInstance, FnArgs, Function, JsObjectValue, Object, Promise};
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{Env, Status};
use napi_derive::napi;
use tokio::sync::oneshot;

use super::Indexer;
use super::config::ProjectConfig;
use crate::logger::Logger;

/// A function of the host's, called from any thread. Weak: a pending call
/// is what holds the process open, not the function.
type HostFunction<Args, Return> = ThreadsafeFunction<Args, Return, Args, Status, false, true>;

/// Work for the JavaScript thread, with the `Env` it runs under.
type JsThreadJob = Box<dyn FnOnce(Env) + Send>;

/// How `startIndexer` runs the indexer it is handed.
#[napi(object)]
pub(crate) struct StartIndexerOptions {
    /// Waits for the run before entering the reorg threshold or switching to
    /// realtime: a split run's worker, until its supervisor releases it.
    pub hold_realtime: bool,
}

/// One process of a split run: the chains it drives and its share of the
/// run's connection budget.
#[napi(object)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PlannedWorker {
    pub chain_ids: Vec<i64>,
    pub max_connections: u32,
}

/// How `supervise` runs a split run.
#[napi(object)]
pub(crate) struct SuperviseOptions {
    pub workers: Vec<PlannedWorker>,
    pub reset: bool,
    /// Set over the supervisor's environment in every worker's.
    pub env: std::collections::HashMap<String, String>,
}

/// What the host was handed, with the functions it calls JavaScript back on.
pub(crate) struct Host {
    /// The process's logger, which JavaScript logs through too.
    pub(crate) logger: Logger,
    load: HostFunction<ProjectConfig, bool>,
    type_check: HostFunction<(), Promise<bool>>,
    start_indexer: HostFunction<FnArgs<(Indexer, StartIndexerOptions)>, Promise<bool>>,
    supervise: HostFunction<SuperviseOptions, Promise<bool>>,
    js_thread: ThreadsafeFunction<JsThreadJob, (), (), Status, false, true>,
}

/// A host function that failed before it could report: it reports what it
/// can't do itself, so this is JavaScript failing in a way nothing logged.
fn host_call_failed(name: &str, error: &napi::Error) -> napi::Error {
    napi::Error::from_reason(format!("The `{name}` host call failed: {}", error.reason))
}

impl Host {
    /// Reads `host`, the object `runCli` was called with. On the JavaScript
    /// thread.
    pub(crate) fn of(env: Env, host: &Object) -> napi::Result<Host> {
        let logger = host.get_named_property_unchecked::<ClassInstance<Logger>>("logger")?;
        let logger = Logger::clone(&logger);
        let run_on_js_thread = env
            .create_function_from_closure::<(), (), _>("runOnJsThread", |_| Ok(()))?
            .build_threadsafe_function::<JsThreadJob>()
            .callee_handled::<false>()
            .weak::<true>()
            .build_callback(|context| {
                (context.value)(context.env);
                Ok(())
            })?;
        Ok(Host {
            logger,
            load: function(host, "load")?,
            type_check: function(host, "typeCheck")?,
            start_indexer: function(host, "startIndexer")?,
            supervise: function(host, "supervise")?,
            js_thread: run_on_js_thread,
        })
    }

    /// Makes `config` the process's: JavaScript reads it from here on. False
    /// when JavaScript can't run the project, which it has logged.
    pub(crate) async fn load(&self, config: ProjectConfig) -> napi::Result<bool> {
        self.load
            .call_async(config)
            .await
            .map_err(|error| host_call_failed("load", &error))
    }

    /// Type-checks the project's handlers. False when they don't pass, which
    /// JavaScript has logged.
    pub(crate) async fn type_check(&self) -> napi::Result<bool> {
        self.type_check
            .call_async(())
            .await
            .map_err(|error| host_call_failed("typeCheck", &error))?
            .await
            .map_err(|error| host_call_failed("typeCheck", &error))
    }

    /// Loads the handlers and runs `indexer` from where it resumed. Settles
    /// when the run ends: true once it has finished, false when it failed,
    /// which JavaScript has logged. A run that keeps going never settles.
    pub(crate) async fn start_indexer(
        &self,
        indexer: Indexer,
        options: StartIndexerOptions,
    ) -> napi::Result<bool> {
        self.start_indexer
            .call_async(FnArgs::from((indexer, options)))
            .await
            .map_err(|error| host_call_failed("startIndexer", &error))?
            .await
            .map_err(|error| host_call_failed("startIndexer", &error))
    }

    /// Runs a split run's workers. Settles as `start_indexer` does.
    pub(crate) async fn supervise(&self, options: SuperviseOptions) -> napi::Result<bool> {
        self.supervise
            .call_async(options)
            .await
            .map_err(|error| host_call_failed("supervise", &error))?
            .await
            .map_err(|error| host_call_failed("supervise", &error))
    }

    /// Runs `job` on the JavaScript thread, for what needs its `Env`.
    pub(crate) async fn on_js_thread<Output: Send + 'static>(
        &self,
        job: impl FnOnce(Env) -> Output + Send + 'static,
    ) -> napi::Result<Output> {
        let (sender, receiver) = oneshot::channel();
        let status = self.js_thread.call(
            Box::new(move |env| {
                let _ = sender.send(job(env));
            }),
            ThreadsafeFunctionCallMode::NonBlocking,
        );
        if status != Status::Ok {
            return Err(napi::Error::from_reason(format!(
                "Failed to reach the JavaScript thread: {status}"
            )));
        }
        receiver.await.map_err(|_| {
            napi::Error::from_reason("The JavaScript thread dropped work it was handed.")
        })
    }
}

fn function<Args: napi::bindgen_prelude::JsValuesTupleIntoVec + 'static, Return>(
    host: &Object,
    name: &str,
) -> napi::Result<HostFunction<Args, Return>>
where
    Return: napi::bindgen_prelude::FromNapiValue + 'static,
{
    host.get_named_property_unchecked::<Function<Args, Return>>(name)?
        .build_threadsafe_function::<Args>()
        .callee_handled::<false>()
        .weak::<true>()
        .build()
}
