//! Entries as the app shows them.
//!
//! These are views: what is saved is always the entry's own JSON with some
//! fields changed (see `account.rs`), so fields this version does not know stay.

use std::collections::HashMap;

use chrono::NaiveDate;
use serde_json::{Map, Value};

use crate::{
    api::{Row, Table},
    recurrence::{Pattern, Time, parse_time},
};

#[derive(Debug, Clone, PartialEq)]
pub struct Task {
    pub id: String,
    pub project_id: Option<String>,
    pub display_order: i64,
    pub created_at: String,
    pub content: String,
    pub description: String,
    pub completed: bool,
    pub due: Option<Time>,
    /// 0 to 10, 0 if not set.
    pub impact: i64,
    pub urgency: i64,
    pub duration_minutes: Option<i64>,
    pub blocked_by: Option<String>,
    pub my_day: bool,
    pub parent_id: Option<String>,
    pub allowed_from: Option<String>,
    /// 0 is Sunday; empty means every day.
    pub allowed_weekdays: Vec<u32>,
    pub allowed_time: Option<(u32, u32)>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Project {
    pub id: String,
    pub parent_id: Option<String>,
    pub order: i64,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Calendar {
    pub id: String,
    pub name: String,
    pub color: String,
    pub is_visible: bool,
    pub is_default: bool,
    /// Subscribed calendars are read from their address and cannot be changed.
    pub is_subscribed: bool,
    pub created_at: String,
}

/// When to be reminded of an event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reminder {
    None,
    MinutesBefore(i64),
}

impl Reminder {
    pub fn from_value(value: &Value) -> Option<Self> {
        if value == "none" {
            return Some(Self::None);
        }
        whole(value).map(Self::MinutesBefore)
    }

    pub fn to_value(self) -> Value {
        match self {
            Self::None => "none".into(),
            Self::MinutesBefore(minutes) => minutes.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Event {
    pub id: String,
    /// Which date of a series this is; none for the stored event itself.
    pub occurrence: Option<NaiveDate>,
    pub title: String,
    pub description: String,
    pub location: String,
    pub calendar_id: String,
    pub start: Time,
    pub end: Time,
    pub all_day: bool,
    pub repeats: Option<Pattern>,
    pub exceptions: Vec<Time>,
    pub is_group: bool,
    pub group_id: Option<String>,
    pub task_id: Option<String>,
    /// None: as in the settings.
    pub reminder: Option<Reminder>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Entry {
    Task(Task),
    Project(Project),
    Calendar(Calendar),
    Event(Event),
}

fn text(data: &Value, key: &str) -> String {
    data[key].as_str().unwrap_or_default().to_owned()
}

fn id(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

fn whole(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .or_else(|| value.as_f64().map(|number| number.round() as i64))
}

fn minutes_of_day(value: &Value) -> Option<u32> {
    let (hours, minutes) = value.as_str()?.split_once(':')?;
    let (hours, minutes) = (hours.parse::<u32>().ok()?, minutes.parse::<u32>().ok()?);
    (hours < 24 && minutes < 60).then_some(hours * 60 + minutes)
}

impl Entry {
    /// None for data that is no usable entry, such as an event without a time.
    pub fn read(table: Table, row: &Row, data: &Value) -> Option<Self> {
        let column = |key: &str| row.columns.get(key).unwrap_or(&Value::Null);
        let created_at = column("created_at").as_str().unwrap_or_default().to_owned();
        Some(match table {
            Table::Tasks => Self::Task(Task {
                id: row.id.clone(),
                project_id: id(column("project_id")),
                display_order: whole(column("display_order")).unwrap_or(0),
                created_at,
                content: text(data, "content"),
                description: text(data, "description"),
                completed: data["completed"].as_bool().unwrap_or(false),
                due: data["due_date"].as_str().and_then(parse_time),
                impact: whole(&data["impact"]).unwrap_or(0),
                urgency: whole(&data["urgency"]).unwrap_or(0),
                duration_minutes: whole(&data["duration_minutes"]).filter(|minutes| *minutes > 0),
                blocked_by: id(&data["blocked_by"]),
                my_day: data["my_day"].as_bool().unwrap_or(false),
                parent_id: id(&data["parent_task_id"]),
                allowed_from: id(&data["allowed_from_date"]),
                allowed_weekdays: data["allowed_weekdays"]
                    .as_array()
                    .map(|days| {
                        days.iter()
                            .filter_map(|day| u32::try_from(whole(day)?).ok())
                            .collect()
                    })
                    .unwrap_or_default(),
                allowed_time: minutes_of_day(&data["allowed_time_start"])
                    .zip(minutes_of_day(&data["allowed_time_end"]))
                    .filter(|(start, end)| end > start),
            }),
            Table::Projects => Self::Project(Project {
                id: row.id.clone(),
                parent_id: id(column("parent_id")),
                order: whole(column("display_order")).unwrap_or(0),
                name: text(data, "name"),
                color: text(data, "color"),
            }),
            Table::Calendars => Self::Calendar(Calendar {
                id: row.id.clone(),
                name: text(data, "name"),
                color: text(data, "color"),
                is_visible: data["is_visible"].as_bool().unwrap_or(true),
                is_default: column("is_default").as_bool().unwrap_or(false),
                is_subscribed: data["type"] == "ics",
                created_at,
            }),
            Table::Events => {
                let start = parse_time(data["start_time"].as_str()?)?;
                let rule = match &data["recurrence_rule"] {
                    Value::String(rule) => rule.clone(),
                    Value::Object(rule) => Value::Object(rule.clone()).to_string(),
                    _ => String::new(),
                };
                Self::Event(Event {
                    id: row.id.clone(),
                    occurrence: None,
                    title: text(data, "title"),
                    description: text(data, "description"),
                    location: text(data, "location"),
                    calendar_id: text(data, "calendar_id"),
                    start,
                    end: parse_time(data["end_time"].as_str()?)?.max(start),
                    all_day: data["all_day"].as_bool().unwrap_or(false),
                    repeats: Some(rule)
                        .filter(|rule| !rule.is_empty())
                        .and_then(|rule| Pattern::parse(&rule, start)),
                    exceptions: data["recurrence_exception"]
                        .as_array()
                        .map(|times| {
                            times
                                .iter()
                                .filter_map(|time| parse_time(time.as_str()?))
                                .collect()
                        })
                        .unwrap_or_default(),
                    is_group: data["is_group_event"].as_bool().unwrap_or(false),
                    group_id: id(&data["parent_group_event_id"]),
                    task_id: id(&data["task_id"]),
                    reminder: Reminder::from_value(&data["reminder"]),
                })
            }
        })
    }
}

/// A change to what the app shows.
#[derive(Debug, Clone, PartialEq)]
#[allow(clippy::large_enum_variant, reason = "few exist at a time")]
pub enum Delta {
    Put(Entry),
    Remove(Table, String),
}

/// Settings that follow the account to every device. The rest of the record is kept as it is.
#[derive(Debug, Clone, PartialEq)]
pub struct Settings {
    pub week_starts_on: u32,
    /// "en", "de" or "es"; none until chosen.
    pub language: Option<String>,
    pub reminders: ReminderSettings,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReminderSettings {
    pub enabled: bool,
    /// For events without a choice of their own.
    pub before_events: Reminder,
    /// Minutes after midnight: when to remind of whole days.
    pub day_time: u32,
    pub tasks: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self::read(&Value::Null)
    }
}

impl Settings {
    pub fn read(data: &Value) -> Self {
        let reminders = &data["reminders"];
        Self {
            week_starts_on: if whole(&data["weekStartsOn"]) == Some(0) {
                0
            } else {
                1
            },
            language: id(&data["language"]),
            reminders: ReminderSettings {
                enabled: reminders["enabled"].as_bool().unwrap_or(true),
                before_events: Reminder::from_value(&reminders["beforeEvents"])
                    .unwrap_or(Reminder::MinutesBefore(10)),
                day_time: minutes_of_day(&reminders["dayTime"]).unwrap_or(9 * 60),
                tasks: reminders["tasks"].as_bool().unwrap_or(true),
            },
        }
    }

    /// The saved form, on top of what was there.
    pub fn write(&self, data: &Value) -> Value {
        let mut object = data.as_object().cloned().unwrap_or_default();
        object.insert("weekStartsOn".into(), self.week_starts_on.into());
        if let Some(language) = &self.language {
            object.insert("language".into(), language.as_str().into());
        }
        let mut reminders: Map<String, Value> = object
            .get("reminders")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let ReminderSettings {
            enabled,
            before_events,
            day_time,
            tasks,
        } = &self.reminders;
        reminders.insert("enabled".into(), (*enabled).into());
        reminders.insert("beforeEvents".into(), before_events.to_value());
        reminders.insert(
            "dayTime".into(),
            format!("{:02}:{:02}", day_time / 60, day_time % 60).into(),
        );
        reminders.insert("tasks".into(), (*tasks).into());
        object.insert("reminders".into(), reminders.into());
        object.into()
    }
}

/// Everything the app shows.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Data {
    pub tasks: Vec<Task>,
    pub projects: Vec<Project>,
    pub calendars: Vec<Calendar>,
    pub events: Vec<Event>,
    pub settings: Settings,
}

fn put<T>(items: &mut Vec<T>, item: T, same: impl Fn(&T) -> bool) {
    match items.iter_mut().find(|other| same(other)) {
        Some(place) => *place = item,
        None => items.push(item),
    }
}

impl Data {
    pub fn collect(entries: impl IntoIterator<Item = Entry>, settings: Settings) -> Self {
        let mut data = Self {
            settings,
            ..Self::default()
        };
        for entry in entries {
            match entry {
                Entry::Task(task) => data.tasks.push(task),
                Entry::Project(project) => data.projects.push(project),
                Entry::Calendar(calendar) => data.calendars.push(calendar),
                Entry::Event(event) => data.events.push(event),
            }
        }
        data.sort();
        data
    }

    fn sort(&mut self) {
        self.tasks.sort_by(|a, b| {
            a.display_order
                .cmp(&b.display_order)
                .then_with(|| a.created_at.cmp(&b.created_at))
        });
        self.projects.sort_by_key(|project| project.order);
        self.calendars
            .sort_by(|a, b| a.created_at.cmp(&b.created_at));
        self.events.sort_by_key(|event| event.start);
    }

    pub fn apply(&mut self, deltas: impl IntoIterator<Item = Delta>) {
        for delta in deltas {
            match delta {
                Delta::Put(Entry::Task(item)) => {
                    let id = item.id.clone();
                    put(&mut self.tasks, item, |other| other.id == id);
                }
                Delta::Put(Entry::Project(item)) => {
                    let id = item.id.clone();
                    put(&mut self.projects, item, |other| other.id == id);
                }
                Delta::Put(Entry::Calendar(item)) => {
                    let id = item.id.clone();
                    put(&mut self.calendars, item, |other| other.id == id);
                }
                Delta::Put(Entry::Event(item)) => {
                    let id = item.id.clone();
                    put(&mut self.events, item, |other| other.id == id);
                }
                Delta::Remove(Table::Tasks, id) => self.tasks.retain(|item| item.id != id),
                Delta::Remove(Table::Projects, id) => self.projects.retain(|item| item.id != id),
                Delta::Remove(Table::Calendars, id) => self.calendars.retain(|item| item.id != id),
                Delta::Remove(Table::Events, id) => self.events.retain(|item| item.id != id),
            }
        }
        self.sort();
    }

    pub fn task(&self, id: &str) -> Option<&Task> {
        self.tasks.iter().find(|task| task.id == id)
    }

    pub fn project(&self, id: &str) -> Option<&Project> {
        self.projects.iter().find(|project| project.id == id)
    }

    pub fn event(&self, id: &str) -> Option<&Event> {
        self.events.iter().find(|event| event.id == id)
    }

    pub fn calendar(&self, id: &str) -> Option<&Calendar> {
        self.calendars.iter().find(|calendar| calendar.id == id)
    }

    /// Where new events go.
    pub fn default_calendar(&self) -> Option<&Calendar> {
        let own = || {
            self.calendars
                .iter()
                .filter(|calendar| !calendar.is_subscribed)
        };
        own()
            .find(|calendar| calendar.is_default)
            .or_else(|| own().next())
    }

    /// The events of the calendars that are switched on.
    pub fn visible_events(&self) -> Vec<Event> {
        let visible: HashMap<&str, bool> = self
            .calendars
            .iter()
            .map(|calendar| (calendar.id.as_str(), calendar.is_visible))
            .collect();
        self.events
            .iter()
            .filter(|event| {
                visible
                    .get(event.calendar_id.as_str())
                    .copied()
                    .unwrap_or(true)
            })
            .cloned()
            .collect()
    }
}
