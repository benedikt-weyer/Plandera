//! The state of the app and what happens to it.

use std::{
    collections::{HashMap, HashSet},
    future::Future,
    hash::{Hash, Hasher},
    time::{Duration, Instant},
};

use chrono::{Datelike, Months, NaiveDate, TimeDelta, Utc};
use iced::{
    Color, Element, Subscription, Task, Theme, keyboard, system,
    theme::Mode,
    widget::{operation, scrollable::AbsoluteOffset},
    window,
};
use plandera_core::{
    account::{Account, Fresh, Live},
    api::{Access, ApiError, Table, sign_in},
    calendar::{Draft, Scope, change_event, create_planned, delete_event, events_between, plan},
    credentials,
    model::{Data, Delta, Entry, Event, Reminder, Settings},
    recurrence::{Time, day_of, end_of_day, iso, shift_days, start_of_day, start_of_week},
    reminders::upcoming,
    server::{self, Server},
    tasks::{List, QuickEntry, due_time, with_subtasks},
};
use serde_json::{Map, Value, json};

use crate::{
    dialogs::{self, Asking, Confirm, Dialog, EventForm, NameForm, Named, TaskForm},
    fx::{Fx, Key},
    grid::{HOUR, Shown, Touch},
    notify, pages,
    prefs::{Look, Prefs, View},
    t,
    theme::{Colors, DARK, LIGHT, chosen},
};

pub const HOURS_ID: &str = "hours";
pub const QUICK_ID: &str = "quick-entry";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Page {
    Calendar,
    Tasks,
    Settings,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Screen {
    /// Looking for a session in the keychain.
    Starting,
    SignIn,
    Main,
}

#[derive(Debug, Clone)]
pub enum SignInError {
    NoServer,
    Api(ApiError),
}

#[derive(Debug, Clone)]
pub enum SignInChange {
    Email(String),
    Password(String),
    Server(String),
    ShowServer,
}

#[derive(Debug, Clone)]
pub enum Setting {
    Look(Look),
    Language(&'static str),
    Animations(bool),
    WeekStartsMonday(bool),
    Reminders(bool),
    BeforeEvents(Reminder),
    DayTime(String),
    RemindTasks(bool),
}

#[derive(Debug, Clone, Copy)]
pub enum Web {
    App,
    SignUp,
    ForgotPassword,
}

#[derive(Debug, Clone)]
pub enum Message {
    Opened(Option<Account>),
    SystemMode(Mode),
    Frame(Instant),
    Clock,
    Pressed(keyboard::Event),
    Hover(String, bool),
    HoverMoved(Option<String>, Option<String>),

    SignIn(SignInChange),
    SubmitSignIn,
    SignedIn(Result<(Account, bool), SignInError>),
    OpenWeb(Web),
    WebOpened(bool),
    AskSignOut,
    SignedOut,

    Refreshed(Result<Fresh, ApiError>),
    Live(Live),
    Saved(Result<Vec<Delta>, ApiError>),
    SettingsSaved(Result<(), ApiError>),

    Page(Page),
    View(View),
    Go(NaiveDate),
    Step(i32),
    Turn(NaiveDate),
    Touch(Touch),
    NewEvent,
    ToggleCalendar(String),
    EditCalendar(Option<String>),

    List(List),
    ToggleProject(String),
    ProjectSearch(String),
    EditProject(Option<String>),
    Quick(String),
    SubmitQuick,
    ToggleDone(String),
    ToggleMyDay(String),
    ShowCompleted,
    EditTask(String),

    /// Shows or hides the to-dos beside the calendar.
    ToggleBeside,
    /// Another list beside the calendar.
    Beside(List),
    /// A to-do is picked up, or let go outside of the calendar.
    Carry(Option<String>),
    /// Whether it is over the hours, which show where it would land.
    Aim(bool),

    Dialog(dialogs::Change),
    SubmitDialog,
    DeleteInDialog,
    Scope(Scope),
    CloseDialog,

    Setting(Setting),
    SaveSettings,
    CloseNotice,
}

#[derive(Debug, Default)]
pub struct SignInForm {
    pub email: String,
    pub password: String,
    pub server: String,
    pub show_server: bool,
    pub error: Option<String>,
    pub busy: bool,
}

pub struct App {
    pub fx: Fx,
    pub prefs: Prefs,
    system_dark: bool,
    last_frame: Option<Instant>,

    pub screen: Screen,
    pub sign_in: SignInForm,
    pub account: Option<Account>,
    /// Counts sign-ins, so that the live connection starts anew.
    session: u64,
    pub no_keychain: bool,

    pub data: Data,
    pub access: Access,
    pub loading: bool,
    pub online: bool,
    pub notice: Option<String>,
    notice_until: Time,

    pub page: Page,
    pub now: Time,
    pub date: NaiveDate,
    /// The month in the small calendar.
    pub picker: NaiveDate,
    pub direction: f32,
    /// The events on the screen, each date of a series on its own.
    pub shown: Vec<Event>,
    /// A dragged event or to-do, where it was dropped, until it is saved.
    moving: Option<Event>,

    pub list: List,
    pub project_search: String,
    pub quick: String,
    /// To-dos that were just checked off; they stay until their animation is over.
    pub finishing: HashSet<String>,
    pub show_completed: bool,
    /// The to-do that is dragged into the calendar.
    pub carried: Option<String>,
    pub aimed: bool,

    pub dialog: Option<Dialog>,
    closing: bool,
    pub day_time: String,
}

/// Identifies the live connection by the sign-in it belongs to.
#[derive(Clone)]
struct Connection(Account, u64);

impl Hash for Connection {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.1.hash(state);
    }
}

fn clock_text(minutes: u32) -> String {
    format!("{:02}:{:02}", minutes / 60, minutes % 60)
}

fn object(value: Value) -> Map<String, Value> {
    if let Value::Object(object) = value {
        object
    } else {
        Map::new()
    }
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
    tokio::task::spawn_blocking(work)
        .await
        .expect("does not panic")
}

pub fn explain(error: &ApiError) -> &'static str {
    match error {
        ApiError::Offline => t::no_connection(),
        ApiError::WrongCredentials => t::wrong_login(),
        ApiError::SignedOut => t::session_over(),
        ApiError::PlanRequired => t::read_only(),
        ApiError::TooManyAttempts(_) => t::too_many(),
        ApiError::Server { .. } | ApiError::Crypto(_) => t::save_failed(),
    }
}

impl App {
    pub fn boot() -> (Self, Task<Message>) {
        let open = async {
            blocking(|| {
                let credentials = credentials::load()
                    .inspect_err(|error| tracing::warn!(%error, "no keychain"))
                    .ok()
                    .flatten()?;
                let key = plandera_core::crypto::CryptKey::from_hex(&credentials.crypt_key).ok()?;
                Some(Account::open(
                    plandera_core::api::Api::new(credentials.server, credentials.session),
                    key,
                ))
            })
            .await
        };
        let tasks = [
            Task::perform(open, Message::Opened),
            system::theme().map(Message::SystemMode),
        ];
        (Self::new(Prefs::load()), Task::batch(tasks))
    }

    pub fn new(prefs: Prefs) -> Self {
        t::set_language(&prefs.language.clone().unwrap_or_else(t::system_language));
        let now = Utc::now();
        let mut fx = Fx::default();
        fx.still = prefs.less_motion;
        fx.ease(Key::ViewMarker, view_index(prefs.view), 0.0);
        if !prefs.calendar_only {
            fx.ease(Key::Fold("beside"), 1.0, 0.0);
        }
        for project in &prefs.open_projects {
            fx.ease(Key::Open(project.clone()), 1.0, 0.0);
        }
        Self {
            fx,
            system_dark: false,
            last_frame: None,
            screen: Screen::Starting,
            sign_in: SignInForm {
                email: prefs.email.clone(),
                server: prefs
                    .server
                    .as_ref()
                    .map(|server| server.app_url.clone())
                    .unwrap_or_default(),
                show_server: prefs.server.is_some(),
                ..SignInForm::default()
            },
            prefs,
            account: None,
            session: 0,
            no_keychain: false,
            data: Data::default(),
            access: Access::Full,
            loading: true,
            online: true,
            notice: None,
            notice_until: now,
            page: Page::Calendar,
            now,
            date: day_of(now),
            picker: day_of(now),
            direction: 0.0,
            shown: Vec::new(),
            moving: None,
            list: List::default(),
            project_search: String::new(),
            quick: String::new(),
            finishing: HashSet::new(),
            show_completed: false,
            carried: None,
            aimed: false,
            dialog: None,
            closing: false,
            day_time: String::new(),
        }
    }

    pub fn colors(&self) -> Colors {
        let dark = match self.prefs.look {
            Look::System => self.system_dark,
            Look::Light => false,
            Look::Dark => true,
        };
        if dark { DARK } else { LIGHT }
    }

    pub fn theme(&self) -> Theme {
        self.colors().theme()
    }

    pub fn editable(&self) -> bool {
        self.access == Access::Full
    }

    pub fn view(&self) -> Element<'_, Message> {
        pages::view(self)
    }

    pub fn subscription(&self) -> Subscription<Message> {
        let mut all = vec![
            system::theme_changes().map(Message::SystemMode),
            iced::time::every(Duration::from_secs(10)).map(|_| Message::Clock),
            keyboard::listen().map(Message::Pressed),
        ];
        if self.fx.animating() {
            all.push(window::frames().map(Message::Frame));
        }
        if let Some(account) = &self.account {
            let connection = Connection(account.clone(), self.session);
            all.push(
                Subscription::run_with(connection, |connection| connection.0.clone().live())
                    .map(Message::Live),
            );
        }
        Subscription::batch(all)
    }

    /// The part of the calendar that is on the screen: its first day and how many.
    pub fn range(&self) -> (NaiveDate, usize) {
        let week_starts_on = self.data.settings.week_starts_on;
        match self.prefs.view {
            View::Day => (self.date, 1),
            View::Week => (start_of_week(self.date, week_starts_on), 7),
            View::Month => (
                start_of_week(self.date.with_day(1).unwrap_or(self.date), week_starts_on),
                42,
            ),
        }
    }

    pub fn grid(&self) -> Shown<'_> {
        let (first, days) = self.range();
        let colors = self.colors();
        let calendars: HashMap<&str, Color> = self
            .data
            .calendars
            .iter()
            .map(|calendar| (calendar.id.as_str(), chosen(&calendar.color, colors.strong)))
            .collect();
        Shown {
            events: &self.shown,
            first,
            days,
            month: self.date,
            now: self.now,
            colors,
            calendars,
            fx: &self.fx,
            direction: self.direction,
            editable: self.editable(),
            carried: self.carried_event(),
            aimed: self.aimed,
        }
    }

    /// The event that the dragged to-do would become.
    fn carried_event(&self) -> Option<Event> {
        let task = self.data.task(self.carried.as_ref()?)?;
        let calendar = self.data.default_calendar()?;
        Some(plan(task, &calendar.id, self.now))
    }

    /// Works out the events on the screen.
    fn arrange(&mut self) {
        let (first, days) = self.range();
        let mut events = self.data.visible_events();
        if let Some(moving) = &self.moving
            && moving.occurrence.is_none()
        {
            match events.iter_mut().find(|event| event.id == moving.id) {
                Some(event) => *event = moving.clone(),
                None => events.push(moving.clone()),
            }
        }
        self.shown = events_between(
            &events,
            start_of_day(first),
            end_of_day(shift_days(first, days as i64 - 1)),
        );
        if let Some(moving) = self
            .moving
            .as_ref()
            .filter(|moving| moving.occurrence.is_some())
        {
            let same =
                |event: &&mut Event| event.id == moving.id && event.occurrence == moving.occurrence;
            self.shown
                .iter_mut()
                .filter(same)
                .for_each(|event| *event = moving.clone());
            self.shown.sort_by_key(|event| event.start);
        }
    }

    pub fn update(&mut self, message: Message) -> Task<Message> {
        let task = self.react(message);
        self.fx.set_looping(
            self.screen == Screen::Starting
                || self.sign_in.busy
                || (self.loading && self.online && self.account.is_some()),
        );
        task
    }

    #[allow(clippy::too_many_lines, reason = "one arm for each message")]
    fn react(&mut self, message: Message) -> Task<Message> {
        match message {
            Message::Opened(None) => {
                self.screen = Screen::SignIn;
                self.fx.enter_page();
                return operation::focus(if self.sign_in.email.is_empty() {
                    pages::EMAIL_ID
                } else {
                    pages::PASSWORD_ID
                });
            }
            Message::Opened(Some(account)) => return self.enter(account),
            Message::SystemMode(mode) => self.system_dark = mode == Mode::Dark,
            Message::Frame(at) => {
                // After a pause the clock goes on where it stopped
                let passed = self
                    .last_frame
                    .map_or(0.016, |last| (at - last).as_secs_f32())
                    .min(0.05);
                self.last_frame = Some(at);
                self.advance(passed);
            }
            Message::Clock => return self.tick(),
            Message::Pressed(event) => return self.press(&event),
            Message::Hover(key, over) => self.fx.hover(key, over),
            Message::HoverMoved(from, to) => {
                if let Some(key) = from {
                    self.fx.hover(key, false);
                }
                if let Some(key) = to {
                    self.fx.hover(key, true);
                }
            }

            Message::SignIn(change) => {
                self.sign_in.error = None;
                match change {
                    SignInChange::Email(text) => self.sign_in.email = text,
                    SignInChange::Password(text) => self.sign_in.password = text,
                    SignInChange::Server(text) => self.sign_in.server = text,
                    SignInChange::ShowServer => {
                        self.sign_in.show_server = !self.sign_in.show_server;
                        self.fx.ease(
                            Key::Fold("server"),
                            if self.sign_in.show_server { 1.0 } else { 0.0 },
                            0.25,
                        );
                    }
                }
            }
            Message::SubmitSignIn => return self.submit_sign_in(),
            Message::SignedIn(Ok((account, remembered))) => {
                self.sign_in = SignInForm::default();
                self.no_keychain = !remembered;
                self.prefs.email = account.email();
                let server = account.api().server().clone();
                self.prefs.server = (server != Server::plandera()).then_some(server);
                self.prefs.save();
                return self.enter(account);
            }
            Message::SignedIn(Err(error)) => {
                self.sign_in.busy = false;
                self.sign_in.error = Some(
                    match &error {
                        SignInError::NoServer => t::server_not_found(),
                        SignInError::Api(error) => explain(error),
                    }
                    .to_owned(),
                );
            }
            Message::OpenWeb(page) => {
                let server = self
                    .account
                    .as_ref()
                    .map(|account| account.api().server().clone())
                    .or_else(|| self.prefs.server.clone());
                let typed = server::origin(&self.sign_in.server)
                    .filter(|_| self.sign_in.show_server && self.account.is_none());
                let base = typed.unwrap_or_else(|| server.unwrap_or_else(Server::plandera).app_url);
                let path = match page {
                    Web::App => "",
                    Web::SignUp => "/sign-up",
                    Web::ForgotPassword => "/forgot-password",
                };
                let address = format!("{base}{path}");
                return Task::perform(
                    blocking(move || open::that_detached(address).is_ok()),
                    Message::WebOpened,
                );
            }
            Message::WebOpened(true) => {}
            Message::WebOpened(false) => self.tell(t::browser_failed()),
            Message::AskSignOut => self.open_dialog(Dialog::Confirm(Confirm::SignOut)),
            Message::SignedOut => {
                let email = std::mem::take(&mut self.prefs.email);
                self.leave();
                self.prefs = Prefs {
                    look: self.prefs.look,
                    view: self.prefs.view,
                    less_motion: self.prefs.less_motion,
                    calendar_only: self.prefs.calendar_only,
                    language: self.prefs.language.clone(),
                    server: self.prefs.server.clone(),
                    ..Prefs::default()
                };
                self.prefs.save();
                self.sign_in.email = email;
            }

            Message::Refreshed(Ok(fresh)) => {
                self.loading = false;
                self.online = true;
                self.access = fresh.access;
                self.take_data(fresh.data);
                if fresh.refused > 0 {
                    self.tell(&t::fill(t::refused(), "count", fresh.refused));
                }
                return self.remind();
            }
            Message::Refreshed(Err(error)) => {
                self.loading = false;
                match error {
                    ApiError::SignedOut => self.session_over(),
                    ApiError::Offline => self.online = false,
                    error => {
                        tracing::warn!(%error, "could not refresh");
                        // Not a missing connection; said once, since it is tried again and again
                        if self.online {
                            self.tell(t::server_trouble());
                        }
                        self.online = false;
                    }
                }
            }
            Message::Live(live) => match live {
                // Whatever happened while there was no connection
                Live::Connected if !self.loading => return self.refresh(),
                Live::Connected => {}
                Live::Disconnected => self.online = false,
                Live::Changed(deltas) => self.apply(deltas),
                Live::SettingsChanged => return self.refresh(),
                Live::SignedOut => self.session_over(),
            },
            Message::Saved(result) => {
                self.moving = None;
                match result {
                    Ok(deltas) => {
                        self.apply(deltas);
                        self.online = self.waiting() == 0;
                    }
                    Err(ApiError::SignedOut) => self.session_over(),
                    Err(error) => {
                        tracing::warn!(%error, "could not save");
                        self.tell(if matches!(error, ApiError::PlanRequired) {
                            t::read_only()
                        } else {
                            t::save_failed()
                        });
                        // Back to what is really saved
                        if let Some(account) = &self.account {
                            self.data = account.data();
                        }
                        self.finishing.clear();
                        self.arrange();
                        return self.refresh();
                    }
                }
            }
            Message::SettingsSaved(Ok(())) => {}
            Message::SettingsSaved(Err(error)) => {
                self.tell(explain(&error));
                if let Some(account) = &self.account {
                    let settings = account.data().settings;
                    self.take_settings(settings);
                }
            }

            Message::Page(page) => return self.go_to_page(page),
            Message::View(view) => {
                self.prefs.view = view;
                self.prefs.save();
                self.fx.ease(Key::ViewMarker, view_index(view), 0.28);
                self.direction = 0.0;
                self.fx.enter_grid();
                self.arrange();
                return self.scroll_to_morning();
            }
            Message::Go(date) => self.go(date),
            Message::Step(steps) => {
                let date = match self.prefs.view {
                    View::Day => shift_days(self.date, steps.into()),
                    View::Week => shift_days(self.date, i64::from(steps) * 7),
                    View::Month => {
                        let first = self.date.with_day(1).unwrap_or(self.date);
                        let months = Months::new(steps.unsigned_abs());
                        if steps < 0 {
                            first.checked_sub_months(months)
                        } else {
                            first.checked_add_months(months)
                        }
                        .unwrap_or(first)
                    }
                };
                self.go(date);
            }
            Message::Turn(month) => self.picker = month,
            Message::Touch(touch) => return self.touch(touch),
            Message::NewEvent => {
                let today = day_of(self.now);
                let hour = plandera_core::recurrence::to_local(self.now).time();
                let start = start_of_day(self.date)
                    + if self.date == today {
                        TimeDelta::hours(i64::from(chrono::Timelike::hour(&hour)) + 1)
                    } else {
                        TimeDelta::hours(9)
                    };
                return self.touch(Touch::Create {
                    start,
                    end: start + TimeDelta::hours(1),
                    all_day: false,
                });
            }
            Message::ToggleCalendar(id) => {
                let Some(calendar) = self
                    .data
                    .calendars
                    .iter_mut()
                    .find(|calendar| calendar.id == id)
                else {
                    return Task::none();
                };
                calendar.is_visible = !calendar.is_visible;
                let patch = object(json!({ "is_visible": calendar.is_visible }));
                self.arrange();
                return self.save(move |account| async move {
                    account
                        .update(Table::Calendars, &id, patch, Map::new())
                        .await
                });
            }
            Message::EditCalendar(id) => {
                let calendar = id.and_then(|id| self.data.calendar(&id).cloned());
                self.open_dialog(Dialog::Named(NameForm::calendar(calendar.as_ref())));
                return operation::focus(dialogs::FIRST_ID);
            }

            Message::List(list) => {
                if self.page == Page::Tasks && list != self.list {
                    self.fx.enter_page();
                }
                self.list = list;
                if self.page != Page::Tasks {
                    return self.go_to_page(Page::Tasks);
                }
            }
            Message::ToggleProject(id) => {
                let open = !self.prefs.open_projects.contains(&id);
                if open {
                    self.prefs.open_projects.push(id.clone());
                } else {
                    self.prefs.open_projects.retain(|other| *other != id);
                }
                self.fx
                    .ease(Key::Open(id), if open { 1.0 } else { 0.0 }, 0.28);
                self.prefs.save();
            }
            Message::ProjectSearch(text) => self.project_search = text,
            Message::EditProject(id) => {
                let project = id.and_then(|id| self.data.project(&id).cloned());
                let parent = if let List::Project(id) = &self.list {
                    Some(id.clone())
                } else {
                    None
                };
                self.open_dialog(Dialog::Named(NameForm::project(project.as_ref(), parent)));
                return operation::focus(dialogs::FIRST_ID);
            }
            Message::Quick(text) => self.quick = text,
            Message::SubmitQuick => return self.submit_quick(),
            Message::ToggleDone(id) => return self.toggle_done(&id),
            Message::ToggleMyDay(id) => {
                let Some(task) = self.data.tasks.iter_mut().find(|task| task.id == id) else {
                    return Task::none();
                };
                task.my_day = !task.my_day;
                let patch = object(json!({ "my_day": task.my_day }));
                return self.save(move |account| async move {
                    account.update(Table::Tasks, &id, patch, Map::new()).await
                });
            }
            Message::ShowCompleted => {
                self.show_completed = !self.show_completed;
                self.fx.ease(
                    Key::ShowDone,
                    if self.show_completed { 1.0 } else { 0.0 },
                    0.3,
                );
            }
            Message::EditTask(id) => {
                if let Some(task) = self.data.task(&id) {
                    self.open_dialog(Dialog::Task(TaskForm::new(task)));
                }
            }

            Message::ToggleBeside => {
                self.prefs.calendar_only = !self.prefs.calendar_only;
                self.prefs.save();
                let open = if self.prefs.calendar_only { 0.0 } else { 1.0 };
                self.fx.ease(Key::Fold("beside"), open, 0.3);
            }
            Message::Beside(list) => {
                if list != self.list {
                    self.list = list;
                    self.fx.enter_list();
                }
            }
            Message::Carry(task) => {
                self.carried = task.filter(|_| self.editable());
                self.aimed = false;
            }
            Message::Aim(over) => self.aimed = over && self.carried.is_some(),

            Message::Dialog(change) => {
                if let Some(dialog) = &mut self.dialog {
                    dialog.change(change, &mut self.fx);
                }
            }
            Message::SubmitDialog => return self.submit_dialog(None),
            Message::DeleteInDialog => return self.delete_in_dialog(None),
            Message::Scope(scope) => {
                let deletes = matches!(&self.dialog, Some(Dialog::Event(form)) if form.asking == Asking::Delete);
                return if deletes {
                    self.delete_in_dialog(Some(scope))
                } else {
                    self.submit_dialog(Some(scope))
                };
            }
            Message::CloseDialog => self.close_dialog(),

            Message::Setting(setting) => return self.set(setting),
            Message::SaveSettings => return self.save_settings(),
            Message::CloseNotice => self.fx.ease(Key::Notice, 0.0, 0.2),
        }
        Task::none()
    }

    /// Moves everything on, and removes what has finished leaving.
    pub fn advance(&mut self, seconds: f32) {
        self.fx.tick(seconds);
        if self.closing && self.fx.settled(&Key::Dialog) {
            self.dialog = None;
            self.closing = false;
        }
        if self.notice.is_some()
            && self.fx.settled(&Key::Notice)
            && self.fx.get(&Key::Notice) == 0.0
        {
            self.notice = None;
        }
        let over: Vec<String> = self
            .finishing
            .iter()
            .filter(|id| self.fx.settled(&Key::Done((*id).clone())))
            .cloned()
            .collect();
        for id in over {
            self.finishing.remove(&id);
            self.fx.ease(Key::Done(id), 0.0, 0.0);
        }
        if !self.fx.animating() {
            self.last_frame = None;
        }
    }

    // --- the account ---------------------------------------------------------

    fn enter(&mut self, account: Account) -> Task<Message> {
        self.session += 1;
        self.screen = Screen::Main;
        self.data = account.data();
        let settings = self.data.settings.clone();
        self.take_settings(settings);
        self.account = Some(account);
        self.arrange();
        self.fx.enter_page();
        Task::batch([self.refresh(), self.scroll_to_morning()])
    }

    fn leave(&mut self) {
        self.account = None;
        self.session += 1;
        self.data = Data::default();
        self.shown.clear();
        self.finishing.clear();
        self.dialog = None;
        self.closing = false;
        self.notice = None;
        self.quick.clear();
        self.carried = None;
        self.list = List::default();
        self.page = Page::Calendar;
        self.fx.ease(Key::PageMarker, 0.0, 0.0);
        self.screen = Screen::SignIn;
        self.sign_in = SignInForm {
            email: self.prefs.email.clone(),
            server: self
                .prefs
                .server
                .as_ref()
                .map(|server| server.app_url.clone())
                .unwrap_or_default(),
            show_server: self.prefs.server.is_some(),
            ..SignInForm::default()
        };
        self.fx.enter_page();
    }

    fn session_over(&mut self) {
        // The local copy stays: it may hold changes that were not sent yet
        self.leave();
        self.sign_in.error = Some(t::session_over().to_owned());
    }

    fn submit_sign_in(&mut self) -> Task<Message> {
        let form = &mut self.sign_in;
        if form.busy {
            return Task::none();
        }
        if form.email.trim().is_empty() || form.password.is_empty() {
            form.error = Some(t::enter_both().to_owned());
            return Task::none();
        }
        let origin = if form.show_server && !form.server.trim().is_empty() {
            let Some(origin) = server::origin(&form.server) else {
                form.error = Some(t::server_invalid().to_owned());
                return Task::none();
            };
            Some(origin)
        } else {
            None
        };
        form.busy = true;
        form.error = None;
        let (email, password) = (
            form.email.clone(),
            std::mem::take(&mut form.password).into(),
        );
        let sign_in = async move {
            let server = match origin {
                Some(origin) => server::find(&origin)
                    .await
                    .map_err(|_| SignInError::NoServer)?,
                None => Server::plandera(),
            };
            let (api, key) = sign_in(server, &email, password)
                .await
                .map_err(SignInError::Api)?;
            Ok(blocking(move || {
                let account = Account::open(api, key);
                let remembered = credentials::save(&account.credentials())
                    .inspect_err(|error| tracing::warn!(%error, "not remembered"))
                    .is_ok();
                (account, remembered)
            })
            .await)
        };
        Task::perform(sign_in, Message::SignedIn)
    }

    pub fn waiting(&self) -> usize {
        self.account.as_ref().map_or(0, Account::waiting)
    }

    fn refresh(&mut self) -> Task<Message> {
        let Some(account) = self.account.clone() else {
            return Task::none();
        };
        self.loading = true;
        Task::perform(async move { account.refresh().await }, Message::Refreshed)
    }

    fn save<F>(&mut self, change: impl FnOnce(Account) -> F) -> Task<Message>
    where
        F: Future<Output = Result<Vec<Delta>, ApiError>> + Send + 'static,
    {
        match self.account.clone() {
            Some(account) => Task::perform(change(account), Message::Saved),
            None => Task::none(),
        }
    }

    fn take_data(&mut self, data: Data) {
        let settings = data.settings.clone();
        self.data = data;
        self.take_settings(settings);
        self.arrange();
    }

    fn take_settings(&mut self, settings: Settings) {
        self.day_time = clock_text(settings.reminders.day_time);
        // The language chosen on this computer wins over the account's
        if self.prefs.language.is_none()
            && let Some(language) = &settings.language
        {
            t::set_language(language);
        }
        self.data.settings = settings;
    }

    fn apply(&mut self, deltas: Vec<Delta>) {
        let changes_calendar = deltas.iter().any(|delta| {
            matches!(
                delta,
                Delta::Put(Entry::Event(_) | Entry::Calendar(_))
                    | Delta::Remove(Table::Events | Table::Calendars, _)
            )
        });
        self.data.apply(deltas);
        if changes_calendar {
            self.arrange();
        }
        if let List::Project(id) = &self.list
            && self.data.project(id).is_none()
        {
            self.list = List::Inbox;
        }
    }

    // --- time ----------------------------------------------------------------

    fn tick(&mut self) -> Task<Message> {
        let before = day_of(self.now);
        self.now = Utc::now();
        // At midnight, whoever looks at today goes along
        if day_of(self.now) != before && self.date == before {
            self.date = day_of(self.now);
            self.picker = self.date;
            self.arrange();
        }
        if self.notice.is_some() && self.now > self.notice_until && self.fx.settled(&Key::Notice) {
            self.fx.ease(Key::Notice, 0.0, 0.3);
            if self.fx.still {
                self.notice = None;
            }
        }
        let remind = self.remind();
        if !self.online && !self.loading && self.account.is_some() {
            return Task::batch([remind, self.refresh()]);
        }
        remind
    }

    /// Shows the reminders that are due and were not shown yet.
    fn remind(&mut self) -> Task<Message> {
        if self.account.is_none() {
            return Task::none();
        }
        let events = self.data.visible_events();
        let mut due = upcoming(
            &events,
            &self.data.tasks,
            &self.data.settings.reminders,
            self.now,
            self.now,
        );
        due.retain(|reminder| !self.prefs.reminded.contains(&reminder.key));
        if due.is_empty() {
            return Task::none();
        }
        let old = (self.now - TimeDelta::days(3)).timestamp_millis();
        self.prefs.reminded.retain(|key| {
            key.split('|')
                .nth(2)
                .and_then(|at| at.parse::<i64>().ok())
                .is_some_and(|at| at > old)
        });
        self.prefs
            .reminded
            .extend(due.iter().map(|reminder| reminder.key.clone()));
        self.prefs.save();
        let notices = notify::notices(&due, day_of(self.now));
        Task::future(blocking(move || notify::show(&notices))).discard()
    }

    fn tell(&mut self, text: &str) {
        self.notice = Some(text.to_owned());
        self.notice_until = Utc::now() + TimeDelta::seconds(6);
        self.fx.ease(Key::Notice, 1.0, 0.25);
    }

    // --- going around --------------------------------------------------------

    fn go_to_page(&mut self, page: Page) -> Task<Message> {
        if page == self.page {
            return Task::none();
        }
        self.page = page;
        self.carried = None;
        let place = match page {
            Page::Calendar => 0.0,
            Page::Tasks => 1.0,
            Page::Settings => self.fx.get(&Key::PageMarker).round(),
        };
        self.fx.ease(Key::PageMarker, place, 0.28);
        self.direction = 0.0;
        self.fx.enter_page();
        if page == Page::Calendar {
            self.scroll_to_morning()
        } else {
            Task::none()
        }
    }

    fn go(&mut self, date: NaiveDate) {
        let before = self.range().0;
        self.date = date;
        self.picker = date;
        let after = self.range().0;
        if after != before {
            self.direction = if after > before { 1.0 } else { -1.0 };
            self.fx.enter_grid();
        }
        self.arrange();
    }

    fn scroll_to_morning(&self) -> Task<Message> {
        operation::scroll_to(
            HOURS_ID,
            AbsoluteOffset {
                x: 0.0,
                y: 7.0 * HOUR - 12.0,
            },
        )
    }

    fn press(&mut self, event: &keyboard::Event) -> Task<Message> {
        let keyboard::Event::KeyPressed { key, modifiers, .. } = event else {
            return Task::none();
        };
        if self.screen != Screen::Main {
            return Task::none();
        }
        use keyboard::key::Named::{ArrowLeft, ArrowRight, Escape};
        let on_calendar = self.page == Page::Calendar && self.dialog.is_none();
        match key.as_ref() {
            keyboard::Key::Named(Escape) if self.carried.is_some() => self.carried = None,
            keyboard::Key::Named(Escape) if self.dialog.is_some() => self.close_dialog(),
            keyboard::Key::Named(ArrowLeft) if on_calendar => return self.react(Message::Step(-1)),
            keyboard::Key::Named(ArrowRight) if on_calendar => return self.react(Message::Step(1)),
            keyboard::Key::Character("t") if on_calendar && modifiers.is_empty() => {
                self.go(day_of(self.now))
            }
            keyboard::Key::Character(key) if modifiers.command() && self.dialog.is_none() => {
                match key {
                    "1" => return self.go_to_page(Page::Calendar),
                    "2" => return self.go_to_page(Page::Tasks),
                    "," => return self.go_to_page(Page::Settings),
                    "n" if self.page == Page::Calendar => return self.react(Message::NewEvent),
                    "n" => {
                        let go = self.go_to_page(Page::Tasks);
                        return Task::batch([go, operation::focus(QUICK_ID)]);
                    }
                    _ => {}
                }
            }
            _ => {}
        }
        Task::none()
    }

    // --- the calendar --------------------------------------------------------

    fn touch(&mut self, touch: Touch) -> Task<Message> {
        match touch {
            Touch::Day(day) => {
                self.go(day);
                return self.react(Message::View(View::Day));
            }
            Touch::Open(index) => {
                let Some(shown) = self.shown.get(index).cloned() else {
                    return Task::none();
                };
                let Some(stored) = self.data.event(&shown.id).cloned() else {
                    return Task::none();
                };
                self.open_dialog(Dialog::Event(EventForm::edit(stored, shown)));
            }
            Touch::Create {
                start,
                end,
                all_day,
            } => {
                let Some(calendar) = self.data.default_calendar().filter(|_| self.editable())
                else {
                    return Task::none();
                };
                self.open_dialog(Dialog::Event(EventForm::new(
                    calendar.id.clone(),
                    start,
                    end,
                    all_day,
                )));
                return operation::focus(dialogs::FIRST_ID);
            }
            Touch::Plan { start, all_day } => {
                let Some(mut event) = self.carried_event().filter(|_| self.editable()) else {
                    return Task::none();
                };
                self.carried = None;
                event.end = if all_day {
                    end_of_day(day_of(start))
                } else {
                    start + (event.end - event.start)
                };
                (event.start, event.all_day) = (start, all_day);
                let changes = vec![create_planned(&event)];
                self.moving = Some(event);
                self.arrange();
                return self
                    .save(move |account| async move { account.change_events(changes).await });
            }
            Touch::Move { index, start, end } => {
                let Some(shown) = self.shown.get(index).cloned() else {
                    return Task::none();
                };
                let Some(stored) = self.data.event(&shown.id).cloned() else {
                    return Task::none();
                };
                if (start, end) == (shown.start, shown.end) {
                    return Task::none();
                }
                let draft = Draft {
                    start,
                    end,
                    repeat: stored
                        .repeats
                        .as_ref()
                        .map(plandera_core::calendar::Repeat::of),
                    ..Draft::of(&shown)
                };
                if stored.repeats.is_some() {
                    let mut form = EventForm::edit(stored, shown);
                    form.take_times(start, end);
                    form.asking = Asking::Save;
                    self.open_dialog(Dialog::Event(form));
                    return Task::none();
                }
                self.moving = Some(Event {
                    start,
                    end,
                    ..shown.clone()
                });
                self.arrange();
                return self.save_event(&stored, &shown, &draft, Scope::All);
            }
        }
        Task::none()
    }

    fn save_event(
        &mut self,
        stored: &Event,
        shown: &Event,
        draft: &Draft,
        scope: Scope,
    ) -> Task<Message> {
        let data = self.account.as_ref().map_or(Value::Null, |account| {
            account.json(Table::Events, &stored.id)
        });
        let changes = change_event(stored, &data, shown, draft, scope);
        self.save(move |account| async move { account.change_events(changes).await })
    }

    // --- to-dos --------------------------------------------------------------

    fn submit_quick(&mut self) -> Task<Message> {
        let entry = QuickEntry::read(&self.quick);
        if entry.content.is_empty() || !self.editable() {
            return Task::none();
        }
        self.quick.clear();
        let mut data = object(json!({ "content": entry.content, "completed": false }));
        let mut add =
            |key: &str, value: Option<Value>| value.map(|value| data.insert(key.into(), value));
        add("impact", entry.impact.map(Value::from));
        add("urgency", entry.urgency.map(Value::from));
        add("duration_minutes", entry.duration_minutes.map(Value::from));
        add("due_date", entry.due.map(|day| iso(due_time(day)).into()));
        add(
            "my_day",
            (entry.my_day || self.list == List::MyDay).then(|| true.into()),
        );
        let last = self
            .data
            .tasks
            .iter()
            .map(|task| task.display_order)
            .max()
            .unwrap_or(-1);
        let project = if let List::Project(id) = &self.list {
            Some(id.clone())
        } else {
            None
        };
        let columns = object(json!({ "display_order": last + 1, "project_id": project }));
        self.save(move |account| async move {
            Ok(account.create(Table::Tasks, data.into(), columns).await?.1)
        })
    }

    fn toggle_done(&mut self, id: &str) -> Task<Message> {
        if !self.editable() || self.finishing.contains(id) {
            return Task::none();
        }
        let Some(completed) = self.data.task(id).map(|task| !task.completed) else {
            return Task::none();
        };
        // Sub-tasks are done with their to-do, but do not come back with it
        let mut ids = if completed {
            with_subtasks(&self.data.tasks, id)
        } else {
            vec![id.to_owned()]
        };
        ids.retain(|id| {
            self.data
                .task(id)
                .is_some_and(|task| task.completed != completed)
        });
        for task in self
            .data
            .tasks
            .iter_mut()
            .filter(|task| ids.contains(&task.id))
        {
            task.completed = completed;
        }
        for id in &ids {
            if completed && !self.fx.still {
                self.finishing.insert(id.clone());
                self.fx.ease(Key::Done(id.clone()), 1.5, 0.85);
            }
        }
        self.save(move |account| async move {
            let mut deltas = Vec::new();
            for id in ids {
                deltas.extend(
                    account
                        .update(
                            Table::Tasks,
                            &id,
                            object(json!({ "completed": completed })),
                            Map::new(),
                        )
                        .await?,
                );
            }
            Ok(deltas)
        })
    }

    // --- dialogs -------------------------------------------------------------

    fn open_dialog(&mut self, dialog: Dialog) {
        self.dialog = Some(dialog);
        self.closing = false;
        self.fx.enter_dialog();
    }

    fn close_dialog(&mut self) {
        if self.dialog.is_none() {
            return;
        }
        if self.fx.still {
            self.dialog = None;
        } else {
            self.closing = true;
            self.fx.ease(Key::Dialog, 0.0, 0.16);
        }
    }

    fn submit_dialog(&mut self, scope: Option<Scope>) -> Task<Message> {
        if self.closing {
            return Task::none();
        }
        let editable = self.editable();
        let task = match &mut self.dialog {
            None => return Task::none(),
            Some(Dialog::Confirm(confirm)) => {
                let confirm = confirm.clone();
                self.confirm(confirm)
            }
            _ if !editable => Task::none(),
            Some(Dialog::Event(form)) => {
                let draft = match form.draft() {
                    Ok(draft) => draft,
                    Err(error) => {
                        form.error = Some(error);
                        form.asking = Asking::No;
                        return Task::none();
                    }
                };
                match form.event.clone() {
                    None => {
                        let changes = vec![draft.create()];
                        self.save(
                            move |account| async move { account.change_events(changes).await },
                        )
                    }
                    Some((stored, shown)) => {
                        let scope = match (&stored.repeats, scope) {
                            (Some(_), None) => {
                                form.asking = Asking::Save;
                                return Task::none();
                            }
                            (Some(_), Some(scope)) => scope,
                            (None, _) => Scope::All,
                        };
                        self.save_event(&stored, &shown, &draft, scope)
                    }
                }
            }
            Some(Dialog::Task(form)) => match form.fields() {
                Err(error) => {
                    form.error = Some(error);
                    return Task::none();
                }
                Ok(patch) => {
                    let (id, project) = (form.id.clone(), form.project_id.clone());
                    let moved = self
                        .data
                        .task(&id)
                        .is_some_and(|task| task.project_id != project);
                    // Sub-tasks go along to another project
                    let ids = if moved {
                        with_subtasks(&self.data.tasks, &id)
                    } else {
                        Vec::new()
                    };
                    self.save(move |account| async move {
                        let columns = object(json!({ "project_id": project }));
                        let mut deltas = account
                            .update(
                                Table::Tasks,
                                &id,
                                patch,
                                if moved { columns.clone() } else { Map::new() },
                            )
                            .await?;
                        for below in ids.iter().filter(|below| **below != id) {
                            deltas.extend(
                                account
                                    .update(Table::Tasks, below, Map::new(), columns.clone())
                                    .await?,
                            );
                        }
                        Ok(deltas)
                    })
                }
            },
            Some(Dialog::Named(form)) => {
                if form.name.trim().is_empty() {
                    form.error = Some(t::name_missing());
                    return Task::none();
                }
                let fields = object(json!({ "name": form.name.trim(), "color": form.color }));
                match (form.kind, form.id.clone()) {
                    (Named::Project, id) => {
                        let parent = form.parent.clone();
                        let last = self
                            .data
                            .projects
                            .iter()
                            .map(|project| project.order)
                            .max()
                            .unwrap_or(-1);
                        if let Some(parent) = &parent
                            && !self.prefs.open_projects.contains(parent)
                        {
                            self.prefs.open_projects.push(parent.clone());
                            self.fx.ease(Key::Open(parent.clone()), 1.0, 0.28);
                            self.prefs.save();
                        }
                        self.save(move |account| async move {
                            match id {
                                Some(id) => {
                                    account
                                        .update(
                                            Table::Projects,
                                            &id,
                                            fields,
                                            object(json!({ "parent_id": parent })),
                                        )
                                        .await
                                }
                                None => {
                                    let mut columns = object(json!({ "display_order": last + 1 }));
                                    if let Some(parent) = parent {
                                        columns.insert("parent_id".into(), parent.into());
                                    }
                                    Ok(account
                                        .create(Table::Projects, fields.into(), columns)
                                        .await?
                                        .1)
                                }
                            }
                        })
                    }
                    (Named::Calendar, Some(id)) => self.save(move |account| async move {
                        account
                            .update(Table::Calendars, &id, fields, Map::new())
                            .await
                    }),
                    (Named::Calendar, None) => {
                        let mut fields = fields;
                        fields.extend(object(json!({ "is_visible": true, "type": "regular" })));
                        self.save(move |account| async move {
                            Ok(account
                                .create(Table::Calendars, fields.into(), Map::new())
                                .await?
                                .1)
                        })
                    }
                }
            }
        };
        self.close_dialog();
        task
    }

    fn delete_in_dialog(&mut self, scope: Option<Scope>) -> Task<Message> {
        if self.closing || !self.editable() {
            return Task::none();
        }
        let confirm = match &mut self.dialog {
            Some(Dialog::Event(form)) => {
                let Some((stored, shown)) = form.event.clone() else {
                    return Task::none();
                };
                if form.asking != Asking::Delete {
                    form.asking = Asking::Delete;
                    return Task::none();
                }
                let changes = vec![delete_event(&stored, &shown, scope.unwrap_or(Scope::All))];
                self.close_dialog();
                return self
                    .save(move |account| async move { account.change_events(changes).await });
            }
            Some(Dialog::Task(form)) => Confirm::DeleteTask {
                subtasks: with_subtasks(&self.data.tasks, &form.id).len() > 1,
                id: form.id.clone(),
            },
            Some(Dialog::Named(form)) => match (form.kind, form.id.clone()) {
                (Named::Project, Some(id)) => Confirm::DeleteProject(id),
                (Named::Calendar, Some(id)) => Confirm::DeleteCalendar(id),
                (_, None) => return Task::none(),
            },
            _ => return Task::none(),
        };
        self.open_dialog(Dialog::Confirm(confirm));
        Task::none()
    }

    fn confirm(&mut self, confirm: Confirm) -> Task<Message> {
        match confirm {
            Confirm::SignOut => {
                let Some(account) = self.account.clone() else {
                    return Task::none();
                };
                Task::perform(blocking(move || account.forget()), |()| Message::SignedOut)
            }
            Confirm::DeleteTask { id, .. } => {
                let ids = with_subtasks(&self.data.tasks, &id);
                let planned: Vec<String> = self
                    .data
                    .events
                    .iter()
                    .filter(|event| {
                        event
                            .task_id
                            .as_ref()
                            .is_some_and(|task| ids.contains(task))
                    })
                    .map(|event| event.id.clone())
                    .collect();
                self.save(move |account| async move {
                    let mut deltas = Vec::new();
                    for id in planned {
                        deltas.extend(account.delete(Table::Events, &id).await?);
                    }
                    // From below, so that nothing hangs in the air if it stops halfway
                    for id in ids.into_iter().rev() {
                        deltas.extend(account.delete(Table::Tasks, &id).await?);
                    }
                    Ok(deltas)
                })
            }
            Confirm::DeleteProject(id) => {
                let tree = plandera_core::tasks::project_tree(&self.data.projects);
                // The server deletes the sub-projects itself and frees the to-dos
                let gone: Vec<String> = tree
                    .iter()
                    .filter(|row| {
                        row.project.id == id || row.above.iter().any(|(above, _)| *above == id)
                    })
                    .map(|row| row.project.id.clone())
                    .collect();
                for task in self.data.tasks.iter_mut().filter(|task| {
                    task.project_id
                        .as_ref()
                        .is_some_and(|project| gone.contains(project))
                }) {
                    task.project_id = None;
                }
                self.save(move |account| async move {
                    let mut deltas = account.delete(Table::Projects, &id).await?;
                    deltas.extend(
                        gone.into_iter()
                            .map(|id| Delta::Remove(Table::Projects, id)),
                    );
                    Ok(deltas)
                })
                .chain(self.refresh())
            }
            Confirm::DeleteCalendar(id) => {
                let events: Vec<String> = self
                    .data
                    .events
                    .iter()
                    .filter(|event| event.calendar_id == id)
                    .map(|event| event.id.clone())
                    .collect();
                self.save(move |account| async move {
                    let mut deltas = Vec::new();
                    for event in events {
                        deltas.extend(account.delete(Table::Events, &event).await?);
                    }
                    deltas.extend(account.delete(Table::Calendars, &id).await?);
                    Ok(deltas)
                })
            }
        }
    }

    // --- settings ------------------------------------------------------------

    fn set(&mut self, setting: Setting) -> Task<Message> {
        let settings = &mut self.data.settings;
        match setting {
            Setting::Look(look) => {
                self.prefs.look = look;
                self.fx.ease(Key::Fold("look"), f32::from(look as u8), 0.28);
                self.prefs.save();
                return Task::none();
            }
            Setting::Animations(on) => {
                self.prefs.less_motion = !on;
                self.fx.still = !on;
                self.prefs.save();
                return Task::none();
            }
            Setting::Language(language) => {
                self.prefs.language = Some(language.to_owned());
                t::set_language(language);
                self.prefs.save();
                settings.language = Some(language.to_owned());
            }
            Setting::WeekStartsMonday(monday) => settings.week_starts_on = u32::from(monday),
            Setting::Reminders(on) => settings.reminders.enabled = on,
            Setting::BeforeEvents(reminder) => settings.reminders.before_events = reminder,
            Setting::RemindTasks(on) => settings.reminders.tasks = on,
            Setting::DayTime(text) => {
                // Saved when it is a time and the field is left with Enter
                self.day_time = text;
                return Task::none();
            }
        }
        self.arrange();
        self.save_settings()
    }

    fn save_settings(&mut self) -> Task<Message> {
        match dialogs::read_clock(&self.day_time) {
            Some(minutes) => self.data.settings.reminders.day_time = minutes,
            None => self.day_time = clock_text(self.data.settings.reminders.day_time),
        }
        self.day_time = clock_text(self.data.settings.reminders.day_time);
        let settings = self.data.settings.clone();
        match self.account.clone() {
            Some(account) if self.editable() => Task::perform(
                async move { account.save_settings(&settings).await },
                Message::SettingsSaved,
            ),
            _ => Task::none(),
        }
    }
}

fn view_index(view: View) -> f32 {
    f32::from(view as u8)
}
