//! Reminders as notifications of the desktop. They are worked out here, from entries already open.

use plandera_core::{recurrence::day_of, reminders::Reminder};

use crate::{grid::clock, t};

pub struct Notice {
    pub title: String,
    pub body: String,
}

/// One notice for each time, and a single one for everything that is about whole days.
pub fn notices(reminders: &[Reminder], today: chrono::NaiveDate) -> Vec<Notice> {
    let (whole, timed): (Vec<_>, Vec<_>) =
        reminders.iter().partition(|reminder| reminder.whole_day);
    let day_name = |reminder: &Reminder| match (day_of(reminder.start) - today).num_days() {
        ..0 => t::due_today().to_owned(),
        0 if reminder.is_task => t::due_today().to_owned(),
        0 => t::today().to_owned(),
        1 => t::tomorrow().to_owned(),
        _ => t::short_date(day_of(reminder.start)),
    };
    let title = |reminder: &Reminder| {
        if reminder.title.is_empty() {
            t::untitled().to_owned()
        } else {
            reminder.title.clone()
        }
    };
    let mut notices: Vec<Notice> = timed
        .into_iter()
        .map(|reminder| {
            let mut body = clock(reminder.start);
            if let Some(end) = reminder.end.filter(|end| *end > reminder.start) {
                body = format!("{body} – {}", clock(end));
            }
            if day_of(reminder.start) != today {
                body = format!("{}, {body}", day_name(reminder));
            }
            if !reminder.location.is_empty() {
                body = format!("{body}\n{}", reminder.location);
            }
            Notice {
                title: title(reminder),
                body,
            }
        })
        .collect();
    match whole.as_slice() {
        [] => {}
        [one] => notices.push(Notice {
            title: title(one),
            body: day_name(one),
        }),
        several => {
            let lines: Vec<String> = several
                .iter()
                .map(|reminder| format!("{}: {}", day_name(reminder), title(reminder)))
                .collect();
            notices.push(Notice {
                title: t::today().to_owned(),
                body: lines.join("\n"),
            });
        }
    }
    notices
}

/// Blocking: talks to the desktop.
pub fn show(notices: &[Notice]) {
    // Tests must not write on the desktop of whoever runs them
    if cfg!(test) {
        return;
    }
    for notice in notices {
        // Notification servers read the body as markup
        let body = notice
            .body
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        let result = notify_rust::Notification::new()
            .appname("Plandera")
            .icon("plandera")
            .summary(&notice.title)
            .body(&body)
            .show();
        if let Err(error) = result {
            tracing::warn!(%error, "the desktop does not show notifications");
        }
    }
}
