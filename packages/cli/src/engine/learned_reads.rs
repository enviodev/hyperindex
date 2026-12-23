//! What each handler reads by id, learned from the ids its runs asked for, so
//! a batch arrives with those rows rather than asks for them one by one.
//!
//! An id is learned as a template: literal text and values of the event (a
//! param, as it is or lowercased, its source address, its chain id) or of a
//! row an earlier recipe reads (a pool's token). `1_0xabc#-887270` is the
//! chain id, `_`, a lowercased param, `#` and another param. An id with no
//! value in it is a constant. A row is read once the rows its template takes
//! fields of are there: in stages. Anything is learned once it explained two
//! ids, or one id twice.
//!
//! Learning wrong costs a read nothing asked for, never a wrong row. What the
//! rows a recipe names are read for is judged as it goes: one whose rows mostly
//! go unread, a read only some events make, is dropped until it's asked for as
//! much again.

use std::collections::HashMap;
use std::sync::Arc;

use super::entities::value::{Row, Value};
use crate::chain_buffer::EventValues;

/// A value an id is made of.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Source {
    Param(usize),
    SrcAddress,
    ChainId,
    /// The field of the row recipe `from` reads.
    Field {
        from: usize,
        field: usize,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Part {
    Literal(Box<str>),
    Value { source: Source, is_lowercase: bool },
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Ids {
    Template(Vec<Part>),
    /// Every element of the list field of the row recipe `from` reads.
    Elements {
        from: usize,
        field: usize,
    },
}

/// How the ids of the rows of `entity` a handler reads follow from an event.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Recipe {
    pub(crate) entity: u32,
    ids: Ids,
    /// How many rows are read one after another before this one's id is known.
    pub(crate) stage: usize,
    /// Another recipe takes a field of its row.
    pub(crate) is_taken_from: bool,
    /// Its rows mostly went unread, so it names none. It keeps its place, by
    /// which others take from it.
    is_dropped: bool,
}

impl Recipe {
    fn is_constant(&self) -> bool {
        match &self.ids {
            Ids::Template(parts) => parts.iter().all(|part| matches!(part, Part::Literal(_))),
            Ids::Elements { .. } => false,
        }
    }
}

/// A recipe of a chain's registration, by its place.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct RecipeId {
    pub(crate) chain_id: u64,
    pub(crate) registration: u32,
    pub(crate) recipe: usize,
}

/// What became of the rows a recipe named.
#[derive(Clone, Copy, Default)]
pub(crate) struct Named {
    pub(crate) rows: u32,
    pub(crate) unread: u32,
}

/// The event an id was asked for: its batch, and its place in it.
pub(crate) type AskedBy = (u64, u32);

/// The row of an entity by its id, where it is known.
pub(crate) trait KnownRows {
    fn row(&mut self, entity: u32, id: &str) -> Option<Row>;
}

#[derive(Default)]
struct HandlerReads {
    /// Shared with the batches being prepared, so learning goes on meanwhile.
    recipes: Arc<[Recipe]>,
    /// By recipe, since it was last judged.
    named: Vec<Named>,
    /// By recipe, the ids it would have named that were asked for since it was
    /// dropped.
    missed: Vec<u32>,
    /// What explained one id so far: that id, and the event it was asked for.
    candidates: HashMap<(u32, Ids), (Box<str>, AskedBy)>,
    /// The ids it may still learn from in `batch`: a batch's first teach what
    /// the rest would.
    budget: u32,
    /// The budget of the next batch: less after one that taught nothing.
    allowance: u32,
    has_learned: bool,
    batch: u64,
}

impl HandlerReads {
    fn live(&self) -> impl Iterator<Item = &Recipe> {
        self.recipes.iter().filter(|recipe| !recipe.is_dropped)
    }

    fn change_recipes(&mut self, change: impl FnOnce(&mut Vec<Recipe>)) {
        let mut recipes = self.recipes.to_vec();
        change(&mut recipes);
        self.named.resize(recipes.len(), Named::default());
        self.missed.resize(recipes.len(), 0);
        self.recipes = recipes.into();
    }
}

/// By chain and registration.
#[derive(Default)]
pub(crate) struct LearnedReads {
    handlers: HashMap<(u64, u32), HandlerReads>,
}

/// Past this many recipes the ids are not templates.
const MAX_RECIPES: usize = 32;
/// Of them, the ones that name the same row for every event.
const MAX_CONSTANTS: usize = 16;
/// With those dropped.
const MAX_RECIPES_EVER: usize = 128;
const MAX_IDS_PER_BATCH: u32 = 256;
const MIN_IDS_PER_BATCH: u32 = 16;
/// The rows a recipe names before it is judged by how many were read, and the
/// ids it takes to bring a dropped one back.
const ROWS_TO_JUDGE: u32 = 256;
/// Fewer rows read than one in this many isn't worth the others.
const MIN_READ_ONE_IN: u32 = 8;
const MAX_CANDIDATES: usize = 1024;
/// A longer list names rows a handler reads only some of.
const MAX_ELEMENTS: usize = 16;
/// Longer literal text is one event's data, not part of a template, as is a
/// longer run of digits: the day or hour of an event, which later ones have not.
const MAX_LITERAL: usize = 24;
const MAX_LITERAL_DIGITS: usize = 2;
/// A shorter value is found in an id by chance.
const MIN_VALUE: usize = 3;

/// A value as JavaScript writes it into an id.
fn text_of(value: &Value) -> Option<String> {
    match value {
        Value::Text(text) => Some(text.to_string()),
        Value::Number(number) => Some(number.to_string()),
        Value::Null | Value::Bool(_) | Value::Bytes(_) | Value::Timestamp(_) | Value::List(_) => {
            None
        }
    }
}

/// Appends the text to `id`.
fn push_text(id: &mut String, text: &str, is_lowercase: bool) {
    if !is_lowercase {
        id.push_str(text);
    } else if text.is_ascii() {
        let from = id.len();
        id.push_str(text);
        id[from..].make_ascii_lowercase();
    } else {
        id.push_str(&text.to_lowercase());
    }
}

impl Ids {
    /// The recipes whose rows it takes fields of.
    fn takes_from(&self) -> impl Iterator<Item = usize> {
        let (elements_of, parts) = match self {
            Ids::Elements { from, .. } => (Some(*from), &[][..]),
            Ids::Template(parts) => (None, &parts[..]),
        };
        let fields_of = parts.iter().filter_map(|part| match part {
            Part::Value {
                source: Source::Field { from, .. },
                ..
            } => Some(*from),
            Part::Value { .. } | Part::Literal(_) => None,
        });
        elements_of.into_iter().chain(fields_of)
    }
}

/// An event an id is predicted for, and what the recipes named so far.
struct EventRows<'a, K> {
    recipes: &'a [Recipe],
    ids: &'a [Option<String>],
    event: &'a EventValues,
    chain_id: u64,
    rows: &'a mut K,
}

impl<K: KnownRows> EventRows<'_, K> {
    fn row(&mut self, from: usize) -> Option<Row> {
        let id = self.ids.get(from)?.as_deref()?;
        self.rows.row(self.recipes[from].entity, id)
    }

    /// Writes the id the template makes into `id`. None when a value it takes
    /// isn't there.
    fn fill(&mut self, parts: &[Part], id: &mut String) -> Option<()> {
        id.clear();
        for part in parts {
            match part {
                Part::Literal(text) => id.push_str(text),
                Part::Value {
                    source,
                    is_lowercase,
                } => match source {
                    Source::Param(param) => push_text(id, self.event.param(*param)?, *is_lowercase),
                    Source::SrcAddress => push_text(id, self.event.src_address(), *is_lowercase),
                    Source::ChainId => id.push_str(&self.chain_id.to_string()),
                    Source::Field { from, field } => {
                        let text = text_of(&self.row(*from)?[*field])?;
                        push_text(id, &text, *is_lowercase);
                    }
                },
            }
        }
        Some(())
    }

    fn elements(&mut self, from: usize, field: usize) -> Vec<String> {
        match self.row(from).as_deref().map(|row| &row[field]) {
            Some(Value::List(elements)) if elements.len() <= MAX_ELEMENTS => {
                elements.iter().filter_map(text_of).collect()
            }
            Some(
                Value::Null
                | Value::Bool(_)
                | Value::Number(_)
                | Value::Text(_)
                | Value::Bytes(_)
                | Value::Timestamp(_)
                | Value::List(_),
            )
            | None => Vec::new(),
        }
    }
}

/// Names what the recipes of `stage` read for the event: each recipe and id.
/// The rows of the stages before it are in `rows`, and `named` is what those
/// named, by recipe, where another takes a field of the row.
pub(crate) fn predict(
    recipes: &[Recipe],
    stage: usize,
    named: &mut Vec<Option<String>>,
    event: &EventValues,
    chain_id: u64,
    rows: &mut impl KnownRows,
    mut each: impl FnMut(usize, &str),
) {
    named.resize(recipes.len(), None);
    // Postgres holds no text with a NUL, and refuses to look for one.
    let is_storable = |id: &str| !id.contains('\0');
    let mut id = String::new();
    for (index, recipe) in recipes.iter().enumerate() {
        if recipe.stage != stage || recipe.is_dropped {
            continue;
        }
        let mut before = EventRows {
            recipes,
            ids: named,
            event,
            chain_id,
            rows,
        };
        match &recipe.ids {
            Ids::Elements { from, field } => {
                for id in before.elements(*from, *field) {
                    if is_storable(&id) {
                        each(index, &id);
                    }
                }
            }
            Ids::Template(parts) => {
                if before.fill(parts, &mut id).is_some() && is_storable(&id) {
                    each(index, &id);
                    if recipe.is_taken_from {
                        named[index] = Some(id.clone());
                    }
                }
            }
        }
    }
}

pub(crate) fn stages(recipes: &[Recipe]) -> usize {
    recipes
        .iter()
        .map(|recipe| recipe.stage + 1)
        .max()
        .unwrap_or(0)
}

/// `id` as literal text and the values it holds, each whole between
/// characters that are not letters or digits. None when it holds none.
fn template_of(id: &str, values: &[(Source, String)]) -> Option<Vec<Part>> {
    let is_word = |byte: Option<&u8>| byte.is_some_and(u8::is_ascii_alphanumeric);
    let bytes = id.as_bytes();
    let mut parts = Vec::new();
    let mut literal_from = 0;
    let mut at = 0;
    let mut has_value = false;
    while at < id.len() {
        let mut longest: Option<(Part, usize)> = None;
        if id.is_char_boundary(at) && !(at > 0 && is_word(bytes.get(at - 1))) {
            for (source, text) in values {
                let end = at + text.len();
                if longest.as_ref().is_some_and(|(_, len)| text.len() <= *len)
                    || is_word(bytes.get(end))
                {
                    continue;
                }
                let Some(slice) = id.get(at..end) else {
                    continue;
                };
                // As it is whenever that reads the same: a sample with no
                // letter can't tell, and the next one teaches the other.
                let is_lowercase = slice != text;
                if !is_lowercase || slice == text.to_lowercase() {
                    longest = Some((
                        Part::Value {
                            source: *source,
                            is_lowercase,
                        },
                        text.len(),
                    ));
                }
            }
        }
        match longest {
            Some((part, len)) => {
                if literal_from < at {
                    parts.push(Part::Literal(id[literal_from..at].into()));
                }
                parts.push(part);
                has_value = true;
                at += len;
                literal_from = at;
            }
            None => at += 1,
        }
    }
    if literal_from < id.len() {
        parts.push(Part::Literal(id[literal_from..].into()));
    }
    has_value.then_some(parts)
}

/// Whether literal text of an id is what one event had and others won't.
fn is_one_events(text: &str) -> bool {
    text.len() > MAX_LITERAL
        || text
            .split(|character: char| !character.is_ascii_digit())
            .any(|digits| digits.len() > MAX_LITERAL_DIGITS)
}

/// What explains `id`, asked for the event: an element of a row's list, or
/// text made of its values. None when it is one event's data.
fn explain(
    recipes: &[Recipe],
    id: &str,
    event: &EventValues,
    chain_id: u64,
    rows: &mut impl KnownRows,
) -> Option<Ids> {
    let mut values = vec![(Source::ChainId, chain_id.to_string())];
    let mut add = |source, text: Option<String>| {
        if let Some(text) = text.filter(|text| text.len() >= MIN_VALUE) {
            values.push((source, text));
        }
    };
    add(Source::SrcAddress, Some(event.src_address().to_owned()));
    for param in 0..event.param_count() {
        add(Source::Param(param), event.param(param).map(str::to_owned));
    }
    let mut taken_from = Vec::new();
    let mut named = vec![None; recipes.len()];
    for stage in 0..stages(recipes) {
        let name = |recipe: usize, id: &str| {
            if matches!(recipes[recipe].ids, Ids::Template(_)) {
                named[recipe] = Some(id.to_owned());
            }
        };
        predict(recipes, stage, &mut taken_from, event, chain_id, rows, name);
    }
    for (from, (recipe, named)) in recipes.iter().zip(&named).enumerate() {
        let Some(row) = named.as_deref().and_then(|id| rows.row(recipe.entity, id)) else {
            continue;
        };
        for (field, value) in row.iter().enumerate() {
            if let Value::List(elements) = value {
                if elements
                    .iter()
                    .any(|element| text_of(element).as_deref() == Some(id))
                {
                    return Some(Ids::Elements { from, field });
                }
            } else {
                // The row's own id is known without reading it.
                let text = text_of(value).filter(|text| Some(text) != named.as_ref());
                add(Source::Field { from, field }, text);
            }
        }
    }
    match template_of(id, &values) {
        Some(parts) => {
            let is_data = parts
                .iter()
                .any(|part| matches!(part, Part::Literal(text) if is_one_events(text)));
            (!is_data).then_some(Ids::Template(parts))
        }
        None => (!is_one_events(id)).then(|| Ids::Template(vec![Part::Literal(id.into())])),
    }
}

impl LearnedReads {
    pub(crate) fn recipes(&self, chain_id: u64, registration: u32) -> Option<Arc<[Recipe]>> {
        self.handlers
            .get(&(chain_id, registration))
            .map(|handler| handler.recipes.clone())
            .filter(|recipes| recipes.iter().any(|recipe| !recipe.is_dropped))
    }

    /// Whether the handler of the event may still learn in `batch`.
    pub(crate) fn may_learn(&mut self, chain_id: u64, registration: u32, batch: u64) -> bool {
        let handler = self.handlers.entry((chain_id, registration)).or_default();
        if handler.batch != batch {
            let was_spent = handler.batch > 0 && handler.budget == 0;
            handler.allowance = if was_spent && !handler.has_learned {
                (handler.allowance / 2).max(MIN_IDS_PER_BATCH)
            } else {
                MAX_IDS_PER_BATCH
            };
            handler.batch = batch;
            handler.has_learned = false;
            handler.budget = handler.allowance;
        }
        handler.budget > 0
            && handler.recipes.len() < MAX_RECIPES_EVER
            && handler.live().count() < MAX_RECIPES
    }

    /// What became of the rows the recipe named for a batch. Drops it when too
    /// few of its rows are read.
    pub(crate) fn judge(&mut self, id: RecipeId, of_batch: Named) {
        let Some(handler) = self.handlers.get_mut(&(id.chain_id, id.registration)) else {
            return;
        };
        let Some(named) = handler.named.get_mut(id.recipe) else {
            return;
        };
        named.rows += of_batch.rows;
        named.unread += of_batch.unread;
        if named.rows < ROWS_TO_JUDGE {
            return;
        }
        let read = named.rows.saturating_sub(named.unread);
        let is_worth_it = read >= named.rows / MIN_READ_ONE_IN;
        *named = Named::default();
        if !is_worth_it {
            handler.missed[id.recipe] = 0;
            handler.change_recipes(|recipes| recipes[id.recipe].is_dropped = true);
        }
    }

    /// Learns from a row of `entity` a run asked for and its batch had not.
    pub(crate) fn learn(
        &mut self,
        chain_id: u64,
        event: &EventValues,
        asked_by: AskedBy,
        entity: u32,
        id: &str,
        rows: &mut impl KnownRows,
    ) {
        let handler = self
            .handlers
            .entry((chain_id, event.registration()))
            .or_default();
        handler.budget = handler.budget.saturating_sub(1);
        let Some(ids) = explain(&handler.recipes, id, event, chain_id, rows) else {
            return;
        };
        let candidate = (entity, ids);
        match handler.candidates.get(&candidate) {
            None => {
                if handler.candidates.len() < MAX_CANDIDATES {
                    handler.candidates.insert(candidate, (id.into(), asked_by));
                }
            }
            Some((seen, seen_by)) if **seen == *id && *seen_by == asked_by => {}
            Some(_) => {
                let (entity, ids) = candidate;
                let known = handler
                    .recipes
                    .iter()
                    .position(|recipe| recipe.entity == entity && recipe.ids == ids);
                match known {
                    Some(known) if handler.recipes[known].is_dropped => {
                        handler.missed[known] += 1;
                        if handler.missed[known] >= ROWS_TO_JUDGE {
                            handler.has_learned = true;
                            handler.change_recipes(|recipes| recipes[known].is_dropped = false);
                        }
                    }
                    Some(_) => {}
                    None => {
                        let mut recipe = Recipe {
                            entity,
                            ids,
                            stage: 0,
                            is_taken_from: false,
                            is_dropped: false,
                        };
                        let constants =
                            handler.live().filter(|recipe| recipe.is_constant()).count();
                        if recipe.is_constant() && constants >= MAX_CONSTANTS {
                            return;
                        }
                        handler.has_learned = true;
                        handler.change_recipes(|recipes| {
                            for from in recipe.ids.takes_from() {
                                recipes[from].is_taken_from = true;
                                recipe.stage = recipe.stage.max(recipes[from].stage + 1);
                            }
                            recipes.push(recipe);
                        });
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::ops::Range;

    use super::*;
    use pretty_assertions::assert_eq;

    const POOL: u32 = 0;
    const TOKEN: u32 = 1;
    const BUNDLE: u32 = 2;

    struct Known(HashMap<(u32, String), Row>);

    impl KnownRows for Known {
        fn row(&mut self, entity: u32, id: &str) -> Option<Row> {
            self.0.get(&(entity, id.to_owned())).cloned()
        }
    }

    fn event(params: &[&str]) -> EventValues {
        EventValues::for_tests(7, "0xFacTory", params)
    }

    /// Every entity and id the recipes learned name for the event, by stage.
    fn named(learned: &LearnedReads, event: &EventValues, rows: &mut Known) -> Vec<(u32, String)> {
        let recipes = learned.recipes(1, 7).unwrap_or_default();
        let mut ids = Vec::new();
        let mut found = Vec::new();
        for stage in 0..stages(&recipes) {
            predict(&recipes, stage, &mut ids, event, 1, rows, |recipe, id| {
                found.push((recipes[recipe].entity, id.to_owned()))
            });
        }
        found
    }

    #[test]
    fn ids_of_params_rows_lists_and_constants_are_learned_from_two_events() {
        let text = |text: &str| Value::Text(text.into());
        let pool = |id: &str, token: &str, routes: &[&str]| {
            (
                (POOL, id.to_owned()),
                Row::from(vec![
                    text(id),
                    text(token),
                    Value::List(routes.iter().map(|route| text(route)).collect()),
                ]),
            )
        };
        let mut rows = Known(HashMap::from([
            pool("1_0xab#-10", "1_0xT0", &["route-a"]),
            pool("1_0xcd#-20", "1_0xT1", &["route-b", "route-c"]),
            pool("1_0xef#-30", "1_0xT2", &["route-d"]),
        ]));
        let mut learned = LearnedReads::default();
        // Ids that depend on a row are learned once the row's own id is.
        for round in 0..2 {
            for (position, (params, asked)) in [
                (
                    ["0xAb", "-10"],
                    ["1_0xab#-10", "1_0xT0", "route-a", "global"],
                ),
                (
                    ["0xCd", "-20"],
                    ["1_0xcd#-20", "1_0xT1", "route-b", "global"],
                ),
            ]
            .iter()
            .enumerate()
            {
                let asked_by = (round, u32::try_from(position).unwrap());
                for (entity, id) in [POOL, TOKEN, POOL, BUNDLE].iter().zip(asked) {
                    learned.learn(1, &event(params), asked_by, *entity, id, &mut rows);
                }
            }
        }
        assert_eq!(
            named(&learned, &event(&["0xEf", "-30"]), &mut rows),
            [
                (POOL, "1_0xef#-30".to_owned()),
                (BUNDLE, "global".to_owned()),
                (TOKEN, "1_0xT2".to_owned()),
                (POOL, "route-d".to_owned()),
            ]
        );
    }

    #[test]
    fn a_recipe_few_rows_of_which_are_read_is_dropped_until_asked_for_as_much() {
        let mut rows = Known(HashMap::new());
        let mut learned = LearnedReads::default();
        let ask = |learned: &mut LearnedReads, rows: &mut Known, asked: Range<u32>| {
            for position in asked {
                let id = format!("0xUser{position}");
                learned.learn(1, &event(&[&id]), (1, position), POOL, &id, rows);
            }
        };
        let of_next = |learned: &LearnedReads, rows: &mut Known| {
            named(learned, &event(&["0xNext"]), rows).len()
        };
        let recipe = RecipeId {
            chain_id: 1,
            registration: 7,
            recipe: 0,
        };
        let of_batch = |rows, unread| Named { rows, unread };
        ask(&mut learned, &mut rows, 0..2);
        let mut names = vec![of_next(&learned, &mut rows)];
        for batch in [of_batch(255, 255), of_batch(256, 100), of_batch(256, 230)] {
            learned.judge(recipe, batch);
            names.push(of_next(&learned, &mut rows));
        }
        for asked in [2..ROWS_TO_JUDGE + 1, 0..1, 1..2] {
            ask(&mut learned, &mut rows, asked);
            names.push(of_next(&learned, &mut rows));
        }
        assert_eq!(names, [1, 1, 1, 0, 0, 0, 1]);
    }

    #[test]
    fn constants_leave_room_for_templates() {
        let mut rows = Known(HashMap::new());
        let mut learned = LearnedReads::default();
        for (position, pool) in ["0xAb", "0xCd"].iter().enumerate() {
            let asked_by = (1, u32::try_from(position).unwrap());
            let constants = (10..50).map(|tier| format!("tier-{tier}"));
            for id in constants.chain([(*pool).to_owned()]) {
                learned.learn(1, &event(&[pool]), asked_by, POOL, &id, &mut rows);
            }
        }
        let names = named(&learned, &event(&["0xEf"]), &mut rows);
        assert_eq!(
            (names.len(), names.last()),
            (MAX_CONSTANTS + 1, Some(&(POOL, "0xEf".to_owned())))
        );
    }

    #[test]
    fn a_handler_whose_ids_teach_nothing_is_learned_from_less() {
        let mut rows = Known(HashMap::new());
        let mut learned = LearnedReads::default();
        let tried: Vec<u32> = (1..8)
            .map(|batch| {
                let mut tried = 0;
                while learned.may_learn(1, 7, batch) {
                    let id = format!("0xAb-{}", 19_700 + tried);
                    learned.learn(1, &event(&["0xAb"]), (batch, tried), POOL, &id, &mut rows);
                    tried += 1;
                }
                tried
            })
            .collect();
        assert_eq!(tried, [256, 128, 64, 32, 16, 16, 16]);
    }

    #[test]
    fn an_id_naming_a_day_is_not_learned_as_every_events() {
        let mut rows = Known(HashMap::new());
        let mut learned = LearnedReads::default();
        for (position, pool) in ["0xAb", "0xCd"].iter().enumerate() {
            let asked_by = (1, u32::try_from(position).unwrap());
            for id in [format!("{pool}-19700"), "19700".to_owned(), "1".to_owned()] {
                learned.learn(1, &event(&[pool]), asked_by, POOL, &id, &mut rows);
            }
        }
        assert_eq!(
            named(&learned, &event(&["0xEf"]), &mut rows),
            [(POOL, "1".to_owned())]
        );
    }

    #[test]
    fn an_id_seen_once_or_made_of_one_events_data_is_not_learned() {
        let mut rows = Known(HashMap::new());
        let mut learned = LearnedReads::default();
        let long = "a constant no other event would ever spell";
        for (position, id) in ["0xAb-once", long, long, "é\u{0}"].iter().enumerate() {
            let asked_by = (1, u32::try_from(position).unwrap());
            learned.learn(1, &event(&["0xAb"]), asked_by, POOL, id, &mut rows);
        }
        assert_eq!(named(&learned, &event(&["0xCd"]), &mut rows), []);
    }
}
