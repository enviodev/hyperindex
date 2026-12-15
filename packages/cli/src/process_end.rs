//! How the process ends. What has to finish before it goes (the lines the
//! logger still holds, the progress display's last frame) runs once, on
//! `exit`, and on a signal nothing else handles, which ends the process
//! without one. The one place that listens for the process ending, so no
//! listener decides on its own how a signal ends it.

use napi::Env;
use napi::bindgen_prelude::{FnArgs, Function, JsObjectValue, Object, Unknown};
use napi_derive::napi;
use std::cell::RefCell;

/// The signals whose default action ends the process without an `exit`
/// event.
#[derive(Clone, Copy)]
pub(crate) enum EndingSignal {
    Hangup,
    Interrupt,
    Terminate,
}

impl EndingSignal {
    const ALL: [EndingSignal; 3] = [Self::Hangup, Self::Interrupt, Self::Terminate];

    fn name(self) -> &'static str {
        match self {
            Self::Hangup => "SIGHUP",
            Self::Interrupt => "SIGINT",
            Self::Terminate => "SIGTERM",
        }
    }

    /// What a shell reports for a process the signal ended: 128 plus its
    /// number.
    fn exit_code(self) -> i32 {
        128 + match self {
            Self::Hangup => 1,
            Self::Interrupt => 2,
            Self::Terminate => 15,
        }
    }
}

/// `process.on`.
type Subscribe<'env> = Function<'env, FnArgs<(String, Function<'env, (), ()>)>, Unknown<'env>>;

/// Something to finish before the process goes.
type Finisher = Box<dyn FnOnce(Env) -> napi::Result<()>>;

thread_local! {
    /// What is left to finish, in the order it was asked for. None until the
    /// first ask, which starts listening.
    static FINISHERS: RefCell<Option<Vec<Finisher>>> = const { RefCell::new(None) };
}

/// Calls `finish` once, as the process ends: on `exit`, or on a signal
/// (SIGINT, SIGTERM, SIGHUP) nothing else listens for, which the process then
/// ends with. A signal another listener handles is left to it, and the exit
/// that follows finishes.
#[napi]
pub(crate) fn finish_on_process_end(env: Env, finish: Function<(), ()>) -> napi::Result<()> {
    let finish = finish.create_ref()?;
    finish_with(env, move |env| finish.borrow_back(&env)?.call(()))
}

/// `finish_on_process_end` for what Rust finishes.
pub(crate) fn finish_with(
    env: Env,
    finish: impl FnOnce(Env) -> napi::Result<()> + 'static,
) -> napi::Result<()> {
    let finish: Finisher = Box::new(finish);
    let listening = FINISHERS.with_borrow_mut(|finishers| {
        let listening = finishers.is_some();
        finishers.get_or_insert_with(Vec::new).push(finish);
        listening
    });
    if listening {
        return Ok(());
    }
    let process = process(&env)?;
    let on: Subscribe = process.get_named_property("on")?;
    let on_exit =
        env.create_function_from_closure::<(), (), _>("finishOnExit", |ctx| finish_all(*ctx.env))?;
    on.apply(process, ("exit".to_string(), on_exit).into())?;
    for signal in EndingSignal::ALL {
        let on_signal = env
            .create_function_from_closure::<(), (), _>("endOnSignal", move |ctx| {
                end_on(*ctx.env, signal)
            })?;
        on.apply(process, (signal.name().to_string(), on_signal).into())?;
    }
    Ok(())
}

/// Calls `on_signal` whenever the process gets one of `signals`, which then no
/// longer ends it: the process ends when the caller decides, and finishes on
/// the `exit` that follows.
pub(crate) fn handle_signals(
    env: Env,
    signals: &[EndingSignal],
    on_signal: impl Fn() + Send + Sync + 'static,
) -> napi::Result<()> {
    let on_signal = std::sync::Arc::new(on_signal);
    let process = process(&env)?;
    let on: Subscribe = process.get_named_property("on")?;
    for signal in signals {
        let on_signal = on_signal.clone();
        let listener = env.create_function_from_closure::<(), (), _>("onSignal", move |_| {
            on_signal();
            Ok(())
        })?;
        on.apply(process, (signal.name().to_string(), listener).into())?;
    }
    Ok(())
}

fn process(env: &Env) -> napi::Result<Object<'_>> {
    env.get_global()?.get_named_property("process")
}

/// Runs everything left to finish, each once, even when one before it throws.
/// The first error is the one returned.
fn finish_all(env: Env) -> napi::Result<()> {
    // Taken first: a finisher may ask for another.
    let finishers = FINISHERS
        .with_borrow_mut(|finishers| finishers.as_mut().map(std::mem::take).unwrap_or_default());
    finishers
        .into_iter()
        .map(|finish| finish(env))
        .fold(Ok(()), Result::and)
}

fn end_on(env: Env, signal: EndingSignal) -> napi::Result<()> {
    let process = process(&env)?;
    let listener_count: Function<String, u32> = process.get_named_property("listenerCount")?;
    if listener_count.apply(process, signal.name().to_string())? > 1 {
        return Ok(());
    }
    // The process ends even when something fails to finish.
    let finished = finish_all(env);
    // With no listener left, the signal's default action is back, and raised
    // again it ends the process as the signal would have, which is what a
    // service manager such as systemd tells a stop by.
    let remove_all_listeners: Function<String, Unknown> =
        process.get_named_property("removeAllListeners")?;
    remove_all_listeners.apply(process, signal.name().to_string())?;
    let kill: Function<FnArgs<(u32, String)>, Unknown> = process.get_named_property("kill")?;
    let pid: u32 = process.get_named_property("pid")?;
    kill.apply(process, (pid, signal.name().to_string()).into())?;
    // Still here: the kernel applies no default action to PID 1, as a
    // container's entrypoint runs.
    let exit: Function<i32, Unknown> = process.get_named_property("exit")?;
    exit.apply(process, signal.exit_code())?;
    finished
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    // A listener of its own would decide on its own how a signal ends the
    // process, and fall back on the signal's default action, which never ends
    // a container's PID 1.
    #[test]
    fn only_this_module_listens_for_the_process_ending() {
        let source_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let listening = ["\"SIGINT\"", "\"SIGTERM\"", "\"SIGHUP\"", "\"exit\""];
        let violations: Vec<String> = crate::layers::rust_files_under(&source_root)
            .into_iter()
            .filter(|file| !file.ends_with("process_end.rs"))
            .flat_map(|file| {
                let text = std::fs::read_to_string(&file).unwrap();
                let relative_path = file
                    .strip_prefix(&source_root)
                    .unwrap()
                    .display()
                    .to_string();
                text.lines()
                    .enumerate()
                    .filter(|(_, line)| listening.iter().any(|name| line.contains(name)))
                    .map(|(index, line)| {
                        format!("src/{relative_path}:{}: {}", index + 1, line.trim())
                    })
                    .collect::<Vec<_>>()
            })
            .collect();
        assert!(
            violations.is_empty(),
            "Listens for the process ending outside process_end.rs; ask `finish_on_process_end` to finish it instead:\n{}",
            violations.join("\n")
        );
    }
}
