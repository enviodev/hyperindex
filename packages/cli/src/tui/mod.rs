mod format;
mod logo;
mod messages;
mod render;
mod session;
mod state;
#[cfg(test)]
mod testing;

use crate::indexer::config::IndexerConfig;
use crate::indexer::readings::Readings;
use crate::logger::{BoundLogger, Level};
use messages::{Asker, Question};
use napi::Env;
use napi::bindgen_prelude::{FnArgs, Function, FunctionRef, JsObjectValue, Object, Unknown};
use parking_lot::Mutex;
use render::{ColorLevel, Palette, SPINNER_INTERVAL_MS};
use serde_json::json;
use session::{Session, Size};
use state::TuiInfo;
use state::{Messages, State};
use std::{
    cell::RefCell,
    fs::File,
    io::{self, IsTerminal, Read, Write},
    os::fd::{AsRawFd, FromRawFd},
    rc::Rc,
    sync::{Arc, OnceLock, mpsc},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

/// Stdout through a descriptor of the display's own. Node may switch the
/// terminal to non-blocking mode, so a write that would block waits for the
/// terminal instead of failing with `EAGAIN`.
#[derive(Clone)]
struct Tty(Arc<File>);

impl Tty {
    fn open() -> io::Result<Self> {
        // SAFETY: `dup` returns a new descriptor or -1.
        let fd = unsafe { libc::dup(libc::STDOUT_FILENO) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: the descriptor was just created and nothing else owns it.
        Ok(Tty(Arc::new(unsafe { File::from_raw_fd(fd) })))
    }

    fn size(&self) -> io::Result<Size> {
        // SAFETY: `winsize` is plain data the ioctl fills in.
        let mut size: libc::winsize = unsafe { std::mem::zeroed() };
        // SAFETY: the descriptor is open for as long as `self` is, and
        // TIOCGWINSZ writes only into the struct passed.
        if unsafe { libc::ioctl(self.0.as_raw_fd(), libc::TIOCGWINSZ, &mut size) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Size::reported(size.ws_col, size.ws_row))
    }
}

impl Write for Tty {
    #[expect(
        clippy::disallowed_methods,
        reason = "waits out a busy terminal in real time, outside any indexer clock"
    )]
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        loop {
            match (&*self.0).write(buf) {
                // Waited out with a sleep: macOS's poll can't wait on a
                // terminal, it reports it invalid straight away.
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(1))
                }
                result => return result,
            }
        }
    }
    fn flush(&mut self) -> io::Result<()> {
        (&*self.0).flush()
    }
}

/// Where the terminal has the cursor, as row and column from 0, asked of the
/// terminal itself: `None` when there's none to ask or it doesn't answer in
/// time. Its reply arrives as input, so the terminal stops echoing input and
/// buffering it into lines until it has.
fn cursor_position() -> Option<(u16, u16)> {
    let terminal = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open("/dev/tty")
        .ok()?;
    let fd = terminal.as_raw_fd();
    // SAFETY: `termios` is plain data that `tcgetattr` fills in.
    let mut saved: libc::termios = unsafe { std::mem::zeroed() };
    // SAFETY: the descriptor is open for the duration, and both calls only
    // read or write the struct passed.
    if unsafe { libc::tcgetattr(fd, &mut saved) } != 0 {
        return None;
    }
    let mut quiet = saved;
    quiet.c_lflag &= !(libc::ICANON | libc::ECHO);
    quiet.c_cc[libc::VMIN] = 0;
    // Each read waits up to a tenth of a second for input, timed by the
    // terminal rather than poll, which can't wait on one on macOS.
    quiet.c_cc[libc::VTIME] = 1;
    // SAFETY: as above.
    if unsafe { libc::tcsetattr(fd, libc::TCSANOW, &quiet) } != 0 {
        return None;
    }
    let reply = (&terminal)
        .write_all(b"\x1b[6n")
        .ok()
        .and_then(|()| read_cursor_report(&terminal, Duration::from_millis(500)));
    // SAFETY: as above.
    unsafe { libc::tcsetattr(fd, libc::TCSANOW, &saved) };
    reply
}

fn read_cursor_report(terminal: &File, timeout: Duration) -> Option<(u16, u16)> {
    let deadline = Instant::now() + timeout;
    let mut reply = Vec::new();
    loop {
        if let Some(cursor) = parse_cursor_report(&reply) {
            return Some(cursor);
        }
        if Instant::now() >= deadline {
            return None;
        }
        let mut buf = [0; 64];
        match (&*terminal).read(&mut buf) {
            Ok(read) => reply.extend_from_slice(&buf[..read]),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
}

/// `ESC [ row ; column R`, counted from 1, after anything typed before it.
fn parse_cursor_report(reply: &[u8]) -> Option<(u16, u16)> {
    let text = std::str::from_utf8(reply).ok()?;
    let report = &text[text.rfind("\x1b[")? + 2..];
    let (row, column) = report.strip_suffix('R')?.split_once(';')?;
    Some((
        row.parse::<u16>().ok()?.checked_sub(1)?,
        column.parse::<u16>().ok()?.checked_sub(1)?,
    ))
}

/// A frame that panics mid-draw would otherwise leave the user's shell with
/// no cursor.
struct ShowCursorOnPanic(Tty);

impl Drop for ShowCursorOnPanic {
    fn drop(&mut self) {
        if thread::panicking() {
            let _ = self.0.write_all(b"\x1b[?25h");
        }
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "the terminal UI redraws on wall-clock time, outside any indexer clock"
)]
fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0., |elapsed| elapsed.as_millis() as f64)
}

enum Command {
    Messages(Messages),
    Print(String),
    Stop(mpsc::Sender<()>),
}

/// How often the display reads the chains again.
const POLL_INTERVAL: Duration = Duration::from_millis(500);

/// Draws until stopped. `size` reads the terminal's size before each frame.
fn run<W: Write>(
    mut session: Session<W>,
    size: impl Fn() -> io::Result<Size>,
    mut state: State,
    readings: &Readings,
    commands: mpsc::Receiver<Command>,
) {
    let started = Instant::now();
    let mut polled_at: Option<Instant> = None;
    loop {
        // The logo keeps flowing after the run is synced, so the frame ticks
        // even without updates; an unchanged frame isn't redrawn.
        let next = commands.recv_timeout(Duration::from_millis(SPINNER_INTERVAL_MS));
        let mut batch: Vec<Command> = match next {
            Ok(command) => vec![command],
            Err(mpsc::RecvTimeoutError::Timeout) => vec![],
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                let (ack, _) = mpsc::channel();
                vec![Command::Stop(ack)]
            }
        };
        batch.extend(commands.try_iter());

        let mut printed: Vec<String> = Vec::new();
        let mut stop = None;
        for command in batch {
            match command {
                Command::Messages(messages) => state.messages = messages,
                Command::Print(text) => printed.push(text),
                Command::Stop(ack) => stop = Some(ack),
            }
        }
        // The frame it stops on stays on screen, so it can't be a poll behind.
        if stop.is_some() || polled_at.is_none_or(|at| at.elapsed() >= POLL_INTERVAL) {
            polled_at = Some(Instant::now());
            state.update(&readings.displayed_chains(), now_ms());
        }
        let tick = (started.elapsed().as_millis() / SPINNER_INTERVAL_MS as u128) as usize;
        let printed = (!printed.is_empty()).then(|| printed.join("\n"));
        let result = size().and_then(|size| match stop {
            Some(_) => session.finish(printed.as_deref(), &state, now_ms(), tick, size),
            None => session.render(printed.as_deref(), &state, now_ms(), tick, size),
        });
        // A terminal that went away takes the display with it.
        if result.is_err() || stop.is_some() {
            if let Some(ack) = stop {
                let _ = ack.send(());
            }
            return;
        }
    }
}

/// The running display, for Rust code that writes to the terminal itself.
static DISPLAY: Mutex<Option<mpsc::Sender<Command>>> = Mutex::new(None);

/// Sends output above the display when there is one and `is_terminal`, whether
/// the stream it was meant for is the terminal the display draws on. Returns
/// whether it did.
fn print_above(output: &[u8], display: Option<&mpsc::Sender<Command>>, is_terminal: bool) -> bool {
    is_terminal
        && display.is_some_and(|display| {
            let text = String::from_utf8_lossy(output);
            // The display ends each print with a newline of its own.
            let text = text.strip_suffix('\n').unwrap_or(&text);
            display.send(Command::Print(text.to_string())).is_ok()
        })
}

fn running_display() -> Option<mpsc::Sender<Command>> {
    DISPLAY.lock().clone()
}

// Whether a standard stream is a terminal is asked once: it is the same
// descriptor for the life of the process, and every line would otherwise pay a
// syscall to ask again.

/// Sends output meant for stdout above the display when there is one and
/// stdout is the terminal it draws on. Returns whether it did.
pub(crate) fn print_above_stdout(output: &[u8]) -> bool {
    static IS_TERMINAL: OnceLock<bool> = OnceLock::new();
    print_above(
        output,
        running_display().as_ref(),
        *IS_TERMINAL.get_or_init(|| io::stdout().is_terminal()),
    )
}

pub(crate) fn print_above_stderr(output: &[u8]) -> bool {
    static IS_TERMINAL: OnceLock<bool> = OnceLock::new();
    print_above(
        output,
        running_display().as_ref(),
        *IS_TERMINAL.get_or_init(|| io::stderr().is_terminal()),
    )
}

/// Where Rust loggers write: above the display while one is running, since a
/// direct write to the terminal would land in the middle of its frame, and to
/// stderr otherwise.
pub(crate) struct LogWriter;

impl Write for LogWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if !print_above_stderr(buf) {
            io::stderr().write_all(buf)?;
        }
        Ok(buf.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        io::stderr().flush()
    }
}

/// The progress display. Drawn by a thread of its own, so it keeps animating
/// while the indexer keeps the event loop busy.
struct Tui {
    commands: mpsc::Sender<Command>,
    running: bool,
}

impl Tui {
    /// Draws the run `readings` reads, from its start, with what `config` says
    /// of the project. Logs what it can't load through `logger`.
    fn start(
        config: &IndexerConfig,
        readings: Arc<Readings>,
        logger: BoundLogger,
    ) -> io::Result<Self> {
        let project_dir = std::env::current_dir()
            .map(|dir| dir.to_string_lossy().into_owned())
            .unwrap_or_default();
        let mut info = TuiInfo::of(config, project_dir);
        let start_time = readings
            .start_time()
            .ok_or_else(|| io::Error::other("the TUI draws an indexer that has started"))?;
        let messages = Asker {
            url: format!("{}/api/hyperindex/init", info.envio_app_url),
            question: Question {
                envio_version: info.version.clone(),
                envio_api_token: info.envio_api_token.clone(),
                ecosystem: info.ecosystem.clone(),
                hyper_sync_networks: std::mem::take(&mut info.hyper_sync_networks),
                rpc_networks: std::mem::take(&mut info.rpc_networks),
            },
            logger,
        };
        let process_env = crate::config_parsing::process_env::ProcessEnv::read();
        if let Some(home) = process_env.home.as_deref() {
            info.project_dir = format::home_relative(&info.project_dir, home);
        }
        let tty = Tty::open()?;
        tty.size()?;
        let mut session = Session::new(
            tty.clone(),
            Palette {
                level: ColorLevel::detect(&process_env.color),
            },
        );
        if let Some(cursor) = cursor_position() {
            session.started_at(cursor);
        }
        session.hide_cursor()?;
        let (commands, receiver) = mpsc::channel();
        thread::Builder::new()
            .name("envio-tui".to_string())
            .spawn(move || {
                let _restore = ShowCursorOnPanic(tty.clone());
                run(
                    session,
                    || tty.size(),
                    State::new(info, start_time),
                    &readings,
                    receiver,
                )
            })?;
        *DISPLAY.lock() = Some(commands.clone());
        messages.ask(commands.clone());
        Ok(Tui {
            commands,
            running: true,
        })
    }

    /// Draws the final frame and returns once it is on screen, so it can run
    /// from an exit handler.
    fn stop(&mut self) {
        if !std::mem::replace(&mut self.running, false) {
            return;
        }
        *DISPLAY.lock() = None;
        let (ack, done) = mpsc::channel();
        if self.commands.send(Command::Stop(ack)).is_ok() {
            let _ = done.recv_timeout(Duration::from_secs(2));
        }
    }
}

/// The signals that end the process without an `exit` event when nothing else
/// listens for them.
const ENDING_SIGNALS: [&str; 3] = ["SIGINT", "SIGTERM", "SIGHUP"];

/// Draws the run `readings` reads until the process ends: the display a
/// process that draws for its run shows. One that can't start is logged
/// through `logger`, and the run goes on without it.
pub(crate) fn draw_until_exit(
    env: Env,
    config: &IndexerConfig,
    readings: Arc<Readings>,
    logger: &BoundLogger,
) {
    let started = Tui::start(config, readings, logger.clone())
        .map_err(|error| format!("Failed to start the TUI: {error}"))
        .and_then(|tui| {
            let tui = Arc::new(Mutex::new(tui));
            finish_on_exit(env, &tui).map_err(|error| {
                tui.lock().stop();
                error.reason.clone()
            })
        });
    if let Err(message) = started {
        logger.log(
            Level::WARN,
            "Failed to start the TUI. Continuing without it.",
            &json!({ "err": message }),
        );
    }
}

/// `process.on` and `process.off`.
type Subscribe<'env> = Function<'env, FnArgs<(String, Function<'env, (), ()>)>, Unknown<'env>>;

/// Finishes the display when the process exits. A signal nothing else
/// listens for ends the process without an `exit` event, so the display
/// finishes first and the signal is raised again once its default action is
/// back.
fn finish_on_exit(env: Env, tui: &Arc<Mutex<Tui>>) -> napi::Result<()> {
    let process: Object = env.get_global()?.get_named_property("process")?;
    let on: Subscribe = process.get_named_property("on")?;
    let finish = {
        let tui = tui.clone();
        env.create_function_from_closure::<(), (), _>("finishTui", move |_| {
            tui.lock().stop();
            Ok(())
        })?
    };
    on.apply(process, ("exit".to_string(), finish).into())?;
    for signal in ENDING_SIGNALS {
        // The listener removes itself, so it holds a reference to itself.
        let listener_ref: Rc<RefCell<Option<FunctionRef<(), ()>>>> = Rc::default();
        let listener = {
            let tui = tui.clone();
            let listener_ref = listener_ref.clone();
            env.create_function_from_closure::<(), (), _>("finishTuiOnSignal", move |ctx| {
                let env = &*ctx.env;
                let process: Object = env.get_global()?.get_named_property("process")?;
                let listener_count: Function<String, u32> =
                    process.get_named_property("listenerCount")?;
                if listener_count.apply(process, signal.to_string())? != 1 {
                    return Ok(());
                }
                tui.lock().stop();
                if let Some(listener) = listener_ref.borrow_mut().take() {
                    let off: Subscribe = process.get_named_property("off")?;
                    off.apply(
                        process,
                        (signal.to_string(), listener.borrow_back(env)?).into(),
                    )?;
                }
                let kill: Function<FnArgs<(u32, String)>, Unknown> =
                    process.get_named_property("kill")?;
                let pid: u32 = process.get_named_property("pid")?;
                kill.apply(process, (pid, signal.to_string()).into())?;
                Ok(())
            })?
        };
        *listener_ref.borrow_mut() = Some(listener.create_ref()?);
        on.apply(process, (signal.to_string(), listener).into())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::indexer::config::tests::startup_of;
    use crate::indexer::metrics::{ChainMetrics, Snapshot, WorkerReport};
    use crate::indexer::runtime::ChainProgress;
    use testing::Emulator;

    /// A worker's report of chain 1, with `events` events processed.
    fn worker_report(events: f64) -> WorkerReport {
        WorkerReport {
            snapshot: Snapshot {
                chains: vec![ChainMetrics {
                    chain_id: 1,
                    start_block: 100,
                    first_event_block_number: Some(100),
                    progress_block_number: 500,
                    buffer_block_number: 500,
                    source_block_number: 1_000,
                    num_events_processed: events,
                    ..ChainMetrics::default()
                }],
                ..Snapshot::default()
            },
            runtime: Default::default(),
        }
    }

    // The display reads the run every half second, and the frame it stops on
    // stays on the user's screen: a worker that reports and exits just before
    // the run ends must still be in it.
    #[test]
    fn stops_on_a_frame_with_the_runs_latest_readings() {
        let readings = Readings::new();
        readings.start_supervising(
            &startup_of(
                r#"
name: indexer
contracts:
  - name: Gravatar
    events:
      - event: NewGravatar()
chains:
  - id: 1
    start_block: 100
    rpc:
      url: http://localhost:8545
      for: sync
    contracts:
      - name: Gravatar
"#,
            ),
            &[ChainProgress {
                id: 1,
                start_block: 100,
                end_block: None,
                max_reorg_depth: 200,
                progress_block_number: -1,
                progress_block_time: None,
                num_events_processed: 0.,
                first_event_block_number: None,
                ready_at: None,
                source_block_number: 0,
                checkpoint_id: napi::bindgen_prelude::BigInt::from(0u64),
            }],
            Arc::new(crate::clock::SystemClock::new()),
            100.,
        );
        readings
            .add_worker_report("1".to_string(), worker_report(2.))
            .unwrap();
        let size = Size {
            width: 100,
            height: 30,
        };
        let emulator = Emulator::new(size);
        let (commands, receiver) = mpsc::channel();
        let display = {
            let (session, readings) = (emulator.session(), readings.clone());
            thread::spawn(move || {
                run(
                    session,
                    move || Ok(size),
                    State::new(TuiInfo::default(), 0.),
                    &readings,
                    receiver,
                );
            })
        };
        while emulator.written() == 0 {
            thread::yield_now();
        }
        readings
            .add_worker_report("1".to_string(), worker_report(3.))
            .unwrap();
        let (ack, done) = mpsc::channel();
        commands.send(Command::Stop(ack)).unwrap();
        done.recv().unwrap();
        display.join().unwrap();
        assert_eq!(
            emulator
                .lines()
                .into_iter()
                .filter(|line| line.starts_with("  Chain"))
                .collect::<Vec<_>>(),
            ["  Chain 1 rpc ━━━━━━━━━━━━━━━━━───────────────────── 44% 500/1,000 blocks 3 events"]
        );
    }

    #[test]
    fn reads_where_the_terminal_reports_the_cursor() {
        assert_eq!(
            [
                parse_cursor_report(b"\x1b[12;1R"),
                parse_cursor_report(b"typed\x1b[3;40R"),
                parse_cursor_report(b"\x1b[12;1"),
                parse_cursor_report(b"\x1b[0;1R"),
            ],
            [Some((11, 0)), Some((2, 39)), None, None]
        );
    }

    #[test]
    fn prints_rust_logs_above_a_running_display() {
        let (display, received) = mpsc::channel();
        let shown = print_above(
            b"[ERROR hypersync_client] failed to get height\n",
            Some(&display),
            true,
        );
        let printed: Vec<String> = received
            .try_iter()
            .filter_map(|command| {
                if let Command::Print(text) = command {
                    Some(text)
                } else {
                    None
                }
            })
            .collect();
        let without_display = print_above(b"after\n", None, true);
        let to_a_redirected_stderr = print_above(b"after\n", Some(&display), false);
        assert_eq!(
            (shown, printed, without_display, to_a_redirected_stderr),
            (
                true,
                vec!["[ERROR hypersync_client] failed to get height".to_string()],
                false,
                false
            )
        );
    }
}
