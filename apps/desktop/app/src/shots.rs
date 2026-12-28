//! The pages without a window: clicks through them, and draws them if
//! `PLANDERA_SHOTS` names a folder (`ICED_TEST_BACKEND=tiny-skia` needs no graphics card).

use chrono::{NaiveDate, TimeDelta};
use iced::{Point, Size, keyboard, mouse};
use iced_test::{
    Simulator,
    runtime::{UserInterface, user_interface::Cache},
};
use plandera_core::{
    api::{Row, Table},
    crypto::SealedRecord,
    model::{Data, Entry, Settings},
    recurrence::{Time, from_local, iso},
    tasks::List,
};
use serde_json::{Value, json};

use crate::{
    FONTS,
    app::{App, Message, Page, Screen},
    grid::Touch,
    prefs::{Look, Prefs, View},
    t, theme,
};

fn at(text: &str) -> Time {
    from_local(text.parse().unwrap())
}

fn entry(table: Table, id: &str, columns: Value, data: &Value) -> Entry {
    let sealed = SealedRecord {
        ciphertext_hex: String::new(),
        nonce_hex: String::new(),
        wrapped_dek: None,
    };
    Entry::read(
        table,
        &Row {
            id: id.into(),
            sealed,
            columns: columns.as_object().unwrap().clone(),
        },
        data,
    )
    .unwrap()
}

fn demo() -> Data {
    let mut all = Vec::new();
    for (index, (id, name, color, kind)) in [
        ("work", "Arbeit", "#3b82f6", "regular"),
        ("home", "Privat", "#16a34a", "regular"),
        ("sport", "Sport", "#ea6a1f", "regular"),
        ("ics", "Feiertage Niedersachsen", "#7c5cdb", "ics"),
    ]
    .into_iter()
    .enumerate()
    {
        all.push(entry(
            Table::Calendars,
            id,
            json!({ "is_default": index == 0, "created_at": index.to_string() }),
            &json!({ "name": name, "color": color, "is_visible": true, "type": kind }),
        ));
    }
    let projects = [
        ("leptofy", "Leptofy", "#3b82f6", None),
        ("plandera", "Plandera", "#009be5", Some("leptofy")),
        ("desktop", "Desktop-App", "#0d9488", Some("plandera")),
        ("mobile", "Handy-App", "#7c5cdb", Some("plandera")),
        ("plugins", "Shopware-Plugins", "#d99a0b", Some("leptofy")),
        ("house", "Haus und Garten", "#16a34a", None),
        (
            "bath",
            "Bad renovieren und neue Fliesen aussuchen",
            "#84a017",
            Some("house"),
        ),
        ("trips", "Reisen", "#ea6a1f", None),
        ("study", "Studium", "#c026a3", None),
        ("thesis", "Bachelorarbeit", "#dc2626", Some("study")),
    ];
    for (index, (id, name, color, parent)) in projects.into_iter().enumerate() {
        all.push(entry(
            Table::Projects,
            id,
            json!({ "display_order": index, "parent_id": parent }),
            &json!({ "name": name, "color": color }),
        ));
    }
    let tasks = [
        (
            "1",
            "Angebot für den neuen Kunden fertig schreiben",
            Some("plugins"),
            json!({ "my_day": true, "due_date": iso(at("2026-12-28T00:00:00")), "impact": 9, "urgency": 8, "duration_minutes": 90 }),
        ),
        (
            "2",
            "Fliesen im Baumarkt ansehen und dabei auch gleich nach Fugenmasse, Silikon und einem passenden Spiegelschrank schauen, falls noch Zeit ist",
            Some("bath"),
            json!({ "my_day": true, "due_date": iso(at("2026-12-29T00:00:00")), "duration_minutes": 45 }),
        ),
        ("3", "Einkaufen", None, json!({ "my_day": true })),
        (
            "4",
            "Hafermilch",
            None,
            json!({ "my_day": true, "parent_task_id": "3", "completed": true }),
        ),
        (
            "5",
            "Kaffee",
            None,
            json!({ "my_day": true, "parent_task_id": "3" }),
        ),
        (
            "6",
            "Kapitel 3 überarbeiten",
            Some("thesis"),
            json!({ "my_day": true, "due_date": iso(at("2026-12-22T00:00:00")), "impact": 6, "urgency": 6, "description": "Quellen prüfen" }),
        ),
        (
            "7",
            "Zahnarzt anrufen",
            None,
            json!({ "due_date": iso(at("2026-12-28T15:30:00")), "urgency": 5 }),
        ),
        (
            "8",
            "Rechnung bezahlen",
            None,
            json!({ "my_day": true, "completed": true }),
        ),
        (
            "9",
            "Animationen ansehen",
            Some("desktop"),
            json!({ "impact": 4 }),
        ),
    ];
    for (index, (id, content, project, more)) in tasks.into_iter().enumerate() {
        let mut data = json!({ "content": content });
        data.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        all.push(entry(Table::Tasks, id, json!({ "display_order": index, "project_id": project, "created_at": index.to_string() }), &data));
    }
    let weekly = r#"{"frequency":"weekly","interval":1,"days_of_week":[1,2,3,4,5]}"#;
    let events = [
        (
            "daily",
            "Morgenrunde",
            "work",
            "2026-12-21T09:00:00",
            "2026-12-21T09:15:00",
            json!({ "recurrence_rule": weekly }),
        ),
        (
            "focus",
            "Konzentriert arbeiten",
            "work",
            "2026-12-28T09:30:00",
            "2026-12-28T12:30:00",
            json!({ "is_group_event": true }),
        ),
        (
            "a",
            "Desktop-App bauen",
            "work",
            "2026-12-28T10:00:00",
            "2026-12-28T11:30:00",
            json!({ "parent_group_event_id": "focus", "location": "Büro" }),
        ),
        (
            "b",
            "Planung mit Anna",
            "work",
            "2026-12-29T10:00:00",
            "2026-12-29T11:00:00",
            json!({ "location": "Raum 2.14" }),
        ),
        (
            "c",
            "Zahnarzt",
            "home",
            "2026-12-29T10:30:00",
            "2026-12-29T11:15:00",
            json!({}),
        ),
        (
            "d",
            "Schwimmen",
            "sport",
            "2026-12-30T18:00:00",
            "2026-12-30T19:30:00",
            json!({ "location": "Hallenbad" }),
        ),
        (
            "e",
            "Jahresabschluss vorbereiten und alle Belege sortieren",
            "work",
            "2026-12-30T13:00:00",
            "2026-12-30T15:00:00",
            json!({}),
        ),
        (
            "f",
            "Silvester bei Freunden",
            "home",
            "2026-12-31T19:00:00",
            "2027-01-01T02:00:00",
            json!({}),
        ),
        (
            "g",
            "Winterurlaub",
            "home",
            "2026-12-26T00:00:00",
            "2026-12-30T23:59:59",
            json!({ "all_day": true }),
        ),
        (
            "h",
            "Geburtstag Mama",
            "home",
            "2026-12-29T00:00:00",
            "2026-12-29T23:59:59",
            json!({ "all_day": true }),
        ),
    ];
    for (id, title, calendar, start, end, more) in events {
        let mut data = json!({ "title": title, "calendar_id": calendar, "start_time": iso(at(start)), "end_time": iso(at(end)) });
        data.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        all.push(entry(Table::Events, id, json!({}), &data));
    }
    Data::collect(all, Settings::default())
}

/// In German, since the language is one for all tests that run at the same time.
fn app() -> App {
    // SAFETY: every test here starts with it and sets the same.
    unsafe {
        std::env::set_var("TZ", "Europe/Berlin");
        std::env::set_var("PLANDERA_KEYCHAIN", "none");
        std::env::set_var(
            "PLANDERA_DATA_DIR",
            std::env::temp_dir().join("plandera-shots"),
        );
    }
    let mut app = App::new(Prefs {
        language: Some("de".into()),
        open_projects: vec!["leptofy".into(), "plandera".into()],
        look: Look::Light,
        view: View::Week,
        ..Prefs::default()
    });
    app.now = at("2026-12-28T14:20:00");
    app.date = NaiveDate::from_ymd_opt(2026, 12, 28).unwrap();
    app.picker = app.date;
    app.screen = Screen::Main;
    app.loading = false;
    let _ = app.update(Message::Refreshed(Ok(plandera_core::account::Fresh {
        data: demo(),
        access: plandera_core::api::Access::Full,
        refused: 0,
    })));
    app
}

const SIZE: Size = Size::new(1240.0, 820.0);

fn ui(app: &App, size: Size) -> Simulator<'_, Message> {
    let mut fonts: Vec<std::borrow::Cow<'static, [u8]>> =
        FONTS.iter().map(|font| (*font).into()).collect();
    fonts.push(iced_fonts::LUCIDE_FONT_BYTES.into());
    let settings = iced::Settings {
        fonts,
        default_font: theme::FONT,
        antialiasing: true,
        ..iced::Settings::default()
    };
    Simulator::with_size(settings, size, app.view())
}

/// Clicks what has this text and lets the app react and settle.
fn click(app: &mut App, text: &str) {
    let messages: Vec<Message> = {
        let mut ui = ui(app, SIZE);
        ui.click(text).unwrap_or_else(|_| panic!("no {text}"));
        ui.into_messages().collect()
    };
    messages
        .into_iter()
        .for_each(|message| drop(app.update(message)));
    settle(app);
}

fn settle(app: &mut App) {
    (0..60).for_each(|_| app.advance(0.05));
}

fn shot(app: &App, name: &str, size: Size) {
    let Ok(folder) = std::env::var("PLANDERA_SHOTS") else {
        return;
    };
    let shot = ui(app, size).snapshot(&app.theme()).unwrap();
    assert!(
        shot.matches_image(format!("{folder}/{name}")).unwrap(),
        "{name} looks different; delete the picture to renew it"
    );
}

#[test]
fn the_pages_work_and_look_right() {
    let mut app = app();
    app.fx.enter_page();
    shot(&app, "week-entering-0", SIZE);
    app.advance(0.05);
    app.advance(0.05);
    shot(&app, "week-entering-1", SIZE);
    settle(&mut app);
    assert!(!app.fx.animating(), "at rest nothing is drawn");
    shot(&app, "week", SIZE);

    click(&mut app, "Monat");
    assert_eq!(app.prefs.view, View::Month);
    shot(&app, "month", SIZE);
    click(&mut app, "Tag");
    shot(&app, "day", SIZE);
    click(&mut app, "Woche");

    // An event, and what can be done to a series
    let index = app
        .shown
        .iter()
        .position(|event| event.title == "Morgenrunde")
        .unwrap();
    let _ = app.update(Message::Touch(Touch::Open(index)));
    settle(&mut app);
    shot(&app, "event", SIZE);
    click(&mut app, "Speichern");
    assert!(
        ui(&app, SIZE).find("Dieser und spätere").is_ok(),
        "asks which dates change"
    );
    shot(&app, "event-series", SIZE);
    let _ = app.update(Message::CloseDialog);
    app.advance(0.05);
    assert!(app.dialog.is_some(), "fades out first");
    settle(&mut app);
    assert!(app.dialog.is_none());

    // To-dos
    click(&mut app, "Aufgaben");
    assert!(app.page == Page::Tasks && app.list == List::MyDay);
    let _ = app.update(Message::Quick("Blumen gießen #p5 #duetomorrow #d15".into()));
    let _ = app.update(Message::Hover("task 1".into(), true));
    settle(&mut app);
    shot(&app, "tasks", SIZE);

    let _ = app.update(Message::ToggleDone("3".into()));
    app.advance(0.05);
    app.advance(0.05);
    shot(&app, "tasks-checking", SIZE);
    assert!(app.finishing.contains("5"), "its sub-task goes with it");
    settle(&mut app);
    assert!(app.finishing.is_empty() && ui(&app, SIZE).find("Kaffee").is_err());
    let _ = app.update(Message::ShowCompleted);
    settle(&mut app);
    assert!(
        ui(&app, SIZE).find("Kaffee").is_ok(),
        "now among the completed"
    );

    // The tree opens and closes
    assert!(ui(&app, SIZE).find("Handy-App").is_ok());
    let _ = app.update(Message::ToggleProject("study".into()));
    app.advance(0.05);
    shot(&app, "tree-opening", SIZE);
    settle(&mut app);
    click(&mut app, "Bachelorarbeit");
    assert_eq!(app.list, List::Project("thesis".into()));
    shot(&app, "project", Size::new(860.0, 560.0));
    let _ = app.update(Message::ProjectSearch("flies".into()));
    assert!(
        ui(&app, SIZE).find("Haus und Garten").is_ok(),
        "says where a found project is"
    );
    let _ = app.update(Message::ProjectSearch(String::new()));

    click(&mut app, "Kapitel 3 überarbeiten");
    shot(&app, "task", SIZE);
    let _ = app.update(Message::CloseDialog);
    settle(&mut app);
    let _ = app.update(Message::EditProject(Some("plandera".into())));
    settle(&mut app);
    shot(&app, "edit-project", SIZE);
    let _ = app.update(Message::DeleteInDialog);
    settle(&mut app);
    shot(&app, "question", SIZE);
    // Escape closes it, and does nothing else
    let escape = keyboard::Event::KeyPressed {
        key: keyboard::Key::Named(keyboard::key::Named::Escape),
        modified_key: keyboard::Key::Named(keyboard::key::Named::Escape),
        physical_key: keyboard::key::Physical::Code(keyboard::key::Code::Escape),
        location: keyboard::Location::Standard,
        modifiers: keyboard::Modifiers::empty(),
        text: None,
        repeat: false,
    };
    let _ = app.update(Message::Pressed(escape));
    settle(&mut app);
    assert!(app.dialog.is_none() && app.data.project("plandera").is_some());

    let _ = app.update(Message::Page(Page::Settings));
    settle(&mut app);
    shot(&app, "settings", SIZE);

    // The same in the dark
    app.prefs.look = Look::Dark;
    shot(&app, "dark-settings", SIZE);
    let _ = app.update(Message::Page(Page::Calendar));
    settle(&mut app);
    shot(&app, "dark-week", SIZE);
    let _ = app.update(Message::NewEvent);
    settle(&mut app);
    shot(&app, "dark-event", SIZE);
    let _ = app.update(Message::CloseDialog);
    let _ = app.update(Message::Page(Page::Tasks));
    settle(&mut app);
    shot(&app, "dark-tasks", SIZE);

    // Dragging an event onto another day keeps its length
    let _ = app.update(Message::Page(Page::Calendar));
    let index = app
        .shown
        .iter()
        .position(|event| event.title == "Schwimmen")
        .unwrap();
    let event = app.shown[index].clone();
    let (start, end) = (
        event.start + TimeDelta::days(1),
        event.end + TimeDelta::days(1),
    );
    let _ = app.update(Message::Touch(Touch::Move { index, start, end }));
    assert!(
        app.shown
            .iter()
            .any(|event| event.title == "Schwimmen" && event.start == start),
        "there at once, before it is saved"
    );

    // Signed out
    let _ = app.update(Message::SignedOut);
    settle(&mut app);
    app.prefs.look = Look::Light;
    click(&mut app, "Anderen Server verwenden");
    click(&mut app, "Anmelden");
    assert_eq!(app.sign_in.error.as_deref(), Some(t::enter_both()));
    shot(&app, "sign-in", SIZE);
}

/// A mouse in a window that stays open, unlike [`ui`], so that a drag can go on.
struct Hand {
    cache: Cache,
    renderer: iced::Renderer,
    at: Point,
    size: Size,
}

impl Hand {
    fn new(size: Size) -> Self {
        use iced_test::{core::renderer::Headless, futures::futures::executor::block_on};
        let backend = std::env::var("ICED_TEST_BACKEND").ok();
        let renderer =
            <iced::Renderer as Headless>::new(theme::FONT, 16.0.into(), backend.as_deref());
        Self {
            cache: Cache::default(),
            renderer: block_on(renderer).unwrap(),
            at: Point::ORIGIN,
            size,
        }
    }

    /// Gives the window one thing that the mouse did; the app hears of what it means.
    fn does(&mut self, app: &mut App, event: mouse::Event) {
        let mut messages = Vec::new();
        let mut window = UserInterface::build(
            app.view(),
            self.size,
            std::mem::take(&mut self.cache),
            &mut self.renderer,
        );
        let _ = window.update(
            &[iced::Event::Mouse(event)],
            mouse::Cursor::Available(self.at),
            &mut self.renderer,
            &mut iced_test::core::clipboard::Null,
            &mut messages,
        );
        self.cache = window.into_cache();
        for message in messages {
            let _ = app.update(message);
        }
    }

    fn goes(&mut self, app: &mut App, to: Point) {
        // On the way there are many small steps
        let from = self.at;
        for step in 1..=20 {
            self.at = from + (to - from) * (step as f32 / 20.0);
            let position = self.at;
            self.does(app, mouse::Event::CursorMoved { position });
        }
    }

    fn presses(&mut self, app: &mut App) {
        self.does(app, mouse::Event::ButtonPressed(mouse::Button::Left));
    }

    fn lets_go(&mut self, app: &mut App) {
        self.does(app, mouse::Event::ButtonReleased(mouse::Button::Left));
    }

    fn shot(&mut self, app: &App, name: &str) {
        use iced_test::core::renderer::{Headless, Style};
        let Ok(folder) = std::env::var("PLANDERA_SHOTS") else {
            return;
        };
        let mut window = UserInterface::build(
            app.view(),
            self.size,
            std::mem::take(&mut self.cache),
            &mut self.renderer,
        );
        let cursor = mouse::Cursor::Available(self.at);
        let now = iced::window::Event::RedrawRequested(std::time::Instant::now());
        let _ = window.update(
            &[iced::Event::Window(now)],
            cursor,
            &mut self.renderer,
            &mut iced_test::core::clipboard::Null,
            &mut Vec::new(),
        );
        let c = app.colors();
        let style = Style { text_color: c.ink };
        window.draw(&mut self.renderer, &app.theme(), &style, cursor);
        self.cache = window.into_cache();
        let size = Size::new(self.size.width as u32, self.size.height as u32);
        let pixels = self.renderer.screenshot(size, 1.0, c.page);
        std::fs::write(
            format!("{folder}/{name}-{}x{}.rgba", size.width, size.height),
            pixels,
        )
        .unwrap();
    }
}

/// The middle of the to-do or text with this name.
fn place(app: &App, size: Size, text: &str) -> Point {
    ui(app, size).find(text).unwrap().bounds().center()
}

#[test]
fn a_to_do_is_dragged_into_the_calendar() {
    let mut app = app();
    settle(&mut app);
    let planned = |app: &App| -> Vec<(String, Time, Time, bool)> {
        app.shown
            .iter()
            .filter(|event| event.id == "planned")
            .map(|event| (event.title.clone(), event.start, event.end, event.all_day))
            .collect()
    };
    let offer = "Angebot für den neuen Kunden fertig schreiben".to_owned();
    // Under the names of the days, before anything was scrolled, the hours begin at midnight
    let tuesday = place(&app, SIZE, "Woche").x;
    let mut hand = Hand::new(SIZE);

    // A press that does not move opens it
    let on_offer = place(&app, SIZE, &offer);
    hand.goes(&mut app, on_offer);
    hand.presses(&mut app);
    hand.lets_go(&mut app);
    assert!(app.dialog.is_some() && app.carried.is_none());
    let _ = app.update(Message::CloseDialog);
    settle(&mut app);

    // Its name follows the pointer until the hours show where it would land
    hand.presses(&mut app);
    hand.goes(&mut app, on_offer + iced::Vector::new(60.0, 260.0));
    assert!(app.carried.as_deref() == Some("1") && !app.aimed);
    hand.shot(&app, "drag-name");
    hand.goes(&mut app, Point::new(tuesday, 500.0));
    assert!(app.aimed);
    hand.shot(&app, "drag-hours");
    hand.lets_go(&mut app);
    assert!(app.carried.is_none() && app.dialog.is_none());
    let (title, start, end, all_day) = planned(&app).pop().expect("there before it is saved");
    assert_eq!(
        (title, end - start, all_day),
        (offer.clone(), TimeDelta::minutes(90), false)
    );
    assert_eq!(start.timestamp() % (15 * 60), 0);
    app.advance(0.05);
    hand.shot(&app, "drag-done");

    // The wheel still turns the hours while something is carried
    let _ = app.update(Message::Saved(Ok(Vec::new())));
    hand.goes(&mut app, on_offer);
    hand.presses(&mut app);
    hand.goes(&mut app, Point::new(tuesday, 500.0));
    let delta = mouse::ScrollDelta::Pixels {
        x: 0.0,
        y: -3.0 * crate::grid::HOUR,
    };
    hand.does(&mut app, mouse::Event::WheelScrolled { delta });
    hand.lets_go(&mut app);
    assert_eq!(planned(&app)[0].1 - start, TimeDelta::hours(3));

    // The row above the hours takes it for the whole day
    let _ = app.update(Message::Saved(Ok(Vec::new())));
    hand.goes(&mut app, on_offer);
    hand.presses(&mut app);
    hand.goes(&mut app, Point::new(tuesday, 135.0));
    hand.shot(&app, "drag-day");
    hand.lets_go(&mut app);
    assert!(planned(&app)[0].3);

    // Let go anywhere else, or after escape, nothing happens
    let _ = app.update(Message::Saved(Ok(Vec::new())));
    let _ = app.update(Message::Go(app.date + TimeDelta::days(7)));
    settle(&mut app);
    assert!(planned(&app).is_empty());
    hand.goes(&mut app, on_offer);
    hand.presses(&mut app);
    hand.goes(&mut app, Point::new(100.0, 700.0));
    assert!(app.carried.is_some());
    hand.lets_go(&mut app);
    assert!(app.carried.is_none() && planned(&app).is_empty() && app.dialog.is_none());

    // A day of the month: in the morning
    click(&mut app, "Monat");
    hand.goes(&mut app, on_offer);
    hand.presses(&mut app);
    hand.goes(&mut app, Point::new(tuesday, 500.0));
    hand.shot(&app, "drag-month");
    hand.lets_go(&mut app);
    let time = plandera_core::recurrence::to_local(planned(&app)[0].1).time();
    assert_eq!(time.to_string(), "09:00:00");

    // A narrow window has the to-dos in the side bar, and they can be dragged from there too
    let _ = app.update(Message::Saved(Ok(Vec::new())));
    click(&mut app, "Woche");
    let small = Size::new(860.0, 560.0);
    let mut hand = Hand::new(small);
    let on_offer = place(&app, small, &offer);
    hand.goes(&mut app, on_offer);
    hand.presses(&mut app);
    hand.goes(&mut app, Point::new(600.0, 400.0));
    hand.shot(&app, "drag-narrow");
    hand.lets_go(&mut app);
    assert_eq!(planned(&app)[0].0, offer);

    // Without them, the calendar has the whole width again
    let _ = app.update(Message::ToggleBeside);
    app.advance(0.05);
    app.advance(0.05);
    shot(&app, "beside-closing", SIZE);
    settle(&mut app);
    assert!(ui(&app, SIZE).find("Einkaufen").is_err());
    shot(&app, "week-alone", Size::new(1360.0, 860.0));
    let _ = app.update(Message::ToggleBeside);
    settle(&mut app);
    shot(&app, "week-wide", Size::new(1920.0, 1080.0));

    // Nobody without a subscription can plan
    app.access = plandera_core::api::Access::ReadOnly;
    let _ = app.update(Message::Carry(Some("1".into())));
    assert!(app.carried.is_none());
}

/// Gives the app a message and does what it asks for, until nothing is left to do.
async fn run(app: &mut App, message: Message) {
    use iced_test::{
        futures::futures::StreamExt,
        runtime::{Action, task::into_stream},
    };
    let mut messages = std::collections::VecDeque::from([message]);
    while let Some(message) = messages.pop_front() {
        let Some(mut actions) = into_stream(app.update(message)) else {
            continue;
        };
        while let Some(action) = actions.next().await {
            if let Action::Output(message) = action {
                messages.push_back(message);
            }
        }
    }
    settle(app);
}

/// The app against a test server, see `core/tests/server.rs`; `PLANDERA_TEST_APP`
/// is the address that people would type in. Never with a real account.
#[tokio::test(flavor = "multi_thread")]
async fn everything_arrives_at_the_server() {
    use crate::{
        app::{Setting, SignInChange},
        dialogs::{Change, Day, Text},
    };
    use plandera_core::{
        calendar::Scope,
        recurrence::{Frequency, day_of},
    };

    let Ok(address) = std::env::var("PLANDERA_TEST_APP") else {
        return;
    };
    let (email, password) = (
        std::env::var("PLANDERA_TEST_EMAIL").unwrap(),
        std::env::var("PLANDERA_TEST_PASSWORD").unwrap(),
    );
    let signed_in = async |password: &str| {
        let mut app = app();
        app.data = Data::default();
        run(&mut app, Message::Opened(None)).await;
        assert!(app.screen == Screen::SignIn);
        for change in [
            SignInChange::Email(email.clone()),
            SignInChange::Password(password.into()),
            SignInChange::ShowServer,
            SignInChange::Server(address.clone()),
        ] {
            run(&mut app, Message::SignIn(change)).await;
        }
        run(&mut app, Message::SubmitSignIn).await;
        app
    };
    let wrong = signed_in("not this one").await;
    assert_eq!(wrong.sign_in.error.as_deref(), Some(t::wrong_login()));

    let mut app = signed_in(&password).await;
    assert!(
        app.screen == Screen::Main && app.no_keychain && app.online && !app.loading,
        "{:?}",
        app.sign_in.error
    );
    let mark = format!("{}", std::process::id());
    let (house, garden, tidy) = (
        format!("House {mark}"),
        format!("Garden {mark}"),
        format!("Tidy up {mark}"),
    );

    // A project with a sub-project, and a to-do in it
    for name in [&house, &garden] {
        run(&mut app, Message::EditProject(None)).await;
        run(
            &mut app,
            Message::Dialog(Change::Text(Text::Name, name.clone())),
        )
        .await;
        run(&mut app, Message::SubmitDialog).await;
        let id = app
            .data
            .projects
            .iter()
            .find(|project| project.name == *name)
            .expect("was made")
            .id
            .clone();
        run(&mut app, Message::List(List::Project(id))).await;
    }
    let List::Project(garden_id) = app.list.clone() else {
        panic!()
    };
    let house_id = app
        .data
        .project(&garden_id)
        .unwrap()
        .parent_id
        .clone()
        .expect("lies in the chosen project");
    run(
        &mut app,
        Message::Quick(format!("{tidy} #p7 #d1h30m #duetomorrow")),
    )
    .await;
    run(&mut app, Message::SubmitQuick).await;
    let task = app
        .data
        .tasks
        .iter()
        .find(|task| task.content == tidy)
        .unwrap()
        .clone();
    assert_eq!(
        (task.project_id.as_ref(), task.impact, task.duration_minutes),
        (Some(&garden_id), 7, Some(90))
    );

    // Editing: a field away, another one in
    run(&mut app, Message::EditTask(task.id.clone())).await;
    run(&mut app, Message::Dialog(Change::Day(Day::Due, None))).await;
    run(&mut app, Message::Dialog(Change::Urgency(3))).await;
    run(&mut app, Message::SubmitDialog).await;
    run(&mut app, Message::ToggleDone(task.id.clone())).await;

    // Dragged into the calendar, it is an event that knows its to-do
    let planned = at("2027-02-22T10:15:00");
    run(&mut app, Message::Go(day_of(planned))).await;
    run(&mut app, Message::Carry(Some(task.id.clone()))).await;
    run(
        &mut app,
        Message::Touch(Touch::Plan {
            start: planned,
            all_day: false,
        }),
    )
    .await;
    let of_task = |app: &App| -> Vec<(String, Time, Time)> {
        app.data
            .events
            .iter()
            .filter(|event| event.task_id.as_ref() == Some(&task.id))
            .map(|event| (event.title.clone(), event.start, event.end))
            .collect()
    };
    let expected = [(tidy.clone(), planned, planned + TimeDelta::minutes(90))];
    assert_eq!(of_task(&app), expected);
    assert!(
        app.shown.iter().filter(|event| event.title == tidy).count() == 1,
        "the saved one took the place of the one shown before"
    );

    // A weekly event; one date of it moves, the later ones end
    app.now = chrono::Utc::now();
    let start = at("2027-03-01T10:00:00");
    run(
        &mut app,
        Message::Touch(Touch::Create {
            start,
            end: start + TimeDelta::hours(1),
            all_day: false,
        }),
    )
    .await;
    let course = format!("Course {mark}");
    run(
        &mut app,
        Message::Dialog(Change::Text(Text::Title, course.clone())),
    )
    .await;
    run(
        &mut app,
        Message::Dialog(Change::Repeat(Some((Frequency::Weekly, 1)))),
    )
    .await;
    run(&mut app, Message::SubmitDialog).await;
    run(&mut app, Message::Go(day_of(start) + TimeDelta::days(7))).await;
    let find = |app: &App| app.shown.iter().position(|event| event.title == course);
    let index = find(&app).expect("a week later too");
    let second = app.shown[index].clone();
    let moved = second.start + TimeDelta::hours(3);
    run(
        &mut app,
        Message::Touch(Touch::Move {
            index,
            start: moved,
            end: moved + TimeDelta::hours(1),
        }),
    )
    .await;
    run(&mut app, Message::Scope(Scope::This)).await;
    assert_eq!(app.shown[find(&app).unwrap()].start, moved);
    run(&mut app, Message::Go(day_of(start) + TimeDelta::days(14))).await;
    let index = find(&app).unwrap();
    run(&mut app, Message::Touch(Touch::Open(index))).await;
    run(&mut app, Message::DeleteInDialog).await;
    run(&mut app, Message::Scope(Scope::Future)).await;
    assert!(find(&app).is_none() && app.dialog.is_none());
    run(&mut app, Message::Setting(Setting::RemindTasks(false))).await;
    assert!(app.notice.is_none(), "{:?}", app.notice);

    // Another computer sees the same
    let mut other = signed_in(&password).await;
    assert_eq!(of_task(&other), expected);
    let task = other.data.task(&task.id).unwrap().clone();
    assert!(task.completed && task.due.is_none() && (task.impact, task.urgency) == (7, 3));
    assert!(!other.data.settings.reminders.tasks);
    let starts = |app: &App| -> Vec<Time> {
        let all = plandera_core::calendar::events_between(
            &app.data.visible_events(),
            start,
            start + TimeDelta::days(60),
        );
        all.iter()
            .filter(|event| event.title == course)
            .map(|event| event.start)
            .collect()
    };
    assert_eq!(starts(&other), [start, moved]);

    // And cleans up: the project takes its sub-project along, the to-do stays
    run(&mut other, Message::Setting(Setting::RemindTasks(true))).await;
    run(&mut other, Message::EditProject(Some(house_id))).await;
    run(&mut other, Message::DeleteInDialog).await;
    run(&mut other, Message::SubmitDialog).await;
    assert!(
        other.data.project(&garden_id).is_none()
            && other
                .data
                .task(&task.id)
                .is_some_and(|task| task.project_id.is_none())
    );
    run(&mut other, Message::EditTask(task.id.clone())).await;
    run(&mut other, Message::DeleteInDialog).await;
    run(&mut other, Message::SubmitDialog).await;
    assert!(of_task(&other).is_empty(), "goes with its to-do");
    for id in other
        .data
        .events
        .iter()
        .filter(|event| event.title == course)
        .map(|event| event.id.clone())
        .collect::<Vec<_>>()
    {
        let day = day_of(other.data.event(&id).unwrap().start);
        run(&mut other, Message::Go(day)).await;
        let index = other.shown.iter().position(|event| event.id == id).unwrap();
        run(&mut other, Message::Touch(Touch::Open(index))).await;
        run(&mut other, Message::DeleteInDialog).await;
        run(&mut other, Message::Scope(Scope::All)).await;
    }
    assert!(starts(&other).is_empty() && other.data.task(&task.id).is_none());
    run(
        &mut app,
        Message::Live(plandera_core::account::Live::Connected),
    )
    .await;
    assert!(starts(&app).is_empty(), "heard of it");
    run(&mut other, Message::AskSignOut).await;
    run(&mut other, Message::SubmitDialog).await;
    assert!(other.screen == Screen::SignIn && other.data.tasks.is_empty());
}
