//! Series, lists and reminders.

use std::sync::Once;

use chrono::{NaiveDate, TimeDelta};
use plandera_core::{
    api::{Row, Table},
    calendar::{
        Change, Draft, Repeat, Scope, change_event, create_planned, delete_event, events_between,
        events_on, plan, side_by_side,
    },
    crypto::SealedRecord,
    model::{Data, Entry, Event, Project, Reminder, Settings, Task},
    recurrence::{Frequency, Time, day_of, from_local, iso, to_local},
    reminders::upcoming,
    tasks::{List, QuickEntry, count_open, project_tree, read_duration, rows, with_subtasks},
};
use serde_json::{Value, json};

fn at(text: &str) -> Time {
    static ZONE: Once = Once::new();
    // SAFETY: before anything in this program reads the time zone.
    ZONE.call_once(|| unsafe { std::env::set_var("TZ", "Europe/Berlin") });
    from_local(text.parse().unwrap())
}

fn day(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

fn entry(table: Table, id: &str, columns: Value, data: &Value) -> Entry {
    let row = Row {
        id: id.into(),
        sealed: SealedRecord {
            ciphertext_hex: String::new(),
            nonce_hex: String::new(),
            wrapped_dek: None,
        },
        columns: columns.as_object().unwrap().clone(),
    };
    Entry::read(table, &row, data).unwrap()
}

fn event(id: &str, start: &str, end: &str, more: Value) -> (Event, Value) {
    let mut data = json!({ "title": id, "calendar_id": "c", "start_time": iso(at(start)), "end_time": iso(at(end)), "unknown": 7 });
    data.as_object_mut()
        .unwrap()
        .extend(more.as_object().unwrap().clone());
    let Entry::Event(event) = entry(Table::Events, id, json!({}), &data) else {
        unreachable!()
    };
    (event, data)
}

fn task(id: &str, order: i64, columns: Value, more: Value) -> Task {
    let mut all =
        json!({ "display_order": order, "created_at": format!("2026-01-{:02}", order + 1) });
    all.as_object_mut()
        .unwrap()
        .extend(columns.as_object().unwrap().clone());
    let mut data = json!({ "content": id });
    data.as_object_mut()
        .unwrap()
        .extend(more.as_object().unwrap().clone());
    let Entry::Task(task) = entry(Table::Tasks, id, all, &data) else {
        unreachable!()
    };
    task
}

/// The stored events after the changes.
fn apply(stored: &[(Event, Value)], changes: Vec<Change>) -> Vec<Event> {
    let mut stored: Vec<(String, Value)> = stored
        .iter()
        .map(|(event, data)| (event.id.clone(), data.clone()))
        .collect();
    for (number, change) in changes.into_iter().enumerate() {
        match change {
            Change::Create(data) => stored.push((format!("new{number}"), data)),
            Change::Delete(id) => stored.retain(|(other, _)| *other != id),
            Change::Update(id, patch) => {
                let data = stored
                    .iter_mut()
                    .find(|(other, _)| *other == id)
                    .unwrap()
                    .1
                    .as_object_mut()
                    .unwrap();
                for (key, value) in patch {
                    if value.is_null() {
                        data.remove(&key);
                    } else {
                        data.insert(key, value);
                    }
                }
            }
        }
    }
    stored
        .iter()
        .map(
            |(id, data)| match entry(Table::Events, id, json!({}), data) {
                Entry::Event(event) => event,
                _ => unreachable!(),
            },
        )
        .collect()
}

fn dates(events: &[Event]) -> Vec<String> {
    events_between(events, at("2026-03-01T00:00:00"), at("2026-03-31T23:59:59"))
        .iter()
        .map(|event| {
            format!(
                "{} {}",
                event.title,
                to_local(event.start).format("%d. %H:%M")
            )
        })
        .collect()
}

const WEEKLY: &str = r#"{"frequency":"weekly","interval":1}"#;

fn series() -> Vec<(Event, Value)> {
    vec![event(
        "Sport",
        "2026-03-02T18:00:00",
        "2026-03-02T19:00:00",
        json!({ "recurrence_rule": WEEKLY }),
    )]
}

fn shown(stored: &[(Event, Value)], on: &str) -> Event {
    let events: Vec<Event> = stored.iter().map(|(event, _)| event.clone()).collect();
    events_on(&events, day(on)).remove(0)
}

fn edited(
    stored: &[(Event, Value)],
    on: &str,
    scope: Scope,
    edit: impl FnOnce(&mut Draft),
) -> Vec<Event> {
    let shown = shown(stored, on);
    let mut draft = Draft {
        repeat: stored[0].0.repeats.as_ref().map(Repeat::of),
        ..Draft::of(&shown)
    };
    edit(&mut draft);
    apply(
        stored,
        change_event(&stored[0].0, &stored[0].1, &shown, &draft, scope),
    )
}

#[test]
fn a_series_keeps_its_time_of_day_when_the_clocks_change() {
    let events: Vec<Event> = series().into_iter().map(|(event, _)| event).collect();
    // Summer time starts on 29 March 2026
    assert_eq!(
        dates(&events),
        [
            "Sport 02. 18:00",
            "Sport 09. 18:00",
            "Sport 16. 18:00",
            "Sport 23. 18:00",
            "Sport 30. 18:00"
        ]
    );
}

#[test]
fn changes_one_date_of_a_series() {
    let after = edited(&series(), "2026-03-16", Scope::This, |draft| {
        draft.title = "Turnier".into();
        draft.start += TimeDelta::hours(1);
        draft.end += TimeDelta::hours(1);
    });
    assert_eq!(
        dates(&after),
        [
            "Sport 02. 18:00",
            "Sport 09. 18:00",
            "Turnier 16. 19:00",
            "Sport 23. 18:00",
            "Sport 30. 18:00"
        ]
    );
}

#[test]
fn changes_a_series_from_a_date_on() {
    let after = edited(&series(), "2026-03-16", Scope::Future, |draft| {
        draft.start += TimeDelta::days(1);
        draft.end += TimeDelta::days(1);
    });
    assert_eq!(
        dates(&after),
        [
            "Sport 02. 18:00",
            "Sport 09. 18:00",
            "Sport 17. 18:00",
            "Sport 24. 18:00",
            "Sport 31. 18:00"
        ]
    );

    // From the first date on is the whole series
    let after = edited(&series(), "2026-03-02", Scope::Future, |draft| {
        draft.title = "Yoga".into()
    });
    assert_eq!(after.len(), 1);
    assert_eq!(dates(&after)[0], "Yoga 02. 18:00");
}

#[test]
fn changes_a_whole_series() {
    let rule = r#"{"frequency":"weekly","interval":1,"days_of_week":[1,3],"end_date":"2026-03-18T22:59:59.999Z"}"#;
    let stored = vec![event(
        "Kurs",
        "2026-03-02T18:00:00",
        "2026-03-02T19:00:00",
        json!({ "recurrence_rule": rule, "recurrence_exception": [iso(at("2026-03-04T18:00:00"))] }),
    )];
    let unchanged = [
        "Kurs 02. 18:00",
        "Kurs 09. 18:00",
        "Kurs 11. 18:00",
        "Kurs 16. 18:00",
        "Kurs 18. 18:00",
    ];
    assert_eq!(
        dates(&edited(&stored, "2026-03-11", Scope::All, |_| {})),
        unchanged
    );

    // A day later: weekdays, exceptions and the end move too
    let moved = edited(&stored, "2026-03-11", Scope::All, |draft| {
        draft.start += TimeDelta::hours(23);
        draft.end += TimeDelta::hours(23);
    });
    assert_eq!(
        dates(&moved),
        [
            "Kurs 03. 17:00",
            "Kurs 10. 17:00",
            "Kurs 12. 17:00",
            "Kurs 17. 17:00",
            "Kurs 19. 17:00"
        ]
    );

    let daily = edited(&stored, "2026-03-02", Scope::All, |draft| {
        draft.repeat = Some(Repeat {
            frequency: Frequency::Daily,
            interval: 2,
            until: Some(day("2026-03-06")),
        });
    });
    assert_eq!(
        dates(&daily),
        ["Kurs 02. 18:00", "Kurs 06. 18:00"],
        "the 4th stays taken out"
    );

    let once = edited(&stored, "2026-03-02", Scope::All, |draft| {
        draft.repeat = None
    });
    assert_eq!(dates(&once), ["Kurs 02. 18:00"]);
}

#[test]
fn deletes_dates_of_a_series() {
    let stored = series();
    let delete = |on: &str, scope| {
        apply(
            &stored,
            vec![delete_event(&stored[0].0, &shown(&stored, on), scope)],
        )
    };
    assert_eq!(
        dates(&delete("2026-03-02", Scope::This)),
        [
            "Sport 09. 18:00",
            "Sport 16. 18:00",
            "Sport 23. 18:00",
            "Sport 30. 18:00"
        ]
    );
    assert_eq!(
        dates(&delete("2026-03-16", Scope::Future)),
        ["Sport 02. 18:00", "Sport 09. 18:00"]
    );
    assert!(delete("2026-03-02", Scope::Future).is_empty());
    assert!(delete("2026-03-16", Scope::All).is_empty());
}

#[test]
fn unknown_fields_go_along_with_a_split_series() {
    let stored = series();
    let shown = shown(&stored, "2026-03-16");
    let changes = change_event(
        &stored[0].0,
        &stored[0].1,
        &shown,
        &Draft::of(&shown),
        Scope::Future,
    );
    assert!(
        changes
            .iter()
            .any(|change| matches!(change, Change::Create(data) if data["unknown"] == 7))
    );
}

#[test]
fn what_is_inside_a_repeating_group_repeats_with_it() {
    let group = event(
        "Block",
        "2026-03-02T08:00:00",
        "2026-03-02T12:00:00",
        json!({ "recurrence_rule": WEEKLY, "is_group_event": true }),
    )
    .0;
    let inside = event(
        "Post",
        "2026-03-02T09:00:00",
        "2026-03-02T09:30:00",
        json!({ "parent_group_event_id": "Block" }),
    );
    let events = [group, inside.0.clone()];
    assert_eq!(
        events_on(&events, day("2026-03-16"))
            .iter()
            .map(|event| event.title.as_str())
            .collect::<Vec<_>>(),
        ["Block", "Post"]
    );

    // Moving it on one date moves the stored one by as much, not to that date
    let shown = events_on(&events, day("2026-03-16")).remove(1);
    let draft = Draft {
        start: shown.start + TimeDelta::hours(1),
        end: shown.end + TimeDelta::hours(1),
        ..Draft::of(&shown)
    };
    let after = apply(
        std::slice::from_ref(&inside),
        change_event(&inside.0, &inside.1, &shown, &draft, Scope::All),
    );
    assert_eq!(to_local(after[0].start).to_string(), "2026-03-02 10:00:00");
}

#[test]
fn whole_days_cover_the_day() {
    let stored = vec![event(
        "Messe",
        "2026-03-10T09:00:00",
        "2026-03-11T10:00:00",
        json!({}),
    )];
    let after = edited(&stored, "2026-03-10", Scope::All, |draft| {
        draft.all_day = true
    });
    assert_eq!(
        (
            to_local(after[0].start).to_string(),
            to_local(after[0].end).to_string()
        ),
        ("2026-03-10 00:00:00".into(), "2026-03-11 23:59:59".into())
    );
    assert_eq!(events_on(&after, day("2026-03-12")).len(), 0);
}

#[test]
fn events_share_the_width_only_with_those_they_touch() {
    let places = side_by_side(&[(0, 60), (0, 30), (30, 60), (100, 120)]);
    let columns: Vec<_> = places
        .iter()
        .map(|place| (place.column, place.span, place.columns))
        .collect();
    assert_eq!(columns, [(0, 1, 2), (1, 1, 2), (1, 1, 2), (0, 1, 1)]);
    let places = side_by_side(&[(0, 100), (0, 20), (0, 20), (50, 90)]);
    assert_eq!(
        (places[3].column, places[3].span, places[3].columns),
        (1, 2, 3),
        "takes the free space beside it"
    );
}

#[test]
fn sub_tasks_stand_below_their_task_and_none_gets_lost() {
    let tasks = [
        task("a", 0, json!({}), json!({ "my_day": true })),
        task("b", 1, json!({ "project_id": "p" }), json!({})),
        task("a1", 2, json!({}), json!({ "parent_task_id": "a" })),
        task("a11", 3, json!({}), json!({ "parent_task_id": "a1" })),
        task(
            "done",
            4,
            json!({}),
            json!({ "completed": true, "parent_task_id": "a" }),
        ),
        task("x", 5, json!({}), json!({ "parent_task_id": "y" })),
        task("y", 6, json!({}), json!({ "parent_task_id": "x" })),
    ];
    let now = "2026-03-02T12:00:00".parse().unwrap();
    let names = |list: &List| {
        rows(&tasks, list, now)
            .0
            .iter()
            .map(|row| format!("{}{}", "-".repeat(row.depth), row.task.id))
            .collect::<Vec<_>>()
    };
    assert_eq!(names(&List::All), ["a", "-a1", "--a11", "b", "x", "-y"]);
    assert_eq!(names(&List::MyDay), ["a"]);
    assert_eq!(names(&List::Project("p".into())), ["b"]);
    assert_eq!(names(&List::Inbox), ["a", "-a1", "--a11", "x", "-y"]);
    assert_eq!(with_subtasks(&tasks, "a"), ["a", "a1", "done", "a11"]);
}

#[test]
fn recommends_what_is_urgent_and_what_blocks_it() {
    let tasks = [
        task("later", 0, json!({}), json!({ "impact": 3 })),
        task(
            "overdue",
            1,
            json!({}),
            json!({ "due_date": iso(at("2026-03-01T00:00:00")), "blocked_by": "first" }),
        ),
        task("first", 2, json!({}), json!({})),
        task(
            "not yet",
            3,
            json!({}),
            json!({ "impact": 10, "allowed_from_date": "2026-03-03" }),
        ),
    ];
    let names: Vec<_> = rows(
        &tasks,
        &List::Recommended,
        "2026-03-02T12:00:00".parse().unwrap(),
    )
    .0
    .iter()
    .map(|row| row.task.id.clone())
    .collect();
    assert_eq!(names, ["first", "overdue", "later"]);
}

#[test]
fn projects_form_a_tree_that_counts_upwards() {
    let project = |id: &str, order, parent: Option<&str>| Project {
        id: id.into(),
        order,
        parent_id: parent.map(Into::into),
        name: id.to_uppercase(),
        color: String::new(),
    };
    let projects = [
        project("b", 1, None),
        project("a", 0, None),
        project("a2", 3, Some("a")),
        project("a1", 2, Some("a")),
        project("a11", 0, Some("a1")),
        project("lost", 9, Some("gone")),
        project("x", 10, Some("y")),
        project("y", 11, Some("x")),
    ];
    let tree = project_tree(&projects);
    assert_eq!(
        tree.iter()
            .map(|row| format!("{}{}", "-".repeat(row.depth), row.project.id))
            .collect::<Vec<_>>(),
        ["a", "-a1", "--a11", "-a2", "b", "lost", "x", "-y"]
    );
    assert_eq!(
        tree[2].above,
        [("a".into(), "A".into()), ("a1".into(), "A1".into())]
    );
    let tasks = [
        task("1", 0, json!({ "project_id": "a11" }), json!({})),
        task("2", 1, json!({ "project_id": "a" }), json!({})),
        task(
            "3",
            2,
            json!({ "project_id": "a" }),
            json!({ "completed": true }),
        ),
    ];
    let counts = count_open(&tasks, &tree);
    assert_eq!((counts["a"], counts["a1"], counts["a11"]), (2, 1, 1));
}

#[test]
fn reads_the_tags_of_the_quick_entry() {
    let monday = day("2026-03-02");
    let read = |text: &str| QuickEntry::read_on(text, monday);
    let all = read("Steuer  abgeben #i7u3 #d1h30m #duefriday #day #finanzen");
    assert_eq!(
        all,
        QuickEntry {
            content: "Steuer abgeben #finanzen".into(),
            impact: Some(7),
            urgency: Some(3),
            duration_minutes: Some(90),
            due: Some(day("2026-03-06")),
            my_day: true
        }
    );
    assert_eq!(read("x #p5").impact, Some(5));
    for (tag, due) in [
        ("#duetoday", "2026-03-02"),
        ("#dueTomorrow", "2026-03-03"),
        ("#due4d", "2026-03-06"),
        ("#duenextmonday", "2026-03-09"),
        ("#dueweek", "2026-03-09"),
        ("#due2026-12-31", "2026-12-31"),
    ] {
        assert_eq!(read(tag).due, Some(day(due)), "{tag}");
    }
    assert_eq!(read("#c4 #p #due #d").content, "#c4 #p #due #d");
    assert_eq!(
        [
            read_duration("90"),
            read_duration("2h"),
            read_duration(" 1H15 "),
            read_duration("40m"),
            read_duration("bald")
        ],
        [Some(90), Some(120), Some(75), Some(40), None]
    );
}

#[test]
fn reminds_once_and_at_the_right_time() {
    let now = at("2026-03-16T17:45:00");
    let settings = Settings::default().reminders;
    let mut events: Vec<Event> = series().into_iter().map(|(event, _)| event).collect();
    events.push(
        event(
            "Urlaub",
            "2026-03-17T00:00:00",
            "2026-03-17T23:59:59",
            json!({ "all_day": true, "reminder": 24 * 60 }),
        )
        .0,
    );
    events.push(
        event(
            "Still",
            "2026-03-16T18:00:00",
            "2026-03-16T19:00:00",
            json!({ "reminder": "none" }),
        )
        .0,
    );
    let tasks = [
        task(
            "Miete",
            0,
            json!({}),
            json!({ "due_date": iso(at("2026-03-16T00:00:00")) }),
        ),
        task(
            "Anruf",
            1,
            json!({}),
            json!({ "due_date": iso(at("2026-03-16T18:10:00")) }),
        ),
        task(
            "Fertig",
            2,
            json!({}),
            json!({ "due_date": iso(at("2026-03-16T00:00:00")), "completed": true }),
        ),
    ];
    let found = upcoming(&events, &tasks, &settings, now, at("2026-03-16T18:30:00"));
    let list: Vec<_> = found
        .iter()
        .map(|reminder| {
            format!(
                "{} {}",
                to_local(reminder.at).format("%d. %H:%M"),
                reminder.title
            )
        })
        .collect();
    assert_eq!(
        list,
        [
            "16. 09:00 Miete",
            "16. 09:00 Urlaub",
            "16. 17:50 Sport",
            "16. 18:00 Anruf"
        ]
    );
    let later = upcoming(
        &events,
        &[],
        &settings,
        now + TimeDelta::minutes(25),
        at("2026-03-16T18:30:00"),
    );
    assert_eq!(
        later
            .iter()
            .map(|reminder| reminder.title.as_str())
            .collect::<Vec<_>>(),
        ["Urlaub"],
        "too late for the sport"
    );
}

#[test]
fn settings_keep_what_this_app_does_not_know() {
    let before = json!({ "taskClickBehavior": "edit", "weekStartsOn": 0, "reminders": { "beforeEvents": "none", "future": 1 } });
    let mut settings = Settings::read(&before);
    assert_eq!(
        (settings.week_starts_on, settings.reminders.before_events),
        (0, Reminder::None)
    );
    settings.reminders.day_time = 7 * 60 + 5;
    let after = settings.write(&before);
    assert_eq!(after["taskClickBehavior"], "edit");
    assert_eq!(
        after["reminders"],
        json!({ "beforeEvents": "none", "future": 1, "enabled": true, "dayTime": "07:05", "tasks": true })
    );
}

#[test]
fn hidden_calendars_hide_their_events() {
    let calendar = entry(
        Table::Calendars,
        "c",
        json!({ "is_default": true }),
        &json!({ "name": "Privat", "is_visible": false }),
    );
    let data = Data::collect(
        [
            calendar,
            Entry::Event(
                event(
                    "Kino",
                    "2026-03-02T20:00:00",
                    "2026-03-02T22:00:00",
                    json!({}),
                )
                .0,
            ),
        ],
        Settings::default(),
    );
    assert!(data.visible_events().is_empty());
    assert_eq!(day_of(data.events[0].start), day("2026-03-02"));
}

#[test]
fn a_planned_to_do_takes_as_long_as_it_says() {
    let start = at("2026-12-28T10:00:00");
    let long = task("paint", 0, json!({}), json!({ "duration_minutes": 90 }));
    let Change::Create(data) = create_planned(&plan(&long, "work", start)) else {
        panic!("makes a new event");
    };
    assert_eq!(
        (&data["title"], &data["task_id"], &data["calendar_id"]),
        (&json!("paint"), &json!("paint"), &json!("work"))
    );
    assert_eq!(data["end_time"], json!(iso(at("2026-12-28T11:30:00"))));
    let unknown = plan(&task("call", 1, json!({}), json!({})), "work", start);
    assert_eq!(unknown.end - unknown.start, TimeDelta::hours(1));
}
