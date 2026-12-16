//! The worker side of a split run: a process the supervisor forked to drive a
//! subset of the chains. It has no server and no display of its own: it
//! reports over the socket the supervisor listens on, and the supervisor is
//! the one operational surface.

use std::os::fd::{AsRawFd, FromRawFd};
use std::sync::Arc;

use serde_json::json;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::net::unix::OwnedWriteHalf;

use super::Indexer;
use super::config::RunConfigHandle;
use super::host::Host;
use super::readings::Readings;
use super::run::{ExitCode, FAILURE, SUCCESS, make_indexer};
use super::startup::Purpose;
use super::supervisor::{
    SupervisorMessage, WORKER_CHANNEL_FD, WorkerMessage, WorkerSettings, into_tokio, message_line,
};
use crate::clock::ClockHandle;
use crate::config_parsing::indexer_config::IndexerConfig;
use crate::js_thread::run_woken;
use crate::logger::Level;
use crate::process_end::{EndingSignal, handle_signals};
use crate::project_paths::ParsedProjectPaths;

/// How often a worker reports. Matches the display's own refresh, so the
/// supervised display moves at the same rate an unsplit run's does.
const REPORT_INTERVAL_MILLIS: u64 = 500;

/// The worker's end of its supervisor's channel, when this process inherited
/// one: a copy of `ENVIO_INTERNAL_WORKER` left in a shell starts nothing, and
/// an indexer a user starts themselves takes every path it takes otherwise.
/// Marked close-on-exec once taken, so a process a handler starts doesn't
/// hold the channel open past the worker.
pub(crate) fn take_channel() -> Option<UnixStream> {
    // SAFETY: `stat` is plain data `fstat` fills in.
    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    // SAFETY: `fstat` only reads the descriptor number and writes `stat`.
    if unsafe { libc::fstat(WORKER_CHANNEL_FD, &mut stat) } != 0
        || stat.st_mode & libc::S_IFMT != libc::S_IFSOCK
    {
        return None;
    }
    // SAFETY: as above, on plain data `getsockname` fills in.
    let mut address: libc::sockaddr_storage = unsafe { std::mem::zeroed() };
    let mut length = libc::socklen_t::try_from(std::mem::size_of_val(&address)).ok()?;
    // SAFETY: `address` has room for `length` bytes.
    let named = unsafe {
        libc::getsockname(
            WORKER_CHANNEL_FD,
            std::ptr::from_mut(&mut address).cast(),
            &mut length,
        )
    };
    if named != 0 || i32::from(address.ss_family) != libc::AF_UNIX {
        return None;
    }
    // SAFETY: the supervisor placed this descriptor for this process alone,
    // and nothing else in it takes the channel descriptor.
    let channel = unsafe { std::os::unix::net::UnixStream::from_raw_fd(WORKER_CHANNEL_FD) };
    // SAFETY: `fcntl` only acts on the descriptor number.
    if unsafe { libc::fcntl(channel.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) } != 0 {
        return None;
    }
    into_tokio(channel).ok()
}

fn to_napi(error: anyhow::Error) -> napi::Error {
    napi::Error::from_reason(format!("{error:#}"))
}

/// Runs this process's chains until they finish, fail, or the supervisor is
/// gone.
pub(crate) async fn run(
    settings: WorkerSettings,
    supervisor: UnixStream,
    host: Host,
) -> napi::Result<ExitCode> {
    // A terminal's interrupt reaches the whole group at once, so the worker
    // leaves it to the supervisor, which stops every worker in turn; without
    // that, a worker gone on its own would read as a failure to the
    // supervisor still deciding what the interrupt meant.
    host.on_js_thread(|env| handle_signals(env, &[EndingSignal::Interrupt], || ()))
        .await??;

    let (reader, writer) = supervisor.into_split();
    let (release_sender, mut releases) = tokio::sync::mpsc::unbounded_channel();
    // The supervisor is the one that stops a worker, and the one whose
    // absence ends it: a supervisor that dies can't tear the group down. So
    // its end of the socket is watched from the start, through startup too.
    let supervisor_gone = async move {
        let mut lines = BufReader::new(reader).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Ok(SupervisorMessage::ReleaseRealtime) = serde_json::from_str(&line) {
                let _ = release_sender.send(());
            }
        }
    };
    let work = async {
        let Some(indexer) = start(&settings, &host).await? else {
            return Ok(FAILURE);
        };
        let readings = indexer.readings();
        let (stop_reporting, reporting_stopped) = tokio::sync::oneshot::channel();
        let indexing = async {
            let finished = tokio::select! {
                finished = host.start_indexer(indexer) => finished?,
                failed = async {
                    while releases.recv().await.is_some() {
                        let readings = readings.clone();
                        host.on_js_thread(move |env| {
                            readings.release_realtime();
                            run_woken(env)
                        })
                        .await??;
                    }
                    // Closed only once the supervisor is gone, which the outer
                    // select acts on.
                    std::future::pending::<napi::Result<std::convert::Infallible>>().await
                } => match failed? {},
            };
            let _ = stop_reporting.send(finished);
            napi::Result::Ok(finished)
        };
        let (finished, ()) = tokio::join!(indexing, report(&readings, writer, reporting_stopped));
        Ok(if finished? { SUCCESS } else { FAILURE })
    };
    tokio::select! {
        exit_code = work => exit_code,
        () = supervisor_gone => {
            host.logger.bind(vec![]).log(
                Level::ERROR,
                "The indexer supervisor is gone. Stopping this chain's process.",
                &json!({}),
            );
            Ok(FAILURE)
        }
    }
}

/// Loads this process's chains and makes their indexer, or None when the
/// handlers failed to load. A worker parses the project's files itself rather
/// than being handed the config: it carries every contract's ABI, which is far
/// more than a spawn environment should. What the command decided rides along
/// instead.
async fn start(settings: &WorkerSettings, host: &Host) -> napi::Result<Option<Indexer>> {
    let project_paths = ParsedProjectPaths::new(".", &settings.config_path).map_err(|error| {
        napi::Error::from_reason(format!("Failed parsing project paths: {error}"))
    })?;
    let indexer_config =
        IndexerConfig::parse_from_project_files(&project_paths).map_err(to_napi)?;
    let run_config = RunConfigHandle::for_run(Arc::new(indexer_config), |run_settings| {
        settings.apply_to(run_settings);
    })?;
    let config = run_config.inner.clone();
    if !host.load(run_config).await? {
        return Ok(None);
    }
    // The supervisor owns the one server and the one display the run has,
    // and has checked the handlers already.
    make_indexer(config, Purpose::Index, false, None, host)
        .await
        .map(Some)
}

/// Reports this process's chains and its own runtime for as long as it runs,
/// so the supervisor can merge every worker's into the one snapshot the run
/// serves. Stops only between whole lines, since a line cut short would merge
/// with the next into one the supervisor can't read. A run that finished
/// sends its final snapshot last: the periodic one can be up to an interval
/// old, and the supervisor would go on reporting these chains as it left them.
async fn report(
    readings: &Readings,
    mut writer: OwnedWriteHalf,
    mut stopped: tokio::sync::oneshot::Receiver<bool>,
) {
    let clock = ClockHandle::real().clock();
    loop {
        let finished = tokio::select! {
            () = clock.sleep("worker report", REPORT_INTERVAL_MILLIS) => None,
            finished = &mut stopped => Some(finished.unwrap_or(false)),
        };
        if finished == Some(false) {
            return;
        }
        // A supervisor that can't be written to is gone, which its end of the
        // socket says too.
        if let Some(line) = report_line(readings).await {
            let _ = writer.write_all(line.as_bytes()).await;
        }
        if finished == Some(true) {
            return;
        }
    }
}

async fn report_line(readings: &Readings) -> Option<String> {
    let (snapshot, has_arrived_at_head) = readings.supervisor_report().await?;
    Some(message_line(&WorkerMessage::Snapshot {
        snapshot,
        has_arrived_at_head,
    }))
}
