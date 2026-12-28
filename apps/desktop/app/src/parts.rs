//! Building blocks of the pages.

use std::{cell::RefCell, collections::HashMap};

use chrono::{Datelike, Months, NaiveDate};
use iced::{
    Alignment, Color, Element, Length, Padding, Point, Rectangle, Renderer, Size, Theme, Vector,
    alignment, mouse,
    widget::{
        Column, button, canvas, column, container, mouse_area, pick_list, pin, row, scrollable,
        space, stack, svg, text, text_input, toggler,
    },
};
use iced_fonts::lucide;
use plandera_core::recurrence::{shift_days, start_of_week};

use crate::{
    app::Message,
    fx::{Fx, Key, SLIDE},
    t,
    theme::{self, BOLD, Colors, FONT, MEDIUM, alpha, mix},
};

pub type Part<'a> = Element<'a, Message>;

pub fn logo(size: f32) -> Part<'static> {
    svg(svg::Handle::from_memory(
        include_bytes!("../assets/plandera-icon.svg").as_slice(),
    ))
    .width(size)
    .height(size)
    .into()
}

/// Content that slides up and fades in as part `section` of the page. The veil
/// has the page's colour, since widgets cannot be see-through.
pub fn reveal<'a>(fx: &Fx, c: Colors, section: u8, content: impl Into<Part<'a>>) -> Part<'a> {
    unveil(fx.get(&Key::Section(section)), c.page, 0.0, content.into())
}

pub fn unveil(progress: f32, behind: Color, radius: f32, content: Part<'_>) -> Part<'_> {
    let offset = (1.0 - progress) * SLIDE;
    // Always the same layers, so that what is typed or scrolled survives the end of the animation
    let veil = container(space::horizontal())
        .width(Length::Fill)
        .height(Length::Fill)
        .style(Colors::fill(alpha(behind, 1.0 - progress), radius));
    let veil: Part = if progress >= 0.999 {
        space().into()
    } else {
        veil.into()
    };
    stack![
        container(content).padding(Padding {
            top: offset,
            bottom: SLIDE - offset,
            ..Padding::ZERO
        }),
        veil
    ]
    .into()
}

pub fn label<'a>(content: impl text::IntoFragment<'a>, c: Colors) -> Part<'a> {
    text(content).size(13).font(MEDIUM).color(c.soft).into()
}

pub fn heading<'a>(content: impl text::IntoFragment<'a>) -> Part<'a> {
    text(content)
        .size(24)
        .font(BOLD)
        .wrapping(text::Wrapping::None)
        .into()
}

pub fn error(message: Option<&str>, c: Colors) -> Option<Part<'static>> {
    message.map(|message| {
        row![
            lucide::triangle_alert().size(15).color(c.alert),
            text(message.to_owned()).size(14).color(c.alert)
        ]
        .spacing(8)
        .align_y(Alignment::Center)
        .into()
    })
}

pub fn primary<'a>(content: &'a str, c: Colors, press: Option<Message>) -> Part<'a> {
    button(text(content).size(14).font(MEDIUM))
        .padding([9, 18])
        .style(c.primary())
        .on_press_maybe(press)
        .into()
}

pub fn quiet<'a>(content: &'a str, c: Colors, press: Message) -> Part<'a> {
    button(text(content).size(14).font(MEDIUM))
        .padding([9, 14])
        .style(c.quiet())
        .on_press(press)
        .into()
}

pub fn outlined<'a>(content: &'a str, c: Colors, press: Message) -> Part<'a> {
    button(text(content).size(14).font(MEDIUM))
        .padding([8, 14])
        .style(c.outlined())
        .on_press(press)
        .into()
}

pub fn danger<'a>(content: &'a str, c: Colors, press: Message) -> Part<'a> {
    button(text(content).size(14).font(MEDIUM))
        .padding([9, 14])
        .style(c.danger())
        .on_press(press)
        .into()
}

pub fn icon_button<'a>(
    icon: text::Text<'a, Theme, Renderer>,
    c: Colors,
    press: Message,
) -> Part<'a> {
    button(icon.size(17).color(c.soft))
        .padding(7)
        .style(c.quiet())
        .on_press(press)
        .into()
}

pub fn input<'a>(
    placeholder: &str,
    value: &str,
    c: Colors,
    change: impl Fn(String) -> Message + 'a,
) -> text_input::TextInput<'a, Message> {
    text_input(placeholder, value)
        .on_input(change)
        .padding([9, 12])
        .size(15)
        .style(c.input())
}

/// A choice from a list, shown by its name.
#[derive(Debug, Clone, PartialEq)]
pub struct Choice<T> {
    pub value: T,
    pub name: String,
}

impl<T> std::fmt::Display for Choice<T> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.name)
    }
}

pub fn select<'a, T: Clone + PartialEq + 'a>(
    choices: Vec<Choice<T>>,
    value: &T,
    c: Colors,
    pick: impl Fn(T) -> Message + 'a,
) -> Part<'a> {
    let current = choices
        .iter()
        .find(|choice| choice.value == *value)
        .cloned();
    pick_list(choices, current, move |choice| pick(choice.value))
        .padding([9, 12])
        .text_size(15)
        .width(Length::Fill)
        .style(c.select())
        .menu_style(c.menu())
        .into()
}

pub fn toggle<'a>(
    on: bool,
    name: &'a str,
    c: Colors,
    change: impl Fn(bool) -> Message + 'a,
) -> Part<'a> {
    toggler(on)
        .label(name)
        .text_size(15)
        .size(20)
        .spacing(10)
        .style(c.toggle())
        .on_toggle(change)
        .into()
}

pub fn field<'a>(name: &'a str, c: Colors, content: impl Into<Part<'a>>) -> Column<'a, Message> {
    column![label(name, c), content.into()]
        .spacing(5)
        .width(Length::Fill)
}

/// Buttons side by side with one marker that glides to the chosen one.
pub fn segments<'a>(
    names: &[&'a str],
    position: f32,
    width: f32,
    c: Colors,
    press: impl Fn(usize) -> Message,
) -> Part<'a> {
    let marker = pin(container(space())
        .width(width)
        .height(30)
        .style(move |_: &Theme| container::Style {
            background: Some(c.surface.into()),
            border: iced::Border {
                color: c.line,
                width: 1.0,
                radius: 8.0.into(),
            },
            ..Default::default()
        }))
    .x(3.0 + position * width)
    .y(3.0);
    let buttons = names.iter().enumerate().map(|(index, name)| {
        let near = 1.0 - (position - index as f32).abs().min(1.0);
        button(
            text(*name)
                .size(14)
                .font(MEDIUM)
                .color(mix(c.soft, c.ink, near))
                .width(Length::Fill)
                .align_x(Alignment::Center),
        )
        .padding([6, 4])
        .width(width)
        .height(30)
        .style(c.bare())
        .on_press(press(index))
        .into()
    });
    container(stack![marker, row(buttons).padding(3)])
        .width(width * names.len() as f32 + 6.0)
        .height(36)
        .style(Colors::fill(c.sunk, 10.0))
        .into()
}

/// The waiting dots.
pub fn dots(fx: &Fx, color: Color) -> Part<'static> {
    let dot = |index| {
        container(space())
            .width(6)
            .height(6)
            .style(Colors::fill(alpha(color, fx.dot(index)), 3.0))
    };
    row![dot(0), dot(1), dot(2)]
        .spacing(5)
        .align_y(Alignment::Center)
        .into()
}

/// Reports when the pointer comes and goes, so that something can glow.
pub fn hoverable<'a>(key: &str, content: impl Into<Part<'a>>) -> Part<'a> {
    mouse_area(content)
        .on_enter(Message::Hover(key.to_owned(), true))
        .on_exit(Message::Hover(key.to_owned(), false))
        .into()
}

/// Lets content fold out. `height` is how high it is when open.
pub fn fold<'a>(progress: f32, height: f32, content: impl Into<Part<'a>>) -> Part<'a> {
    let shown: Part = if progress <= 0.001 {
        space().into()
    } else {
        content.into()
    };
    container(shown)
        .height(height * progress)
        .width(Length::Fill)
        .clip(true)
        .into()
}

/// An arrow that turns from right to down.
pub struct Chevron {
    pub open: f32,
    pub color: Color,
}

impl canvas::Program<Message> for Chevron {
    type State = ();

    fn draw(
        &self,
        (): &(),
        renderer: &Renderer,
        _: &Theme,
        bounds: Rectangle,
        _: mouse::Cursor,
    ) -> Vec<canvas::Geometry> {
        let mut frame = canvas::Frame::new(renderer, bounds.size());
        frame.translate(Vector::new(bounds.width / 2.0, bounds.height / 2.0));
        frame.rotate(self.open * std::f32::consts::FRAC_PI_2);
        let arrow = canvas::Path::new(|path| {
            path.move_to(Point::new(-2.2, -4.4));
            path.line_to(Point::new(2.2, 0.0));
            path.line_to(Point::new(-2.2, 4.4));
        });
        frame.stroke(&arrow, stroke(self.color, 1.7));
        vec![frame.into_geometry()]
    }
}

pub fn stroke(color: Color, width: f32) -> canvas::Stroke<'static> {
    canvas::Stroke {
        line_cap: canvas::LineCap::Round,
        line_join: canvas::LineJoin::Round,
        ..canvas::Stroke::default()
            .with_color(color)
            .with_width(width)
    }
}

/// The circle in front of a to-do. Checking it off fills it from the middle, then draws the tick.
pub struct Check {
    pub done: f32,
    pub glow: f32,
    pub colors: Colors,
}

impl canvas::Program<Message> for Check {
    type State = ();

    fn draw(
        &self,
        (): &(),
        renderer: &Renderer,
        _: &Theme,
        bounds: Rectangle,
        _: mouse::Cursor,
    ) -> Vec<canvas::Geometry> {
        let c = self.colors;
        let mut frame = canvas::Frame::new(renderer, bounds.size());
        let center = frame.center();
        let radius = 9.0;
        frame.stroke(
            &canvas::Path::circle(center, radius),
            stroke(
                mix(mix(c.strong, c.done, self.glow), c.done, self.done * 2.0),
                1.6,
            ),
        );
        let filled = (self.done * 1.8).min(1.0);
        if filled > 0.0 {
            frame.fill(
                &canvas::Path::circle(center, (radius + 0.8) * filled),
                c.done,
            );
        }
        let drawn = ((self.done - 0.4) / 0.6).clamp(0.0, 1.0);
        let tick = if drawn > 0.0 {
            drawn
        } else if self.done == 0.0 {
            self.glow
        } else {
            0.0
        };
        if tick > 0.0 {
            let at = |x, y| center + Vector::new(x, y);
            let (from, corner, to) = (at(-3.8, 0.2), at(-1.1, 2.9), at(4.0, -2.9));
            let between = |a: Point, b: Point, t: f32| a + (b - a) * t.clamp(0.0, 1.0);
            let path = canvas::Path::new(|path| {
                path.move_to(from);
                path.line_to(between(from, corner, tick * 3.0));
                if tick > 1.0 / 3.0 {
                    path.line_to(between(corner, to, (tick - 1.0 / 3.0) * 1.5));
                }
            });
            frame.stroke(
                &path,
                stroke(
                    if self.done > 0.0 {
                        Color::WHITE
                    } else {
                        alpha(c.done, self.glow)
                    },
                    1.9,
                ),
            );
        }
        vec![frame.into_geometry()]
    }
}

pub fn dot(color: Color, size: f32) -> Part<'static> {
    container(space())
        .width(size)
        .height(size)
        .style(Colors::fill(color, size / 2.0))
        .into()
}

/// A month to pick a day from. `month` is any day of the month shown.
pub fn month_picker<'a>(
    month: NaiveDate,
    chosen: Option<NaiveDate>,
    today: NaiveDate,
    week_starts_on: u32,
    c: Colors,
    pick: impl Fn(NaiveDate) -> Message,
    turn: impl Fn(NaiveDate) -> Message,
) -> Part<'a> {
    let first = month.with_day(1).unwrap_or(month);
    let start = start_of_week(first, week_starts_on);
    let small = |icon: text::Text<'a, Theme, Renderer>, to: Option<NaiveDate>| {
        button(icon.size(15).color(c.soft))
            .padding(5)
            .style(c.quiet())
            .on_press_maybe(to.map(&turn))
    };
    let head = row![
        text(t::month(first))
            .size(14)
            .font(MEDIUM)
            .width(Length::Fill),
        small(
            lucide::chevron_left(),
            first.checked_sub_months(Months::new(1))
        ),
        small(
            lucide::chevron_right(),
            first.checked_add_months(Months::new(1))
        ),
    ]
    .align_y(Alignment::Center);
    let names = row((0..7).map(|day| {
        let name: String = t::weekday(shift_days(start, day)).chars().take(2).collect();
        text(name)
            .size(11)
            .color(c.soft)
            .width(Length::Fill)
            .align_x(Alignment::Center)
            .into()
    }));
    let weeks = (0..6).map(|week| {
        row((0..7).map(|weekday| {
            let day = shift_days(start, week * 7 + weekday);
            let is_chosen = chosen == Some(day);
            let color = if is_chosen {
                c.on_action
            } else if day == today {
                c.done
            } else if day.month() == first.month() {
                c.ink
            } else {
                alpha(c.soft, 0.6)
            };
            let number = text(day.day().to_string())
                .size(13)
                .font(if day == today || is_chosen {
                    BOLD
                } else {
                    FONT
                })
                .color(color);
            button(container(number).center(Length::Fill))
                .padding(0)
                .width(Length::Fill)
                .height(27)
                .style(move |theme, status| {
                    let style = c.entry(false)(theme, status);
                    if is_chosen {
                        button::Style {
                            background: Some(c.action.into()),
                            ..style
                        }
                    } else {
                        style
                    }
                })
                .on_press(pick(day))
                .into()
        }))
        .into()
    });
    column![head, names, Column::with_children(weeks)]
        .spacing(4)
        .into()
}

/// The colours to choose from.
pub fn swatches<'a>(chosen: &str, c: Colors, pick: impl Fn(String) -> Message) -> Part<'a> {
    let buttons = theme::SWATCHES.iter().map(|swatch| {
        let color = theme::chosen(swatch, c.strong);
        let is_chosen = swatch.eq_ignore_ascii_case(chosen);
        button(
            container(if is_chosen {
                Part::from(lucide::check().size(15).color(Color::WHITE))
            } else {
                space().into()
            })
            .center(Length::Fill),
        )
        .padding(0)
        .width(28)
        .height(28)
        .style(move |_, status| button::Style {
            background: Some(
                if status == button::Status::Hovered {
                    mix(color, Color::WHITE, 0.2)
                } else {
                    color
                }
                .into(),
            ),
            border: iced::Border {
                radius: 14.0.into(),
                ..Default::default()
            },
            ..Default::default()
        })
        .on_press(pick((*swatch).to_owned()))
        .into()
    });
    row(buttons).spacing(8).into()
}

/// Cuts a text that is too long for its place, with dots at the end.
pub fn shorten(content: &str, size: f32, font: iced::Font, width: f32) -> String {
    use iced::advanced::{
        graphics::text::Paragraph,
        text::{Paragraph as _, Text},
    };
    type Known = HashMap<(String, u32, iced::font::Weight, u32), String>;
    thread_local! {
        // Measuring takes a while, and the calendar draws the same names in every frame
        static KNOWN: RefCell<Known> = RefCell::default();
    }
    let key = (
        content.to_owned(),
        size.to_bits(),
        font.weight,
        width.max(0.0) as u32,
    );
    if let Some(known) = KNOWN.with_borrow(|known| known.get(&key).cloned()) {
        return known;
    }
    let fits = |content: &str| {
        let text = Text {
            content,
            bounds: Size::INFINITE,
            size: size.into(),
            line_height: text::LineHeight::default(),
            font,
            align_x: text::Alignment::Left,
            align_y: alignment::Vertical::Top,
            shaping: text::Shaping::Advanced,
            wrapping: text::Wrapping::None,
        };
        Paragraph::with_text(text).min_width() <= width
    };
    let short = if fits(content) {
        content.to_owned()
    } else {
        let ends: Vec<usize> = content.char_indices().map(|(at, _)| at).collect();
        let cut = |chars: usize| format!("{}…", content[..ends[chars]].trim_end());
        let chars = ends
            .partition_point(|end| *end == 0 || fits(&format!("{}…", content[..*end].trim_end())))
            - 1;
        if chars == 0 {
            String::new()
        } else {
            cut(chars)
        }
    };
    KNOWN.with_borrow_mut(|known| {
        if known.len() > 4000 {
            known.clear();
        }
        known.insert(key, short.clone());
    });
    short
}

/// Scrolls with a thin bar that lies over the content.
pub fn scroll<'a>(content: impl Into<Part<'a>>, c: Colors) -> scrollable::Scrollable<'a, Message> {
    let bar = scrollable::Scrollbar::new()
        .width(8)
        .scroller_width(6)
        .margin(2);
    scrollable(content)
        .direction(scrollable::Direction::Vertical(bar))
        .style(move |theme: &Theme, status| {
            let over = !matches!(status, scrollable::Status::Active { .. });
            let mut style = scrollable::default(theme, status);
            style.vertical_rail.background = None;
            style.vertical_rail.scroller.background =
                alpha(c.strong, if over { 0.6 } else { 0.28 }).into();
            style.vertical_rail.scroller.border = iced::border::rounded(3);
            style
        })
}

pub fn canvas_text(
    content: impl Into<String>,
    position: Point,
    size: f32,
    color: Color,
    font: iced::Font,
) -> canvas::Text {
    canvas::Text {
        content: content.into(),
        position,
        size: size.into(),
        color,
        font,
        align_y: alignment::Vertical::Top,
        shaping: text::Shaping::Advanced,
        ..canvas::Text::default()
    }
}
