//! Works out which reminders are due: `utils/reminders/reminders.ts` in Rust.
//! Runs only here, on entries already decrypted: the server never learns about it.

use std::collections::{BTreeMap, HashSet};

use chrono::TimeDelta;

use crate::{
    calendar::events_between,
    model::{Event, Reminder as Choice, ReminderSettings, Task},
    recurrence::{Time, day_of, end_of_day, from_local, shift_days, start_of_day},
    tasks::is_whole_day,
};

const DAY: i64 = 24 * 60;
/// A reminder for a time is still worth showing this long after the start.
const LATE_MINUTES: i64 = 5;

pub const TIMED_CHOICES: [i64; 9] = [0, 5, 10, 15, 30, 60, 2 * 60, DAY, 7 * DAY];
pub const WHOLE_DAY_CHOICES: [i64; 4] = [0, DAY, 2 * DAY, 7 * DAY];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reminder {
    /// The same for the same reminder on every check; changes when the event is moved.
    pub key: String,
    pub is_task: bool,
    pub title: String,
    pub location: String,
    pub start: Time,
    /// Only for events with a time.
    pub end: Option<Time>,
    pub whole_day: bool,
    /// Shown from `at` on, unless it is already later than `until`.
    pub at: Time,
    pub until: Time,
}

/// The reminders that are or become due from `now` to `to`, soonest first.
pub fn upcoming(
    events: &[Event],
    tasks: &[Task],
    settings: &ReminderSettings,
    now: Time,
    to: Time,
) -> Vec<Reminder> {
    if !settings.enabled {
        return Vec::new();
    }
    let mut found = BTreeMap::new();
    let mut add = |id: &str, mut reminder: Reminder| {
        if reminder.at <= to && reminder.until >= now {
            reminder.key = format!(
                "{id}|{}|{}",
                reminder.start.timestamp_millis(),
                reminder.at.timestamp_millis()
            );
            found.insert((reminder.at, reminder.key.clone()), reminder);
        }
    };
    let at_day_time = |time: Time, days_before: i64| {
        let day = shift_days(day_of(time), -days_before);
        from_local(
            day.and_hms_opt(settings.day_time / 60, settings.day_time % 60, 0)
                .unwrap_or_default(),
        )
    };

    let choice = |event: &Event| event.reminder.unwrap_or(settings.before_events);
    let longest = events
        .iter()
        .filter_map(|event| match choice(event) {
            Choice::MinutesBefore(minutes) => Some(minutes),
            Choice::None => None,
        })
        .max()
        .unwrap_or(0)
        .clamp(0, 366 * DAY);
    let done: HashSet<&str> = tasks
        .iter()
        .filter(|task| task.completed)
        .map(|task| task.id.as_str())
        .collect();

    for event in events_between(
        events,
        start_of_day(day_of(now)),
        to + TimeDelta::minutes(longest),
    ) {
        let Choice::MinutesBefore(minutes) = choice(&event) else {
            continue;
        };
        if event
            .task_id
            .as_deref()
            .is_some_and(|task| done.contains(task))
        {
            continue;
        }
        let (at, until) = if event.all_day {
            // Whole days are reminded of in days, so a choice in minutes means "on the day"
            (
                at_day_time(event.start, minutes / DAY),
                end_of_day(day_of(event.start)),
            )
        } else {
            (
                event.start - TimeDelta::minutes(minutes),
                event.start + TimeDelta::minutes(LATE_MINUTES),
            )
        };
        add(
            &event.id,
            Reminder {
                key: String::new(),
                is_task: false,
                title: event.title,
                location: event.location,
                start: event.start,
                end: (!event.all_day).then_some(event.end),
                whole_day: event.all_day,
                at,
                until,
            },
        );
    }
    for task in tasks
        .iter()
        .filter(|task| settings.tasks && !task.completed)
    {
        let Some(due) = task.due else { continue };
        let whole_day = is_whole_day(due);
        let before = match settings.before_events {
            Choice::MinutesBefore(minutes) => minutes,
            Choice::None => 0,
        };
        add(
            &task.id,
            Reminder {
                key: String::new(),
                is_task: true,
                title: task.content.clone(),
                location: String::new(),
                start: due,
                end: None,
                whole_day,
                at: if whole_day {
                    at_day_time(due, 0)
                } else {
                    due - TimeDelta::minutes(before)
                },
                until: end_of_day(day_of(due)),
            },
        );
    }
    found.into_values().collect()
}
