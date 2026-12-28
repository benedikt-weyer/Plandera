//! The calendar itself, drawn on canvases: the hours of days, the row above them, and the month.
//!
//! Events can be dragged to another time, stretched at their lower edge, and
//! made by dragging over free time. To-dos from beside the calendar can be
//! let go on a time, on the row above the hours, or on a day of the month.

use std::collections::HashMap;

use chrono::{Datelike, NaiveDate, NaiveTime, TimeDelta, Timelike};
use iced::{
    Color, Point, Rectangle, Renderer, Size, Theme, Vector, alignment, mouse,
    widget::canvas::{self, Action, Event as Input, Frame, Geometry, Path},
};
use plandera_core::{
    calendar::{is_whole_day, side_by_side},
    model::Event,
    recurrence::{
        Time, day_of, end_of_day, from_local, shift_days, shift_time, start_of_day, to_local,
    },
};

use crate::{
    app::Message,
    fx::{Fx, Key},
    parts::{canvas_text, shorten, stroke},
    t,
    theme::{BOLD, Colors, FONT, MEDIUM, alpha, mix},
};

pub const HOUR: f32 = 52.0;
pub const GUTTER: f32 = 56.0;
const DAY_NAMES: f32 = 46.0;
const LINE: f32 = 23.0;
/// Lines of whole-day events before "+2 more".
const MAX_LINES: usize = 4;
const STEP: i64 = 15;
const EDGE: f32 = 7.0;

#[derive(Debug, Clone)]
pub enum Touch {
    /// Shows an event; the number is its place in the shown events.
    Open(usize),
    Create {
        start: Time,
        end: Time,
        all_day: bool,
    },
    Move {
        index: usize,
        start: Time,
        end: Time,
    },
    /// The carried to-do was let go here.
    Plan {
        start: Time,
        all_day: bool,
    },
    Day(NaiveDate),
}

pub struct Shown<'a> {
    pub events: &'a [Event],
    pub first: NaiveDate,
    pub days: usize,
    /// The month that is not greyed out.
    pub month: NaiveDate,
    pub now: Time,
    pub colors: Colors,
    pub calendars: HashMap<&'a str, Color>,
    pub fx: &'a Fx,
    /// Where the events come from: -1 left, 1 right, 0 below.
    pub direction: f32,
    pub editable: bool,
    /// What the to-do that is dragged over the calendar would become.
    pub carried: Option<Event>,
    pub aimed: bool,
}

pub fn key(event: &Event) -> String {
    format!("event {} {:?}", event.id, event.occurrence)
}

fn minutes(time: Time) -> f32 {
    to_local(time).time().num_seconds_from_midnight() as f32 / 60.0
}

pub fn clock(time: Time) -> String {
    to_local(time).format("%H:%M").to_string()
}

fn name(event: &Event) -> &str {
    if event.title.is_empty() {
        t::untitled()
    } else {
        &event.title
    }
}

impl Shown<'_> {
    fn day(&self, column: usize) -> NaiveDate {
        shift_days(self.first, column as i64)
    }

    fn color(&self, event: &Event) -> Color {
        self.calendars
            .get(event.calendar_id.as_str())
            .copied()
            .unwrap_or(self.colors.strong)
    }

    fn glow(&self, event: &Event) -> f32 {
        self.fx.get(&Key::Hover(key(event)))
    }

    /// How far a column has entered, and where it still is. Columns follow each other.
    fn entrance(&self, column: usize, columns: usize) -> (f32, Vector) {
        let progress =
            (self.fx.get(&Key::Grid) * 1.5 - 0.5 * column as f32 / columns as f32).clamp(0.0, 1.0);
        let left = 1.0 - progress;
        let offset = if self.direction == 0.0 {
            Vector::new(0.0, 14.0 * left)
        } else {
            Vector::new(26.0 * self.direction * left, 0.0)
        };
        (progress, offset)
    }

    fn today(&self) -> NaiveDate {
        day_of(self.now)
    }

    fn whole_days_on(&self, day: NaiveDate) -> impl Iterator<Item = (usize, &Event)> {
        let (from, to) = (start_of_day(day), end_of_day(day));
        self.events
            .iter()
            .enumerate()
            .filter(move |(_, event)| is_whole_day(event) && event.start <= to && event.end > from)
    }

    /// Whole-day events in lines: the event, its line, first and last column.
    fn bars(&self) -> Vec<(usize, usize, usize, usize)> {
        let mut busy: Vec<Vec<bool>> = Vec::new();
        let mut bars = Vec::new();
        for (index, event) in self
            .events
            .iter()
            .enumerate()
            .filter(|(_, event)| is_whole_day(event))
        {
            let from = (day_of(event.start) - self.first).num_days().max(0) as usize;
            let last = day_of(event.end - TimeDelta::milliseconds(1)).max(day_of(event.start));
            let to = (last - self.first).num_days().min(self.days as i64 - 1);
            if to < from as i64 {
                continue;
            }
            let to = to as usize;
            let line = (0..)
                .find(|line| {
                    busy.get(*line)
                        .is_none_or(|busy| !busy[from..=to].contains(&true))
                })
                .unwrap_or(0);
            if line == busy.len() {
                busy.push(vec![false; self.days]);
            }
            busy[line][from..=to].fill(true);
            bars.push((index, line, from, to));
        }
        bars
    }

    pub fn header_height(&self) -> f32 {
        let lines = self.bars().iter().map(|bar| bar.1 + 1).max().unwrap_or(0);
        DAY_NAMES + LINE * lines.min(MAX_LINES) as f32 + 8.0
    }

    /// While a to-do is carried, the calendar only waits for where it is let go.
    fn plan(input: &Input, landing: Option<(Time, bool)>) -> Option<Action<Message>> {
        let Input::Mouse(mouse::Event::ButtonReleased(mouse::Button::Left)) = input else {
            return None;
        };
        let (start, all_day) = landing?;
        Some(Action::publish(Message::Touch(Touch::Plan { start, all_day })).and_capture())
    }

    /// Marks where a carried to-do would land.
    fn target(&self, frame: &mut Frame, bounds: Rectangle) {
        let shape = Path::rounded_rectangle(bounds.position(), bounds.size(), 7.0.into());
        frame.fill(&shape, alpha(self.colors.done, 0.14));
        frame.stroke(&shape, stroke(self.colors.done, 1.5));
    }

    fn pill(&self, frame: &mut Frame, bounds: Rectangle, event: &Event, shown: f32, time: bool) {
        let c = self.colors;
        let (color, glow) = (self.color(event), self.glow(event));
        let wash = alpha(color, if c.dark { 0.25 } else { 0.15 } + 0.13 * glow);
        frame.fill(
            &Path::rounded_rectangle(bounds.position(), bounds.size(), 5.0.into()),
            alpha(wash, shown),
        );
        let bar = Size::new(3.0 + 1.5 * glow, bounds.height);
        frame.fill(
            &Path::rounded_rectangle(bounds.position(), bar, 2.0.into()),
            alpha(color, shown),
        );
        let text = if time {
            format!("{} {}", clock(event.start), name(event))
        } else {
            name(event).to_owned()
        };
        let at = Point::new(bounds.x + 8.0, bounds.y + (bounds.height - 16.0) / 2.0);
        frame.fill_text(canvas_text(
            shorten(&text, 12.5, FONT, bounds.width - 12.0),
            at,
            12.5,
            alpha(c.ink, shown),
            FONT,
        ));
    }
}

/// An event, or the part of it on one day, as drawn.
struct Piece {
    index: usize,
    column: usize,
    bounds: Rectangle,
    /// Only the last day of an event has the edge to stretch.
    last: bool,
}

pub struct Hours<'a>(pub Shown<'a>);

impl Hours<'_> {
    fn column_width(&self, width: f32) -> f32 {
        (width - GUTTER) / self.0.days as f32
    }

    fn pieces(&self, width: f32) -> Vec<Piece> {
        let column_width = self.column_width(width);
        let mut pieces = Vec::new();
        for column in 0..self.0.days {
            let day = self.0.day(column);
            let (from, to) = (start_of_day(day), end_of_day(day));
            let on_day: Vec<(usize, &Event, f32, f32)> = self
                .0
                .events
                .iter()
                .enumerate()
                .filter(|(_, event)| {
                    !is_whole_day(event)
                        && event.start <= to
                        && (event.end > from || event.start >= from)
                })
                .map(|(index, event)| {
                    let top = if event.start < from {
                        0.0
                    } else {
                        minutes(event.start)
                    };
                    let bottom = if event.end > to {
                        24.0 * 60.0
                    } else {
                        minutes(event.end)
                    };
                    (
                        index,
                        event,
                        top.min(24.0 * 60.0 - 20.0),
                        bottom.max(top + 20.0),
                    )
                })
                .collect();
            let left = GUTTER + column as f32 * column_width;
            let mut add =
                |index: usize, event: &Event, top: f32, bottom: f32, x: f32, width: f32| {
                    let bounds = Rectangle {
                        x: left + x,
                        y: top * HOUR / 60.0 + 1.0,
                        width,
                        height: (bottom - top) * HOUR / 60.0 - 2.0,
                    };
                    pieces.push(Piece {
                        index,
                        column,
                        bounds,
                        last: event.end <= to,
                    });
                };
            // Groups lie behind what is in them
            for (index, event, top, bottom) in on_day.iter().filter(|(_, event, ..)| event.is_group)
            {
                add(*index, event, *top, *bottom, 2.0, column_width - 8.0);
            }
            let single: Vec<_> = on_day
                .iter()
                .filter(|(_, event, ..)| !event.is_group)
                .collect();
            let spans: Vec<(i64, i64)> = single
                .iter()
                .map(|(_, _, top, bottom)| (*top as i64, *bottom as i64))
                .collect();
            for ((index, event, top, bottom), place) in single.into_iter().zip(side_by_side(&spans))
            {
                let inset = if event.group_id.is_some() { 8.0 } else { 3.0 };
                let unit = (column_width - 6.0 - 2.0 * inset + 3.0) / place.columns as f32;
                add(
                    *index,
                    event,
                    *top,
                    *bottom,
                    inset + unit * place.column as f32,
                    unit * place.span as f32 - 2.0,
                );
            }
        }
        pieces
    }

    fn at(&self, position: Point, width: f32) -> (usize, i64) {
        let column = ((position.x - GUTTER) / self.column_width(width))
            .clamp(0.0, self.0.days as f32 - 1.0) as usize;
        (
            column,
            (position.y / HOUR * 60.0).clamp(0.0, 24.0 * 60.0) as i64,
        )
    }

    fn hit(&self, position: Point, width: f32) -> Option<Piece> {
        self.pieces(width)
            .into_iter()
            .rev()
            .find(|piece| piece.bounds.contains(position))
    }

    fn time(&self, column: usize, minutes: i64) -> Time {
        let day = start_of_day(self.0.day(column));
        if minutes >= 24 * 60 {
            return end_of_day(self.0.day(column));
        }
        let time = NaiveTime::from_num_seconds_from_midnight_opt(minutes.max(0) as u32 * 60, 0)
            .unwrap_or_default();
        from_local(day_of(day).and_time(time))
    }

    /// Where a carried to-do would start: at the quarter of an hour under the pointer.
    fn landing(&self, bounds: Rectangle, cursor: mouse::Cursor) -> Option<Time> {
        let position = cursor
            .position_in(bounds)
            .filter(|position| position.x >= GUTTER)?;
        let (column, minute) = self.at(position, bounds.width);
        Some(self.time(column, minute.min(24 * 60 - STEP) / STEP * STEP))
    }

    /// Where the dragged thing is now.
    fn dragged(&self, drag: &Drag, position: Point, width: f32) -> (Time, Time) {
        let (column, minute) = self.at(position, width);
        let snapped = |minutes: i64| (minutes as f64 / STEP as f64).round() as i64 * STEP;
        match drag.kind {
            Kind::New => {
                let from = drag.minute / STEP * STEP;
                let to = snapped(minute);
                let (from, to) = if to > from {
                    (from, to.max(from + STEP))
                } else {
                    (to.min(from), from + STEP)
                };
                (self.time(drag.column, from), self.time(drag.column, to))
            }
            Kind::Move(index) => {
                let event = &self.0.events[index];
                let days = column as i64 - drag.column as i64;
                let start = shift_time(event.start, days)
                    + TimeDelta::minutes(snapped(minute - drag.minute));
                (start, start + (event.end - event.start))
            }
            Kind::Stretch(index) => {
                let event = &self.0.events[index];
                let end = self.time(column.max(drag.column), snapped(minute));
                (event.start, end.max(event.start + TimeDelta::minutes(STEP)))
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    New,
    Move(usize),
    Stretch(usize),
}

#[derive(Debug, Clone, Copy)]
struct Drag {
    kind: Kind,
    from: Point,
    column: usize,
    minute: i64,
    /// A press that hardly moves is a click.
    moved: bool,
}

#[derive(Debug, Default)]
pub struct Pointer {
    hovered: Option<String>,
    drag: Option<Drag>,
}

impl Pointer {
    /// Tells the app when the pointer reaches or leaves an event.
    fn hover(&mut self, now: Option<String>) -> Option<Action<Message>> {
        if self.hovered == now {
            return None;
        }
        let before = std::mem::replace(&mut self.hovered, now.clone());
        Some(Action::publish(Message::HoverMoved(before, now)))
    }
}

impl canvas::Program<Message> for Hours<'_> {
    type State = Pointer;

    fn update(
        &self,
        state: &mut Pointer,
        input: &Input,
        bounds: Rectangle,
        cursor: mouse::Cursor,
    ) -> Option<Action<Message>> {
        if self.0.carried.is_some() {
            let landing = self.landing(bounds, cursor);
            return match input {
                Input::Mouse(mouse::Event::CursorMoved { .. })
                    if landing.is_some() != self.0.aimed =>
                {
                    Some(Action::publish(Message::Aim(landing.is_some())))
                }
                Input::Mouse(mouse::Event::ButtonReleased(mouse::Button::Left))
                    if landing.is_none() =>
                {
                    Some(Action::publish(Message::Carry(None)))
                }
                input => Shown::plan(input, landing.map(|start| (start, false))),
            };
        }
        let Input::Mouse(input) = input else {
            return None;
        };
        match input {
            mouse::Event::ButtonPressed(mouse::Button::Left) => {
                let position = cursor
                    .position_in(bounds)
                    .filter(|position| position.x >= GUTTER)?;
                let (column, minute) = self.at(position, bounds.width);
                let kind = match self.hit(position, bounds.width) {
                    Some(piece)
                        if piece.last
                            && position.y > piece.bounds.y + piece.bounds.height - EDGE =>
                    {
                        Kind::Stretch(piece.index)
                    }
                    Some(piece) => Kind::Move(piece.index),
                    None => Kind::New,
                };
                state.drag = Some(Drag {
                    kind,
                    from: position,
                    column,
                    minute,
                    moved: false,
                });
                Some(Action::capture())
            }
            mouse::Event::CursorMoved { .. } => {
                if let Some(drag) = &mut state.drag {
                    let position = cursor.position_from(bounds.position())?;
                    drag.moved |= self.0.editable && position.distance(drag.from) > 5.0;
                    return Some(Action::request_redraw().and_capture());
                }
                let hit = cursor
                    .position_in(bounds)
                    .and_then(|position| self.hit(position, bounds.width));
                state.hover(hit.map(|piece| key(&self.0.events[piece.index])))
            }
            mouse::Event::ButtonReleased(mouse::Button::Left) => {
                let drag = state.drag.take()?;
                let touch = match (drag.kind, drag.moved) {
                    (Kind::New, false) => {
                        let start = self.time(drag.column, drag.minute / 30 * 30);
                        Touch::Create {
                            start,
                            end: start + TimeDelta::hours(1),
                            all_day: false,
                        }
                    }
                    (Kind::Move(index) | Kind::Stretch(index), false) => Touch::Open(index),
                    (kind, true) => {
                        let (start, end) = self.dragged(
                            &drag,
                            cursor.position_from(bounds.position())?,
                            bounds.width,
                        );
                        match kind {
                            Kind::New => Touch::Create {
                                start,
                                end,
                                all_day: false,
                            },
                            Kind::Move(index) | Kind::Stretch(index) => {
                                Touch::Move { index, start, end }
                            }
                        }
                    }
                };
                Some(Action::publish(Message::Touch(touch)).and_capture())
            }
            _ => None,
        }
    }

    fn draw(
        &self,
        state: &Pointer,
        renderer: &Renderer,
        _: &Theme,
        bounds: Rectangle,
        cursor: mouse::Cursor,
    ) -> Vec<Geometry> {
        let c = self.0.colors;
        let column_width = self.column_width(bounds.width);
        let mut back = Frame::new(renderer, bounds.size());
        if let Some(column) =
            (0..self.0.days).find(|column| self.0.days > 1 && self.0.day(*column) == self.0.today())
        {
            let at = Point::new(GUTTER + column as f32 * column_width, 0.0);
            back.fill_rectangle(
                at,
                Size::new(column_width, bounds.height),
                alpha(c.done, if c.dark { 0.07 } else { 0.045 }),
            );
        }
        for hour in 0..24 {
            let y = hour as f32 * HOUR;
            if hour > 0 {
                back.fill_rectangle(
                    Point::new(GUTTER - 6.0, y),
                    Size::new(bounds.width - GUTTER + 6.0, 1.0),
                    c.line,
                );
                back.fill_text(canvas::Text {
                    align_x: alignment::Horizontal::Right.into(),
                    align_y: alignment::Vertical::Center,
                    ..canvas_text(
                        format!("{hour}:00"),
                        Point::new(GUTTER - 12.0, y),
                        12.0,
                        c.soft,
                        FONT,
                    )
                });
            }
        }
        for column in 0..self.0.days {
            back.fill_rectangle(
                Point::new(GUTTER + column as f32 * column_width, 0.0),
                Size::new(1.0, bounds.height),
                c.line,
            );
        }

        let moving = state
            .drag
            .filter(|drag| drag.moved)
            .zip(cursor.position_from(bounds.position()));
        let is_dragged = |index| {
            moving.is_some_and(|(drag, _)| matches!(drag.kind, Kind::Move(moved) | Kind::Stretch(moved) if moved == index))
        };
        let mut front = Frame::new(renderer, bounds.size());
        for piece in self.pieces(bounds.width) {
            let event = &self.0.events[piece.index];
            let (shown, offset) = self.0.entrance(piece.column, self.0.days);
            if shown > 0.0 {
                let shown = if is_dragged(piece.index) { 0.35 } else { shown };
                block(
                    &mut front,
                    &self.0,
                    event,
                    piece.bounds + offset,
                    shown,
                    (event.start, event.end),
                );
            }
        }
        if let Some(column) = (0..self.0.days).find(|column| self.0.day(*column) == self.0.today())
        {
            let (x, y) = (
                GUTTER + column as f32 * column_width,
                minutes(self.0.now) * HOUR / 60.0,
            );
            front.fill_rectangle(Point::new(x, y - 1.0), Size::new(column_width, 2.0), c.done);
            front.fill(&Path::circle(Point::new(x, y), 5.0), c.done);
        }

        let mut top = Frame::new(renderer, bounds.size());
        if let Some((event, start)) = self.0.carried.as_ref().zip(self.landing(bounds, cursor)) {
            let end = start + (event.end - event.start);
            let column = (day_of(start) - self.0.first).num_days() as f32;
            let y = minutes(start) * HOUR / 60.0 + 1.0;
            let height = (end - start).num_minutes().max(20) as f32 * HOUR / 60.0 - 2.0;
            let ghost = Rectangle {
                x: GUTTER + column * column_width + 3.0,
                y,
                width: column_width - 8.0,
                height: height.min(bounds.height - y),
            };
            let shape = Path::rounded_rectangle(ghost.position(), ghost.size(), 7.0.into());
            top.fill(&shape, c.surface);
            block(&mut top, &self.0, event, ghost, 1.0, (start, end));
            top.stroke(&shape, stroke(c.done, 1.5));
        }
        if let Some((drag, position)) = moving {
            let (start, end) = self.dragged(&drag, position, bounds.width);
            let column = (day_of(start) - self.0.first)
                .num_days()
                .clamp(0, self.0.days as i64 - 1) as f32;
            let height = (end - start).num_minutes() as f32 * HOUR / 60.0;
            let ghost = Rectangle {
                x: GUTTER + column * column_width + 3.0,
                y: minutes(start) * HOUR / 60.0 + 1.0,
                width: column_width - 8.0,
                height: height - 2.0,
            };
            match drag.kind {
                Kind::New => {
                    let shape = Path::rounded_rectangle(ghost.position(), ghost.size(), 7.0.into());
                    top.fill(&shape, alpha(c.done, 0.18));
                    top.stroke(&shape, stroke(c.done, 1.5));
                    top.fill_text(canvas_text(
                        format!("{} – {}", clock(start), clock(end)),
                        ghost.position() + Vector::new(8.0, 5.0),
                        12.5,
                        c.ink,
                        MEDIUM,
                    ));
                }
                Kind::Move(index) | Kind::Stretch(index) => {
                    let event = &self.0.events[index];
                    top.fill(
                        &Path::rounded_rectangle(
                            ghost.position() + Vector::new(0.0, 3.0),
                            ghost.size(),
                            7.0.into(),
                        ),
                        alpha(Color::BLACK, 0.12),
                    );
                    top.fill(
                        &Path::rounded_rectangle(ghost.position(), ghost.size(), 7.0.into()),
                        c.surface,
                    );
                    block(&mut top, &self.0, event, ghost, 1.0, (start, end));
                }
            }
        }
        vec![
            back.into_geometry(),
            front.into_geometry(),
            top.into_geometry(),
        ]
    }

    fn mouse_interaction(
        &self,
        state: &Pointer,
        bounds: Rectangle,
        cursor: mouse::Cursor,
    ) -> mouse::Interaction {
        if self.0.carried.is_some() {
            return mouse::Interaction::Grabbing;
        }
        if let Some(drag) = state.drag.filter(|drag| drag.moved) {
            return match drag.kind {
                Kind::Move(_) => mouse::Interaction::Grabbing,
                _ => mouse::Interaction::ResizingVertically,
            };
        }
        let Some(position) = cursor.position_in(bounds) else {
            return mouse::Interaction::default();
        };
        match self.hit(position, bounds.width) {
            Some(piece)
                if self.0.editable
                    && piece.last
                    && position.y > piece.bounds.y + piece.bounds.height - EDGE =>
            {
                mouse::Interaction::ResizingVertically
            }
            Some(_) => mouse::Interaction::Pointer,
            None => mouse::Interaction::default(),
        }
    }
}

/// An event among the hours.
fn block(
    frame: &mut Frame,
    on: &Shown<'_>,
    event: &Event,
    bounds: Rectangle,
    shown: f32,
    (start, end): (Time, Time),
) {
    let c = on.colors;
    let (color, glow) = (on.color(event), on.glow(event));
    let shape = Path::rounded_rectangle(bounds.position(), bounds.size(), 7.0.into());
    if event.is_group {
        frame.fill(&shape, alpha(color, (0.05 + 0.05 * glow) * shown));
        frame.stroke(
            &shape,
            stroke(alpha(color, (0.5 + 0.4 * glow) * shown), 1.2),
        );
        let name = shorten(name(event), 11.5, MEDIUM, bounds.width - 14.0);
        frame.fill_text(canvas_text(
            name,
            bounds.position() + Vector::new(8.0, 3.0),
            11.5,
            alpha(c.soft, shown),
            MEDIUM,
        ));
        return;
    }
    // The page behind must not shine through where events lie over lines
    let wash = mix(
        c.surface,
        color,
        if c.dark { 0.28 } else { 0.16 } + 0.12 * glow,
    );
    frame.fill(&shape, alpha(wash, shown));
    let bar = Size::new(3.5 + 1.5 * glow, bounds.height);
    frame.fill(
        &Path::rounded_rectangle(bounds.position(), bar, 3.0.into()),
        alpha(color, shown),
    );

    let room = bounds.height;
    let left = bounds.x + 10.0;
    let times = if room > 52.0 {
        format!("{} – {}", clock(start), clock(end))
    } else {
        clock(start)
    };
    let width = bounds.width - 15.0;
    let mut texts = Vec::new();
    if room < 36.0 {
        // The time only where the whole name leaves room for it
        let both = format!("{}, {}", name(event), clock(start));
        let line = if shorten(&both, 12.0, MEDIUM, width) == both {
            both
        } else {
            shorten(name(event), 12.0, MEDIUM, width)
        };
        texts.push(canvas_text(
            line,
            Point::new(left, bounds.y + (room - 16.0) / 2.0),
            12.0,
            alpha(c.ink, shown),
            MEDIUM,
        ));
    } else {
        // Long names take a second line where there is one
        let lines = if room > 66.0 {
            two_lines(name(event), width)
        } else {
            vec![shorten(name(event), 13.0, MEDIUM, width)]
        };
        let mut y = bounds.y + 5.0;
        for line in lines {
            texts.push(canvas_text(
                line,
                Point::new(left, y),
                13.0,
                alpha(c.ink, shown),
                MEDIUM,
            ));
            y += 16.5;
        }
        y += 1.0;
        for line in [&times, &event.location] {
            if !line.is_empty() && y + 14.0 <= bounds.y + room {
                texts.push(canvas_text(
                    shorten(line, 12.0, FONT, width),
                    Point::new(left, y),
                    12.0,
                    alpha(c.soft, shown),
                    FONT,
                ));
            }
            y += 15.5;
        }
    }
    texts.into_iter().for_each(|text| frame.fill_text(text));
}

/// Breaks a name between words into at most two lines.
fn two_lines(name: &str, width: f32) -> Vec<String> {
    let fits = |text: &str| shorten(text, 13.0, MEDIUM, width) == text;
    let mut at = name.len();
    while !fits(name[..at].trim_end()) {
        match name[..at].trim_end().rfind(' ') {
            Some(space) => at = space,
            None => return vec![shorten(name, 13.0, MEDIUM, width)],
        }
    }
    let rest = name[at..].trim_start();
    let first = name[..at].trim_end().to_owned();
    if rest.is_empty() {
        vec![first]
    } else {
        vec![first, shorten(rest, 13.0, MEDIUM, width)]
    }
}

/// Day names, dates and whole-day events above the hours.
pub struct Header<'a>(pub Shown<'a>);

impl Header<'_> {
    fn column_at(&self, bounds: Rectangle, cursor: mouse::Cursor) -> Option<usize> {
        let position = cursor
            .position_in(bounds)
            .filter(|position| position.x >= GUTTER)?;
        let share = (position.x - GUTTER) / (bounds.width - GUTTER);
        Some(((share * self.0.days as f32) as usize).min(self.0.days - 1))
    }

    fn bars(&self, width: f32) -> Vec<(usize, usize, Rectangle)> {
        let column_width = (width - GUTTER) / self.0.days as f32;
        let bars = self.0.bars().into_iter().filter(|bar| bar.1 < MAX_LINES);
        bars.map(|(index, line, from, to)| {
            let x = GUTTER + from as f32 * column_width + 3.0;
            let width = (to - from + 1) as f32 * column_width - 6.0;
            (
                index,
                from,
                Rectangle {
                    x,
                    y: DAY_NAMES + line as f32 * LINE,
                    width,
                    height: LINE - 3.0,
                },
            )
        })
        .collect()
    }
}

impl canvas::Program<Message> for Header<'_> {
    type State = Pointer;

    fn update(
        &self,
        state: &mut Pointer,
        input: &Input,
        bounds: Rectangle,
        cursor: mouse::Cursor,
    ) -> Option<Action<Message>> {
        if self.0.carried.is_some() {
            let column = self.column_at(bounds, cursor);
            return Shown::plan(
                input,
                column.map(|column| (start_of_day(self.0.day(column)), true)),
            );
        }
        let position = cursor.position_in(bounds);
        let hit = position.and_then(|position| {
            self.bars(bounds.width)
                .into_iter()
                .find(|bar| bar.2.contains(position))
        });
        match input {
            Input::Mouse(mouse::Event::CursorMoved { .. }) => {
                state.hover(hit.map(|bar| key(&self.0.events[bar.0])))
            }
            Input::Mouse(mouse::Event::ButtonPressed(mouse::Button::Left)) => {
                let position = position.filter(|position| position.x >= GUTTER)?;
                let day = self.0.day(
                    ((position.x - GUTTER) / (bounds.width - GUTTER) * self.0.days as f32) as usize,
                );
                let touch = match hit {
                    Some(bar) => Touch::Open(bar.0),
                    None if position.y < DAY_NAMES => Touch::Day(day),
                    None => Touch::Create {
                        start: start_of_day(day),
                        end: end_of_day(day),
                        all_day: true,
                    },
                };
                Some(Action::publish(Message::Touch(touch)).and_capture())
            }
            _ => None,
        }
    }

    fn draw(
        &self,
        _: &Pointer,
        renderer: &Renderer,
        _: &Theme,
        bounds: Rectangle,
        cursor: mouse::Cursor,
    ) -> Vec<Geometry> {
        let c = self.0.colors;
        let mut frame = Frame::new(renderer, bounds.size());
        let column_width = (bounds.width - GUTTER) / self.0.days as f32;
        if self.0.carried.is_some()
            && let Some(column) = self.column_at(bounds, cursor)
        {
            let place = Rectangle {
                x: GUTTER + column as f32 * column_width + 3.0,
                y: 3.0,
                width: column_width - 6.0,
                height: bounds.height - 7.0,
            };
            self.0.target(&mut frame, place);
        }
        for column in 0..self.0.days {
            let day = self.0.day(column);
            let is_today = day == self.0.today();
            let middle = GUTTER + (column as f32 + 0.5) * column_width;
            let centered = |text: canvas::Text| canvas::Text {
                align_x: alignment::Horizontal::Center.into(),
                align_y: alignment::Vertical::Center,
                ..text
            };
            if is_today {
                frame.fill(&Path::circle(Point::new(middle + 14.0, 22.0), 14.5), c.done);
            }
            let color = if is_today { Color::WHITE } else { c.ink };
            frame.fill_text(centered(canvas_text(
                t::weekday(day),
                Point::new(middle - 13.0, 22.0),
                13.0,
                if is_today { c.done } else { c.soft },
                MEDIUM,
            )));
            frame.fill_text(centered(canvas_text(
                day.day().to_string(),
                Point::new(middle + 14.0, 22.0),
                16.0,
                color,
                BOLD,
            )));
        }
        for (index, column, bounds) in self.bars(bounds.width) {
            let (shown, offset) = self.0.entrance(column, self.0.days);
            self.0.pill(
                &mut frame,
                bounds + offset,
                &self.0.events[index],
                shown,
                false,
            );
        }
        frame.fill_rectangle(
            Point::new(0.0, bounds.height - 1.0),
            Size::new(bounds.width, 1.0),
            c.line,
        );
        vec![frame.into_geometry()]
    }

    fn mouse_interaction(
        &self,
        _: &Pointer,
        bounds: Rectangle,
        cursor: mouse::Cursor,
    ) -> mouse::Interaction {
        if self.0.carried.is_some() {
            return mouse::Interaction::Grabbing;
        }
        match cursor.position_in(bounds) {
            Some(position)
                if position.x >= GUTTER
                    && (position.y < DAY_NAMES
                        || self
                            .bars(bounds.width)
                            .iter()
                            .any(|bar| bar.2.contains(position))) =>
            {
                mouse::Interaction::Pointer
            }
            _ => mouse::Interaction::default(),
        }
    }
}

/// Six weeks.
pub struct Month<'a>(pub Shown<'a>);

const MONTH_NAMES: f32 = 30.0;

impl Month<'_> {
    fn cell(&self, index: usize, size: Size) -> Rectangle {
        let (width, height) = (size.width / 7.0, (size.height - MONTH_NAMES) / 6.0);
        Rectangle {
            x: (index % 7) as f32 * width,
            y: MONTH_NAMES + (index / 7) as f32 * height,
            width,
            height,
        }
    }

    /// The events of a day with their places, and how many have none.
    fn chips(&self, index: usize, size: Size) -> (Vec<(usize, Rectangle)>, usize) {
        let cell = self.cell(index, size);
        let day = self.0.day(index);
        let (from, to) = (start_of_day(day), end_of_day(day));
        let timed = self.0.events.iter().enumerate().filter(|(_, event)| {
            !is_whole_day(event)
                && !event.is_group
                && event.start <= to
                && (event.end > from || event.start >= from)
        });
        let events: Vec<usize> = self
            .0
            .whole_days_on(day)
            .chain(timed)
            .map(|(index, _)| index)
            .collect();
        let room = ((cell.height - 32.0) / LINE).max(0.0) as usize;
        let shown = if events.len() > room {
            room.saturating_sub(1)
        } else {
            events.len()
        };
        let place = |line: usize| Rectangle {
            x: cell.x + 4.0,
            y: cell.y + 30.0 + line as f32 * LINE,
            width: cell.width - 8.0,
            height: LINE - 3.0,
        };
        (
            events[..shown]
                .iter()
                .enumerate()
                .map(|(line, index)| (*index, place(line)))
                .collect(),
            events.len() - shown,
        )
    }

    fn index_at(&self, position: Point, size: Size) -> Option<usize> {
        (0..42).find(|index| self.cell(*index, size).contains(position))
    }

    /// Where something new starts that has a day but no time.
    fn morning(&self, index: usize) -> Option<Time> {
        Some(from_local(self.0.day(index).and_hms_opt(9, 0, 0)?))
    }
}

impl canvas::Program<Message> for Month<'_> {
    type State = Pointer;

    fn update(
        &self,
        state: &mut Pointer,
        input: &Input,
        bounds: Rectangle,
        cursor: mouse::Cursor,
    ) -> Option<Action<Message>> {
        let position = cursor.position_in(bounds);
        let index = position.and_then(|position| self.index_at(position, bounds.size()));
        if self.0.carried.is_some() {
            let landing = index.and_then(|index| self.morning(index));
            return match input {
                Input::Mouse(mouse::Event::ButtonReleased(mouse::Button::Left))
                    if landing.is_none() =>
                {
                    Some(Action::publish(Message::Carry(None)))
                }
                input => Shown::plan(input, landing.map(|start| (start, false))),
            };
        }
        let Input::Mouse(input) = input else {
            return None;
        };
        let hit = position.zip(index).and_then(|(position, index)| {
            self.chips(index, bounds.size())
                .0
                .into_iter()
                .find(|chip| chip.1.contains(position))
        });
        match input {
            mouse::Event::CursorMoved { .. } => {
                state.hover(hit.map(|chip| key(&self.0.events[chip.0])))
            }
            mouse::Event::ButtonPressed(mouse::Button::Left) => {
                let (position, index) = position.zip(index)?;
                let day = self.0.day(index);
                let cell = self.cell(index, bounds.size());
                let (chips, left_out) = self.chips(index, bounds.size());
                let below = cell.y + 30.0 + chips.len() as f32 * LINE;
                let touch = match hit {
                    Some(chip) => Touch::Open(chip.0),
                    None if position.y < cell.y + 28.0 || (left_out > 0 && position.y >= below) => {
                        Touch::Day(day)
                    }
                    None => {
                        let start = self.morning(index)?;
                        Touch::Create {
                            start,
                            end: start + TimeDelta::hours(1),
                            all_day: false,
                        }
                    }
                };
                Some(Action::publish(Message::Touch(touch)).and_capture())
            }
            _ => None,
        }
    }

    fn draw(
        &self,
        _: &Pointer,
        renderer: &Renderer,
        _: &Theme,
        bounds: Rectangle,
        cursor: mouse::Cursor,
    ) -> Vec<Geometry> {
        let c = self.0.colors;
        let mut frame = Frame::new(renderer, bounds.size());
        for index in 0..42 {
            let day = self.0.day(index);
            let cell = self.cell(index, bounds.size());
            if index < 7 {
                let at = Point::new(cell.x + 10.0, 7.0);
                frame.fill_text(canvas_text(t::weekday(day), at, 12.5, c.soft, MEDIUM));
            }
            let in_month = day.month() == self.0.month.month();
            if !in_month {
                frame.fill_rectangle(cell.position(), cell.size(), alpha(c.page, 0.6));
            }
            frame.fill_rectangle(cell.position(), Size::new(cell.width, 1.0), c.line);
            if index % 7 > 0 {
                frame.fill_rectangle(cell.position(), Size::new(1.0, cell.height), c.line);
            }
            let is_today = day == self.0.today();
            if is_today {
                frame.fill(
                    &Path::circle(Point::new(cell.x + 17.0, cell.y + 16.0), 11.5),
                    c.done,
                );
            }
            let color = if is_today {
                Color::WHITE
            } else if in_month {
                c.ink
            } else {
                alpha(c.soft, 0.7)
            };
            frame.fill_text(canvas::Text {
                align_x: alignment::Horizontal::Center.into(),
                align_y: alignment::Vertical::Center,
                ..canvas_text(
                    day.day().to_string(),
                    Point::new(cell.x + 17.0, cell.y + 16.0),
                    13.0,
                    color,
                    if is_today { BOLD } else { MEDIUM },
                )
            });
            let (shown, offset) = self.0.entrance(index % 7, 7);
            let (chips, left_out) = self.chips(index, bounds.size());
            let below = cell.y + 32.0 + chips.len() as f32 * LINE;
            for (index, bounds) in chips {
                let event = &self.0.events[index];
                self.0.pill(
                    &mut frame,
                    bounds + offset,
                    event,
                    shown * if in_month { 1.0 } else { 0.55 },
                    !is_whole_day(event),
                );
            }
            if left_out > 0 {
                let more = t::fill(t::more(), "count", left_out);
                frame.fill_text(canvas_text(
                    more,
                    Point::new(cell.x + 12.0, below),
                    12.0,
                    alpha(c.soft, shown),
                    MEDIUM,
                ));
            }
        }
        if self.0.carried.is_some()
            && let Some(index) = cursor
                .position_in(bounds)
                .and_then(|position| self.index_at(position, bounds.size()))
        {
            self.0
                .target(&mut frame, self.cell(index, bounds.size()).shrink(2.0));
        }
        vec![frame.into_geometry()]
    }

    fn mouse_interaction(
        &self,
        _: &Pointer,
        bounds: Rectangle,
        cursor: mouse::Cursor,
    ) -> mouse::Interaction {
        if self.0.carried.is_some() {
            return mouse::Interaction::Grabbing;
        }
        let hit = cursor.position_in(bounds).and_then(|position| {
            let index = self.index_at(position, bounds.size())?;
            let on_number = position.y < self.cell(index, bounds.size()).y + 28.0;
            (on_number
                || self
                    .chips(index, bounds.size())
                    .0
                    .iter()
                    .any(|chip| chip.1.contains(position)))
            .then_some(())
        });
        if hit.is_some() {
            mouse::Interaction::Pointer
        } else {
            mouse::Interaction::default()
        }
    }
}
