//! A run split across processes: which chains each worker drives and with how
//! much of the run's budgets, and the supervisor that forks the workers, passes
//! their output on, holds them at the head until the whole run is there, and
//! takes the group down when one of them fails or the run is asked to stop.
//!
//! A worker talks to its supervisor over one end of a Unix socket pair, which
//! it inherits as descriptor `WORKER_CHANNEL_FD`, one JSON message per line:
//! `snapshot` from the worker, `release-realtime` from the supervisor. The
//! pair has no path, so nothing else on the machine can reach it, and each
//! side sees the other go the moment its process ends.

use std::collections::HashMap;
use std::os::fd::{AsFd, AsRawFd, BorrowedFd, RawFd};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::net::unix::OwnedWriteHalf;
use tokio::sync::{mpsc, oneshot};

use super::config::RunConfig;
use crate::clock::ClockHandle;
use crate::config_parsing::process_env::forked_environment;
use crate::config_parsing::run_settings::{ClickHouseSettings, RunCommand, RunSettings};
use crate::logger::{BoundLogger, Level};
use crate::storage::types::Sequence;

/// Every worker needs enough connections to read and write without
/// serializing on a single one, so the budget buys workers two at a time.
const MIN_CONNECTIONS_PER_WORKER: u32 = 2;

/// Most processes a run is split into, however much budget it is given. A
/// worker is a whole Node process with its own heap, handler modules and
/// source clients, and however many of them a run has, they share one
/// machine. Past this a raised budget widens the workers' pools rather than
/// adding workers.
const MAX_WORKERS: u32 = 4;

/// The descriptor a worker finds its end of the supervisor's socket pair on,
/// the first one past stdio, as Node's own IPC channel is placed.
pub(crate) const WORKER_CHANNEL_FD: RawFd = 3;

/// One process of a split run: the chains it drives and its share of the
/// run's connection budget.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PlannedWorker {
    pub(crate) chain_ids: Vec<i64>,
    pub(crate) max_connections: u32,
}

/// How to spend a connection budget on the chains a run indexes. `None` keeps
/// the run in one process.
///
/// Chains are dealt in config order and the direction reverses each pass, so
/// the first chains lead different workers and the worker that took the first
/// picks up the last. How much work a chain has is the contracts' to decide,
/// so config order is the only ranking the run can be given: listing chains
/// busiest-first in config.yaml is what balances the layout.
fn plan(chain_ids: &[i64], max_connections: u32) -> Option<Vec<PlannedWorker>> {
    let worker_count = u32::try_from(chain_ids.len())
        .unwrap_or(u32::MAX)
        .min(max_connections / MIN_CONNECTIONS_PER_WORKER)
        .min(MAX_WORKERS);
    if worker_count < 2 {
        return None;
    }
    // The remainder is handed out one connection at a time rather than left
    // unspent, so a budget with slack widens the earliest workers' pools.
    let even_share = max_connections / worker_count;
    let remainder = max_connections % worker_count;
    let worker_of_deal = |deal_index: u32| {
        let position = deal_index % worker_count;
        let is_reverse_pass = (deal_index / worker_count) % 2 == 1;
        if is_reverse_pass {
            worker_count - 1 - position
        } else {
            position
        }
    };
    Some(
        (0..worker_count)
            .map(|worker_index| PlannedWorker {
                chain_ids: (0..)
                    .zip(chain_ids)
                    .filter(|&(deal_index, _)| worker_of_deal(deal_index) == worker_index)
                    .map(|(_, &chain_id)| chain_id)
                    .collect(),
                max_connections: even_share + u32::from(worker_index < remainder),
            })
            .collect(),
    )
}

/// Whether this run splits, and how. A schema that shares entities across
/// chains can't be split: workers each advance their own checkpoint sequence,
/// which only holds while no entity has rows another chain can reach. A run
/// that is already one chain's process doesn't split again: whoever started
/// it owns the layout.
pub(crate) fn plan_for_run(config: &RunConfig) -> Option<Vec<PlannedWorker>> {
    if config.startup.isolated || config.schema.sequence != Sequence::PerChain {
        return None;
    }
    let chain_ids: Vec<i64> = config.startup.chains.iter().map(|chain| chain.id).collect();
    plan(&chain_ids, config.settings.db.max_connections)
}

/// What a supervisor tells the process it forks, in `ENVIO_INTERNAL_WORKER`:
/// settled before the process starts, and needed before it can load its own
/// config.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkerSettings {
    pub(crate) chain_ids: Vec<i64>,
    /// The chains this worker drives may reach the head while chains in
    /// another process are still backfilling, and an indexer goes realtime as
    /// a whole or not at all. Cleared by the supervisor's `release-realtime`.
    pub(crate) hold_realtime: bool,
    /// Which command the run was started by. A worker re-parses the project's
    /// files, which say nothing about that, so it can only be told, and a
    /// worker that took a dev run for a plain one would exit at its end block
    /// and leave the console it was still serving with a chain missing.
    pub(crate) command: RunCommand,
    /// The flags the run was started with, which a worker's refusal repeats in
    /// the command it tells the user to run.
    pub(crate) project_flags: String,
    /// The config file, relative to the project root the worker starts in.
    pub(crate) config_path: String,
    /// The worker's slice of the run's connection budget, which the pool it
    /// opens is capped to.
    pub(crate) max_connections: u32,
    /// The worker's share of the run's memory budgets.
    pub(crate) indexing_max_buffer_size: u32,
    pub(crate) in_memory_objects_target: u32,
    /// The supervisor's: `envio dev` sets its own over the environment.
    pub(crate) click_house: ClickHouseSettings,
}

impl WorkerSettings {
    /// What the supervisor set in `ENVIO_INTERNAL_WORKER`.
    pub(crate) fn parse(json: &str) -> serde_json::Result<WorkerSettings> {
        serde_json::from_str(json)
    }

    /// Makes `settings`, its own environment's, the ones this worker runs
    /// with: the run's command and flags, its chains, its slices of the run's budgets
    /// and the supervisor's ClickHouse.
    pub(crate) fn apply_to(&self, settings: &mut RunSettings) {
        settings.command = self.command;
        settings.project_flags.clone_from(&self.project_flags);
        settings.isolated_chains = Some(self.chain_ids.clone());
        settings.hold_realtime = self.hold_realtime;
        settings.indexing_max_buffer_size = self.indexing_max_buffer_size;
        settings.in_memory_objects_target = self.in_memory_objects_target;
        settings.db.max_connections = self.max_connections;
        settings.click_house = self.click_house.clone();
    }
}

/// What a worker tells its supervisor, one message per line.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub(crate) enum WorkerMessage {
    /// `snapshot` is the worker's readings with its host's counters, which only the
    /// supervisor's indexer reads. Whether the worker has arrived at the head
    /// rides beside it, since that is what the supervisor decides on.
    #[serde(rename_all = "camelCase")]
    Snapshot {
        snapshot: String,
        has_arrived_at_head: bool,
    },
}

/// What a supervisor tells a worker, one message per line.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub(crate) enum SupervisorMessage {
    /// Every chain in the run has reached the head, so the worker may enter
    /// the reorg threshold and switch to realtime with the rest of them.
    ReleaseRealtime,
}

/// A message as the line it travels as.
pub(crate) fn message_line(message: &impl Serialize) -> String {
    let mut line = serde_json::to_string(message).unwrap_or_default();
    line.push('\n');
    line
}

/// How a worker process starts: the program and the arguments the supervisor
/// itself was started with, so a worker is the same program as its supervisor
/// however the package was installed.
#[derive(Clone, Debug)]
pub(crate) struct Entry {
    pub(crate) program: PathBuf,
    pub(crate) args: Vec<String>,
}

/// What every worker of one run is forked with.
pub(crate) struct ForkSettings {
    /// Whether the workers wait for the run before going realtime. False when
    /// every chain resumed already caught up: there is nothing left to wait
    /// for, and a barrier nobody can open would hold the run forever.
    pub(crate) hold_realtime: bool,
    pub(crate) config_path: String,
    /// The run's settings: each worker gets its command, a share of its
    /// budgets, a log file next to its own, and its ClickHouse.
    pub(crate) run_settings: Arc<RunSettings>,
    /// A run that draws a display reads its workers' output instead of
    /// letting them write to the terminal behind the frame's back.
    pub(crate) pipe_output: bool,
}

/// Workers append to files of their own: several processes appending to one
/// file can tear a long write apart.
fn worker_log_file_path(worker_index: usize, path: &str) -> String {
    let suffix = format!(".worker-{worker_index}");
    // A dot in a directory name isn't an extension, and a path with no dot at
    // all has none either: `./logs/envio` takes the suffix at the end.
    match path.rfind('.') {
        Some(dot) if path.rfind('/').is_none_or(|slash| dot > slash) => {
            format!("{}{suffix}{}", &path[..dot], &path[dot..])
        }
        Some(_) | None => format!("{path}{suffix}"),
    }
}

/// A worker's share of one of the run's memory budgets. Both are the whole
/// indexer's rather than one process's, so workers that each took the whole
/// of one would hold as many times the memory as the run happened to have
/// workers. A budget smaller than the run has workers still leaves each one
/// something to hold.
fn memory_share(budget: u32, worker_count: usize) -> u32 {
    (budget / u32::try_from(worker_count).unwrap_or(u32::MAX).max(1)).max(1)
}

/// The workers' chains, as a worker's runtime samples are labelled.
pub(crate) fn worker_name(worker: &PlannedWorker) -> String {
    worker
        .chain_ids
        .iter()
        .map(i64::to_string)
        .collect::<Vec<_>>()
        .join(";")
}

fn label(worker: &PlannedWorker) -> String {
    format!("[chain {}]", worker_name(worker))
}

/// Which of a worker's streams a line came from. Each keeps the one it was
/// written to, so a worker's errors stay on stderr for whoever is redirecting
/// it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Stream {
    Stdout,
    Stderr,
}

/// Where a piped worker's lines go.
pub(crate) type OnOutput = Arc<dyn Fn(Stream, String) + Send + Sync>;

/// A worker's lines, already written by its logger, passed on as they are,
/// above the display.
pub(crate) fn print_output() -> OnOutput {
    Arc::new(|stream, line| match stream {
        Stream::Stdout => crate::logger::write_stdout_line(&line),
        Stream::Stderr => crate::logger::write_stderr_line(&line),
    })
}

/// How a group ended. `Finished` is every worker exiting cleanly on its own,
/// which is what indexing to every end block looks like.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    Finished,
    Stopped,
}

/// A worker ended in a way the supervisor didn't ask for, and the rest were
/// taken down.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct WorkerFailed;

impl WorkerFailed {
    pub(crate) const MESSAGE: &str =
        "An indexer process exited with a failure. Stopped the others.";
}

/// How one worker's ending reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ending {
    /// On its own terms, or because the supervisor asked.
    Expected,
    /// Asked to stop by someone other than the supervisor. A process manager
    /// that signals a whole group reaches the workers itself, so a worker can
    /// be told before the supervisor has decided what the signal meant.
    Stopping,
    Failed,
}

/// A worker that stops on a signal is being stopped, not failing: `systemctl
/// stop` on a unit with the default `KillMode=control-group` sends SIGTERM to
/// every process in it, so the workers get it directly and exit on it. Reading
/// that as a failure would fail every clean shutdown under systemd.
///
/// The kernel's out-of-memory killer sends SIGKILL, which stays a failure, as
/// does every non-zero exit of a worker the supervisor didn't ask to stop.
///
/// Once the supervisor is stopping, though, every exit reads as expected and
/// the run exits 0: a worker that crashes on its way down is indistinguishable
/// from one that took the SIGTERM, and a stop that reported a failure would
/// fail every restart the crash happened to race.
fn classify_exit(code: Option<i32>, signal: Option<i32>, stopping: bool) -> Ending {
    match (stopping, code, signal) {
        (true, _, _) | (_, Some(0), _) => Ending::Expected,
        (_, _, Some(libc::SIGTERM)) => Ending::Stopping,
        (false, _, _) => Ending::Failed,
    }
}

/// What a worker's tasks tell the group.
enum Event {
    Report {
        index: usize,
        snapshot: String,
        has_arrived_at_head: bool,
    },
    /// The worker's end of the socket closed: it is gone, or going.
    Disconnected { index: usize },
    /// The worker has ended, its last lines and reports passed on.
    Ended { index: usize, exit: WorkerExit },
}

enum WorkerExit {
    Status {
        code: Option<i32>,
        signal: Option<i32>,
    },
    FailedToStart(String),
    /// Its exit couldn't be read, so whether it failed is unknown.
    Lost(String),
}

/// One forked worker, as the group sees it.
struct Running {
    worker: PlannedWorker,
    /// Asks the worker's watcher to send it SIGTERM. Taken once asked.
    terminate: Option<oneshot::Sender<()>>,
    /// None once the worker's end has closed.
    connection: Option<OwnedWriteHalf>,
    /// None until it first reports.
    has_arrived_at_head: Option<bool>,
}

/// What the barrier reads off one worker.
#[derive(Clone, Copy, Debug)]
struct WorkerReading {
    /// Whether the worker's end of the socket is open.
    connected: bool,
    /// None until it first reports.
    has_arrived_at_head: Option<bool>,
}

/// Whether a run holding its workers back may let them go: every worker is
/// still there to be released, has reported, and has got as far as it can on
/// its own.
///
/// A worker that is gone leaves the run a process short, so there is nothing
/// to release it into, and its last snapshot outlives it. Its socket is what
/// says so: the worker's end closes before its exit is seen, so a process on
/// its way out still reads as running everywhere else.
fn is_run_at_head(workers: impl IntoIterator<Item = WorkerReading>) -> bool {
    let mut any = false;
    for worker in workers {
        if !(worker.connected && worker.has_arrived_at_head == Some(true)) {
            return false;
        }
        any = true;
    }
    any
}

/// The forked workers of one run, and whether their supervisor is the one
/// taking them down, which is what tells an expected exit from the rest.
pub(crate) struct Group {
    running: Vec<Running>,
    events: mpsc::UnboundedReceiver<Event>,
    stopping: bool,
    /// Whether the workers are still waiting for the run's leave to go
    /// realtime.
    holding_realtime: bool,
    logger: BoundLogger,
}

impl Group {
    /// Forks a worker per plan entry.
    pub(crate) fn fork(
        workers: &[PlannedWorker],
        entry: &Entry,
        settings: &ForkSettings,
        on_output: &OnOutput,
        logger: BoundLogger,
    ) -> std::io::Result<Group> {
        let (sender, events) = mpsc::unbounded_channel();
        let mut running = Vec::with_capacity(workers.len());
        // Every channel first: one that fails to open starts no worker,
        // rather than leaving the ones before it running with nobody to stop
        // them. Both ends are close-on-exec, so a worker inherits only the end
        // placed on its own channel descriptor.
        let channels = workers
            .iter()
            .map(|_| {
                let (supervisor_end, worker_end) = std::os::unix::net::UnixStream::pair()?;
                Ok((into_tokio(supervisor_end)?, worker_end))
            })
            .collect::<std::io::Result<Vec<_>>>()?;
        // The pretty log format colorizes on this test, and a piped worker
        // would fail it for a run the operator is watching in colour.
        let force_color =
            settings.pipe_output && std::io::IsTerminal::is_terminal(&std::io::stdout());
        for (index, (worker, (supervisor_end, worker_end))) in
            workers.iter().zip(channels).enumerate()
        {
            let worker_settings = WorkerSettings {
                chain_ids: worker.chain_ids.clone(),
                hold_realtime: settings.hold_realtime,
                command: settings.run_settings.command,
                project_flags: settings.run_settings.project_flags.clone(),
                config_path: settings.config_path.clone(),
                max_connections: worker.max_connections,
                indexing_max_buffer_size: memory_share(
                    settings.run_settings.indexing_max_buffer_size,
                    workers.len(),
                ),
                in_memory_objects_target: memory_share(
                    settings.run_settings.in_memory_objects_target,
                    workers.len(),
                ),
                click_house: settings.run_settings.click_house.clone(),
            };
            let mut overrides = HashMap::new();
            overrides.insert(
                "ENVIO_INTERNAL_WORKER".to_string(),
                serde_json::to_string(&worker_settings).unwrap_or_default(),
            );
            overrides.insert(
                "LOG_FILE".to_string(),
                worker_log_file_path(index, &settings.run_settings.logger.file),
            );
            if force_color {
                overrides.insert("FORCE_COLOR".to_string(), "1".to_string());
            }
            let output = |parent: BorrowedFd<'_>| {
                if settings.pipe_output {
                    Ok(Stdio::piped())
                } else {
                    inherit(parent)
                }
            };
            let channel = worker_end.as_raw_fd();
            let spawned = (|| {
                let mut command = tokio::process::Command::new(&entry.program);
                command
                    .args(&entry.args)
                    .env_clear()
                    .envs(forked_environment(overrides))
                    .stdin(inherit(std::io::stdin().as_fd())?)
                    .stdout(output(std::io::stdout().as_fd())?)
                    .stderr(output(std::io::stderr().as_fd())?);
                // SAFETY: runs in the forked child before exec, and calls only
                // `dup2` and `fcntl`, which are async-signal-safe.
                unsafe {
                    command.pre_exec(move || place_channel(channel));
                }
                command.spawn()
            })();
            // The worker holds its end now: the supervisor's copy would keep
            // the channel open past the worker's exit.
            drop(worker_end);
            let (reader, writer) = supervisor_end.into_split();
            let (terminate, terminated) = oneshot::channel();
            let reports = tokio::spawn(read_reports(index, reader, sender.clone()));
            tokio::spawn(watch(
                index,
                spawned,
                terminated,
                reports,
                on_output.clone(),
                sender.clone(),
            ));
            running.push(Running {
                worker: worker.clone(),
                terminate: Some(terminate),
                connection: Some(writer),
                has_arrived_at_head: None,
            });
        }
        Ok(Group {
            running,
            events,
            stopping: false,
            holding_realtime: settings.hold_realtime,
            logger,
        })
    }

    /// Takes the group down: every worker gets SIGTERM.
    fn stop(&mut self) {
        self.stopping = true;
        for running in &mut self.running {
            if let Some(terminate) = running.terminate.take() {
                let _ = terminate.send(());
            }
        }
    }

    /// Holds every worker at the head until the last of them arrives, then
    /// releases them together. Chains enter the reorg threshold and go
    /// realtime as one indexer, and in a split run only the supervisor can see
    /// when that is.
    ///
    /// Asked on every report rather than on a clock of its own: a report is
    /// the only thing that can change the answer.
    async fn release_if_at_head(&mut self) {
        let workers = self.running.iter().map(|running| WorkerReading {
            connected: running.connection.is_some(),
            has_arrived_at_head: running.has_arrived_at_head,
        });
        if self.holding_realtime && !self.stopping && is_run_at_head(workers) {
            self.holding_realtime = false;
            let line = message_line(&SupervisorMessage::ReleaseRealtime);
            for running in &mut self.running {
                if let Some(connection) = &mut running.connection {
                    let _ = connection.write_all(line.as_bytes()).await;
                }
            }
        }
    }

    /// Runs the group until every worker has ended, passing each report to
    /// `on_report` with the worker it came from. A message on `stop` takes the
    /// group down. Fails if any worker ended in a way the supervisor didn't
    /// ask for, having first taken the rest down: one worker short leaves its
    /// chains unindexed, and a run that kept the others going would look
    /// healthy while falling behind.
    pub(crate) async fn run(
        mut self,
        mut on_report: impl FnMut(&PlannedWorker, String),
        stop: &mut mpsc::UnboundedReceiver<()>,
    ) -> Result<Outcome, WorkerFailed> {
        let mut failed = false;
        let mut alive = self.running.len();
        let mut stop_open = true;
        while alive > 0 {
            let event = tokio::select! {
                event = self.events.recv() => event,
                requested = stop.recv(), if stop_open => {
                    match requested {
                        Some(()) => self.stop(),
                        None => stop_open = false,
                    }
                    continue;
                }
            };
            let Some(event) = event else { break };
            match event {
                Event::Report {
                    index,
                    snapshot,
                    has_arrived_at_head,
                } => {
                    if let Some(running) = self.running.get_mut(index) {
                        running.has_arrived_at_head = Some(has_arrived_at_head);
                        on_report(&running.worker, snapshot);
                    }
                    self.release_if_at_head().await;
                }
                Event::Disconnected { index } => {
                    if let Some(running) = self.running.get_mut(index) {
                        running.connection = None;
                    }
                }
                Event::Ended { index, exit } => {
                    let Some(running) = self.running.get(index) else {
                        continue;
                    };
                    let ending = match exit {
                        WorkerExit::Status { code, signal } => {
                            classify_exit(code, signal, self.stopping)
                        }
                        WorkerExit::FailedToStart(error) => {
                            self.logger.log(
                                Level::ERROR,
                                &format!("{} failed to start", label(&running.worker)),
                                &json!({ "err": error }),
                            );
                            Ending::Failed
                        }
                        WorkerExit::Lost(error) => {
                            self.logger.log(
                                Level::ERROR,
                                &format!(
                                    "{} ended in a way the supervisor couldn't read",
                                    label(&running.worker)
                                ),
                                &json!({ "err": error }),
                            );
                            Ending::Failed
                        }
                    };
                    // The rest of the run goes down either way; what differs
                    // is whether the run reports itself as having failed.
                    match ending {
                        Ending::Expected => {}
                        Ending::Stopping => self.stop(),
                        Ending::Failed => {
                            failed = true;
                            self.stop();
                        }
                    }
                    alive -= 1;
                }
            }
        }
        if failed {
            return Err(WorkerFailed);
        }
        Ok(if self.stopping {
            Outcome::Stopped
        } else {
            Outcome::Finished
        })
    }
}

/// Hands the parent's stream to a worker. `Stdio::inherit` isn't enough: Node
/// marks its own stdio close-on-exec, so an inherited descriptor would close
/// in the worker. A duplicate is placed onto the worker's descriptor, which
/// clears the flag there.
fn inherit(parent: BorrowedFd<'_>) -> std::io::Result<Stdio> {
    Ok(Stdio::from(parent.try_clone_to_owned()?))
}

/// Puts the worker's end of its channel on `WORKER_CHANNEL_FD` in the forked
/// child, clearing close-on-exec there so it survives the exec.
fn place_channel(channel: RawFd) -> std::io::Result<()> {
    // SAFETY: both calls only act on descriptor numbers; `channel` is open in
    // the child, which inherited every descriptor of the parent at fork.
    let placed = unsafe {
        if channel == WORKER_CHANNEL_FD {
            libc::fcntl(channel, libc::F_SETFD, 0)
        } else {
            libc::dup2(channel, WORKER_CHANNEL_FD)
        }
    };
    if placed == -1 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

/// A blocking standard socket as one the runtime can await.
pub(crate) fn into_tokio(stream: std::os::unix::net::UnixStream) -> std::io::Result<UnixStream> {
    stream.set_nonblocking(true)?;
    UnixStream::from_std(stream)
}

/// Passes on what a worker reports until its end of the channel closes.
async fn read_reports(
    index: usize,
    reader: tokio::net::unix::OwnedReadHalf,
    events: mpsc::UnboundedSender<Event>,
) {
    let mut lines = BufReader::new(reader).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if let Ok(WorkerMessage::Snapshot {
            snapshot,
            has_arrived_at_head,
        }) = serde_json::from_str(&line)
        {
            let _ = events.send(Event::Report {
                index,
                snapshot,
                has_arrived_at_head,
            });
        }
    }
    let _ = events.send(Event::Disconnected { index });
}

/// Waits for the worker to end, passing its output on meanwhile. Its end
/// counts once its reports are read too: a worker's final snapshot arrives
/// on another task, and the run would otherwise end showing the one before.
async fn watch(
    index: usize,
    spawned: std::io::Result<tokio::process::Child>,
    mut terminated: oneshot::Receiver<()>,
    reports: tokio::task::JoinHandle<()>,
    on_output: OnOutput,
    events: mpsc::UnboundedSender<Event>,
) {
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) => {
            let _ = events.send(Event::Ended {
                index,
                exit: WorkerExit::FailedToStart(error.to_string()),
            });
            return;
        }
    };
    let mut pipes = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        pipes.push(tokio::spawn(read_lines(
            stdout,
            Stream::Stdout,
            on_output.clone(),
        )));
    }
    if let Some(stderr) = child.stderr.take() {
        pipes.push(tokio::spawn(read_lines(stderr, Stream::Stderr, on_output)));
    }
    // Signalled from here, where the child is reaped: its pid is still its
    // own for as long as `id` returns it.
    let status = tokio::select! {
        status = child.wait() => status,
        Ok(()) = &mut terminated => {
            if let Some(pid) = child.id().and_then(|pid| libc::pid_t::try_from(pid).ok()) {
                // SAFETY: `kill` has no memory effects, and the child is not
                // reaped yet.
                unsafe {
                    libc::kill(pid, libc::SIGTERM);
                }
            }
            child.wait().await
        }
    };
    // A worker's last lines are still in its pipe when it exits, so its exit
    // counts once the pipe closes. A process the worker started can hold the
    // pipe open past that, so the wait is cut short.
    let closed = async {
        for pipe in pipes {
            let _ = pipe.await;
        }
        let _ = reports.await;
    };
    tokio::select! {
        () = closed => {}
        () = ClockHandle::real().clock().sleep("worker output", 1_000) => {}
    }
    let exit = match status {
        Ok(status) => WorkerExit::Status {
            code: status.code(),
            signal: std::os::unix::process::ExitStatusExt::signal(&status),
        },
        Err(error) => WorkerExit::Lost(error.to_string()),
    };
    let _ = events.send(Event::Ended { index, exit });
}

/// A pipe hands over whatever has been flushed, so a chunk boundary falls
/// wherever the OS put it: the tail of a chunk is a line only once the chunk
/// that ends it arrives. A process that dies mid-line still wrote what it
/// managed to, which is passed on when the pipe closes.
async fn read_lines(pipe: impl AsyncRead + Unpin, stream: Stream, on_output: OnOutput) {
    let mut reader = BufReader::new(pipe);
    let mut line = Vec::new();
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line).await {
            Ok(0) | Err(_) => return,
            Ok(_) => {
                if line.last() == Some(&b'\n') {
                    line.pop();
                }
                on_output(stream, String::from_utf8_lossy(&line).into_owned());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::indexer::config::tests::config_of;

    #[test]
    fn reads_a_signalled_worker_as_a_run_being_stopped_not_as_one_failing() {
        assert_eq!(
            [
                // `systemctl stop` on a unit with the default kill mode
                // signals every process in it, so a worker is told before its
                // supervisor has passed it on. Its exit carries no code at all.
                classify_exit(None, Some(libc::SIGTERM), false),
                // The supervisor's own stop, once it has decided.
                classify_exit(None, Some(libc::SIGTERM), true),
                // Indexing to every end block.
                classify_exit(Some(0), None, false),
                // The kernel's out-of-memory killer, and a worker that threw.
                classify_exit(None, Some(libc::SIGKILL), false),
                classify_exit(Some(1), None, false),
            ],
            [
                Ending::Stopping,
                Ending::Expected,
                Ending::Expected,
                Ending::Failed,
                Ending::Failed,
            ]
        );
    }

    #[test]
    fn gives_every_worker_a_log_file_of_its_own() {
        assert_eq!(
            [
                worker_log_file_path(0, "logs/envio.log"),
                worker_log_file_path(1, "logs/envio.log"),
                // A dot in a directory name is not an extension.
                worker_log_file_path(1, "./logs/envio"),
                worker_log_file_path(2, "envio"),
            ],
            [
                "logs/envio.worker-0.log",
                "logs/envio.worker-1.log",
                "./logs/envio.worker-1",
                "envio.worker-2",
            ]
        );
    }

    // `envio dev` keeps the run up once every chain has reached its end block,
    // so the console it serves stays whole. A worker that read the run as a
    // plain `envio start` would exit there and take its chains out of it.
    #[test]
    fn runs_a_worker_under_the_command_and_chains_its_supervisor_ran() {
        let mut settings = crate::indexer::config::tests::test_settings();
        WorkerSettings::parse(
            r#"{"chainIds":[1],"holdRealtime":true,"command":"dev","projectFlags":" --directory indexer","configPath":"config.yaml","maxConnections":2,"indexingMaxBufferSize":10,"inMemoryObjectsTarget":10,"clickHouse":{}}"#,
        )
        .unwrap()
        .apply_to(&mut settings);
        assert_eq!(
            (
                settings.command,
                settings.command.keeps_running_when_done(),
                settings.project_flags.as_str(),
                settings.isolated_chains,
                settings.hold_realtime,
            ),
            (
                RunCommand::Dev,
                true,
                " --directory indexer",
                Some(vec![1]),
                true
            )
        );
    }

    #[test]
    fn holds_the_run_until_every_worker_is_there_and_has_arrived() {
        let reading = |connected, has_arrived_at_head| WorkerReading {
            connected,
            has_arrived_at_head,
        };
        assert_eq!(
            [
                // One worker still backfilling speaks for the whole run.
                is_run_at_head([reading(true, Some(true)), reading(true, Some(false))]),
                // A worker that has yet to report drives chains nobody can see.
                is_run_at_head([reading(true, Some(true)), reading(true, None)]),
                is_run_at_head([reading(true, Some(true))]),
                is_run_at_head([]),
                // Every worker said it had arrived, and then one of them was
                // gone: its snapshot outlives it, so a run read from the
                // snapshots alone would still look whole.
                is_run_at_head([reading(true, Some(true)), reading(false, Some(true))]),
            ],
            [false, false, true, false, false]
        );
    }

    /// What the fixture worker reports in place of a metrics snapshot.
    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct FixtureReport {
        settings: serde_json::Value,
        log_file: String,
        pid: i32,
    }

    /// Fixture workers, each with the mode it ends in, forked as one group.
    struct Fixture {
        workers: Vec<(Vec<i64>, &'static str)>,
        hold_realtime: bool,
        pipe_output: bool,
        arrived: bool,
    }

    impl Fixture {
        fn new(workers: &[(&[i64], &'static str)]) -> Fixture {
            Fixture {
                workers: workers
                    .iter()
                    .map(|(chain_ids, mode)| (chain_ids.to_vec(), *mode))
                    .collect(),
                hold_realtime: false,
                pipe_output: false,
                arrived: false,
            }
        }
    }

    /// The fixture worker, each ending in the mode its first chain is given,
    /// and reporting whether it has arrived at the head.
    fn entry(modes: serde_json::Value, arrived: bool) -> Entry {
        Entry {
            program: "node".into(),
            args: vec![
                format!(
                    "{}/test/supervisor/fake_worker.mjs",
                    env!("CARGO_MANIFEST_DIR")
                ),
                modes.to_string(),
                arrived.to_string(),
            ],
        }
    }

    type Output = Arc<parking_lot::Mutex<Vec<(Stream, String)>>>;

    fn fork(fixture: &Fixture) -> (Group, Output) {
        let output: Output = Arc::default();
        let on_output: OnOutput = {
            let output = output.clone();
            Arc::new(move |stream, line| output.lock().push((stream, line)))
        };
        let modes: serde_json::Map<String, serde_json::Value> = fixture
            .workers
            .iter()
            .map(|(chain_ids, mode)| (chain_ids[0].to_string(), json!(mode)))
            .collect();
        let workers: Vec<PlannedWorker> = fixture
            .workers
            .iter()
            .map(|(chain_ids, _)| PlannedWorker {
                chain_ids: chain_ids.clone(),
                max_connections: 2,
            })
            .collect();
        let group = Group::fork(
            &workers,
            &entry(serde_json::Value::Object(modes), fixture.arrived),
            &ForkSettings {
                hold_realtime: fixture.hold_realtime,
                config_path: "config.yaml".to_string(),
                run_settings: Arc::new(crate::indexer::config::tests::test_settings()),
                pipe_output: fixture.pipe_output,
            },
            &on_output,
            crate::logger::Logger::make_in_memory().bind(vec![]),
        )
        .unwrap();
        (group, output)
    }

    /// Fails the test rather than hanging it.
    async fn within_seconds<T>(seconds: u64, work: impl std::future::Future<Output = T>) -> T {
        tokio::select! {
            done = work => done,
            () = ClockHandle::real().clock().sleep("test deadline", seconds * 1_000) => {
                panic!("still running after {seconds}s")
            }
        }
    }

    #[tokio::test]
    async fn hands_a_worker_its_chains_its_budget_share_and_its_own_log_file() {
        let settings = crate::indexer::config::tests::test_settings();
        let (stop_sender, mut stop) = mpsc::unbounded_channel();
        let workers: Vec<PlannedWorker> = [vec![10], vec![1, 137], vec![20], vec![30]]
            .into_iter()
            .map(|chain_ids| PlannedWorker {
                chain_ids,
                max_connections: 3,
            })
            .collect();
        let group = Group::fork(
            &workers,
            &entry(json!({}), false),
            &ForkSettings {
                hold_realtime: true,
                config_path: "config.head.yaml".to_string(),
                run_settings: Arc::new(RunSettings {
                    command: RunCommand::Dev,
                    ..settings.clone()
                }),
                pipe_output: false,
            },
            &print_output(),
            crate::logger::Logger::make_in_memory().bind(vec![]),
        )
        .unwrap();
        let mut reports = Vec::new();
        let outcome = within_seconds(
            10,
            group.run(
                |worker, snapshot| {
                    if worker.chain_ids == [1, 137] {
                        reports.push(serde_json::from_str::<FixtureReport>(&snapshot).unwrap());
                        let _ = stop_sender.send(());
                    }
                },
                &mut stop,
            ),
        )
        .await;
        let report = reports.first().unwrap();
        assert_eq!(
            (outcome, &report.settings, report.log_file.as_str()),
            (
                Ok(Outcome::Stopped),
                // Everything the supervisor decided. The project's files say
                // nothing about which command started the run, which is why
                // `command` is among them. The run's memory budgets are the whole
                // indexer's, so a worker gets a share rather than the whole of
                // each.
                &json!({
                    "chainIds": [1, 137],
                    "holdRealtime": true,
                    "command": "dev",
                    "projectFlags": "",
                    "configPath": "config.head.yaml",
                    "maxConnections": 3,
                    "indexingMaxBufferSize": settings.indexing_max_buffer_size / 4,
                    "inMemoryObjectsTarget": settings.in_memory_objects_target / 4,
                    "clickHouse": {
                        "host": null,
                        "database": null,
                        "username": null,
                        "password": null,
                        "replicated": false,
                        "databaseEngine": null,
                    },
                }),
                worker_log_file_path(1, &settings.logger.file).as_str(),
            )
        );
    }

    /// The sockets in the temporary directory, where a socket file anyone on
    /// the machine could open would be.
    fn temporary_sockets() -> Vec<std::path::PathBuf> {
        use std::os::unix::fs::FileTypeExt;
        std::fs::read_dir(std::env::temp_dir())
            .into_iter()
            .flatten()
            .flatten()
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_socket()))
            .map(|entry| entry.path())
            .collect()
    }

    // Another local user must not be able to take a worker's channel before
    // the supervisor opens it, or connect to it once it is open.
    #[tokio::test]
    async fn talks_to_its_workers_over_a_channel_no_other_process_can_find() {
        let before = temporary_sockets();
        let (group, _) = fork(&Fixture::new(&[(&[1], "report"), (&[137], "report")]));
        let (stop_sender, mut stop) = mpsc::unbounded_channel();
        let mut reports = 0;
        let mut while_running = Vec::new();
        let outcome = within_seconds(
            10,
            group.run(
                |_, _| {
                    reports += 1;
                    if reports == 2 {
                        while_running = temporary_sockets();
                        let _ = stop_sender.send(());
                    }
                },
                &mut stop,
            ),
        )
        .await;
        while_running.retain(|socket| !before.contains(socket));
        assert_eq!((outcome, while_running), (Ok(Outcome::Stopped), vec![]));
    }

    /// Runs the fixture's workers to their end, with nothing asking them to
    /// stop.
    async fn run(fixture: &Fixture) -> (Result<Outcome, WorkerFailed>, Output) {
        let (group, output) = fork(fixture);
        let (_stop_sender, mut stop) = mpsc::unbounded_channel();
        (
            within_seconds(10, group.run(|_, _| {}, &mut stop)).await,
            output,
        )
    }

    #[tokio::test]
    async fn reports_a_group_whose_every_worker_finished_on_its_own() {
        let (outcome, _) = run(&Fixture::new(&[(&[1], "succeed"), (&[137], "succeed")])).await;
        assert_eq!(outcome, Ok(Outcome::Finished));
    }

    #[tokio::test]
    async fn reports_a_group_its_supervisor_took_down_as_stopped_whatever_the_exit_codes() {
        let (group, _) = fork(&Fixture::new(&[(&[1], "linger"), (&[137], "linger")]));
        let (stop_sender, mut stop) = mpsc::unbounded_channel();
        stop_sender.send(()).unwrap();
        assert_eq!(
            within_seconds(10, group.run(|_, _| {}, &mut stop)).await,
            Ok(Outcome::Stopped)
        );
    }

    // A process manager that signals the whole group reaches the workers
    // itself, so they exit on a SIGTERM the supervisor has not passed on and
    // may not even have handled yet. Reading that as a worker dying would fail
    // every clean shutdown under systemd's default kill mode. The sibling
    // still goes down with it: one worker short leaves its chains unindexed.
    #[tokio::test]
    async fn takes_a_worker_signalled_from_outside_as_the_run_being_stopped() {
        let (group, _) = fork(&Fixture::new(&[(&[1], "linger"), (&[137], "linger")]));
        let (_stop_sender, mut stop) = mpsc::unbounded_channel();
        let outcome = within_seconds(
            10,
            group.run(
                |worker, snapshot| {
                    if worker.chain_ids == [1] {
                        let pid = serde_json::from_str::<FixtureReport>(&snapshot)
                            .unwrap()
                            .pid;
                        // SAFETY: signals the fixture worker that just reported.
                        unsafe {
                            libc::kill(pid, libc::SIGTERM);
                        }
                    }
                },
                &mut stop,
            ),
        )
        .await;
        assert_eq!(outcome, Ok(Outcome::Stopped));
    }

    // The survivor is taken down rather than left indexing half a schema.
    #[tokio::test]
    async fn stops_the_group_and_fails_the_run_when_one_worker_dies() {
        let (outcome, _) = run(&Fixture::new(&[(&[1], "fail"), (&[137], "linger")])).await;
        assert_eq!(outcome, Err(WorkerFailed));
    }

    // A worker writing straight to the terminal tears the frame its supervisor
    // draws. Each line keeps the stream it was written to, so redirecting the
    // run's stderr still catches what its workers wrote there. Sorted, since
    // stdout and stderr are two pipes and neither waits for the other.
    #[tokio::test]
    async fn hands_the_supervisor_every_line_a_worker_writes_on_its_own_stream() {
        let (_, output) = run(&Fixture {
            pipe_output: true,
            ..Fixture::new(&[(&[1], "print")])
        })
        .await;
        let mut lines = output.lock().clone();
        lines.sort_by(|a, b| a.1.cmp(&b.1));
        assert_eq!(
            lines,
            [
                (Stream::Stdout, "first line".to_string()),
                (Stream::Stderr, "from stderr".to_string()),
                (Stream::Stdout, "second line".to_string()),
            ]
        );
    }

    // A worker's pipes close only once every process holding them has, so a
    // supervisor waiting for that alone would never see the worker go.
    #[tokio::test]
    async fn sees_a_worker_exit_while_a_process_it_started_holds_its_output() {
        let (outcome, output) = run(&Fixture {
            pipe_output: true,
            ..Fixture::new(&[(&[1], "orphan")])
        })
        .await;
        // Every helper line, with its pid where it is a positive one: a pid of
        // 0 or below would signal the test's own process group.
        let helpers: Vec<Option<libc::pid_t>> = output
            .lock()
            .iter()
            .filter_map(|(_, line)| line.strip_prefix("helper "))
            .map(|pid| pid.parse().ok().filter(|&pid| pid > 0))
            .collect();
        for &pid in helpers.iter().flatten() {
            // SAFETY: kills the helper the fixture left behind.
            unsafe {
                libc::kill(pid, libc::SIGKILL);
            }
        }
        // The fixture reports exactly one helper, so the case is exercised.
        assert_eq!(
            (outcome, helpers.len(), helpers.iter().all(Option::is_some)),
            (Ok(Outcome::Finished), 1, true)
        );
    }

    // The release rides the workers' reports rather than a clock: the run
    // opens on the report that completes it, and these workers exit only once
    // released.
    #[tokio::test]
    async fn releases_every_worker_on_the_report_that_completes_the_run() {
        let (outcome, _) = run(&Fixture {
            hold_realtime: true,
            arrived: true,
            ..Fixture::new(&[(&[1], "await-release"), (&[137], "await-release")])
        })
        .await;
        assert_eq!(outcome, Ok(Outcome::Finished));
    }

    fn chains(count: i64) -> Vec<i64> {
        (1..=count).collect()
    }

    fn layout(workers: Option<Vec<PlannedWorker>>) -> Option<Vec<(Vec<i64>, u32)>> {
        workers.map(|workers| {
            workers
                .into_iter()
                .map(|worker| (worker.chain_ids, worker.max_connections))
                .collect()
        })
    }

    #[test]
    fn splits_only_when_the_budget_affords_two_workers_and_spends_all_of_it() {
        assert_eq!(
            [
                // The default budget is what one process uses today, so
                // nothing splits.
                plan(&chains(4), 2),
                plan(&chains(4), 3),
                plan(&chains(4), 4),
                // More budget than chains: the surplus widens every worker's
                // pool instead of going unused.
                plan(&chains(4), 10),
                plan(&chains(3), 12),
                // A single chain has nothing to split against, whatever the
                // budget.
                plan(&chains(1), 100),
            ]
            .map(layout),
            [
                None,
                None,
                Some(vec![(vec![1, 4], 2), (vec![2, 3], 2)]),
                Some(vec![(vec![1], 3), (vec![2], 3), (vec![3], 2), (vec![4], 2)]),
                Some(vec![(vec![1], 4), (vec![2], 4), (vec![3], 4)]),
                None,
            ]
        );
    }

    // A worker is a whole Node process: its own heap, its own copy of the
    // handler modules, its own source clients. A budget that would buy more of
    // them than this spends the surplus widening their pools instead.
    #[test]
    fn never_spends_a_budget_on_more_than_four_processes() {
        let budgets = |max_connections| {
            plan(&chains(10), max_connections).map(|workers| {
                workers
                    .into_iter()
                    .map(|worker| worker.max_connections)
                    .collect::<Vec<_>>()
            })
        };
        assert_eq!(
            // Ten chains and the connections for ten workers: four, with the
            // budget spread across them; the remainder still goes to the
            // earliest workers; below the ceiling nothing changes.
            [budgets(20), budgets(22), budgets(6)],
            [
                Some(vec![5, 5, 5, 5]),
                Some(vec![6, 6, 5, 5]),
                Some(vec![2, 2, 2])
            ]
        );
    }

    #[test]
    fn deals_chains_in_config_order_reversing_direction_each_pass() {
        let assignment = |chain_ids: &[i64], max_connections| {
            plan(chain_ids, max_connections).map(|workers| {
                workers
                    .into_iter()
                    .map(|worker| worker.chain_ids)
                    .collect::<Vec<_>>()
            })
        };
        assert_eq!(
            [
                // The first two lead different workers; the worker that took
                // the first picks up the last. Config order is the ranking,
                // not the chain ids.
                assignment(&[8453, 56, 42161, 1], 4),
                // Three workers take the first three, then fold back.
                assignment(&[1, 56, 137, 8453, 42161, 10], 6),
                // An odd count leaves the fold short: the last chain lands
                // mid-pass.
                assignment(&[1, 56, 137, 8453, 42161], 4),
            ],
            [
                Some(vec![vec![8453, 1], vec![56, 42161]]),
                Some(vec![vec![1, 10], vec![56, 42161], vec![137, 8453]]),
                Some(vec![vec![1, 8453, 42161], vec![56, 137]]),
            ]
        );
    }

    const PER_CHAIN: &str = "
type Counter {
  id: ID!
  count: BigInt!
}
";

    const CROSS_CHAIN: &str = "
type Counter {
  id: ID!
  count: BigInt!
}
type GlobalCounter @crossChain {
  id: ID!
  count: BigInt!
}
";

    fn config_yaml(chain_ids: &[i64]) -> String {
        let chains = chain_ids
            .iter()
            .map(|chain_id| {
                format!(
                    "  - id: {chain_id}
    start_block: 0
    contracts:
      - name: Counters
        address: \"0x1111111111111111111111111111111111111111\"
"
                )
            })
            .collect::<Vec<_>>()
            .join("");
        format!(
            "
name: supervised-run
disable_default_cross_chain: true
contracts:
  - name: Counters
    events:
      - event: Bumped(uint256 amount)
chains:
{chains}"
        )
    }

    fn run_layout(
        chain_ids: &[i64],
        schema: &str,
        max_connections: u32,
        isolated_chains: Option<Vec<i64>>,
    ) -> Option<Vec<Vec<i64>>> {
        let mut config = config_of(&config_yaml(chain_ids), schema, |settings| {
            settings.isolated_chains = isolated_chains
        });
        let mut settings = (*config.settings).clone();
        settings.db.max_connections = max_connections;
        config.settings = std::sync::Arc::new(settings);
        plan_for_run(&config)
            .map(|workers| workers.into_iter().map(|worker| worker.chain_ids).collect())
    }

    #[test]
    fn splits_a_per_chain_schema_and_leaves_everything_else_in_one_process() {
        assert_eq!(
            [
                run_layout(&[1, 137], PER_CHAIN, 4, None),
                // An entity shared across chains can't be split: workers would
                // each advance their own checkpoint over rows the others reach.
                run_layout(&[1, 137], CROSS_CHAIN, 4, None),
                // The budget one process uses today buys nothing to split with.
                run_layout(&[1, 137], PER_CHAIN, 2, None),
                // Already one chain's process: whoever started it owns the
                // layout.
                run_layout(&[1, 137], PER_CHAIN, 100, Some(vec![1])),
            ],
            [Some(vec![vec![1], vec![137]]), None, None, None]
        );
    }

    // https://github.com/enviodev/hyperindex/issues/1837
    #[test]
    fn deals_chains_in_the_order_config_yaml_lists_them_not_by_chain_id() {
        assert_eq!(
            run_layout(
                &[
                    42220, 1868, 57073, 34443, 1135, 130, 252, 1750, 5330, 1923, 4663, 5042
                ],
                PER_CHAIN,
                10,
                None
            ),
            Some(vec![
                vec![42220, 1750, 5330],
                vec![1868, 252, 1923],
                vec![57073, 130, 4663],
                vec![34443, 1135, 5042],
            ])
        );
    }

    #[test]
    fn keeps_a_run_in_one_process_until_the_budget_is_raised() {
        let config = config_of(&config_yaml(&[1, 56, 137, 8453]), PER_CHAIN, |_| {});
        // Splitting a run costs connections the operator didn't ask to spend,
        // so the budget they didn't set is the one a single process has
        // always used.
        assert_eq!(plan_for_run(&config), None);
    }
}
