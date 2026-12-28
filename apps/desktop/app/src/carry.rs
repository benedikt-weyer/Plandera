//! A to-do that can be picked up and carried into the calendar.
//!
//! A press that hardly moves is a click. The calendar draws where the to-do
//! would land; everywhere else its name follows the pointer.

use iced::{
    Event, Length, Point, Rectangle, Renderer, Size, Theme, Vector,
    advanced::{
        Clipboard, Layout, Renderer as _, Shell, Widget, layout, overlay, renderer,
        text::{self, Renderer as _},
        widget::{Operation, Tree, tree},
    },
    alignment, border, mouse,
};

use crate::{
    app::Message,
    parts::{Part, shorten},
    theme::{Colors, MEDIUM, alpha},
};

const CARD: Size = Size::new(230.0, 36.0);

pub struct Carry<'a> {
    pub content: Part<'a>,
    pub name: String,
    pub colors: Colors,
    /// Whether the name follows the pointer.
    pub shown: bool,
    /// Sent when it is picked up; none if it cannot be.
    pub carry: Option<Message>,
    pub click: Message,
}

#[derive(Default)]
struct State {
    pressed: Option<Point>,
    /// Where the pointer is in the window, while it is carried.
    at: Option<Point>,
}

impl Widget<Message, Theme, Renderer> for Carry<'_> {
    fn tag(&self) -> tree::Tag {
        tree::Tag::of::<State>()
    }

    fn state(&self) -> tree::State {
        tree::State::new(State::default())
    }

    fn children(&self) -> Vec<Tree> {
        vec![Tree::new(&self.content)]
    }

    fn diff(&self, tree: &mut Tree) {
        tree.diff_children(std::slice::from_ref(&self.content));
    }

    fn size(&self) -> Size<Length> {
        self.content.as_widget().size()
    }

    fn layout(
        &mut self,
        tree: &mut Tree,
        renderer: &Renderer,
        limits: &layout::Limits,
    ) -> layout::Node {
        self.content
            .as_widget_mut()
            .layout(&mut tree.children[0], renderer, limits)
    }

    fn operate(
        &mut self,
        tree: &mut Tree,
        layout: Layout<'_>,
        renderer: &Renderer,
        operation: &mut dyn Operation,
    ) {
        self.content
            .as_widget_mut()
            .operate(&mut tree.children[0], layout, renderer, operation);
    }

    fn update(
        &mut self,
        tree: &mut Tree,
        event: &Event,
        layout: Layout<'_>,
        cursor: mouse::Cursor,
        renderer: &Renderer,
        clipboard: &mut dyn Clipboard,
        shell: &mut Shell<'_, Message>,
        viewport: &Rectangle,
    ) {
        self.content.as_widget_mut().update(
            &mut tree.children[0],
            event,
            layout,
            cursor,
            renderer,
            clipboard,
            shell,
            viewport,
        );
        let state = tree.state.downcast_mut::<State>();
        match event {
            // What was pressed on the to-do, like its tick, takes the press for itself
            Event::Mouse(mouse::Event::ButtonPressed(mouse::Button::Left))
                if !shell.is_event_captured() =>
            {
                if let Some(position) = cursor.position_over(layout.bounds()) {
                    state.pressed = Some(position);
                    state.at = None;
                    shell.capture_event();
                }
            }
            Event::Mouse(mouse::Event::CursorMoved { position }) => {
                let Some(from) = state.pressed else { return };
                if state.at.is_none()
                    && let Some(carry) = &self.carry
                    && cursor
                        .land()
                        .position()
                        .is_some_and(|now| now.distance(from) > 5.0)
                {
                    shell.publish(carry.clone());
                    state.at = Some(*position);
                }
                if let Some(at) = &mut state.at {
                    *at = *position;
                    shell.request_redraw();
                }
            }
            Event::Mouse(mouse::Event::ButtonReleased(mouse::Button::Left)) => {
                let (pressed, at) = (state.pressed.take(), state.at.take());
                if pressed.is_some() && at.is_none() && cursor.is_over(layout.bounds()) {
                    shell.publish(self.click.clone());
                }
            }
            _ => {}
        }
    }

    fn draw(
        &self,
        tree: &Tree,
        renderer: &mut Renderer,
        theme: &Theme,
        style: &renderer::Style,
        layout: Layout<'_>,
        cursor: mouse::Cursor,
        viewport: &Rectangle,
    ) {
        self.content.as_widget().draw(
            &tree.children[0],
            renderer,
            theme,
            style,
            layout,
            cursor,
            viewport,
        );
    }

    fn mouse_interaction(
        &self,
        tree: &Tree,
        layout: Layout<'_>,
        cursor: mouse::Cursor,
        viewport: &Rectangle,
        renderer: &Renderer,
    ) -> mouse::Interaction {
        if tree.state.downcast_ref::<State>().at.is_some() {
            return mouse::Interaction::Grabbing;
        }
        let inside = self.content.as_widget().mouse_interaction(
            &tree.children[0],
            layout,
            cursor,
            viewport,
            renderer,
        );
        match inside {
            mouse::Interaction::None | mouse::Interaction::Idle
                if cursor.is_over(layout.bounds()) =>
            {
                if self.carry.is_some() {
                    mouse::Interaction::Grab
                } else {
                    mouse::Interaction::Pointer
                }
            }
            inside => inside,
        }
    }

    fn overlay<'b>(
        &'b mut self,
        tree: &'b mut Tree,
        layout: Layout<'b>,
        renderer: &Renderer,
        viewport: &Rectangle,
        translation: Vector,
    ) -> Option<overlay::Element<'b, Message, Theme, Renderer>> {
        let state = tree.state.downcast_ref::<State>();
        match state.at {
            Some(at) if self.shown => Some(overlay::Element::new(Box::new(Card {
                at,
                name: &self.name,
                colors: self.colors,
            }))),
            _ => self.content.as_widget_mut().overlay(
                &mut tree.children[0],
                layout,
                renderer,
                viewport,
                translation,
            ),
        }
    }
}

impl<'a> From<Carry<'a>> for Part<'a> {
    fn from(carry: Carry<'a>) -> Self {
        Self::new(carry)
    }
}

/// The name beside the pointer.
struct Card<'a> {
    at: Point,
    name: &'a str,
    colors: Colors,
}

impl overlay::Overlay<Message, Theme, Renderer> for Card<'_> {
    fn layout(&mut self, _: &Renderer, window: Size) -> layout::Node {
        // At the right edge of the window there is only room on the other side
        let x = if self.at.x + 12.0 + CARD.width > window.width {
            -12.0 - CARD.width
        } else {
            12.0
        };
        layout::Node::new(CARD).move_to(self.at + Vector::new(x, 10.0))
    }

    fn draw(
        &self,
        renderer: &mut Renderer,
        _: &Theme,
        _: &renderer::Style,
        layout: Layout<'_>,
        _: mouse::Cursor,
    ) {
        let (c, bounds) = (self.colors, layout.bounds());
        renderer.fill_quad(
            renderer::Quad {
                bounds,
                border: border::rounded(9).color(c.done).width(1.2),
                shadow: iced::Shadow {
                    color: alpha(iced::Color::BLACK, 0.22),
                    offset: Vector::new(0.0, 5.0),
                    blur_radius: 16.0,
                },
                ..renderer::Quad::default()
            },
            c.surface,
        );
        renderer.fill_text(
            text::Text {
                content: shorten(self.name, 14.0, MEDIUM, bounds.width - 24.0),
                bounds: bounds.size(),
                size: 14.0.into(),
                line_height: text::LineHeight::default(),
                font: MEDIUM,
                align_x: text::Alignment::Left,
                align_y: alignment::Vertical::Center,
                shaping: text::Shaping::Advanced,
                wrapping: text::Wrapping::None,
            },
            Point::new(bounds.x + 12.0, bounds.center_y()),
            c.ink,
            bounds,
        );
    }
}
