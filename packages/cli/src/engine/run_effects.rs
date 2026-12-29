//! Decides which calls of effects JavaScript makes next, which it makes again after a failure, and
//! which outputs are stored or let go of.
//!
//! A call stands for all calls of an effect with the same input, and JavaScript keeps its output. A
//! run that needs an output that isn't there is aborted, like one that lacks a row, and its
//! event runs again once the output came. An output never changes, so no run is wrong because of
//! one.
//!
//! The function of an effect may call other effects. It really awaits those, because Envio can't
//! run it again at will, and the time that takes counts towards its timeout.
//!
//! Before the turn of its event a run may call an effect with an input made of rows that are about
//! to change. So a failure only counts, for the backoff and for the handler, if the event is at its
//! turn and an attempt had failed before.

use std::collections::{BTreeMap, BTreeSet};

use hashbrown::HashMap;

use super::host::{EffectBackoff, EffectRateLimit, EffectToCall};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct CallId(pub(crate) u32);

impl EffectBackoff {
    fn wait_ms(&self, failures: u32) -> u64 {
        let wait = self.initial_ms * self.factor.powi(failures.saturating_sub(1).cast_signed());
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "at most the longest wait, which is a day"
        )]
        let wait_ms = wait.min(self.max_ms) as u64;
        wait_ms
    }
}

/// How an attempt ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AttemptEnd {
    Returned {
        is_to_be_stored: bool,
    },
    Failed,
    /// An effect it called had failed before the event's turn. Nothing the attempt did after that
    /// counts.
    Aborted,
}

/// An attempt whose failure counts and that is made again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct RetriedCall {
    pub(crate) call: CallId,
    pub(crate) failures: u32,
    pub(crate) failing_for_ms: u64,
    pub(crate) wait_ms: u64,
}

/// A failed call that another effect made and awaits.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FailedForCaller {
    pub(crate) call: CallId,
    pub(crate) caller: CallId,
    /// The attempt of the caller is over because of it, and another one follows.
    pub(crate) is_abort: bool,
}

/// How many calls wait for the rate limit of an effect, and for how long there were any in total.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct WaitingForLimit {
    pub(crate) effect: u32,
    pub(crate) calls: u32,
    pub(crate) waited_ms: u64,
}

/// What JavaScript is to do. See `host::EffectsToDo`.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct EffectsToDo {
    /// The calls whose outputs may be in storage.
    pub(crate) reads: Vec<CallId>,
    /// The calls to make, each with the number of the attempt.
    pub(crate) calls: Vec<(CallId, u32)>,
    pub(crate) timed_out: Vec<(CallId, u32)>,
    pub(crate) retried: Vec<RetriedCall>,
    pub(crate) failed_for_callers: Vec<FailedForCaller>,
    pub(crate) failed_for_front: Vec<CallId>,
    pub(crate) failed_for_stored: Vec<CallId>,
    pub(crate) to_store: Vec<CallId>,
    pub(crate) to_let_go_of: Vec<CallId>,
    pub(crate) waiting_for_limits: Vec<WaitingForLimit>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CallState {
    /// No event or effect that may call it waits for it.
    Unwanted,
    ReadingStored,
    /// It waits for the rate limit, or for one of the calls that run to end.
    WaitingForSlot,
    Running {
        /// An event at its turn waited for it when the attempt started.
        is_at_turn: bool,
        until_ms: Option<u64>,
    },
    WaitingToRetry {
        at_ms: u64,
    },
    /// It failed, and rests until an event at its turn waits for it.
    FailedEarly,
    HasOutput,
}

#[derive(Debug)]
struct Call {
    effect: usize,
    state: CallState,
    /// The events that wait for it and may call it.
    wanted_by: BTreeSet<u64>,
    /// The nearest event that waits for it, or for an effect that awaits it.
    position: u64,
    last_asked_by: u64,
    /// Its place among all calls that ever waited for a slot, by when they started to.
    waits_since: u64,
    awaited_by: Vec<CallId>,
    /// Some effect called it. The next attempt of that effect is likely to do so again, so the call
    /// is made even if the attempt that awaited it timed out.
    is_nested: bool,
    /// The calls its attempt awaits.
    awaits: Vec<CallId>,
    was_read: bool,
    attempts: u32,
    /// Some attempt failed since anyone was told of a failure. The first failure doesn't count, and
    /// the next one does if it is at the turn of an event.
    has_failed: bool,
    /// Even the first failure counts.
    is_called_to_count: bool,
    /// How many failures counted in a row, and when the first of them was.
    failures: u32,
    failing_since_ms: u64,
    /// An event that used it is stored, maybe even before the output came.
    is_used: bool,
    is_to_be_stored: bool,
    is_from_storage: bool,
    is_stored: bool,
    /// The calls made by the attempt that returned. Their outputs are stored along with this one.
    uses: Vec<CallId>,
}

impl Call {
    fn turn(&self, id: CallId) -> Turn {
        (self.position, !self.is_nested, self.waits_since, id)
    }
}

/// The order in which calls are made: for the nearest event first, then those another effect
/// awaits, then those that waited longest.
type Turn = (u64, bool, u64, CallId);

#[derive(Debug)]
struct Effect {
    settings: EffectToCall,
    waiting: BTreeSet<Turn>,
    window_from_ms: u64,
    calls_left: u32,
    waiting_since_ms: Option<u64>,
    waited_ms: u64,
    told: (u32, u64),
}

impl Effect {
    fn takes_slot(&mut self, now_ms: u64) -> bool {
        let Some(EffectRateLimit { calls, per_ms }) = self.settings.rate_limit else {
            return true;
        };
        let until_ms = self.window_from_ms + u64::from(per_ms);
        if now_ms >= until_ms {
            self.waited_ms += self
                .waiting_since_ms
                .take()
                .map_or(0, |since| until_ms.saturating_sub(since));
            self.window_from_ms = now_ms;
            self.calls_left = calls;
        }
        let has_slot = self.calls_left > 0;
        self.calls_left = self.calls_left.saturating_sub(1);
        has_slot
    }
}

/// The calls of the last run of an event whose outputs weren't there.
#[derive(Debug, Default)]
struct Wants {
    calls: Vec<CallId>,
    /// Calls that the run made and didn't wait for.
    unawaited: Vec<CallId>,
}

#[derive(Debug)]
pub(crate) struct RunEffects {
    effects: Vec<Effect>,
    calls: HashMap<CallId, Call>,
    by_event: BTreeMap<u64, Wants>,
    /// The events of `by_event` whose calls may not be made yet.
    held_back: BTreeSet<u64>,
    /// When each attempt times out, and when each call that failed is made again.
    timers: BTreeSet<(u64, CallId)>,
    /// How many attempts are under way, and how many of those await another call.
    running: usize,
    awaiting: usize,
    /// How many calls ever started to wait for a slot.
    waited: u64,
    most_at_once: usize,
    /// Above this number of calls, JavaScript lets go of outputs that nothing uses.
    most_outputs: usize,
    /// The first event that isn't stored.
    front: u64,
    /// The event at the front, if its run that counts may come. Then failures count for it.
    turn: Option<u64>,
    /// The calls whose errors the handler at its turn is being told. It may ask for them once more
    /// before it hears.
    failed_at_turn: Vec<CallId>,
    to_do: EffectsToDo,
}

impl RunEffects {
    pub(crate) fn new(most_at_once: usize, most_outputs: usize) -> RunEffects {
        RunEffects {
            effects: Vec::new(),
            calls: HashMap::new(),
            by_event: BTreeMap::new(),
            held_back: BTreeSet::new(),
            timers: BTreeSet::new(),
            running: 0,
            awaiting: 0,
            waited: 0,
            most_at_once,
            most_outputs,
            front: 0,
            turn: None,
            failed_at_turn: Vec::new(),
            to_do: EffectsToDo::default(),
        }
    }

    pub(crate) fn add_effect(&mut self, settings: EffectToCall, now_ms: u64) {
        self.effects.push(Effect {
            settings,
            waiting: BTreeSet::new(),
            window_from_ms: now_ms,
            calls_left: settings.rate_limit.map_or(0, |limit| limit.calls),
            waiting_since_ms: None,
            waited_ms: 0,
            told: (0, 0),
        });
    }

    pub(crate) fn add_call(&mut self, id: CallId, effect: u32) {
        self.calls.insert(
            id,
            Call {
                effect: effect as usize,
                state: CallState::Unwanted,
                wanted_by: BTreeSet::new(),
                position: u64::MAX,
                last_asked_by: 0,
                waits_since: 0,
                awaited_by: Vec::new(),
                is_nested: false,
                awaits: Vec::new(),
                was_read: false,
                attempts: 0,
                has_failed: false,
                is_called_to_count: false,
                failures: 0,
                failing_since_ms: 0,
                is_used: false,
                is_to_be_stored: false,
                is_from_storage: false,
                is_stored: false,
                uses: Vec::new(),
            },
        );
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.calls.is_empty()
    }

    pub(crate) fn has_output(&self, id: CallId) -> bool {
        self.calls
            .get(&id)
            .is_some_and(|call| call.state == CallState::HasOutput)
    }

    /// The calls whose errors the next plan tells the handler of the event at its turn.
    pub(crate) fn failed_for_front(&self) -> &[CallId] {
        &self.to_do.failed_for_front
    }

    /// No run done so far counts any more, but the outputs stay. After a rollback they don't,
    /// because other blocks may have other outputs. Then only calls go on that stored events made
    /// and didn't wait for.
    pub(crate) fn start_over(&mut self, front: u64, is_rolled_back: bool) {
        self.front = front;
        self.held_back.clear();
        self.failed_at_turn.clear();
        if is_rolled_back {
            self.by_event.clear();
            let kept = self.calls_of_stored_events();
            let mut dropped: Vec<CallId> = self.calls.keys().copied().collect();
            dropped.retain(|id| !kept.contains(id));
            dropped.sort_unstable();
            for id in dropped {
                self.enter(id, CallState::Unwanted);
                self.calls.remove(&id);
            }
            for id in kept {
                if let Some(call) = self.calls.get_mut(&id) {
                    call.wanted_by = call.wanted_by.range(..front).copied().collect();
                    // Its output is from before the rollback, so it isn't stored.
                    call.is_used = false;
                }
            }
            return;
        }
        for (position, wants) in std::mem::take(&mut self.by_event) {
            if position >= front {
                self.drop_wants(position, &wants, &[]);
            }
        }
    }

    /// The calls that stored events made and didn't wait for, and those that these await.
    fn calls_of_stored_events(&self) -> BTreeSet<CallId> {
        let is_stored = |position: &u64| *position < self.front;
        let calls = self.calls.iter();
        let mut to_visit: Vec<CallId> = calls
            .filter(|(_, call)| call.wanted_by.first().is_some_and(is_stored))
            .map(|(&id, _)| id)
            .collect();
        let mut found = BTreeSet::new();
        while let Some(id) = to_visit.pop() {
            if found.insert(id)
                && let Some(call) = self.calls.get(&id)
            {
                to_visit.extend(&call.awaits);
            }
        }
        found
    }

    // --- What runs called. ---

    /// The last run of the event ended. It awaited `calls` and made `unawaited` without waiting,
    /// and the output of none of them is there. These replace the calls of the run before.
    pub(crate) fn run_called(
        &mut self,
        position: u64,
        calls: Vec<CallId>,
        unawaited: Vec<CallId>,
        may_call: bool,
    ) {
        let before = self.by_event.remove(&position);
        self.held_back.remove(&position);
        if !calls.is_empty() || !unawaited.is_empty() {
            for &id in calls.iter().chain(&unawaited) {
                self.want(id, position, may_call);
            }
            if !may_call {
                self.held_back.insert(position);
            }
            self.by_event.insert(position, Wants { calls, unawaited });
        }
        if let Some(before) = before {
            let now = self.by_event.get(&position);
            let kept: Vec<CallId> = now
                .into_iter()
                .flat_map(|now| now.calls.iter().chain(&now.unawaited))
                .copied()
                .collect();
            self.drop_wants(position, &before, &kept);
        }
    }

    /// The run of the event that goes on made another call and waits for it.
    pub(crate) fn run_calls(&mut self, position: u64, id: CallId, may_call: bool) {
        let mut wants = self.by_event.remove(&position).unwrap_or_default();
        if !wants.calls.contains(&id) {
            wants.calls.push(id);
        }
        wants.unawaited.retain(|&other| other != id);
        self.by_event.insert(position, wants);
        if may_call {
            self.held_back.remove(&position);
        } else {
            self.held_back.insert(position);
        }
        self.want(id, position, may_call);
    }

    /// The run of the event that counts made a call, and may not wait for the output.
    pub(crate) fn run_calls_at_its_turn(&mut self, position: u64, id: CallId) {
        let wants = self.by_event.get(&position);
        let was_called_ahead = wants.is_some_and(|wants| wants.calls.contains(&id));
        // If the event had called it ahead of its turn, the first failure doesn't count.
        if !was_called_ahead && let Some(call) = self.calls.get_mut(&id) {
            call.is_called_to_count = true;
        }
        self.run_calls(position, id, true);
        if let Some(wants) = self.by_event.get_mut(&position) {
            wants.calls.retain(|&other| other != id);
            if !wants.unawaited.contains(&id) {
                wants.unawaited.push(id);
            }
        }
    }

    /// Whether the event waits for outputs.
    pub(crate) fn is_waited_for_by(&self, position: u64) -> bool {
        let wants = self.by_event.get(&position);
        wants.is_some_and(|wants| wants.calls.iter().any(|&id| !self.has_output(id)))
    }

    /// Has the calls made of the events in `held_back` that `may_call` now.
    pub(crate) fn let_call(&mut self, may_call: impl Fn(u64) -> bool) {
        let allowed: Vec<u64> = self
            .held_back
            .iter()
            .copied()
            .filter(|&position| may_call(position))
            .collect();
        for position in allowed {
            self.held_back.remove(&position);
            let Some(wants) = self.by_event.remove(&position) else {
                continue;
            };
            for &id in wants.calls.iter().chain(&wants.unawaited) {
                self.want(id, position, true);
            }
            self.by_event.insert(position, wants);
        }
    }

    fn want(&mut self, id: CallId, position: u64, may_call: bool) {
        let Some(call) = self.calls.get_mut(&id) else {
            return;
        };
        call.last_asked_by = call.last_asked_by.max(position);
        if self.turn == Some(position) && self.failed_at_turn.contains(&id) {
            return;
        }
        if may_call && call.state != CallState::HasOutput {
            call.wanted_by.insert(position);
            self.moved(id);
        }
    }

    fn drop_wants(&mut self, position: u64, before: &Wants, kept: &[CallId]) {
        for &id in before.calls.iter().chain(&before.unawaited) {
            if !kept.contains(&id)
                && let Some(call) = self.calls.get_mut(&id)
                && call.wanted_by.remove(&position)
            {
                self.moved(id);
            }
        }
    }

    /// A run of the event used the output.
    pub(crate) fn asked(&mut self, id: CallId, position: u64) {
        if let Some(call) = self.calls.get_mut(&id) {
            call.last_asked_by = call.last_asked_by.max(position);
        }
    }

    /// The attempt of `caller` that is under way awaits the output.
    pub(crate) fn add_awaiter(&mut self, id: CallId, caller: CallId) {
        let Some(&mut Call {
            state: CallState::Running { .. },
            ref mut awaits,
            position,
            ..
        }) = self.calls.get_mut(&caller)
        else {
            return;
        };
        if awaits.contains(&id) {
            return;
        }
        self.awaiting += usize::from(awaits.is_empty());
        awaits.push(id);
        if let Some(call) = self.calls.get_mut(&id) {
            let before = call.turn(id);
            call.awaited_by.push(caller);
            call.is_nested = true;
            let waiting = &mut self.effects[call.effect].waiting;
            if waiting.remove(&before) {
                waiting.insert(call.turn(id));
            }
        }
        if position != u64::MAX {
            self.asked(id, position);
        }
        self.moved(id);
        self.starts_again_at_turn(id);
        // It rests after a failure, and the caller would wait for it until it is at its turn
        // itself.
        if self
            .calls
            .get(&id)
            .is_some_and(|call| call.state == CallState::FailedEarly)
        {
            self.fails_for_caller(id, caller, true);
        }
    }

    fn fails_for_caller(&mut self, id: CallId, caller: CallId, is_abort: bool) {
        self.to_do.failed_for_callers.push(FailedForCaller {
            call: id,
            caller,
            is_abort,
        });
        self.stops_awaiting(caller, id);
        if let Some(call) = self.calls.get_mut(&id) {
            call.awaited_by.retain(|&other| other != caller);
        }
    }

    fn stops_awaiting(&mut self, caller: CallId, id: CallId) {
        if let Some(call) = self.calls.get_mut(&caller) {
            let before = call.awaits.len();
            call.awaits.retain(|&other| other != id);
            self.awaiting -= usize::from(before > 0 && call.awaits.is_empty());
        }
    }

    // --- Who comes first. ---

    /// Updates the place of the call, and whether it is made at all, after a change of what waits
    /// for it.
    fn moved(&mut self, id: CallId) {
        let Some(call) = self.calls.get(&id) else {
            return;
        };
        let callers = call.awaited_by.iter();
        let nearest = callers
            .filter_map(|caller| self.calls.get(caller))
            .map(|caller| caller.position)
            .chain(call.wanted_by.first().copied())
            .min();
        let is_wanted = nearest.is_some() || call.is_nested;
        let (before, state, was_read, effect) =
            (call.position, call.state, call.was_read, call.effect);
        let position = match nearest {
            // The effect that awaited it is made again for the same event. If this one had moved
            // back until then, that effect would take its slot each time.
            Some(nearest) if call.is_nested => nearest.min(before),
            nearest => nearest.unwrap_or(before),
        };
        let Effect {
            waiting, settings, ..
        } = &mut self.effects[effect];
        let has_stored_outputs = settings.has_stored_outputs;
        if let Some(call) = self.calls.get_mut(&id) {
            if state == CallState::WaitingForSlot {
                waiting.remove(&call.turn(id));
            }
            call.position = position;
            if state == CallState::WaitingForSlot {
                if is_wanted {
                    waiting.insert(call.turn(id));
                } else {
                    call.state = CallState::Unwanted;
                }
            }
        }
        if state == CallState::Unwanted && is_wanted {
            if has_stored_outputs && !was_read {
                self.enter(id, CallState::ReadingStored);
                self.to_do.reads.push(id);
            } else {
                self.enter(id, CallState::WaitingForSlot);
            }
        }
        if position < before {
            let awaits = self.calls.get(&id).map(|call| call.awaits.clone());
            for child in awaits.into_iter().flatten() {
                self.moved(child);
            }
        }
    }

    /// Changes the state of the call, along with all that is kept about calls in the old and the
    /// new state.
    fn enter(&mut self, id: CallId, state: CallState) {
        let Some(call) = self.calls.get_mut(&id) else {
            return;
        };
        let before = std::mem::replace(&mut call.state, state);
        let (turn, effect) = (call.turn(id), call.effect);
        match before {
            CallState::WaitingForSlot => {
                self.effects[call.effect].waiting.remove(&turn);
            }
            CallState::Running { until_ms, .. } => {
                self.running -= 1;
                if let Some(until_ms) = until_ms {
                    self.timers.remove(&(until_ms, id));
                }
                let awaits = std::mem::take(&mut call.awaits);
                self.awaiting -= usize::from(!awaits.is_empty());
                for child in awaits {
                    if let Some(child) = self.calls.get_mut(&child) {
                        child.awaited_by.retain(|&other| other != id);
                    }
                    self.moved(child);
                }
            }
            CallState::WaitingToRetry { at_ms } => {
                self.timers.remove(&(at_ms, id));
            }
            CallState::Unwanted
            | CallState::ReadingStored
            | CallState::FailedEarly
            | CallState::HasOutput => {}
        }
        match state {
            CallState::WaitingForSlot => {
                self.waited += 1;
                if let Some(call) = self.calls.get_mut(&id) {
                    call.waits_since = self.waited;
                    self.effects[effect].waiting.insert(call.turn(id));
                }
            }
            CallState::Running { until_ms, .. } => {
                self.running += 1;
                if let Some(until_ms) = until_ms {
                    self.timers.insert((until_ms, id));
                }
            }
            CallState::WaitingToRetry { at_ms } => {
                self.timers.insert((at_ms, id));
            }
            CallState::Unwanted
            | CallState::ReadingStored
            | CallState::FailedEarly
            | CallState::HasOutput => {}
        }
    }

    /// Whether an event at its turn needs the call, or a stored one that didn't wait for it. Then
    /// the input comes of right rows, and another attempt is worth making.
    fn is_at_turn(&self, call: &Call) -> bool {
        let is_reached = |&position: &u64| position < self.front || self.turn == Some(position);
        // The effect that awaited it may have timed out, and will be called again.
        call.is_nested && is_reached(&call.position)
            || call.wanted_by.first().is_some_and(is_reached)
            || call
                .awaited_by
                .iter()
                .any(|caller| self.is_running_at_turn(*caller))
    }

    fn is_running_at_turn(&self, id: CallId) -> bool {
        self.calls.get(&id).is_some_and(|call| {
            matches!(
                call.state,
                CallState::Running {
                    is_at_turn: true,
                    ..
                }
            )
        })
    }

    fn starts_again_at_turn(&mut self, id: CallId) {
        if self
            .calls
            .get(&id)
            .is_some_and(|call| call.state == CallState::FailedEarly && self.is_at_turn(call))
        {
            self.enter(id, CallState::WaitingForSlot);
        }
    }

    // --- What came of the calls. ---

    /// JavaScript looked for the output in storage. Returns whether it is there now.
    pub(crate) fn was_read(&mut self, id: CallId, is_there: bool) -> bool {
        let Some(call) = self.calls.get_mut(&id) else {
            return false;
        };
        call.was_read = true;
        if call.state != CallState::ReadingStored {
            return false;
        }
        if is_there {
            call.is_from_storage = true;
            self.has_come(id);
            return true;
        }
        self.enter(id, CallState::Unwanted);
        self.moved(id);
        false
    }

    /// The attempt ended, and had made the calls in `uses`. Returns whether the output is there
    /// now.
    pub(crate) fn attempt_ended(
        &mut self,
        id: CallId,
        attempt: u32,
        end: AttemptEnd,
        uses: Vec<CallId>,
        now_ms: u64,
    ) -> bool {
        let Some(call) = self.calls.get_mut(&id) else {
            return false;
        };
        let is_known = matches!(call.state, CallState::Running { .. }) && call.attempts == attempt;
        match end {
            // An attempt that timed out may return before JavaScript hears that it did.
            AttemptEnd::Returned { is_to_be_stored } if call.state != CallState::HasOutput => {
                call.is_to_be_stored = is_to_be_stored;
                call.uses = uses;
                self.has_come(id);
                true
            }
            AttemptEnd::Failed | AttemptEnd::Aborted if is_known => {
                self.has_failed(id, end, now_ms);
                false
            }
            AttemptEnd::Returned { .. } | AttemptEnd::Failed | AttemptEnd::Aborted => false,
        }
    }

    fn has_come(&mut self, id: CallId) {
        self.enter(id, CallState::HasOutput);
        let Some(call) = self.calls.get_mut(&id) else {
            return;
        };
        call.wanted_by.clear();
        call.has_failed = false;
        call.failures = 0;
        let is_used = std::mem::take(&mut call.is_used);
        for caller in std::mem::take(&mut call.awaited_by) {
            self.stops_awaiting(caller, id);
        }
        if is_used {
            self.used_by_stored(id);
        }
    }

    fn has_failed(&mut self, id: CallId, end: AttemptEnd, now_ms: u64) {
        let Some(call) = self.calls.get_mut(&id) else {
            return;
        };
        let CallState::Running { is_at_turn, .. } = call.state else {
            return;
        };
        let had_failed = std::mem::replace(&mut call.has_failed, true);
        let effect = call.effect;
        let backoff = self.effects[effect].settings.backoff;
        if let Some(backoff) = backoff
            && is_at_turn
            && had_failed
            && end == AttemptEnd::Failed
        {
            if call.failures == 0 {
                call.failing_since_ms = now_ms;
            }
            call.failures += 1;
            let wait_ms = backoff.wait_ms(call.failures);
            self.to_do.retried.push(RetriedCall {
                call: id,
                failures: call.failures,
                failing_for_ms: now_ms - call.failing_since_ms,
                wait_ms,
            });
            let at_ms = now_ms + wait_ms;
            self.enter(id, CallState::WaitingToRetry { at_ms });
            return;
        }
        self.enter(id, CallState::FailedEarly);
        let callers = self
            .calls
            .get(&id)
            .map(|call| call.awaited_by.clone())
            .unwrap_or_default();
        for caller in callers {
            // A caller at its turn only hears of a failure that counts. Another attempt follows.
            let is_caller_at_turn = self.is_running_at_turn(caller);
            if is_caller_at_turn && (!is_at_turn || backoff.is_some()) {
                continue;
            }
            self.fails_for_caller(id, caller, !is_caller_at_turn);
        }
        if is_at_turn && had_failed {
            self.fails_for_events(id);
        }
        self.moved(id);
        self.starts_again_at_turn(id);
    }

    /// The call failed for good for the event at its turn, whose handler gets the error, and for
    /// stored events. The other events that wait for it get another attempt at their turn.
    fn fails_for_events(&mut self, id: CallId) {
        let Some(call) = self.calls.get_mut(&id) else {
            return;
        };
        call.has_failed = false;
        call.is_called_to_count = false;
        let is_stored = |position: u64| position < self.front;
        while let Some(&position) = call.wanted_by.first()
            && (is_stored(position) || self.turn == Some(position))
        {
            call.wanted_by.pop_first();
            if is_stored(position) {
                if self.to_do.failed_for_stored.last() != Some(&id) {
                    self.to_do.failed_for_stored.push(id);
                }
            } else if let Some(wants) = self.by_event.get_mut(&position) {
                let before = wants.calls.len();
                wants.calls.retain(|&other| other != id);
                if wants.calls.len() < before {
                    self.to_do.failed_for_front.push(id);
                    self.failed_at_turn.push(id);
                }
            }
        }
    }

    // --- What becomes of the outputs. ---

    /// The event is stored. The calls it made and didn't wait for are still made.
    pub(crate) fn event_stored(&mut self, position: u64) {
        self.held_back.remove(&position);
        self.front = position + 1;
        self.failed_at_turn.clear();
        let wants = self.by_event.remove(&position).unwrap_or_default();
        self.drop_wants(position, &wants, &wants.unawaited);
        for &id in &wants.unawaited {
            self.want(id, position, true);
            self.starts_again_at_turn(id);
        }
    }

    /// A stored event used the output, or made the call without waiting for the output.
    pub(crate) fn used_by_stored(&mut self, id: CallId) {
        let mut used = vec![id];
        while let Some(id) = used.pop() {
            let Some(call) = self.calls.get_mut(&id) else {
                continue;
            };
            if std::mem::replace(&mut call.is_used, true) || call.state != CallState::HasOutput {
                continue;
            }
            if std::mem::take(&mut call.is_to_be_stored) {
                call.is_stored = true;
                self.to_do.to_store.push(id);
            }
            used.append(&mut call.uses);
        }
    }

    /// Has JavaScript let go of outputs that no event from the front on asked for, once there are
    /// too many. Those that were read from storage go last, because a later event is more likely to
    /// ask for them again.
    pub(crate) fn let_go_of_unused(&mut self, front: u64) {
        let mut left = self.calls.len();
        for with_read in [false, true] {
            if left < self.most_outputs {
                return;
            }
            let mut unused: Vec<CallId> = self
                .calls
                .iter()
                .filter(|(_, call)| {
                    call.is_from_storage == with_read
                        && call.last_asked_by < front
                        && call.wanted_by.is_empty()
                        && call.awaited_by.is_empty()
                        && matches!(
                            call.state,
                            CallState::HasOutput | CallState::Unwanted | CallState::FailedEarly
                        )
                })
                .map(|(&id, _)| id)
                .collect();
            unused.sort_unstable();
            left -= unused.len();
            self.to_do.to_let_go_of.append(&mut unused);
        }
    }

    pub(crate) fn let_go_of(&mut self, id: CallId) {
        self.enter(id, CallState::Unwanted);
        if let Some(call) = self.calls.remove(&id)
            && call.is_stored
        {
            self.effects[call.effect].settings.has_stored_outputs = true;
        }
    }

    // --- Time. ---

    /// Ends the attempts whose timeout passed, and queues the calls that are due to be made again.
    pub(crate) fn time_passed(&mut self, now_ms: u64) {
        while let Some(&(at_ms, id)) = self.timers.first()
            && at_ms <= now_ms
        {
            self.timers.pop_first();
            let Some(call) = self.calls.get(&id) else {
                continue;
            };
            if matches!(call.state, CallState::Running { .. }) {
                self.to_do.timed_out.push((id, call.attempts));
                self.has_failed(id, AttemptEnd::Failed, now_ms);
            } else {
                self.enter(id, CallState::WaitingForSlot);
                self.moved(id);
            }
        }
    }

    /// What JavaScript is to do now, and when there may be more to do. `is_at_turn` tells whether
    /// the run that counts may come for the event at `front`.
    pub(crate) fn plan(
        &mut self,
        now_ms: u64,
        front: u64,
        is_at_turn: bool,
    ) -> (EffectsToDo, Option<u64>) {
        self.front = front;
        let turn = is_at_turn.then_some(front);
        if self.turn != turn {
            self.failed_at_turn.clear();
        }
        self.turn = turn;
        let at_turn = turn.and_then(|turn| self.by_event.get(&turn));
        for id in at_turn.map(|wants| wants.calls.clone()).unwrap_or_default() {
            self.starts_again_at_turn(id);
        }
        self.start_calls(now_ms);
        let mut next = self.timers.first().map(|&(at_ms, _)| at_ms);
        for (number, effect) in (0..).zip(&mut self.effects) {
            let Some(EffectRateLimit { per_ms, .. }) = effect.settings.rate_limit else {
                continue;
            };
            let waiting = u32::try_from(effect.waiting.len()).unwrap_or(u32::MAX);
            if waiting > 0 && effect.calls_left == 0 {
                effect.waiting_since_ms.get_or_insert(now_ms);
                let opens_ms = effect.window_from_ms + u64::from(per_ms);
                // It is open already where others have to be over first.
                if opens_ms > now_ms {
                    next = Some(next.map_or(opens_ms, |next| next.min(opens_ms)));
                }
            }
            let told = (waiting, effect.waited_ms);
            if std::mem::replace(&mut effect.told, told) != told {
                self.to_do.waiting_for_limits.push(WaitingForLimit {
                    effect: number,
                    calls: waiting,
                    waited_ms: effect.waited_ms,
                });
            }
        }
        (std::mem::take(&mut self.to_do), next)
    }

    /// Starts as many calls as may run at once, for the nearest events first, whatever their
    /// effect.
    fn start_calls(&mut self, now_ms: u64) {
        let mut nearest: BTreeSet<(Turn, usize)> = BTreeSet::new();
        for (number, effect) in self.effects.iter().enumerate() {
            nearest.extend(effect.waiting.first().map(|&turn| (turn, number)));
        }
        // A call that awaits another doesn't count, or the other might never get its place.
        while self.running - self.awaiting < self.most_at_once
            && let Some(((.., id), number)) = nearest.pop_first()
        {
            let effect = &mut self.effects[number];
            if !effect.takes_slot(now_ms) {
                continue;
            }
            let timeout_ms = effect.settings.timeout_ms;
            let Some(call) = self.calls.get_mut(&id) else {
                continue;
            };
            call.attempts += 1;
            call.has_failed |= call.is_called_to_count;
            self.to_do.calls.push((id, call.attempts));
            let is_at_turn = self
                .calls
                .get(&id)
                .is_some_and(|call| self.is_at_turn(call));
            self.enter(
                id,
                CallState::Running {
                    is_at_turn,
                    until_ms: timeout_ms.map(|timeout_ms| now_ms + u64::from(timeout_ms)),
                },
            );
            let next = self.effects[number].waiting.first();
            nearest.extend(next.map(|&turn| (turn, number)));
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, BTreeSet};

    use proptest::prelude::*;

    use super::{
        AttemptEnd, CallId, EffectBackoff, EffectRateLimit, EffectToCall, EffectsToDo,
        FailedForCaller, RunEffects,
    };

    #[derive(Clone, Debug)]
    struct Attempt {
        lasts_ms: u64,
        fails: bool,
    }

    #[derive(Clone, Debug)]
    struct Input {
        effect: usize,
        /// The last goes for all after it, and works.
        attempts: Vec<Attempt>,
        /// The effect awaits this input's output first, one after its own.
        child: Option<usize>,
    }

    /// The calls in so many milliseconds, the timeout, and whether failures are retried.
    type Options = (Option<(u32, u32)>, Option<u32>, bool);

    #[derive(Clone, Debug)]
    struct Case {
        effects: Vec<Options>,
        inputs: Vec<Input>,
        /// The inputs each event calls for, all at once, and whether it goes on without.
        events: Vec<(Vec<usize>, bool)>,
        most_at_once: usize,
    }

    const EFFECTS: usize = 3;
    const INPUTS: usize = 9;

    fn case() -> impl Strategy<Value = Case> {
        let effect = (
            proptest::option::of((1..4_u32, 1..30_u32)),
            proptest::option::of(8..20_u32),
            any::<bool>(),
        );
        let attempt =
            (0..12_u64, any::<bool>()).prop_map(|(lasts_ms, fails)| Attempt { lasts_ms, fails });
        let input = (
            0..EFFECTS,
            proptest::collection::vec(attempt, 0..3),
            proptest::option::weighted(0.3, 1..INPUTS),
        );
        let event = (proptest::collection::vec(0..INPUTS, 0..4), any::<bool>());
        (
            proptest::collection::vec(effect, EFFECTS),
            proptest::collection::vec(input, INPUTS),
            proptest::collection::vec(event, 1..12),
            1..5_usize,
        )
            .prop_map(|(effects, inputs, events, most_at_once)| Case {
                effects,
                inputs: inputs
                    .into_iter()
                    .enumerate()
                    .map(|(at, (effect, attempts, child))| Input {
                        effect,
                        attempts,
                        child: child
                            .map(|ahead| at + ahead)
                            .filter(|&child| child < INPUTS),
                    })
                    .collect(),
                events,
                most_at_once,
            })
    }

    #[derive(Clone, Copy, Debug, PartialEq)]
    enum Doing {
        AwaitsChild,
        Until(u64),
    }

    /// JavaScript, as far as effects go.
    #[derive(Default)]
    struct Model {
        now_ms: u64,
        running: BTreeMap<usize, (u32, u64, Doing)>,
        reading: BTreeSet<usize>,
        attempts: BTreeMap<usize, u32>,
        /// Those some attempt awaited, at first for the event at the position.
        awaited: BTreeMap<usize, usize>,
        failures: BTreeMap<usize, u32>,
        outputs: BTreeSet<usize>,
        /// Calls that are not to start, as told: they wait to be retried, or for their turn.
        resting: BTreeSet<usize>,
        started: Vec<(u64, usize)>,
        told_front: BTreeSet<(usize, usize)>,
        /// Whose failure events stored before were told.
        told_stored: BTreeSet<usize>,
    }

    fn id_of(input: usize) -> CallId {
        CallId(u32::try_from(input).expect("a few inputs"))
    }

    fn input_of(CallId(id): CallId) -> usize {
        id as usize
    }

    struct Test {
        case: Case,
        effects: RunEffects,
        model: Model,
        front: usize,
    }

    impl Test {
        fn new(case: Case) -> Test {
            let mut effects = RunEffects::new(case.most_at_once, usize::MAX);
            for &(limit, timeout_ms, retries) in &case.effects {
                effects.add_effect(
                    EffectToCall {
                        timeout_ms,
                        backoff: retries.then_some(EffectBackoff {
                            initial_ms: 2.,
                            factor: 2.,
                            max_ms: 7.,
                        }),
                        rate_limit: limit.map(|(calls, per_ms)| EffectRateLimit { calls, per_ms }),
                        has_stored_outputs: timeout_ms.is_some(),
                    },
                    0,
                );
            }
            for (at, input) in case.inputs.iter().enumerate() {
                effects.add_call(id_of(at), u32::try_from(input.effect).expect("a few"));
            }
            let mut test = Test {
                case,
                effects,
                model: Model::default(),
                front: 0,
            };
            for event in 0..test.case.events.len() {
                test.run_event(event);
            }
            test
        }

        fn missing(&self, event: usize) -> Vec<usize> {
            let (inputs, _) = &self.case.events[event];
            let mut missing = inputs.clone();
            missing.sort_unstable();
            missing.dedup();
            missing.retain(|&input| {
                !self.model.outputs.contains(&input)
                    && !self.model.told_front.contains(&(event, input))
            });
            missing
        }

        fn run_event(&mut self, event: usize) {
            let calls = self.missing(event).into_iter().map(id_of).collect();
            let (waited, unawaited) = if self.case.events[event].1 {
                (calls, Vec::new())
            } else {
                (Vec::new(), calls)
            };
            self.effects
                .run_called(event as u64, waited, unawaited, true);
        }

        fn store_events(&mut self) {
            while self.front < self.case.events.len()
                && (!self.case.events[self.front].1 || self.missing(self.front).is_empty())
            {
                self.effects.event_stored(self.front as u64);
                self.front += 1;
            }
        }

        fn wants(&self, event: usize, input: usize) -> bool {
            let (inputs, waits) = &self.case.events[event];
            inputs.contains(&input)
                && (event >= self.front || !waits)
                && !self.model.told_front.contains(&(event, input))
        }

        /// The nearest event a call that isn't over is for.
        fn position(&self, input: usize) -> Option<usize> {
            let events = (0..self.case.events.len()).find(|&event| self.wants(event, input));
            let callers = self.model.running.iter();
            let callers = callers
                .filter(|&(&caller, &(.., doing))| {
                    doing == Doing::AwaitsChild && self.case.inputs[caller].child == Some(input)
                })
                .filter_map(|(&caller, _)| self.position(caller));
            callers.chain(events).min()
        }

        /// The same. One that an attempt of another awaited keeps the nearest there ever was.
        fn place(&self, input: usize) -> Option<usize> {
            let Some(&awaited) = self.model.awaited.get(&input) else {
                return self.position(input);
            };
            let mut events = self.case.events.iter();
            let ever = events.position(|(inputs, _)| inputs.contains(&input));
            let callers = self.model.running.keys().copied();
            let callers = callers
                .filter(|&caller| self.case.inputs[caller].child == Some(input))
                .filter_map(|caller| self.place(caller));
            callers.chain(ever).chain([awaited]).min()
        }

        fn ends(&mut self, input: usize, attempt: u32, end: AttemptEnd) {
            self.model.running.remove(&input);
            let has_output = matches!(end, AttemptEnd::Returned { .. });
            let landed = self.effects.attempt_ended(
                id_of(input),
                attempt,
                end,
                Vec::new(),
                self.model.now_ms,
            );
            assert_eq!(landed, has_output);
            if has_output {
                self.has_output(input);
            } else {
                *self.model.failures.entry(input).or_default() += 1;
                self.model.resting.insert(input);
            }
        }

        fn has_output(&mut self, input: usize) {
            self.model.outputs.insert(input);
            for (&caller, (.., doing)) in &mut self.model.running {
                if *doing == Doing::AwaitsChild && self.case.inputs[caller].child == Some(input) {
                    *doing = Doing::Until(self.model.now_ms);
                }
            }
            for event in self.front..self.case.events.len() {
                self.run_event(event);
            }
        }

        fn lasts(&self, input: usize) -> Attempt {
            let done = self.model.attempts[&input] as usize - 1;
            let attempts = &self.case.inputs[input].attempts;
            attempts.get(done).cloned().unwrap_or(Attempt {
                lasts_ms: 3,
                fails: false,
            })
        }

        /// Does what it is told, and checks that it was right.
        fn act(&mut self, to_do: EffectsToDo) {
            let EffectsToDo {
                reads,
                calls,
                timed_out,
                retried: _,
                failed_for_callers,
                failed_for_front,
                failed_for_stored,
                ..
            } = to_do;
            for (id, attempt) in timed_out {
                let input = input_of(id);
                let (running, since, _) = self.model.running.remove(&input).expect("it runs");
                let timeout_ms = self.case.effects[self.case.inputs[input].effect].1;
                assert_eq!(
                    (running, Some(self.model.now_ms - since)),
                    (attempt, timeout_ms.map(u64::from))
                );
                *self.model.failures.entry(input).or_default() += 1;
                self.model.resting.insert(input);
            }
            for id in failed_for_front {
                self.model.told_front.insert((self.front, input_of(id)));
            }
            let told = failed_for_stored.into_iter().map(input_of);
            self.model.told_stored.extend(told);
            for FailedForCaller {
                call,
                caller,
                is_abort,
            } in failed_for_callers
            {
                let caller = input_of(caller);
                if self.case.inputs[caller].child != Some(input_of(call)) {
                    panic!("told of a call it never made");
                }
                // One that timed out with it hears of nothing.
                if let Some(&(attempt, ..)) = self.model.running.get(&caller) {
                    let end = if is_abort {
                        AttemptEnd::Aborted
                    } else {
                        AttemptEnd::Failed
                    };
                    self.ends(caller, attempt, end);
                }
            }
            for id in reads {
                assert!(
                    self.model.reading.insert(input_of(id)),
                    "read twice at once"
                );
            }
            let mut furthest: BTreeMap<usize, usize> = BTreeMap::new();
            for (id, attempt) in calls {
                let input = input_of(id);
                let position = self.place(input).expect("somebody wants it");
                let effect = self.case.inputs[input].effect;
                let furthest = furthest.entry(effect).or_default();
                *furthest = position.max(*furthest);
                self.model.resting.remove(&input);
                let attempts = self.model.attempts.entry(input).or_default();
                *attempts += 1;
                let failures = self.model.failures.get(&input).copied().unwrap_or_default();
                assert_eq!(
                    (attempt, *attempts, self.model.outputs.contains(&input)),
                    (failures + 1, attempt, false)
                );
                self.model.started.push((self.model.now_ms, effect));
                let until_ms = self.model.now_ms + self.lasts(input).lasts_ms;
                let child = self.case.inputs[input].child;
                let doing = match child {
                    Some(child) if !self.model.outputs.contains(&child) => Doing::AwaitsChild,
                    Some(_) | None => Doing::Until(until_ms),
                };
                self.model
                    .running
                    .insert(input, (attempt, self.model.now_ms, doing));
                if doing == Doing::AwaitsChild
                    && let Some(child) = child
                {
                    self.effects.add_awaiter(id_of(child), id);
                    let awaited = self.model.awaited.entry(child).or_insert(position);
                    *awaited = position.min(*awaited);
                }
            }
            for (&effect, &furthest) in &furthest {
                for input in 0..INPUTS {
                    let Model {
                        running,
                        reading,
                        outputs,
                        resting,
                        ..
                    } = &self.model;
                    let waits = self.case.inputs[input].effect == effect
                        && !running.contains_key(&input)
                        && !reading.contains(&input)
                        && !outputs.contains(&input)
                        && !resting.contains(&input);
                    // What an effect called just now wasn't there to choose from.
                    let is_new = running
                        .iter()
                        .any(|(&caller, _)| self.case.inputs[caller].child == Some(input));
                    if waits
                        && !is_new
                        && let Some(position) = self.place(input)
                    {
                        assert!(position >= furthest, "a further one came first");
                    }
                }
            }
        }

        fn check_limits(&self) {
            let busy = self.model.running.values();
            let busy = busy.filter(|(.., doing)| *doing != Doing::AwaitsChild);
            // Those whose child came go on beside the ones that took their places.
            assert!(busy.count() <= self.case.most_at_once * 2 + INPUTS);
            for (effect, (limit, ..)) in self.case.effects.iter().enumerate() {
                let Some((calls, per_ms)) = *limit else {
                    continue;
                };
                let (mut from_ms, mut started) = (0, 0);
                for &(at_ms, of) in &self.model.started {
                    if of != effect {
                        continue;
                    }
                    if at_ms >= from_ms + u64::from(per_ms) {
                        (from_ms, started) = (at_ms, 0);
                    }
                    started += 1;
                    assert!(started <= calls, "more calls in a window than the limit");
                }
            }
        }

        fn run(mut self) {
            let mut turns = 0;
            loop {
                turns += 1;
                assert!(turns < 5_000, "it never ends");
                self.store_events();
                self.effects.time_passed(self.model.now_ms);
                let is_at_turn = self.front < self.case.events.len();
                let (to_do, wake_at_ms) =
                    self.effects
                        .plan(self.model.now_ms, self.front as u64, is_at_turn);
                let is_idle = to_do == EffectsToDo::default();
                self.act(to_do);
                self.check_limits();
                if !is_idle {
                    continue;
                }
                if let Some(input) = self.model.reading.pop_first() {
                    // Every other one has it, but none that calls another.
                    let is_there = input % 2 == 0 && self.case.inputs[input].child.is_none();
                    self.effects.was_read(id_of(input), is_there);
                    if is_there {
                        self.has_output(input);
                    }
                    continue;
                }
                let ends = self.model.running.iter();
                let ends = ends.filter_map(|(&input, &(attempt, _, doing))| match doing {
                    Doing::Until(at_ms) => Some((at_ms, input, attempt)),
                    Doing::AwaitsChild => None,
                });
                let next = ends.min();
                match (next, wake_at_ms) {
                    (Some((at_ms, input, attempt)), wake)
                        if wake.is_none_or(|wake| at_ms < wake) =>
                    {
                        self.model.now_ms = self.model.now_ms.max(at_ms);
                        let end = if self.lasts(input).fails {
                            AttemptEnd::Failed
                        } else {
                            AttemptEnd::Returned {
                                is_to_be_stored: false,
                            }
                        };
                        self.ends(input, attempt, end);
                    }
                    (_, Some(wake)) => {
                        assert!(wake > self.model.now_ms, "it asked to be woken before");
                        self.model.now_ms = wake;
                    }
                    (_, None) => break,
                }
            }
            assert_eq!(
                self.front,
                self.case.events.len(),
                "an event waits for ever"
            );
            for (inputs, waits) in &self.case.events {
                for input in inputs {
                    assert!(
                        *waits
                            || self.model.outputs.contains(input)
                            || self.model.told_stored.contains(input),
                        "an event went on without a call nobody made to its end"
                    );
                }
            }
        }
    }

    #[test]
    fn a_rollback_gives_no_new_calls_within_a_rate_limit() {
        let mut effects = RunEffects::new(10, usize::MAX);
        effects.add_effect(
            EffectToCall {
                rate_limit: Some(EffectRateLimit {
                    calls: 1,
                    per_ms: 500,
                }),
                ..EffectToCall::default()
            },
            0,
        );
        effects.add_call(CallId(0), 0);
        effects.run_called(1, vec![CallId(0)], Vec::new(), true);
        let (before, _) = effects.plan(0, 1, true);
        effects.start_over(1, true);
        effects.add_call(CallId(1), 0);
        effects.run_called(1, vec![CallId(1)], Vec::new(), true);
        let (within, opens_at) = effects.plan(10, 1, true);
        let (after, _) = effects.plan(500, 1, true);
        assert_eq!(
            (before.calls, within.calls, opens_at, after.calls),
            (
                vec![(CallId(0), 1)],
                Vec::new(),
                Some(500),
                vec![(CallId(1), 1)]
            )
        );
    }

    proptest! {
        #![proptest_config(ProptestConfig { cases: 2_000, ..ProptestConfig::default() })]

        #[test]
        fn makes_each_call_once_unless_it_fails_the_nearest_first_and_within_limits(
            case in case()
        ) {
            Test::new(case).run();
        }
    }
}
