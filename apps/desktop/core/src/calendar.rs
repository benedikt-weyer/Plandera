//! Which events a day shows, where they stand, and how series are changed.

use chrono::{NaiveDate, TimeDelta};
use serde_json::{Map, Value, json};

use crate::{
    model::{Event, Reminder, Task},
    recurrence::{
        Frequency, Pattern, Time, day_of, end_of_day, from_local, is_exception, iso, shift_days,
        shift_time, start_of_day, to_local,
    },
};

/// The events that touch the time from `from` to `to`, with every date of a series on its own.
pub fn events_between(events: &[Event], from: Time, to: Time) -> Vec<Event> {
    let mut found = Vec::new();
    for event in events {
        let length = event.end - event.start;
        let touches =
            |start: Time| start <= to && (start + length > from || (start >= from && start <= to));
        let mut add = |start: Time| {
            let is_first = start == event.start;
            if !touches(start)
                || (event.repeats.is_some() && is_exception(start, &event.exceptions))
            {
                return;
            }
            let offset = start - event.start;
            found.push(Event {
                occurrence: event.repeats.is_some().then(|| day_of(start)),
                start,
                end: start + length,
                ..event.clone()
            });
            // What is inside a repeating group repeats with it, but only the group has the rule
            if event.is_group && !is_first {
                found.extend(
                    events
                        .iter()
                        .filter(|child| child.group_id.as_deref() == Some(event.id.as_str()))
                        .map(|child| Event {
                            occurrence: Some(day_of(child.start + offset)),
                            start: child.start + offset,
                            end: child.end + offset,
                            ..child.clone()
                        }),
                );
            }
        };
        match &event.repeats {
            None => add(event.start),
            Some(pattern) => {
                pattern
                    .occurrences(event.start, Some(from - length))
                    .take_while(|start| *start <= to)
                    .for_each(&mut add);
            }
        }
    }
    found.sort_by(|a, b| {
        a.start
            .cmp(&b.start)
            .then_with(|| b.end.cmp(&a.end))
            .then_with(|| a.id.cmp(&b.id))
    });
    found
}

/// The events of one day, in order.
pub fn events_on(events: &[Event], day: NaiveDate) -> Vec<Event> {
    events_between(events, start_of_day(day), end_of_day(day))
}

/// Whether an event belongs in the row above the hours.
pub fn is_whole_day(event: &Event) -> bool {
    event.all_day || (event.end - event.start).num_hours() >= 24
}

/// Where an event stands next to those it overlaps, in columns.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    pub column: usize,
    pub span: usize,
    pub columns: usize,
}

/// Places events side by side; `spans` must be sorted by start. Only events
/// that really touch, directly or through others, share the width.
pub fn side_by_side(spans: &[(i64, i64)]) -> Vec<Place> {
    let mut places = vec![
        Place {
            column: 0,
            span: 1,
            columns: 1
        };
        spans.len()
    ];
    let mut first = 0;
    while first < spans.len() {
        let mut until = spans[first].1;
        let mut next = first + 1;
        while next < spans.len() && spans[next].0 < until {
            until = until.max(spans[next].1);
            next += 1;
        }
        let mut ends: Vec<i64> = Vec::new();
        for index in first..next {
            let (start, end) = spans[index];
            let column = ends
                .iter()
                .position(|busy_until| *busy_until <= start)
                .unwrap_or(ends.len());
            if column == ends.len() {
                ends.push(end);
            } else {
                ends[column] = end;
            }
            places[index].column = column;
        }
        for index in first..next {
            let overlaps = |other: &usize| {
                spans[*other].0 < spans[index].1 && spans[index].0 < spans[*other].1
            };
            let free = (places[index].column + 1..ends.len())
                .take_while(|column| {
                    !(first..next)
                        .filter(overlaps)
                        .any(|other| places[other].column == *column)
                })
                .count();
            places[index].span = 1 + free;
            places[index].columns = ends.len();
        }
        first = next;
    }
    places
}

/// What the event window holds.
#[derive(Debug, Clone, PartialEq)]
pub struct Draft {
    pub title: String,
    pub description: String,
    pub location: String,
    pub calendar_id: String,
    pub start: Time,
    pub end: Time,
    pub all_day: bool,
    pub repeat: Option<Repeat>,
    pub reminder: Option<Reminder>,
}

/// The part of a repeat rule that can be edited.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Repeat {
    pub frequency: Frequency,
    pub interval: u32,
    /// The last day it can happen on.
    pub until: Option<NaiveDate>,
}

impl Repeat {
    pub fn of(pattern: &Pattern) -> Self {
        Self {
            frequency: pattern.frequency,
            interval: pattern.interval,
            until: pattern.end.map(day_of),
        }
    }

    /// The new rule. What the window does not show, such as several weekdays, stays; `days` is how far the series moves.
    fn pattern(self, before: Option<&Pattern>, days: i64) -> Pattern {
        let mut pattern = match before {
            Some(before) if before.frequency == self.frequency => before.shifted(days),
            _ => Pattern::every(self.frequency, self.interval),
        };
        pattern.interval = self.interval;
        // An end that was not touched moves with the series
        if before.and_then(|before| before.end).map(day_of) != self.until
            || before.is_none_or(|before| before.frequency != self.frequency)
        {
            pattern.end = self.until.map(end_of_day);
        }
        pattern
    }
}

/// Which dates of a series a change is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    This,
    Future,
    All,
}

/// One thing to save.
#[derive(Debug, Clone, PartialEq)]
pub enum Change {
    Create(Value),
    /// Fields to replace; null takes a field away.
    Update(String, Map<String, Value>),
    Delete(String),
}

impl Draft {
    pub fn of(event: &Event) -> Self {
        Self {
            title: event.title.clone(),
            description: event.description.clone(),
            location: event.location.clone(),
            calendar_id: event.calendar_id.clone(),
            start: event.start,
            end: event.end,
            all_day: event.all_day,
            repeat: event.repeats.as_ref().map(Repeat::of),
            reminder: event.reminder,
        }
    }

    /// Whole days are stored from the first second to the last, in local time.
    fn span(&self) -> (Time, Time) {
        if !self.all_day {
            return (self.start, self.end);
        }
        (
            start_of_day(day_of(self.start)),
            from_local(
                day_of(self.end)
                    .and_hms_opt(23, 59, 59)
                    .expect("a valid time"),
            ),
        )
    }

    fn fields(&self, (start, end): (Time, Time), rule: Option<&Pattern>) -> Map<String, Value> {
        let fields = json!({
            "title": self.title,
            "description": self.description,
            "location": self.location,
            "calendar_id": self.calendar_id,
            "start_time": iso(start),
            "end_time": iso(end),
            "all_day": self.all_day,
            "recurrence_rule": rule.map(Pattern::to_rule),
            "reminder": self.reminder.map(Reminder::to_value),
        });
        let Value::Object(fields) = fields else {
            unreachable!("written as an object")
        };
        fields
    }

    pub fn create(&self) -> Change {
        let rule = self.repeat.map(|repeat| repeat.pattern(None, 0));
        Change::Create(without_nulls(self.fields(self.span(), rule.as_ref())))
    }
}

/// The time to work on a to-do; an hour if it does not say how long it takes.
pub fn plan(task: &Task, calendar_id: &str, start: Time) -> Event {
    let minutes = task.duration_minutes.filter(|minutes| *minutes > 0);
    Event {
        id: "planned".into(),
        occurrence: None,
        title: task.content.clone(),
        description: String::new(),
        location: String::new(),
        calendar_id: calendar_id.to_owned(),
        start,
        end: start + TimeDelta::minutes(minutes.unwrap_or(60)),
        all_day: false,
        repeats: None,
        exceptions: Vec::new(),
        is_group: false,
        group_id: None,
        task_id: Some(task.id.clone()),
        reminder: None,
    }
}

/// Saves what [`plan`] made; the event knows its to-do.
pub fn create_planned(event: &Event) -> Change {
    let draft = Draft::of(event);
    let mut fields = draft.fields(draft.span(), None);
    fields.insert("task_id".into(), event.task_id.clone().into());
    Change::Create(without_nulls(fields))
}

fn without_nulls(mut fields: Map<String, Value>) -> Value {
    fields.retain(|_, value| !value.is_null());
    Value::Object(fields)
}

fn dates(times: impl IntoIterator<Item = Time>) -> Value {
    times.into_iter().map(iso).collect::<Vec<_>>().into()
}

fn exception(stored: &Event, start: Time) -> Change {
    let mut patch = Map::new();
    patch.insert(
        "recurrence_exception".into(),
        dates(stored.exceptions.iter().copied().chain([start])),
    );
    Change::Update(stored.id.clone(), patch)
}

/// Ends a series before the day of `start`; deletes it if nothing would be left.
fn end_before(stored: &Event, pattern: &Pattern, start: Time) -> Change {
    let last_day = shift_days(day_of(start), -1);
    let something_left = pattern
        .occurrences(stored.start, None)
        .take_while(|time| day_of(*time) <= last_day)
        .any(|time| !is_exception(time, &stored.exceptions));
    if !something_left {
        return Change::Delete(stored.id.clone());
    }
    let shorter = Pattern {
        end: Some(end_of_day(last_day)),
        ..pattern.clone()
    };
    let mut patch = Map::new();
    patch.insert("recurrence_rule".into(), shorter.to_rule().into());
    Change::Update(stored.id.clone(), patch)
}

/// What to save when `shown`, one date of the event `stored`, becomes `draft`.
/// `data` is the stored event's own JSON, which a split-off series inherits.
pub fn change_event(
    stored: &Event,
    data: &Value,
    shown: &Event,
    draft: &Draft,
    scope: Scope,
) -> Vec<Change> {
    let (start, end) = draft.span();
    let days = (day_of(start) - day_of(shown.start)).num_days();
    let moved_exceptions = || dates(stored.exceptions.iter().map(|time| shift_time(*time, days)));

    let Some(pattern) = &stored.repeats else {
        // A date inside a repeating group: the stored event moves by as much as this date did
        let offset = shown.start - stored.start;
        let rule = draft.repeat.map(|repeat| repeat.pattern(None, 0));
        return vec![Change::Update(
            stored.id.clone(),
            draft.fields((start - offset, end - offset), rule.as_ref()),
        )];
    };
    // Saved first what is new: if the second step fails, something is there twice instead of not at all
    match scope {
        Scope::This => {
            let mut fields = data.as_object().cloned().unwrap_or_default();
            fields.extend(draft.fields((start, end), None));
            fields.remove("recurrence_exception");
            fields.remove("import_uid"); // Importing again would take it for the series
            vec![
                Change::Create(without_nulls(fields)),
                exception(stored, shown.start),
            ]
        }
        Scope::Future => {
            let rule = draft
                .repeat
                .map(|repeat| repeat.pattern(Some(pattern), days));
            let mut fields = data.as_object().cloned().unwrap_or_default();
            fields.extend(draft.fields((start, end), rule.as_ref()));
            fields.insert("recurrence_exception".into(), moved_exceptions());
            vec![
                Change::Create(without_nulls(fields)),
                end_before(stored, pattern, shown.start),
            ]
        }
        Scope::All => {
            let first = to_local(start).time();
            let new_start = from_local(shift_days(day_of(stored.start), days).and_time(first));
            let rule = draft
                .repeat
                .map(|repeat| repeat.pattern(Some(pattern), days));
            let mut patch = draft.fields((new_start, new_start + (end - start)), rule.as_ref());
            if !stored.exceptions.is_empty() {
                patch.insert("recurrence_exception".into(), moved_exceptions());
            }
            vec![Change::Update(stored.id.clone(), patch)]
        }
    }
}

pub fn delete_event(stored: &Event, shown: &Event, scope: Scope) -> Change {
    match (&stored.repeats, scope) {
        (Some(pattern), Scope::This) => {
            let left = pattern.occurrences(stored.start, None).any(|time| {
                day_of(time) != day_of(shown.start) && !is_exception(time, &stored.exceptions)
            });
            if left {
                exception(stored, shown.start)
            } else {
                Change::Delete(stored.id.clone())
            }
        }
        (Some(pattern), Scope::Future) => end_before(stored, pattern, shown.start),
        _ => Change::Delete(stored.id.clone()),
    }
}
