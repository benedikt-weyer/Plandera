//! The windows inside the window: an event, a to-do, a project or calendar, and questions.

use chrono::{Datelike, NaiveDate, NaiveTime, TimeDelta};
use iced::{
    Alignment, Length,
    widget::{column, container, row, space, text, text_editor},
};
use iced_fonts::lucide;
use plandera_core::{
    calendar::{Draft, Repeat, Scope},
    model::{Calendar, Event, Project, Reminder, Task},
    recurrence::{Frequency, Time, day_of, from_local, iso, to_local},
    reminders::{TIMED_CHOICES, WHOLE_DAY_CHOICES},
    tasks::{is_whole_day, project_tree, read_duration},
};
use serde_json::{Map, Value, json};

use crate::{
    app::{App, Message},
    fx::{Fx, Key},
    grid::clock,
    parts::{
        self, Choice, Part, danger, error, field, fold, input, month_picker, outlined, primary,
        quiet, select, swatches, toggle,
    },
    t,
    theme::{BOLD, Colors, MEDIUM, SWATCHES},
};

pub const FIRST_ID: &str = "dialog-first";
const PICKER_HEIGHT: f32 = 236.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Text {
    Title,
    Location,
    Start,
    End,
    Duration,
    DueTime,
    Name,
}

/// A date with a calendar that folds out below it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Day {
    Start,
    End,
    Until,
    Due,
}

impl Day {
    fn fold(self) -> Key {
        Key::Fold(match self {
            Self::Start => "start",
            Self::End => "end",
            Self::Until => "until",
            Self::Due => "due",
        })
    }
}

#[derive(Debug, Clone)]
pub enum Change {
    Text(Text, String),
    Notes(text_editor::Action),
    Calendar(String),
    AllDay(bool),
    /// Folds a calendar out or in.
    Pick(Day),
    Day(Day, Option<NaiveDate>),
    Turn(NaiveDate),
    Repeat(Option<(Frequency, u32)>),
    Reminder(Option<Reminder>),
    Project(Option<String>),
    Impact(i64),
    Urgency(i64),
    MyDay(bool),
    Color(String),
    DontAsk,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asking {
    No,
    Save,
    Delete,
}

pub struct EventForm {
    /// The stored event, and the date of it that was opened. None for a new one.
    pub event: Option<(Event, Event)>,
    title: String,
    location: String,
    notes: text_editor::Content,
    calendar_id: String,
    all_day: bool,
    start_day: NaiveDate,
    end_day: NaiveDate,
    start: String,
    end: String,
    repeat: Option<(Frequency, u32)>,
    until: Option<NaiveDate>,
    reminder: Option<Reminder>,
    picking: Option<Day>,
    month: NaiveDate,
    pub asking: Asking,
    pub error: Option<&'static str>,
}

pub struct TaskForm {
    pub id: String,
    content: String,
    notes: text_editor::Content,
    pub project_id: Option<String>,
    due: Option<NaiveDate>,
    due_time: String,
    impact: i64,
    urgency: i64,
    duration: String,
    my_day: bool,
    picking: Option<Day>,
    month: NaiveDate,
    pub error: Option<&'static str>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Named {
    Project,
    Calendar,
}

pub struct NameForm {
    pub kind: Named,
    pub id: Option<String>,
    pub name: String,
    pub color: String,
    pub parent: Option<String>,
    /// The only or default calendar stays.
    removable: bool,
    pub error: Option<&'static str>,
}

#[derive(Debug, Clone)]
pub enum Confirm {
    SignOut,
    DeleteTask { id: String, subtasks: bool },
    DeleteProject(String),
    DeleteCalendar(String),
}

#[allow(clippy::large_enum_variant, reason = "there is only one")]
pub enum Dialog {
    Event(EventForm),
    Task(TaskForm),
    Named(NameForm),
    Confirm(Confirm),
}

/// `9`, `930`, `9:30`, `9.30` or `09:30` in minutes after midnight.
pub fn read_clock(text: &str) -> Option<u32> {
    let text = text.trim();
    let digits = text.chars().all(|c| c.is_ascii_digit()) && !text.is_empty();
    let (hours, minutes) = match text.split_once([':', '.', 'h']) {
        Some((hours, minutes)) => (
            hours.parse().ok()?,
            if minutes.is_empty() {
                0
            } else {
                minutes.parse().ok()?
            },
        ),
        None if digits && text.len() <= 2 => (text.parse::<u32>().ok()?, 0),
        None if digits && text.len() <= 4 => {
            let number: u32 = text.parse().ok()?;
            (number / 100, number % 100)
        }
        None => return None,
    };
    (hours < 24 && minutes < 60).then_some(hours * 60 + minutes)
}

fn at(day: NaiveDate, minutes: u32) -> Time {
    from_local(day.and_time(
        NaiveTime::from_num_seconds_from_midnight_opt(minutes * 60, 0).unwrap_or_default(),
    ))
}

impl EventForm {
    pub fn new(calendar_id: String, start: Time, end: Time, all_day: bool) -> Self {
        Self {
            event: None,
            title: String::new(),
            location: String::new(),
            notes: text_editor::Content::new(),
            calendar_id,
            all_day,
            start_day: day_of(start),
            end_day: day_of(end),
            start: if all_day {
                "09:00".into()
            } else {
                clock(start)
            },
            end: if all_day { "10:00".into() } else { clock(end) },
            repeat: None,
            until: None,
            reminder: None,
            picking: None,
            month: day_of(start),
            asking: Asking::No,
            error: None,
        }
    }

    pub fn edit(stored: Event, shown: Event) -> Self {
        let repeat = stored.repeats.as_ref().map(Repeat::of);
        Self {
            title: shown.title.clone(),
            location: shown.location.clone(),
            notes: text_editor::Content::with_text(&shown.description),
            repeat: repeat.map(|repeat| (repeat.frequency, repeat.interval)),
            until: repeat.and_then(|repeat| repeat.until),
            reminder: shown.reminder,
            ..Self::new(
                shown.calendar_id.clone(),
                shown.start,
                shown.end,
                shown.all_day,
            )
        }
        .with(stored, shown)
    }

    fn with(mut self, stored: Event, shown: Event) -> Self {
        self.event = Some((stored, shown));
        self
    }

    pub fn take_times(&mut self, start: Time, end: Time) {
        (self.start_day, self.end_day) = (day_of(start), day_of(end));
        (self.start, self.end) = (clock(start), clock(end));
    }

    pub fn draft(&self) -> Result<Draft, &'static str> {
        let (start, end) = if self.all_day {
            (at(self.start_day, 0), at(self.end_day, 0))
        } else {
            let start = read_clock(&self.start).ok_or_else(t::time_invalid)?;
            let end = read_clock(&self.end).ok_or_else(t::time_invalid)?;
            (at(self.start_day, start), at(self.end_day, end))
        };
        if end < start || (!self.all_day && end == start) {
            return Err(t::end_before_start());
        }
        Ok(Draft {
            title: self.title.trim().to_owned(),
            description: self.notes.text().trim_end().to_owned(),
            location: self.location.trim().to_owned(),
            calendar_id: self.calendar_id.clone(),
            start,
            end,
            all_day: self.all_day,
            repeat: self.repeat.map(|(frequency, interval)| Repeat {
                frequency,
                interval,
                until: self.until,
            }),
            reminder: self.reminder,
        })
    }

    /// Whether the rule itself was changed, which cannot be for a single date.
    fn changes_rule(&self) -> bool {
        self.event.as_ref().is_some_and(|(stored, _)| {
            let now = self.repeat.map(|(frequency, interval)| Repeat {
                frequency,
                interval,
                until: self.until,
            });
            now != stored.repeats.as_ref().map(Repeat::of)
        })
    }
}

impl TaskForm {
    pub fn new(task: &Task) -> Self {
        let due_time = task.due.filter(|due| !is_whole_day(*due)).map(clock);
        Self {
            id: task.id.clone(),
            content: task.content.clone(),
            notes: text_editor::Content::with_text(&task.description),
            project_id: task.project_id.clone(),
            due: task.due.map(day_of),
            due_time: due_time.unwrap_or_default(),
            impact: task.impact,
            urgency: task.urgency,
            duration: task.duration_minutes.map(duration_text).unwrap_or_default(),
            my_day: task.my_day,
            picking: None,
            month: task
                .due
                .map_or_else(|| chrono::Local::now().date_naive(), day_of),
            error: None,
        }
    }

    /// The changed entry; null takes a field away.
    pub fn fields(&self) -> Result<Map<String, Value>, &'static str> {
        if self.content.trim().is_empty() {
            return Err(t::name_missing());
        }
        let duration = match self.duration.trim() {
            "" => None,
            text => Some(read_duration(text).ok_or_else(t::duration_invalid)?)
                .filter(|minutes| *minutes > 0),
        };
        let minutes = match self.due_time.trim() {
            "" => 0,
            text => read_clock(text).ok_or_else(t::time_invalid)?,
        };
        let some = |value: i64| (value > 0).then_some(value);
        let notes = self.notes.text().trim_end().to_owned();
        let fields = json!({
            "content": self.content.trim(),
            "description": Some(notes).filter(|notes| !notes.is_empty()),
            "due_date": self.due.map(|day| iso(at(day, minutes))),
            "impact": some(self.impact),
            "urgency": some(self.urgency),
            "duration_minutes": duration,
            "my_day": self.my_day,
        });
        Ok(if let Value::Object(fields) = fields {
            fields
        } else {
            Map::new()
        })
    }
}

impl NameForm {
    pub fn project(project: Option<&Project>, parent: Option<String>) -> Self {
        Self {
            kind: Named::Project,
            id: project.map(|project| project.id.clone()),
            name: project
                .map(|project| project.name.clone())
                .unwrap_or_default(),
            color: project.map_or_else(|| SWATCHES[0].to_owned(), |project| project.color.clone()),
            parent: project.map_or(parent, |project| project.parent_id.clone()),
            removable: true,
            error: None,
        }
    }

    pub fn calendar(calendar: Option<&Calendar>) -> Self {
        Self {
            kind: Named::Calendar,
            id: calendar.map(|calendar| calendar.id.clone()),
            name: calendar
                .map(|calendar| calendar.name.clone())
                .unwrap_or_default(),
            color: calendar
                .map_or_else(|| SWATCHES[2].to_owned(), |calendar| calendar.color.clone()),
            parent: None,
            removable: calendar.is_some_and(|calendar| !calendar.is_default),
            error: None,
        }
    }
}

impl Dialog {
    pub fn change(&mut self, change: Change, fx: &mut Fx) {
        let (picking, month) = match self {
            Self::Event(form) => (&mut form.picking, &mut form.month),
            Self::Task(form) => (&mut form.picking, &mut form.month),
            Self::Named(form) => return form.change(change),
            Self::Confirm(_) => return,
        };
        match &change {
            Change::Turn(to) => *month = *to,
            Change::Pick(day) | Change::Day(day, _) => {
                let opens = matches!(change, Change::Pick(_)) && *picking != Some(*day);
                if let Some(before) = picking.take() {
                    fx.ease(before.fold(), 0.0, 0.2);
                }
                if opens {
                    *picking = Some(*day);
                    fx.ease(day.fold(), 1.0, 0.25);
                }
            }
            _ => {}
        }
        match self {
            Self::Event(form) => form.change(change),
            Self::Task(form) => form.change(change),
            Self::Named(_) | Self::Confirm(_) => {}
        }
    }
}

impl EventForm {
    fn change(&mut self, change: Change) {
        self.error = None;
        match change {
            Change::Text(Text::Title, text) => self.title = text,
            Change::Text(Text::Location, text) => self.location = text,
            Change::Text(Text::Start, text) => {
                // The end keeps its distance
                if let (Some(before), Some(after), Some(end)) = (
                    read_clock(&self.start),
                    read_clock(&text),
                    read_clock(&self.end),
                ) {
                    let length = at(self.end_day, end) - at(self.start_day, before);
                    if length >= TimeDelta::zero() && text.trim().len() >= 4 {
                        let end = at(self.start_day, after) + length;
                        (self.end_day, self.end) = (day_of(end), clock(end));
                    }
                }
                self.start = text;
            }
            Change::Text(Text::End, text) => self.end = text,
            Change::Notes(action) => self.notes.perform(action),
            Change::Calendar(id) => self.calendar_id = id,
            Change::AllDay(on) => self.all_day = on,
            Change::Pick(day) => {
                self.month = match day {
                    Day::End => self.end_day,
                    Day::Until => self.until.unwrap_or(self.start_day),
                    _ => self.start_day,
                }
            }
            Change::Day(Day::Start, Some(day)) => {
                self.end_day += day - self.start_day;
                self.start_day = day;
            }
            Change::Day(Day::End, Some(day)) => self.end_day = day,
            Change::Day(Day::Until, day) => self.until = day,
            Change::Repeat(repeat) => {
                self.repeat = repeat;
                if repeat.is_none() {
                    self.until = None;
                }
            }
            Change::Reminder(reminder) => self.reminder = reminder,
            Change::DontAsk => self.asking = Asking::No,
            _ => {}
        }
    }
}

impl TaskForm {
    fn change(&mut self, change: Change) {
        self.error = None;
        match change {
            Change::Text(Text::Title, text) => self.content = text,
            Change::Text(Text::Duration, text) => self.duration = text,
            Change::Text(Text::DueTime, text) => self.due_time = text,
            Change::Notes(action) => self.notes.perform(action),
            Change::Pick(_) => self.month = self.due.unwrap_or(self.month),
            Change::Day(_, day) => {
                self.due = day;
                if day.is_none() {
                    self.due_time.clear();
                }
            }
            Change::Project(id) => self.project_id = id,
            Change::Impact(value) => self.impact = value,
            Change::Urgency(value) => self.urgency = value,
            Change::MyDay(on) => self.my_day = on,
            _ => {}
        }
    }
}

impl NameForm {
    fn change(&mut self, change: Change) {
        self.error = None;
        match change {
            Change::Text(_, text) => self.name = text,
            Change::Color(color) => self.color = color,
            Change::Project(id) => self.parent = id,
            _ => {}
        }
    }
}

// --- how they look -----------------------------------------------------------

pub fn duration_text(minutes: i64) -> String {
    match (minutes / 60, minutes % 60) {
        (0, minutes) => format!("{minutes}m"),
        (hours, 0) => format!("{hours}h"),
        (hours, minutes) => format!("{hours}h{minutes}m"),
    }
}

pub fn reminder_name(minutes: i64, whole_day: bool) -> String {
    match minutes {
        0 if whole_day => t::on_the_day().to_owned(),
        0 => t::at_start().to_owned(),
        60 => t::one_hour_before().to_owned(),
        1440 => t::one_day_before().to_owned(),
        _ if minutes % 1440 == 0 => t::fill(t::days_before(), "count", minutes / 1440),
        _ if minutes % 60 == 0 => t::fill(t::hours_before(), "count", minutes / 60),
        _ => t::fill(t::minutes_before(), "count", minutes),
    }
}

/// The choices, with the current one if it is none of the usual.
pub fn reminder_choices(whole_day: bool, current: Option<Reminder>) -> Vec<Choice<Reminder>> {
    let mut minutes: Vec<i64> = if whole_day {
        WHOLE_DAY_CHOICES.to_vec()
    } else {
        TIMED_CHOICES.to_vec()
    };
    if let Some(Reminder::MinutesBefore(own)) = current
        && !minutes.contains(&own)
    {
        minutes.push(own);
        minutes.sort_unstable();
    }
    let none = Choice {
        value: Reminder::None,
        name: t::no_reminder().to_owned(),
    };
    let timed = minutes.into_iter().map(|minutes| Choice {
        value: Reminder::MinutesBefore(minutes),
        name: reminder_name(minutes, whole_day),
    });
    std::iter::once(none).chain(timed).collect()
}

/// Every project with its place in the tree.
fn project_choices(app: &App, none: &str, without: Option<&str>) -> Vec<Choice<Option<String>>> {
    let tree = project_tree(&app.data.projects);
    let below = |row: &&plandera_core::tasks::ProjectRow| {
        without.is_none_or(|id| {
            row.project.id != id && !row.above.iter().any(|(above, _)| above == id)
        })
    };
    let rows = tree.iter().filter(below).map(|row| {
        let path: Vec<&str> = row
            .above
            .iter()
            .map(|(_, name)| name.as_str())
            .chain([row.project.name.as_str()])
            .collect();
        Choice {
            value: Some(row.project.id.clone()),
            name: path.join(" / "),
        }
    });
    std::iter::once(Choice {
        value: None,
        name: none.to_owned(),
    })
    .chain(rows)
    .collect()
}

fn typed<'a>(
    field: Text,
    placeholder: &str,
    value: &str,
    c: Colors,
) -> iced::widget::text_input::TextInput<'a, Message> {
    input(placeholder, value, c, move |text| {
        Message::Dialog(Change::Text(field, text))
    })
    .on_submit(Message::SubmitDialog)
}

fn notes<'a>(content: &'a text_editor::Content, c: Colors) -> Part<'a> {
    text_editor(content)
        .placeholder(t::description())
        .on_action(|action| Message::Dialog(Change::Notes(action)))
        .padding([9, 12])
        .size(15)
        .min_height(74.0)
        .max_height(170.0)
        .style(c.editor())
        .into()
}

fn date_button<'a>(day: Day, value: Option<NaiveDate>, none: &'a str, c: Colors) -> Part<'a> {
    let name = value.map_or_else(|| none.to_owned(), t::short_date);
    iced::widget::button(
        row![
            lucide::calendar().size(15).color(c.soft),
            text(name).size(15)
        ]
        .spacing(8)
        .align_y(Alignment::Center),
    )
    .padding([9, 12])
    .width(Length::Fill)
    .style(c.outlined())
    .on_press(Message::Dialog(Change::Pick(day)))
    .into()
}

fn picker<'a>(
    app: &App,
    day: Day,
    month: NaiveDate,
    value: Option<NaiveDate>,
    none: Option<&'a str>,
    c: Colors,
) -> Part<'a> {
    let progress = app.fx.get(&day.fold());
    let calendar = month_picker(
        month,
        value,
        day_of(app.now),
        app.data.settings.week_starts_on,
        c,
        move |picked| Message::Dialog(Change::Day(day, Some(picked))),
        |month| Message::Dialog(Change::Turn(month)),
    );
    let mut content = column![calendar].spacing(4);
    let mut height = PICKER_HEIGHT;
    if let Some(none) = none {
        content = content.push(quiet(none, c, Message::Dialog(Change::Day(day, None))));
        height += 38.0;
    }
    fold(
        progress,
        height + 24.0,
        container(
            container(content)
                .padding(12)
                .style(Colors::fill(c.sunk, 10.0)),
        )
        .padding(iced::Padding {
            bottom: 6.0,
            ..iced::Padding::ZERO
        }),
    )
}

fn title(content: &str) -> Part<'_> {
    text(content).size(20).font(BOLD).into()
}

pub fn view<'a>(app: &'a App, dialog: &'a Dialog) -> Part<'a> {
    let c = app.colors();
    let (width, content) = match dialog {
        Dialog::Event(form) => (520.0, event(app, form, c)),
        Dialog::Task(form) => (520.0, task(app, form, c)),
        Dialog::Named(form) => (420.0, named(app, form, c)),
        Dialog::Confirm(confirm) => (420.0, question(app, confirm, c)),
    };
    let progress = app.fx.get(&Key::Dialog);
    let card = container(content).width(width).style(c.dialog());
    parts::unveil(progress, c.surface, 16.0, card.into())
}

/// Head and foot stay, what is between them scrolls.
fn frame<'a>(head: Part<'a>, body: Part<'a>, foot: Part<'a>, c: Colors) -> Part<'a> {
    column![
        container(head).padding(iced::Padding {
            top: 22.0,
            right: 24.0,
            bottom: 14.0,
            left: 24.0
        }),
        container(parts::scroll(
            container(body).padding(iced::Padding {
                right: 24.0,
                left: 24.0,
                ..iced::Padding::ZERO
            }),
            c
        ))
        .max_height(520.0),
        container(foot).padding(iced::Padding {
            top: 16.0,
            right: 24.0,
            bottom: 20.0,
            left: 24.0
        }),
    ]
    .into()
}

fn event<'a>(app: &'a App, form: &'a EventForm, c: Colors) -> Part<'a> {
    let is_new = form.event.is_none();
    let own = app
        .data
        .calendars
        .iter()
        .filter(|calendar| !calendar.is_subscribed);
    let calendars = own
        .map(|calendar| Choice {
            value: calendar.id.clone(),
            name: calendar.name.clone(),
        })
        .collect();

    let time = |field: Text, value: &'a str| -> Option<Part<'a>> {
        (!form.all_day).then(|| typed(field, "00:00", value, c).width(86).into())
    };
    let start = row![date_button(Day::Start, Some(form.start_day), "", c)]
        .push(time(Text::Start, &form.start))
        .spacing(8);
    let end = row![date_button(Day::End, Some(form.end_day), "", c)]
        .push(time(Text::End, &form.end))
        .spacing(8);

    let usual = [
        (Frequency::Daily, t::daily()),
        (Frequency::Weekly, t::weekly()),
        (Frequency::BiWeekly, t::biweekly()),
        (Frequency::Monthly, t::monthly()),
        (Frequency::Yearly, t::yearly()),
    ];
    let mut repeats = vec![Choice {
        value: None,
        name: t::never().to_owned(),
    }];
    for (frequency, name) in usual {
        repeats.push(Choice {
            value: Some((frequency, 1)),
            name: name.to_owned(),
        });
        // "Every three weeks" can be made in the web app and stays as it is here
        if let Some((_, interval)) = form
            .repeat
            .filter(|(own, interval)| *own == frequency && *interval > 1)
        {
            repeats.push(Choice {
                value: Some((frequency, interval)),
                name: format!("{name} (× {interval})"),
            });
        }
    }
    let reminders = std::iter::once(Choice {
        value: None,
        name: t::as_in_settings().to_owned(),
    })
    .chain(
        reminder_choices(form.all_day, form.reminder)
            .into_iter()
            .map(|choice| Choice {
                value: Some(choice.value),
                name: choice.name,
            }),
    )
    .collect();

    let mut repeat = row![field(
        t::repeats(),
        c,
        select(repeats, &form.repeat, c, |value| Message::Dialog(
            Change::Repeat(value)
        ))
    )]
    .spacing(12);
    if form.repeat.is_some() {
        repeat = repeat.push(field(
            t::repeat_until(),
            c,
            date_button(Day::Until, form.until, t::no_end(), c),
        ));
    }
    let body = column![
        typed(Text::Title, t::title(), &form.title, c)
            .id(FIRST_ID)
            .size(17),
        column![
            row![field(t::starts(), c, start), field(t::ends(), c, end)].spacing(12),
            picker(app, Day::Start, form.month, Some(form.start_day), None, c),
            picker(app, Day::End, form.month, Some(form.end_day), None, c),
            space().height(8),
            toggle(form.all_day, t::all_day(), c, |on| Message::Dialog(
                Change::AllDay(on)
            )),
        ],
        column![
            repeat,
            picker(
                app,
                Day::Until,
                form.month,
                form.until,
                Some(t::no_end()),
                c
            )
        ],
        row![
            field(
                t::calendar_field(),
                c,
                select(calendars, &form.calendar_id, c, |id| Message::Dialog(
                    Change::Calendar(id)
                ))
            ),
            field(
                t::reminder(),
                c,
                select(reminders, &form.reminder, c, |value| Message::Dialog(
                    Change::Reminder(value)
                ))
            ),
        ]
        .spacing(12),
        typed(Text::Location, t::location(), &form.location, c),
        notes(&form.notes, c),
    ]
    .push(error(form.error, c))
    .spacing(16);

    let series = form
        .event
        .as_ref()
        .is_some_and(|(stored, _)| stored.repeats.is_some());
    let foot: Part = match form.asking {
        Asking::No => {
            let submit = primary(
                t::save(),
                c,
                app.editable().then_some(Message::SubmitDialog),
            );
            row![]
                .push(
                    (!is_new && app.editable())
                        .then(|| danger(t::delete(), c, Message::DeleteInDialog)),
                )
                .push(space::horizontal())
                .push(quiet(t::cancel(), c, Message::CloseDialog))
                .push(submit)
                .spacing(6)
                .align_y(Alignment::Center)
                .into()
        }
        asking => {
            let question = match (asking, series) {
                (Asking::Delete, false) => t::delete_event_question(),
                (Asking::Delete, true) => t::which_delete(),
                _ => t::which_change(),
            };
            let one = |name, scope| {
                if asking == Asking::Delete {
                    danger(name, c, Message::Scope(scope))
                } else {
                    outlined(name, c, Message::Scope(scope))
                }
            };
            let choices = if series {
                let single = asking == Asking::Delete || !form.changes_rule();
                row![]
                    .push(single.then(|| one(t::only_this(), Scope::This)))
                    .push(one(t::this_and_future(), Scope::Future))
                    .push(one(t::whole_series(), Scope::All))
            } else {
                row![one(t::delete(), Scope::All)]
            };
            column![
                text(question).size(15).font(MEDIUM),
                row![
                    choices.spacing(6),
                    space::horizontal(),
                    quiet(t::cancel(), c, Message::Dialog(Change::DontAsk))
                ]
                .align_y(Alignment::Center),
            ]
            .spacing(10)
            .into()
        }
    };
    frame(
        title(if is_new {
            t::new_event()
        } else {
            t::edit_event()
        }),
        body.into(),
        foot,
        c,
    )
}

fn task<'a>(app: &'a App, form: &'a TaskForm, c: Colors) -> Part<'a> {
    let numbers = || {
        std::iter::once(Choice {
            value: 0,
            name: t::not_set().to_owned(),
        })
        .chain((1..=10).map(|value| Choice {
            value,
            name: value.to_string(),
        }))
        .collect::<Vec<_>>()
    };
    let mut due = row![date_button(Day::Due, form.due, t::no_date(), c)].spacing(8);
    if form.due.is_some() {
        due = due.push(typed(Text::DueTime, "00:00", &form.due_time, c).width(86));
    }
    let body = column![
        typed(Text::Title, t::task(), &form.content, c)
            .id(FIRST_ID)
            .size(17),
        field(
            t::project(),
            c,
            select(
                project_choices(app, t::inbox(), None),
                &form.project_id,
                c,
                |id| Message::Dialog(Change::Project(id))
            )
        ),
        column![
            row![
                field(t::due(), c, due),
                field(
                    t::duration(),
                    c,
                    typed(Text::Duration, t::duration_hint(), &form.duration, c)
                )
            ]
            .spacing(12),
            picker(app, Day::Due, form.month, form.due, Some(t::no_date()), c),
        ],
        row![
            field(
                t::impact(),
                c,
                select(numbers(), &form.impact, c, |value| Message::Dialog(
                    Change::Impact(value)
                ))
            ),
            field(
                t::urgency(),
                c,
                select(numbers(), &form.urgency, c, |value| Message::Dialog(
                    Change::Urgency(value)
                ))
            ),
        ]
        .spacing(12),
        toggle(form.my_day, t::my_day(), c, |on| Message::Dialog(
            Change::MyDay(on)
        )),
        notes(&form.notes, c),
    ]
    .push(error(form.error, c))
    .spacing(16);
    let foot = row![]
        .push(
            app.editable()
                .then(|| danger(t::delete(), c, Message::DeleteInDialog)),
        )
        .push(space::horizontal())
        .push(quiet(t::cancel(), c, Message::CloseDialog))
        .push(primary(
            t::save(),
            c,
            app.editable().then_some(Message::SubmitDialog),
        ))
        .spacing(6)
        .align_y(Alignment::Center);
    frame(title(t::edit_task()), body.into(), foot.into(), c)
}

fn named<'a>(app: &'a App, form: &'a NameForm, c: Colors) -> Part<'a> {
    let head = match (form.kind, form.id.is_some()) {
        (Named::Project, false) => t::new_project(),
        (Named::Project, true) => t::edit_project(),
        (Named::Calendar, false) => t::new_calendar(),
        (Named::Calendar, true) => t::edit_calendar(),
    };
    let mut body = column![
        field(
            t::name(),
            c,
            typed(Text::Name, "", &form.name, c).id(FIRST_ID)
        ),
        field(
            t::color(),
            c,
            swatches(&form.color, c, |color| Message::Dialog(Change::Color(
                color
            )))
        ),
    ]
    .spacing(16);
    if form.kind == Named::Project && app.data.projects.len() > usize::from(form.id.is_some()) {
        let choices = project_choices(app, t::no_parent(), form.id.as_deref());
        body = body.push(field(
            t::parent_project(),
            c,
            select(choices, &form.parent, c, |id| {
                Message::Dialog(Change::Project(id))
            }),
        ));
    }
    let foot = row![]
        .push(
            (form.id.is_some() && form.removable && app.editable())
                .then(|| danger(t::delete(), c, Message::DeleteInDialog)),
        )
        .push(space::horizontal())
        .push(quiet(t::cancel(), c, Message::CloseDialog))
        .push(primary(
            t::save(),
            c,
            app.editable().then_some(Message::SubmitDialog),
        ))
        .spacing(6)
        .align_y(Alignment::Center);
    frame(
        title(head),
        body.push(error(form.error, c)).into(),
        foot.into(),
        c,
    )
}

fn question<'a>(app: &App, confirm: &Confirm, c: Colors) -> Part<'a> {
    let (question, action) = match confirm {
        Confirm::SignOut => (t::sign_out_question(), t::sign_out()),
        Confirm::DeleteTask { subtasks: true, .. } => (t::delete_subtasks_question(), t::delete()),
        Confirm::DeleteTask { .. } => (t::delete_task_question(), t::delete()),
        Confirm::DeleteProject(_) => (t::delete_project_question(), t::delete()),
        Confirm::DeleteCalendar(_) => (t::delete_calendar_question(), t::delete()),
    };
    let waiting = app.waiting();
    let loses = (matches!(confirm, Confirm::SignOut) && waiting > 0).then(|| {
        text(t::fill(t::sign_out_loses(), "count", waiting))
            .size(14)
            .color(c.alert)
    });
    container(
        column![
            text(question).size(16).line_height(1.45),
            row![
                space::horizontal(),
                quiet(t::cancel(), c, Message::CloseDialog),
                danger(action, c, Message::SubmitDialog)
            ]
            .spacing(6),
        ]
        .push(loses)
        .spacing(18),
    )
    .padding(24)
    .into()
}

/// Which year is written out: only another one than this.
pub fn day_name(day: NaiveDate, today: NaiveDate) -> String {
    match (day - today).num_days() {
        -1 => t::yesterday().to_owned(),
        0 => t::today().to_owned(),
        1 => t::tomorrow().to_owned(),
        _ if day.year() == today.year() => t::short_date(day),
        _ => t::numbers(day),
    }
}

/// With the time, if there is one.
pub fn due_name(due: Time, today: NaiveDate) -> String {
    let day = day_name(day_of(due), today);
    if is_whole_day(due) {
        day
    } else {
        format!("{day}, {}", to_local(due).format("%H:%M"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_times_as_people_type_them() {
        for (text, minutes) in [
            ("9", 540),
            ("930", 570),
            ("9:30", 570),
            ("09.05", 545),
            (" 14:00 ", 840),
            ("0000", 0),
            ("23:59", 1439),
            ("7h", 420),
        ] {
            assert_eq!(read_clock(text), Some(minutes), "{text}");
        }
        for text in ["", "24", "12:60", "abc", "12345", ":", "-1"] {
            assert_eq!(read_clock(text), None, "{text}");
        }
    }

    #[test]
    fn durations_are_written_as_they_are_read() {
        for minutes in [1, 45, 60, 90, 125] {
            assert_eq!(read_duration(&duration_text(minutes)), Some(minutes));
        }
    }
}
