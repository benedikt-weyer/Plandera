//! What is on the screen: sign-in, the side bar, the calendar, the to-dos and the settings.

use std::collections::HashMap;

use chrono::{Datelike, NaiveDate};
use iced::{
    Alignment, Color, Length, Padding, Theme,
    widget::{
        Column, button, canvas, column, container, mouse_area, opaque, pick_list, responsive, row,
        scrollable,
        scrollable::{Direction, Scrollbar},
        space, stack, text, tooltip,
    },
};
use iced_fonts::lucide;
use plandera_core::{
    model::Task,
    recurrence::{day_of, shift_days, to_local},
    tasks::{List, ProjectRow, QuickEntry, TaskRow, count_open, priority, project_tree, rows},
};

use crate::{
    app::{App, HOURS_ID, Message, Page, QUICK_ID, Screen, Setting, SignInChange, Web},
    carry::Carry,
    dialogs::{self, day_name, due_name, duration_text, reminder_choices},
    fx::Key,
    grid::{HOUR, Header, Hours, Month},
    parts::{
        self, Check, Chevron, Choice, Part, dot, dots, error, field, fold, heading, hoverable,
        icon_button, input, label, month_picker, outlined, quiet, reveal, segments, select, toggle,
    },
    prefs::{Look, View},
    t,
    theme::{BOLD, Colors, FONT, MEDIUM, alpha, chosen, mix},
};

pub const EMAIL_ID: &str = "email";
pub const PASSWORD_ID: &str = "password";
const SIDE: f32 = 264.0;
const ROW: f32 = 34.0;
/// The to-dos beside the calendar.
const BESIDE: f32 = 304.0;
/// Windows narrower than this have the to-dos in the side bar instead.
const WIDE: f32 = 1040.0;

pub fn view(app: &App) -> Part<'_> {
    let c = app.colors();
    let content = match app.screen {
        Screen::Starting => container(
            column![
                parts::logo(64.0),
                dots(&app.fx, c.soft),
                text(t::opening()).size(14).color(c.soft)
            ]
            .spacing(24)
            .align_x(Alignment::Center),
        )
        .center(Length::Fill)
        .into(),
        Screen::SignIn => sign_in(app, c),
        Screen::Main => main(app, c),
    };
    container(content)
        .width(Length::Fill)
        .height(Length::Fill)
        .style(move |_: &Theme| container::Style {
            background: Some(c.page.into()),
            text_color: Some(c.ink),
            ..Default::default()
        })
        .into()
}

fn sign_in(app: &App, c: Colors) -> Part<'_> {
    let form = &app.sign_in;
    let change = |change: fn(String) -> SignInChange| move |text| Message::SignIn(change(text));
    let submit: Part = if form.busy {
        container(dots(&app.fx, c.on_action))
            .center_x(Length::Fill)
            .center_y(40)
            .style(Colors::fill(c.action, 9.0))
            .into()
    } else {
        button(
            text(t::sign_in())
                .size(15)
                .font(MEDIUM)
                .width(Length::Fill)
                .align_x(Alignment::Center),
        )
        .padding([10, 18])
        .height(40)
        .width(Length::Fill)
        .style(c.primary())
        .on_press(Message::SubmitSignIn)
        .into()
    };
    let server = column![
        field(
            t::server_address(),
            c,
            input(
                "https://app.plandera.com",
                &form.server,
                c,
                change(SignInChange::Server)
            )
            .on_submit(Message::SubmitSignIn)
        ),
        text(t::server_hint()).size(13).color(c.soft),
    ]
    .spacing(6);
    let open = if form.show_server && app.fx.settled(&Key::Fold("server")) {
        1.0
    } else {
        app.fx.get(&Key::Fold("server"))
    };
    let link = |name, web| {
        button(text(name).size(14).color(c.soft))
            .padding(4)
            .style(c.quiet())
            .on_press(Message::OpenWeb(web))
    };
    let card = container(
        column![
            row![
                parts::logo(44.0),
                column![
                    text("Plandera").size(24).font(BOLD),
                    text(t::sign_in_hint()).size(14).color(c.soft)
                ]
                .spacing(2)
            ]
            .spacing(14)
            .align_y(Alignment::Center),
            field(
                t::email(),
                c,
                input("", &form.email, c, change(SignInChange::Email))
                    .id(EMAIL_ID)
                    .on_submit(Message::SubmitSignIn)
            ),
            field(
                t::password(),
                c,
                input("", &form.password, c, change(SignInChange::Password))
                    .id(PASSWORD_ID)
                    .secure(true)
                    .on_submit(Message::SubmitSignIn)
            ),
            fold(open, 108.0, server),
        ]
        .push(error(form.error.as_deref(), c))
        .push(submit)
        .push(row![
            link(t::create_account(), Web::SignUp),
            space::horizontal(),
            link(t::forgot_password(), Web::ForgotPassword)
        ])
        .spacing(18),
    )
    .padding(32)
    .width(420)
    .style(c.card(0.0));
    let own = button(text(t::own_server()).size(13).color(c.soft))
        .padding(6)
        .style(c.quiet())
        .on_press(Message::SignIn(SignInChange::ShowServer));
    let content = column![reveal(&app.fx, c, 0, card), reveal(&app.fx, c, 1, own)]
        .align_x(Alignment::Center)
        .width(420);
    container(parts::scroll(container(content).padding(24), c))
        .center(Length::Fill)
        .into()
}

fn main(app: &App, c: Colors) -> Part<'_> {
    let base = responsive(move |size| {
        let page = match app.page {
            Page::Calendar => calendar(app, c, size.width),
            Page::Tasks => tasks(app, c),
            Page::Settings => settings(app, c),
        };
        let mut content = column![].width(Length::Fill);
        if !app.editable() {
            content = content.push(strip(t::read_only(), c));
        } else if app.no_keychain {
            content = content.push(strip(t::no_keychain(), c));
        }
        row![side_bar(app, c, size.width < WIDE), content.push(page)].into()
    });

    // Always three layers, so that opening a dialog changes nothing below it
    let dialog: Part = match &app.dialog {
        None => space().into(),
        Some(dialog) => {
            let shade = alpha(
                Color::BLACK,
                if c.dark { 0.55 } else { 0.32 } * app.fx.get(&Key::Dialog),
            );
            let card = opaque(dialogs::view(app, dialog));
            let behind = mouse_area(
                container(card)
                    .center(Length::Fill)
                    .style(Colors::fill(shade, 0.0)),
            )
            .on_press(Message::CloseDialog);
            opaque(behind)
        }
    };
    let notice: Part = match &app.notice {
        None => space().into(),
        Some(notice) => {
            let shown = app.fx.get(&Key::Notice);
            let card = container(
                row![
                    text(notice).size(14).color(alpha(c.page, shown)),
                    button(lucide::x().size(15).color(alpha(c.page, shown)))
                        .padding(4)
                        .style(c.bare())
                        .on_press(Message::CloseNotice)
                ]
                .spacing(14)
                .align_y(Alignment::Center),
            )
            .padding([10, 16])
            .max_width(620)
            .style(Colors::fill(alpha(c.ink, shown), 10.0));
            container(card)
                .align_bottom(Length::Fill)
                .center_x(Length::Fill)
                .padding(Padding {
                    bottom: 8.0 + 16.0 * shown,
                    ..Padding::ZERO
                })
                .into()
        }
    };
    stack![base, dialog, notice].into()
}

fn strip<'a>(content: &'a str, c: Colors) -> Part<'a> {
    container(
        row![
            lucide::info().size(15).color(c.soft),
            text(content).size(13).color(c.soft)
        ]
        .spacing(8)
        .align_y(Alignment::Center),
    )
    .padding([8, 24])
    .width(Length::Fill)
    .style(Colors::fill(c.sunk, 0.0))
    .into()
}

// --- the side bar ------------------------------------------------------------

/// The same colours for a part that lies on the side bar, whose veil has to match it.
fn on_side(c: Colors) -> Colors {
    Colors {
        page: mix(c.page, c.sunk, 0.45),
        ..c
    }
}

fn side_bar(app: &App, c: Colors, narrow: bool) -> Part<'_> {
    let brand = row![parts::logo(30.0), text("Plandera").size(18).font(BOLD)]
        .spacing(10)
        .align_y(Alignment::Center);
    let pages = segments(
        &[t::calendar(), t::tasks()],
        app.fx.get(&Key::PageMarker),
        (SIDE - 38.0) / 2.0,
        c,
        |index| {
            Message::Page(if index == 0 {
                Page::Calendar
            } else {
                Page::Tasks
            })
        },
    );
    let shows_tasks = app.page == Page::Tasks
        || (app.page == Page::Settings && app.fx.get(&Key::PageMarker) > 0.5);
    let middle = if shows_tasks {
        lists(app, c)
    } else if narrow && app.page == Page::Calendar && !app.prefs.calendar_only {
        beside(app, on_side(c))
    } else {
        calendars(app, c)
    };
    let foot = row![
        status(app, c),
        space::horizontal(),
        button(
            lucide::settings()
                .size(17)
                .color(if app.page == Page::Settings {
                    c.ink
                } else {
                    c.soft
                })
        )
        .padding(7)
        .style(c.entry(app.page == Page::Settings))
        .on_press(Message::Page(Page::Settings)),
    ]
    .align_y(Alignment::Center);
    // The middle reaches further to the right, so that its scroll bar lies beside the entries
    let inset = |part: Part<'static>| {
        container(part).padding(Padding {
            right: 12.0,
            ..Padding::ZERO
        })
    };
    container(
        column![
            inset(container(brand).padding([0, 4]).into()),
            inset(pages),
            container(middle).height(Length::Fill),
            container(foot).padding(Padding {
                right: 12.0,
                ..Padding::ZERO
            })
        ]
        .spacing(16),
    )
    .padding(Padding {
        top: 16.0,
        right: 4.0,
        bottom: 16.0,
        left: 16.0,
    })
    .width(SIDE)
    .height(Length::Fill)
    .style(move |_: &Theme| container::Style {
        background: Some(on_side(c).page.into()),
        ..Default::default()
    })
    .into()
}

fn status(app: &App, c: Colors) -> Part<'_> {
    let waiting = app.waiting();
    let (mark, name): (Part, String) = if app.loading && app.online {
        (dots(&app.fx, c.done), t::syncing().to_owned())
    } else if !app.online && waiting > 0 {
        (
            dot(c.alert, 8.0),
            t::fill(t::offline_waiting(), "count", waiting),
        )
    } else if !app.online {
        (dot(c.strong, 8.0), t::offline().to_owned())
    } else {
        (dot(c.done, 8.0), t::synced().to_owned())
    };
    row![mark, text(name).size(13).color(c.soft)]
        .spacing(8)
        .align_y(Alignment::Center)
        .padding([0, 6])
        .into()
}

fn group_head<'a>(name: &'a str, c: Colors, add: Option<Message>) -> Part<'a> {
    row![label(name, c), space::horizontal()]
        .push(add.map(|add| {
            button(lucide::plus().size(16).color(c.soft))
                .padding(4)
                .style(c.quiet())
                .on_press(add)
        }))
        .height(26)
        .padding(Padding {
            left: 8.0,
            ..Padding::ZERO
        })
        .align_y(Alignment::Center)
        .into()
}

fn calendars(app: &App, c: Colors) -> Part<'_> {
    let add = app.editable().then_some(Message::NewEvent);
    let new = button(
        row![
            lucide::plus().size(16),
            text(t::new_event()).size(14).font(MEDIUM)
        ]
        .spacing(8)
        .align_y(Alignment::Center),
    )
    .padding([10, 16])
    .width(Length::Fill)
    .style(c.primary())
    .on_press_maybe(add);
    let picker = month_picker(
        app.picker,
        Some(app.date),
        day_of(app.now),
        app.data.settings.week_starts_on,
        c,
        Message::Go,
        Message::Turn,
    );
    let list = app.data.calendars.iter().map(|calendar| {
        let color = chosen(&calendar.color, c.strong);
        let key = format!("calendar {}", calendar.id);
        let over = app.fx.get(&Key::Hover(key.clone()));
        let name = |name| text(name).size(14).wrapping(text::Wrapping::None);
        if calendar.is_subscribed {
            let entry = container(
                row![
                    lucide::rss().size(14).color(color),
                    name(calendar.name.as_str()).color(c.soft)
                ]
                .spacing(10)
                .align_y(Alignment::Center),
            )
            .padding([0, 9])
            .center_y(ROW)
            .clip(true);
            let hint = container(text(t::only_in_web()).size(13))
                .padding([6, 10])
                .style(c.dialog());
            return tooltip(entry, hint, tooltip::Position::Bottom).into();
        }
        let on = calendar.is_visible;
        let mark = container(if on {
            Part::from(lucide::check().size(12).color(Color::WHITE))
        } else {
            space().into()
        })
        .center(17)
        .style(move |_: &Theme| container::Style {
            background: on.then_some(color.into()),
            border: iced::Border {
                color,
                width: 1.6,
                radius: 5.0.into(),
            },
            ..Default::default()
        });
        let edit = button(lucide::pencil().size(13).color(alpha(c.soft, over)))
            .padding(6)
            .style(c.bare())
            .on_press(Message::EditCalendar(Some(calendar.id.clone())));
        let entry = button(
            row![
                mark,
                container(name(calendar.name.as_str()))
                    .width(Length::Fill)
                    .clip(true),
                edit
            ]
            .spacing(10)
            .height(Length::Fill)
            .align_y(Alignment::Center),
        )
        .padding(Padding {
            left: 9.0,
            right: 2.0,
            ..Padding::ZERO
        })
        .height(ROW)
        .style(c.entry(false))
        .on_press(Message::ToggleCalendar(calendar.id.clone()));
        hoverable(&key, entry)
    });
    let list = column![
        group_head(
            t::calendars(),
            c,
            app.editable().then_some(Message::EditCalendar(None))
        ),
        Column::with_children(list)
    ]
    .spacing(4);
    let content = column![new, picker, list].spacing(18);
    reveal(
        &app.fx,
        on_side(c),
        1,
        parts::scroll(
            container(content).padding(Padding {
                right: 12.0,
                ..Padding::ZERO
            }),
            c,
        )
        .height(Length::Fill),
    )
}

fn lists(app: &App, c: Colors) -> Part<'_> {
    let tree = project_tree(&app.data.projects);
    let counts = count_open(&app.data.tasks, &tree);
    let open = |held: fn(&Task) -> bool| {
        app.data
            .tasks
            .iter()
            .filter(|task| !task.completed && held(task))
            .count()
    };
    let fixed = [
        (
            List::MyDay,
            lucide::sun(),
            t::my_day(),
            open(|task| task.my_day),
        ),
        (List::Recommended, lucide::sparkles(), t::recommended(), 0),
        (
            List::All,
            lucide::list_checks(),
            t::all_tasks(),
            open(|_| true),
        ),
        (
            List::Inbox,
            lucide::inbox(),
            t::inbox(),
            open(|task| task.project_id.is_none()),
        ),
    ]
    .map(|(list, icon, name, count)| {
        let is_chosen = app.list == list;
        button(
            row![
                icon.size(16).color(if is_chosen { c.done } else { c.soft }),
                text(name)
                    .size(14)
                    .font(if is_chosen { MEDIUM } else { FONT }),
                space::horizontal(),
                number(count, c)
            ]
            .spacing(10)
            .height(Length::Fill)
            .align_y(Alignment::Center),
        )
        .padding([0, 9])
        .height(ROW)
        .width(Length::Fill)
        .style(c.entry(is_chosen))
        .on_press(Message::List(list))
        .into()
    });

    let mut projects = column![group_head(
        t::projects(),
        c,
        app.editable().then_some(Message::EditProject(None))
    )]
    .spacing(4);
    if tree.len() >= 10 {
        let search = input(
            t::search_projects(),
            &app.project_search,
            c,
            Message::ProjectSearch,
        )
        .size(14)
        .padding([7, 10]);
        projects = projects.push(container(search).padding(Padding {
            bottom: 4.0,
            ..Padding::ZERO
        }));
    }
    let wanted = app.project_search.trim().to_lowercase();
    if wanted.is_empty() || tree.len() < 10 {
        projects = projects.push(branch(app, c, &tree, &counts, 0, tree.len(), 0).0);
    } else {
        // Found projects say where they are, whether that is open or not
        let found: Vec<Part> = tree
            .iter()
            .filter(|row| row.project.name.to_lowercase().contains(&wanted))
            .map(|row| project_entry(app, c, row, &counts, true))
            .collect();
        projects = projects.push(if found.is_empty() {
            container(text(t::no_project_found()).size(13).color(c.soft))
                .padding(8)
                .into()
        } else {
            Part::from(Column::with_children(found))
        });
    }
    let content = column![Column::with_children(fixed), projects].spacing(18);
    reveal(
        &app.fx,
        on_side(c),
        1,
        parts::scroll(
            container(content).padding(Padding {
                right: 12.0,
                ..Padding::ZERO
            }),
            c,
        )
        .height(Length::Fill),
    )
}

fn number(count: usize, c: Colors) -> Part<'static> {
    text(if count > 0 {
        count.to_string()
    } else {
        String::new()
    })
    .size(13)
    .color(c.soft)
    .into()
}

/// The projects from `from` to `to` that are at `depth`, each with its children folded out as far as it is open.
/// Returns the height too, which the fold above needs.
fn branch<'a>(
    app: &'a App,
    c: Colors,
    tree: &[ProjectRow],
    counts: &HashMap<String, usize>,
    from: usize,
    to: usize,
    depth: usize,
) -> (Part<'a>, f32) {
    let mut entries = column![];
    let mut height = 0.0;
    let mut at = from;
    while at < to {
        let row = &tree[at];
        let end = (at + 1..to)
            .find(|other| tree[*other].depth <= depth)
            .unwrap_or(to);
        entries = entries.push(project_entry(app, c, row, counts, false));
        height += ROW;
        let open = app.fx.get(&Key::Open(row.project.id.clone()));
        if end > at + 1 && open > 0.0 {
            let (below, full) = branch(app, c, tree, counts, at + 1, end, depth + 1);
            entries = entries.push(fold(open, full, below));
            height += full * open;
        }
        at = end;
    }
    (entries.into(), height)
}

fn project_entry<'a>(
    app: &'a App,
    c: Colors,
    entry: &ProjectRow,
    counts: &HashMap<String, usize>,
    found: bool,
) -> Part<'a> {
    let project = &entry.project;
    let is_chosen = app.list == List::Project(project.id.clone());
    let key = format!("project {}", project.id);
    let over = app.fx.get(&Key::Hover(key.clone()));
    let arrow: Part = if entry.has_children && !found {
        button(
            canvas(Chevron {
                open: app.fx.get(&Key::Open(project.id.clone())),
                color: c.soft,
            })
            .width(18)
            .height(22),
        )
        .padding(0)
        .style(c.bare())
        .on_press(Message::ToggleProject(project.id.clone()))
        .into()
    } else {
        space().width(18).into()
    };
    let name = text(project.name.clone())
        .size(14)
        .font(if is_chosen { MEDIUM } else { FONT })
        .wrapping(text::Wrapping::None);
    let above = found
        .then(|| {
            entry
                .above
                .iter()
                .map(|(_, name)| name.as_str())
                .collect::<Vec<_>>()
                .join(" / ")
        })
        .filter(|path| !path.is_empty());
    let names = match above {
        Some(path) => column![
            name,
            text(path)
                .size(11)
                .color(c.soft)
                .wrapping(text::Wrapping::None)
        ],
        None => column![name],
    };
    // The pencil takes the place of the number
    let end: Part = if over > 0.05 && app.editable() {
        button(lucide::pencil().size(13).color(alpha(c.soft, over)))
            .padding(6)
            .style(c.bare())
            .on_press(Message::EditProject(Some(project.id.clone())))
            .into()
    } else {
        container(number(counts.get(&project.id).copied().unwrap_or(0), c))
            .padding([0, 6])
            .into()
    };
    let indent = if found {
        0.0
    } else {
        14.0 * entry.depth as f32
    };
    let content = row![
        arrow,
        dot(chosen(&project.color, c.strong), 9.0),
        container(names).width(Length::Fill).clip(true),
        end
    ]
    .spacing(7)
    .height(Length::Fill)
    .align_y(Alignment::Center);
    let entry = button(content)
        .padding(Padding {
            left: 2.0 + indent,
            right: 3.0,
            ..Padding::ZERO
        })
        .height(if found { 42.0 } else { ROW })
        .width(Length::Fill)
        .style(c.entry(is_chosen))
        .on_press(Message::List(List::Project(project.id.clone())));
    hoverable(&key, entry)
}

// --- the calendar ------------------------------------------------------------

fn calendar(app: &App, c: Colors, window: f32) -> Part<'_> {
    let (first, _) = app.range();
    let name = match app.prefs.view {
        View::Day => t::long_date(app.date),
        View::Week => {
            let last = shift_days(first, 6);
            match (first.month() == last.month(), first.year() == last.year()) {
                (true, _) => t::month(first),
                (_, false) => format!("{} – {}", t::month(first), t::month(last)),
                _ => format!(
                    "{} – {}",
                    t::month(first).split(' ').next().unwrap_or_default(),
                    t::month(last)
                ),
            }
        }
        View::Month => t::month(app.date),
    };
    let week = (app.prefs.view == View::Week).then(|| {
        // The number belongs to the week's Thursday
        let number = shift_days(first, 3).iso_week().week();
        text(t::fill(t::week_number(), "number", number))
            .size(14)
            .color(c.soft)
    });
    let views = segments(
        &[t::day(), t::week(), t::month_view()],
        app.fx.get(&Key::ViewMarker),
        76.0,
        c,
        |index| Message::View([View::Day, View::Week, View::Month][index]),
    );
    let open = if window < WIDE {
        0.0
    } else {
        app.fx.get(&Key::Fold("beside"))
    };
    let switch = tooltip(
        button(
            lucide::list_todo()
                .size(17)
                .color(if app.prefs.calendar_only {
                    c.soft
                } else {
                    c.ink
                }),
        )
        .padding(7)
        .style(c.entry(!app.prefs.calendar_only))
        .on_press(Message::ToggleBeside),
        container(text(t::tasks_beside()).size(13))
            .padding([6, 10])
            .style(c.dialog()),
        tooltip::Position::Bottom,
    );
    let line =
        |parts: iced::widget::Row<'static, Message>| parts.spacing(12).align_y(Alignment::Center);
    let steps = row![
        icon_button(lucide::chevron_left(), c, Message::Step(-1)),
        icon_button(lucide::chevron_right(), c, Message::Step(1))
    ];
    let today = outlined(t::today(), c, Message::Go(day_of(app.now)));
    let title = row![switch, heading(name)].push(week);
    // Beside the to-dos there is not enough room for everything in one line
    let bar: Part = if window - SIDE - BESIDE * open < 860.0 {
        column![
            line(title),
            line(row![today, steps, space::horizontal(), views])
        ]
        .spacing(8)
        .into()
    } else {
        line(
            title
                .push(space::horizontal())
                .push(today)
                .push(steps)
                .push(views),
        )
        .into()
    };

    let grid: Part = if app.prefs.view == View::Month {
        canvas(Month(app.grid()))
            .width(Length::Fill)
            .height(Length::Fill)
            .into()
    } else {
        let header = Header(app.grid());
        let height = header.0.header_height();
        let hours = canvas(Hours(app.grid()))
            .width(Length::Fill)
            .height(24.0 * HOUR);
        column![
            canvas(header).width(Length::Fill).height(height),
            parts::scroll(hours, c).id(HOURS_ID).height(Length::Fill)
        ]
        .into()
    };
    let card = container(grid)
        .padding(1)
        .clip(true)
        .width(Length::Fill)
        .height(Length::Fill)
        .style(c.card(0.0));
    let content = column![reveal(&app.fx, c, 0, bar), reveal(&app.fx, c, 1, card)];
    let content = container(content).width(Length::Fill).padding(Padding {
        top: 16.0,
        right: 20.0,
        bottom: 6.0,
        left: 20.0,
    });
    let tasks: Part = if open > 0.0 {
        let tasks = container(beside(app, c)).width(BESIDE).padding(Padding {
            top: 16.0,
            left: 20.0,
            ..Padding::ZERO
        });
        // Scrolls nowhere, but keeps its full width while it is folded away
        let hidden = Direction::Horizontal(Scrollbar::hidden());
        scrollable(tasks)
            .direction(hidden)
            .width(BESIDE * open)
            .height(Length::Fill)
            .into()
    } else {
        space().into()
    };
    row![tasks, content].into()
}

/// The to-dos next to the calendar, to be dragged into it.
fn beside(app: &App, c: Colors) -> Part<'_> {
    let mut choices: Vec<Choice<List>> = [
        (List::MyDay, t::my_day()),
        (List::Recommended, t::recommended()),
        (List::All, t::all_tasks()),
        (List::Inbox, t::inbox()),
    ]
    .map(|(value, name)| Choice {
        value,
        name: name.to_owned(),
    })
    .into();
    let tree = project_tree(&app.data.projects);
    choices.extend(tree.iter().map(|row| {
        let indent = row.depth.min(5);
        let room = 200.0 - 12.0 * indent as f32;
        let name = parts::shorten(&row.project.name, 15.0, FONT, room);
        Choice {
            value: List::Project(row.project.id.clone()),
            name: "\u{2003}".repeat(indent) + &name,
        }
    }));
    let current = choices
        .iter()
        .find(|choice| choice.value == app.list)
        .map(|choice| Choice {
            value: choice.value.clone(),
            name: choice.name.trim_start().to_owned(),
        });
    let list = pick_list(choices, current, |choice| Message::Beside(choice.value))
        .padding([9, 12])
        .text_size(15)
        .font(MEDIUM)
        .width(Length::Fill)
        .style(c.select())
        .menu_style(c.menu());
    // The arrow would be drawn over the calendar while this folds away
    let list = if app.fx.settled(&Key::Fold("beside")) {
        list
    } else {
        list.handle(pick_list::Handle::None)
    };
    let mut head = column![list].spacing(10);
    if app.editable() && app.list != List::Recommended {
        head = head.push(quick_entry(app, c, day_of(app.now), t::drag_hint()));
    }
    let rows = parts::unveil(
        app.fx.get(&Key::List),
        c.page,
        0.0,
        open_tasks(app, c, true).0,
    );
    column![
        container(reveal(&app.fx, c, 0, head)).padding(Padding {
            right: 12.0,
            ..Padding::ZERO
        }),
        reveal(
            &app.fx,
            c,
            1,
            parts::scroll(
                container(rows).padding(Padding {
                    right: 12.0,
                    ..Padding::ZERO
                }),
                c
            )
            .height(Length::Fill)
        )
    ]
    .into()
}

// --- to-dos ------------------------------------------------------------------

fn tasks(app: &App, c: Colors) -> Part<'_> {
    let today = day_of(app.now);
    let (path, name) = match &app.list {
        List::MyDay => (Some(t::long_date(today)), t::my_day().to_owned()),
        List::Recommended => (None, t::recommended().to_owned()),
        List::All => (None, t::all_tasks().to_owned()),
        List::Inbox => (None, t::inbox().to_owned()),
        List::Project(id) => {
            let tree = project_tree(&app.data.projects);
            let row = tree.into_iter().find(|row| row.project.id == *id);
            row.map_or((None, String::new()), |row| {
                let path = row
                    .above
                    .iter()
                    .map(|(_, name)| name.as_str())
                    .collect::<Vec<_>>()
                    .join(" / ");
                (Some(path).filter(|path| !path.is_empty()), row.project.name)
            })
        }
    };
    let head = column![]
        .push(path.map(|path| text(path).size(14).color(c.soft)))
        .push(heading(name))
        .spacing(2);

    let mut sections = column![reveal(&app.fx, c, 0, head)].spacing(4);
    if app.editable() && app.list != List::Recommended {
        sections = sections.push(reveal(
            &app.fx,
            c,
            1,
            quick_entry(app, c, today, t::add_task_hint()),
        ));
    }

    let (list, completed) = open_tasks(app, c, false);
    sections = sections.push(reveal(&app.fx, c, 2, list));

    if !completed.is_empty() {
        let shown = app.fx.get(&Key::ShowDone);
        let head = button(
            row![
                canvas(Chevron {
                    open: shown,
                    color: c.soft
                })
                .width(18)
                .height(20),
                text(t::fill(t::completed(), "count", completed.len()))
                    .size(14)
                    .font(MEDIUM)
                    .color(c.soft)
            ]
            .spacing(6)
            .align_y(Alignment::Center),
        )
        .padding([6, 8])
        .style(c.quiet())
        .on_press(Message::ShowCompleted);
        let latest: Vec<Part> = completed
            .iter()
            .take(50)
            .map(|task| done_row(app, c, task))
            .collect();
        let height = latest.len() as f32 * 38.0;
        sections = sections.push(reveal(
            &app.fx,
            c,
            3,
            column![head, fold(shown, height, Column::with_children(latest))].spacing(4),
        ));
    }
    let content = container(sections).max_width(820).padding(Padding {
        top: 18.0,
        right: 28.0,
        bottom: 28.0,
        left: 28.0,
    });
    parts::scroll(container(content).center_x(Length::Fill), c)
        .height(Length::Fill)
        .into()
}

/// The open to-dos of the chosen list, and the completed ones.
fn open_tasks(app: &App, c: Colors, beside: bool) -> (Part<'_>, Vec<Task>) {
    let today = day_of(app.now);
    // What was just checked off stays in its place until its animation is over
    let mut all = app.data.tasks.clone();
    all.iter_mut()
        .filter(|task| app.finishing.contains(&task.id))
        .for_each(|task| task.completed = false);
    let (open, completed) = rows(&all, &app.list, to_local(app.now));
    let list: Part = if open.is_empty() {
        let hint = if app.list == List::Recommended {
            t::nothing_recommended()
        } else {
            t::nothing_to_do()
        };
        container(
            column![
                lucide::circle_check().size(30).color(alpha(c.done, 0.7)),
                text(hint).size(15).color(c.soft)
            ]
            .spacing(12)
            .align_x(Alignment::Center),
        )
        .padding([46, 0])
        .center_x(Length::Fill)
        .into()
    } else {
        Column::with_children(open.iter().map(|row| task_row(app, c, row, today, beside)))
            .spacing(6)
            .into()
    };
    (list, completed.into_iter().cloned().collect())
}

fn quick_entry<'a>(app: &'a App, c: Colors, today: NaiveDate, hint: &'a str) -> Part<'a> {
    let field = input(t::add_task(), &app.quick, c, Message::Quick)
        .id(QUICK_ID)
        .padding([12, 14])
        .on_submit(Message::SubmitQuick);
    let entry = QuickEntry::read_on(&app.quick, today);
    // What the tags were understood as, before it is saved
    let mut understood: Vec<String> = Vec::new();
    match (entry.impact, entry.urgency) {
        (Some(impact), Some(urgency)) if impact == urgency => understood.push(format!("P{impact}")),
        (impact, urgency) => {
            understood.extend(impact.map(|value| format!("{} {value}", t::impact())));
            understood.extend(urgency.map(|value| format!("{} {value}", t::urgency())));
        }
    }
    understood.extend(entry.due.map(|day| day_name(day, today)));
    understood.extend(entry.duration_minutes.map(duration_text));
    understood.extend(entry.my_day.then(|| t::my_day().to_owned()));
    let below: Part = if understood.is_empty() {
        text(hint).size(12.5).color(alpha(c.soft, 0.9)).into()
    } else {
        row(understood.into_iter().map(|name| {
            container(text(name).size(12.5).font(MEDIUM))
                .padding([1, 9])
                .style(Colors::fill(alpha(c.done, 0.18), 9.0))
                .into()
        }))
        .spacing(6)
        .into()
    };
    column![field, container(below).padding([0, 4]).center_y(20)]
        .spacing(5)
        .into()
}

fn task_row<'a>(
    app: &'a App,
    c: Colors,
    entry: &TaskRow<'_>,
    today: NaiveDate,
    beside: bool,
) -> Part<'a> {
    let task = entry.task;
    let key = format!("task {}", task.id);
    let glow = app.fx.get(&Key::Hover(key.clone()));
    let done = app.fx.get(&Key::Done(task.id.clone()));
    // Up to 1 the tick is drawn, after that the row fades away
    let seen = 1.0 - ((done - 1.0) * 2.0).clamp(0.0, 1.0);
    let ink = alpha(mix(c.ink, c.soft, done.min(1.0)), seen);
    let soft = alpha(c.soft, seen);

    let check = button(
        canvas(Check {
            done: done.min(1.0),
            glow,
            colors: c,
        })
        .width(24)
        .height(24),
    )
    .padding(4)
    .style(c.bare())
    .on_press_maybe(app.editable().then(|| Message::ToggleDone(task.id.clone())));
    // Beside the calendar, long names must not push everything else away
    let short = |name: &str, size, lines: f32| {
        if beside {
            parts::shorten(name, size, FONT, 165.0 * lines)
        } else {
            name.to_owned()
        }
    };
    let mut details: Vec<Part> = Vec::new();
    let mut add = |part: Part<'a>| details.push(part);
    if app.list.shows_projects()
        && let Some(project) = task.project_id.as_ref().and_then(|id| app.data.project(id))
    {
        add(row![
            dot(alpha(chosen(&project.color, c.strong), seen), 8.0),
            text(short(&project.name, 13.0, 1.0)).size(13).color(soft)
        ]
        .spacing(6)
        .align_y(Alignment::Center)
        .into());
    }
    if let Some(due) = task.due {
        let late = day_of(due) < today;
        let color = if late { alpha(c.alert, seen) } else { soft };
        add(row![
            lucide::calendar().size(13).color(color),
            text(due_name(due, today)).size(13).color(color)
        ]
        .spacing(5)
        .align_y(Alignment::Center)
        .into());
    }
    if let Some(minutes) = task.duration_minutes {
        add(row![
            lucide::timer().size(13).color(soft),
            text(duration_text(minutes)).size(13).color(soft)
        ]
        .spacing(5)
        .align_y(Alignment::Center)
        .into());
    }
    if let Some(priority) = priority(task) {
        add(text(format!("P{priority}"))
            .size(13)
            .font(MEDIUM)
            .color(if priority >= 8 {
                alpha(c.alert, seen)
            } else {
                soft
            })
            .into());
    }
    if !task.description.is_empty() {
        add(lucide::text().size(13).color(soft).into());
    }
    let names = column![text(short(&task.content, 15.0, 2.7)).size(15).color(ink)]
        .push((!details.is_empty()).then(|| {
            row(details)
                .spacing(12)
                .align_y(Alignment::Center)
                .wrap()
                .vertical_spacing(3)
        }))
        .spacing(4)
        .width(Length::Fill);
    let sun = if task.my_day {
        alpha(c.done, seen)
    } else {
        alpha(c.soft, glow * 0.8)
    };
    let my_day = button(lucide::sun().size(17).color(sun))
        .padding(6)
        .style(c.bare())
        .on_press_maybe(
            app.editable()
                .then(|| Message::ToggleMyDay(task.id.clone())),
        );

    let card = c.card(glow * seen);
    let surface = alpha(c.surface, seen);
    let line = alpha(c.line, seen);
    let content = row![check, names, my_day]
        .spacing(8)
        .align_y(Alignment::Center);
    let row = container(content)
        .padding([9, 10])
        .width(Length::Fill)
        .style(move |theme| {
            let style = card(theme);
            container::Style {
                background: Some(surface.into()),
                border: if seen < 1.0 {
                    iced::Border {
                        color: line,
                        ..style.border
                    }
                } else {
                    style.border
                },
                text_color: Some(c.ink),
                ..style
            }
        });
    let row = Carry {
        content: row.into(),
        name: task.content.clone(),
        colors: c,
        shown: app.carried.is_some() && !app.aimed,
        carry: (beside && app.editable()).then(|| Message::Carry(Some(task.id.clone()))),
        click: Message::EditTask(task.id.clone()),
    };
    let indent = if beside { 14.0 } else { 30.0 };
    container(hoverable(&key, row))
        .padding(Padding {
            left: indent * entry.depth.min(6) as f32,
            ..Padding::ZERO
        })
        .into()
}

fn done_row<'a>(app: &'a App, c: Colors, task: &Task) -> Part<'a> {
    let check = button(
        canvas(Check {
            done: 1.0,
            glow: 0.0,
            colors: c,
        })
        .width(24)
        .height(24),
    )
    .padding(4)
    .style(c.bare())
    .on_press_maybe(app.editable().then(|| Message::ToggleDone(task.id.clone())));
    let name = text(task.content.clone())
        .size(14)
        .color(c.soft)
        .wrapping(text::Wrapping::None);
    button(
        row![check, container(name).width(Length::Fill).clip(true)]
            .spacing(8)
            .height(Length::Fill)
            .align_y(Alignment::Center),
    )
    .padding([0, 10])
    .height(38)
    .width(Length::Fill)
    .style(c.entry(false))
    .on_press(Message::EditTask(task.id.clone()))
    .into()
}

// --- settings ----------------------------------------------------------------

fn settings(app: &App, c: Colors) -> Part<'_> {
    let card = |name: &'static str, content: Column<'static, Message>| {
        container(column![text(name).size(17).font(BOLD), content.spacing(16)].spacing(16))
            .padding(22)
            .width(Length::Fill)
            .style(c.card(0.0))
    };
    let set = |setting: fn(bool) -> Setting| move |on| Message::Setting(setting(on));
    let email = app
        .account
        .as_ref()
        .map(plandera_core::account::Account::email)
        .unwrap_or_default();
    let account = column![
        row![lucide::user().size(16).color(c.soft), text(email).size(15)]
            .spacing(10)
            .align_y(Alignment::Center),
        text(t::account_hint()).size(14).color(c.soft),
        row![
            outlined(t::open_web_app(), c, Message::OpenWeb(Web::App)),
            quiet(t::sign_out(), c, Message::AskSignOut)
        ]
        .spacing(8),
    ];

    let look = match app.prefs.look {
        Look::System => 0.0,
        Look::Light => 1.0,
        Look::Dark => 2.0,
    };
    let look = if app.fx.settled(&Key::Fold("look")) {
        look
    } else {
        app.fx.get(&Key::Fold("look"))
    };
    let languages = t::LANGUAGES
        .iter()
        .map(|(code, name)| Choice {
            value: *code,
            name: (*name).to_owned(),
        })
        .collect();
    let appearance = column![
        field(
            t::look(),
            c,
            segments(
                &[t::look_system(), t::look_light(), t::look_dark()],
                look,
                136.0,
                c,
                |index| Message::Setting(Setting::Look(
                    [Look::System, Look::Light, Look::Dark][index]
                ))
            )
        ),
        container(field(
            t::language_field(),
            c,
            select(languages, &t::language(), c, |code| Message::Setting(
                Setting::Language(code)
            ))
        ))
        .max_width(300),
        toggle(
            !app.prefs.less_motion,
            t::animations(),
            c,
            set(Setting::Animations)
        ),
        toggle(
            app.data.settings.week_starts_on == 1,
            t::week_starts(),
            c,
            set(Setting::WeekStartsMonday)
        ),
    ];

    let own = &app.data.settings.reminders;
    let mut reminders = column![
        text(t::reminders_hint()).size(14).color(c.soft),
        toggle(own.enabled, t::reminders_on(), c, set(Setting::Reminders))
    ];
    if own.enabled {
        let choices = reminder_choices(false, Some(own.before_events));
        reminders = reminders
            .push(
                row![
                    field(
                        t::before_events(),
                        c,
                        select(choices, &own.before_events, c, |reminder| Message::Setting(
                            Setting::BeforeEvents(reminder)
                        ))
                    ),
                    field(
                        t::whole_day_time(),
                        c,
                        input("09:00", &app.day_time, c, |text| Message::Setting(
                            Setting::DayTime(text)
                        ))
                        .on_submit(Message::SaveSettings)
                    ),
                ]
                .spacing(14),
            )
            .push(toggle(
                own.tasks,
                t::remind_tasks(),
                c,
                set(Setting::RemindTasks),
            ));
    }
    let version = text(t::fill(t::version(), "version", env!("CARGO_PKG_VERSION")))
        .size(13)
        .color(c.soft);
    let content = column![
        reveal(&app.fx, c, 0, heading(t::settings())),
        reveal(&app.fx, c, 1, card(t::account(), account)),
        reveal(&app.fx, c, 2, card(t::appearance(), appearance)),
        reveal(
            &app.fx,
            c,
            3,
            column![card(t::reminders(), reminders), version].spacing(14)
        ),
    ]
    .spacing(6);
    parts::scroll(
        container(container(content).max_width(640).padding(Padding {
            top: 18.0,
            right: 28.0,
            bottom: 28.0,
            left: 28.0,
        }))
        .center_x(Length::Fill),
        c,
    )
    .height(Length::Fill)
    .into()
}
