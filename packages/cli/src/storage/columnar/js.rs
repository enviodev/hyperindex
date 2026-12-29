//! Lending an [`Arena`]'s memory to JavaScript and taking it back.
//!
//! The ownership and phase rules this code has to keep are written down at the
//! top of [`super`]. Read them before changing anything here.

use parking_lot::Mutex;
use std::collections::HashMap;

use napi::bindgen_prelude::{ArrayBuffer, FromNapiValue, Object};
use napi::{Env, JsValue};

use super::{Arena, ColumnKind, RowWidths};

/// Wraps arena memory in an `ArrayBuffer` JavaScript can write through.
///
/// The finalize callback deliberately does nothing: the arena owns these bytes
/// and frees them when it is dropped, so a collected `ArrayBuffer` must not.
fn lend<'env>(env: &'env Env, data: *mut u8, len: usize) -> napi::Result<ArrayBuffer<'env>> {
    // SAFETY: `data` is `len` bytes of an arena that outlives the buffer, as the
    // ownership rules in `super` require.
    let buffer = unsafe { ArrayBuffer::from_external(env, data, len, (), |_, _| ())? };
    // A runtime that refuses external backing stores (Electron, or Node run
    // with `--no-external-buffers`) hands back a copy instead, and napi says so
    // only by pointing the `ArrayBuffer` somewhere else. JavaScript would then
    // fill bytes Rust never reads, which no test downstream could tell from an
    // empty batch, so refuse the stage while it is still an error.
    // SAFETY: `buffer` is a live `ArrayBuffer` handle in this `env`.
    let actual = unsafe { ArrayBuffer::from_napi_value(env.raw(), buffer.raw())? };
    if !std::ptr::eq(actual.as_ptr(), data) {
        return Err(napi::Error::from_reason(
            "This runtime copies external ArrayBuffers instead of sharing them, so a staged \
             batch cannot be written in place.",
        ));
    }
    Ok(buffer)
}

/// Every buffer of `arena`, column by column, in the order the column's kind
/// lays them out. The arena is in its filling phase from here on.
pub(crate) fn expose<'env>(
    env: &'env Env,
    arena: &mut Arena,
) -> napi::Result<Vec<ArrayBuffer<'env>>> {
    let mut buffers = Vec::new();
    for column in arena.columns.iter_mut() {
        for (data, len) in column.buffers() {
            buffers.push(lend(env, data, len)?);
        }
    }
    Ok(buffers)
}

/// Replaces one variable-width column's payload with a larger one holding the
/// same bytes. `stale` has to be the buffer that describes the allocation about
/// to move, which the arena checks: detaching some other buffer would leave a
/// live view over memory this is about to free.
///
/// The growth runs before the detach, so a column too wide to grow leaves
/// `stale` attached and still the column's payload: an abort can then detach
/// it, and the error the caller sees is the one that says why. Nothing runs
/// between the two: JavaScript is blocked in this call, so the moment where the
/// old buffer describes a freed allocation is not one it can write in.
pub(crate) fn grow<'env>(
    env: &'env Env,
    arena: &mut Arena,
    column: u32,
    needed: u32,
    stale: ArrayBuffer,
) -> napi::Result<ArrayBuffer<'env>> {
    let (data, len) = arena
        .grow(column as usize, needed as usize, stale.as_ptr())
        .map_err(to_napi)?;
    stale.detach()?;
    lend(env, data, len)
}

/// Ends the lending phase, in whichever direction it ran: detaches every buffer
/// JavaScript hands back, then checks that this covered all of the arena's. A
/// buffer the caller forgot would be a live view over memory Rust is about to
/// read and then free, so it fails instead, and the caller has to keep the
/// arena rather than free it.
///
/// Does nothing for an arena that is already detached, which is the abort after
/// a commit that detached everything and then failed to seal. Counting those
/// buffers as missing would report the cleanup instead of the failure.
pub(crate) fn detach_all(arena: &mut Arena, buffers: Vec<ArrayBuffer>) -> napi::Result<()> {
    if !arena.is_lent() {
        return Ok(());
    }
    let mut detached = Vec::with_capacity(buffers.len());
    for buffer in buffers {
        // A payload superseded by `grow` is already detached, and has no
        // pointer left to match against the arena's.
        if buffer.is_detached()? {
            continue;
        }
        detached.push(buffer.as_ptr());
        buffer.detach()?;
    }
    if let Some(missed) = arena
        .buffer_ptrs()
        .into_iter()
        .position(|buffer| !detached.contains(&buffer))
    {
        return Err(napi::Error::from_reason(format!(
            "Buffer {missed} of the staged batch was not handed back to be detached."
        )));
    }
    arena.finish_lending();
    Ok(())
}

fn to_napi(err: anyhow::Error) -> napi::Error {
    napi::Error::from_reason(format!("{err:#}"))
}

/// Hands a filled arena's buffers to JavaScript to read from. The mirror of
/// [`expose`]: the same memory, lent the other way round, and taken back by the
/// same [`detach_all`].
pub(crate) fn lend_for_reading<'env>(
    env: &'env Env,
    arena: &mut Arena,
) -> napi::Result<Vec<ArrayBuffer<'env>>> {
    arena.start_reading().map_err(to_napi)?;
    // The buffers made before a failure never reach JavaScript, so nothing is
    // left lent.
    expose(env, arena).inspect_err(|_| arena.finish_lending())
}

/// What a staged batch holds, for sizing the next batch like it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum StagedLayout {
    /// An entity's changes, by its index in the schema.
    Changes(u32),
    RawEvents,
    EffectCache,
    Deliveries,
}

/// A batch lent to JavaScript to fill, and the names its columns are sealed
/// under.
pub(crate) struct Staged {
    /// The handler thread that fills it.
    pub thread_index: usize,
    pub names: Vec<String>,
    pub arena: Arena,
    pub layout: StagedLayout,
}

/// The batches lent out, by handle, from `begin` until a store takes them to
/// write.
#[derive(Default)]
pub(crate) struct Stages {
    batches: Mutex<HashMap<u32, Staged>>,
    /// By layout, the row widths its last committed batch sealed with.
    widths: Mutex<HashMap<StagedLayout, RowWidths>>,
}

impl Stages {
    /// Lays out a batch and lends JavaScript its buffers, as
    /// `{ handle, buffers }`. Nothing may await between here and `commit`.
    pub(crate) fn begin<'env>(
        &self,
        env: &'env Env,
        handle: u32,
        thread_index: usize,
        rows: u32,
        kinds: &[ColumnKind],
        names: Vec<String>,
        layout: StagedLayout,
    ) -> napi::Result<Object<'env>> {
        let mut arena = Arena::sized_for(rows as usize, kinds, self.widths.lock().get(&layout))
            .map_err(to_napi)?;
        let buffers = expose(env, &mut arena)?;
        // Storing the arena moves its `Vec` headers, not the allocations the
        // buffers above point into, so the lending survives the move.
        self.batches.lock().insert(
            handle,
            Staged {
                thread_index,
                names,
                arena,
                layout,
            },
        );
        let mut result = Object::new(env)?;
        result.set("handle", handle)?;
        result.set("buffers", buffers)?;
        Ok(result)
    }

    #[cfg(test)]
    pub(crate) fn insert(&self, handle: u32, staged: Staged) {
        self.batches.lock().insert(handle, staged);
    }

    pub(crate) fn grow<'env>(
        &self,
        env: &'env Env,
        handle: u32,
        column: u32,
        needed: u32,
        stale: ArrayBuffer,
    ) -> napi::Result<ArrayBuffer<'env>> {
        let mut batches = self.batches.lock();
        let staged = batches.get_mut(&handle).ok_or_else(|| unknown(handle))?;
        grow(env, &mut staged.arena, column, needed, stale)
    }

    /// Ends the filling phase: every buffer is detached, so a view JavaScript
    /// kept throws rather than writing into memory Rust is about to read.
    pub(crate) fn commit(&self, handle: u32, buffers: Vec<ArrayBuffer>) -> napi::Result<()> {
        let mut batches = self.batches.lock();
        detach_or_abandon(&mut batches, handle, buffers)?;
        let staged = batches.get_mut(&handle).ok_or_else(|| unknown(handle))?;
        staged.arena.seal(&staged.names).map_err(to_napi)?;
        self.widths
            .lock()
            .insert(staged.layout, staged.arena.row_widths());
        Ok(())
    }

    /// Drops a batch that threw while it was being filled, detaching its
    /// buffers first. A batch that cannot hand them back is abandoned, which is
    /// safe, and the failure is returned for the caller to mention: the error
    /// that sent it here is the one worth throwing.
    pub(crate) fn abort(&self, handle: u32, buffers: Vec<ArrayBuffer>) -> Option<napi::Error> {
        let mut batches = self.batches.lock();
        if !batches.contains_key(&handle) {
            return None;
        }
        let failed = detach_or_abandon(&mut batches, handle, buffers).err();
        batches.remove(&handle);
        failed
    }

    /// Hands over a committed batch to be written. One that was never committed
    /// stays where it is, still lent out, for `abort` to take back.
    pub(crate) fn take_sealed(&self, handle: u32) -> napi::Result<Staged> {
        let mut batches = self.batches.lock();
        if !batches
            .get(&handle)
            .ok_or_else(|| unknown(handle))?
            .arena
            .is_sealed()
        {
            return Err(napi::Error::from_reason(format!(
                "Staged batch {handle} was never committed"
            )));
        }
        Ok(batches.remove(&handle).expect("checked above"))
    }

    /// Frees the batches of a thread that has ended, whose buffers went with it.
    pub(crate) fn release_staged_by(&self, thread_index: usize) {
        self.batches
            .lock()
            .retain(|_, staged| staged.thread_index != thread_index);
    }

    /// How many batches are lent out or waiting to be written.
    #[cfg(test)]
    pub(crate) fn count(&self) -> usize {
        self.batches.lock().len()
    }
}

fn unknown(handle: u32) -> napi::Error {
    napi::Error::from_reason(format!("Unknown staged batch {handle}"))
}

/// Detaches a staged batch's buffers. A batch that cannot hand them all back
/// still has a JavaScript view into its arena, and that allocation has to
/// outlive the view, so it leaves the registry without being freed. The handle
/// stops working, which is what makes the leak one batch rather than a write
/// into memory that has been handed to something else.
fn detach_or_abandon(
    batches: &mut HashMap<u32, Staged>,
    handle: u32,
    buffers: Vec<ArrayBuffer>,
) -> napi::Result<()> {
    let entry = batches.get_mut(&handle).ok_or_else(|| unknown(handle))?;
    let detached = detach_all(&mut entry.arena, buffers);
    if detached.is_err() {
        std::mem::forget(batches.remove(&handle));
    }
    detached
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_thread_that_ended_leaves_no_batches() {
        let stages = Stages::default();
        for thread_index in [0, 1] {
            stages.insert(
                u32::try_from(thread_index).unwrap(),
                Staged {
                    thread_index,
                    names: vec![],
                    arena: Arena::new(1, &[ColumnKind::F64]).unwrap(),
                    layout: StagedLayout::RawEvents,
                },
            );
        }
        stages.release_staged_by(1);
        assert_eq!(
            stages.batches.lock().keys().copied().collect::<Vec<_>>(),
            [0]
        );
    }

    /// A write that names a batch JavaScript never finished filling is refused,
    /// and the batch stays registered: its buffers are still lent out, and only
    /// `abort` may take them back. With no buffers to detach here, the abort
    /// abandons the batch rather than freeing memory a view may still reach.
    #[test]
    fn a_batch_never_committed_is_kept_for_abort() {
        let stages = Stages::default();
        let arena = Arena::new(1, &[ColumnKind::F64]).unwrap();
        stages.insert(
            1,
            Staged {
                thread_index: 0,
                names: vec![],
                arena,
                layout: StagedLayout::RawEvents,
            },
        );
        let refused = stages
            .take_sealed(1)
            .err()
            .map(|error| error.reason.clone());
        let kept = stages.count();
        let aborted = stages.abort(1, vec![]).map(|error| error.reason.clone());
        assert_eq!(
            (refused, kept, aborted, stages.count()),
            (
                Some("Staged batch 1 was never committed".to_string()),
                1,
                Some(
                    "Buffer 0 of the staged batch was not handed back to be detached.".to_string()
                ),
                0
            )
        );
    }
}
