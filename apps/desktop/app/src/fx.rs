//! Everything that moves, modelled on Nix-Manager's `fx.rs`.
//!
//! One clock, advanced by the window's frames, and only while something still
//! moves: at rest the app draws nothing. Values ease from wherever they are,
//! so an animation can be turned around halfway.

use std::collections::HashMap;

use mina::{Easing, EasingFunction};

/// How far entering content slides up.
pub const SLIDE: f32 = 14.0;
const ENTRANCE_SECONDS: f32 = 0.45;
const STAGGER_SECONDS: f32 = 0.07;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Key {
    /// A part of the page that enters; the number is its place in the order.
    Section(u8),
    /// The events of the calendar after going to another date.
    Grid,
    /// The marker behind the chosen page and calendar view.
    PageMarker,
    ViewMarker,
    Dialog,
    Notice,
    Hover(String),
    /// A project whose sub-projects are shown.
    Open(String),
    /// A to-do being checked off.
    Done(String),
    ShowDone,
    /// The to-dos beside the calendar after choosing another list.
    List,
    /// A part of a dialog that folds out.
    Fold(&'static str),
}

struct Ease {
    from: f32,
    to: f32,
    start: f32,
    seconds: f32,
}

impl Ease {
    fn at(&self, clock: f32) -> f32 {
        let progress = ((clock - self.start) / self.seconds).clamp(0.0, 1.0);
        self.from + (self.to - self.from) * Easing::OutCubic.calc(progress)
    }

    fn over(&self, clock: f32) -> bool {
        clock >= self.start + self.seconds
    }
}

#[derive(Default)]
pub struct Fx {
    clock: f32,
    eases: HashMap<Key, Ease>,
    /// Whether something that never ends, like the waiting dots, is on the screen.
    looping: bool,
    /// For people who asked for less motion: every change is there at once.
    pub still: bool,
}

impl Fx {
    pub fn tick(&mut self, seconds: f32) {
        self.clock += seconds;
        let clock = self.clock;
        // What went back to rest needs no memory
        self.eases
            .retain(|key, ease| !(ease.over(clock) && ease.to == rest(key)));
    }

    pub fn animating(&self) -> bool {
        !self.still && (self.looping || self.eases.values().any(|ease| !ease.over(self.clock)))
    }

    pub fn set_looping(&mut self, looping: bool) {
        self.looping = looping;
    }

    /// Where a value is now.
    pub fn get(&self, key: &Key) -> f32 {
        self.eases.get(key).map_or_else(
            || rest(key),
            |ease| {
                if self.still {
                    ease.to
                } else {
                    ease.at(self.clock)
                }
            },
        )
    }

    /// Whether a value has arrived.
    pub fn settled(&self, key: &Key) -> bool {
        self.still || self.eases.get(key).is_none_or(|ease| ease.over(self.clock))
    }

    /// Eases a value to `to`.
    pub fn ease(&mut self, key: Key, to: f32, seconds: f32) {
        let from = self.get(&key);
        self.play(key, from, to, 0.0, seconds);
    }

    fn play(&mut self, key: Key, from: f32, to: f32, delay: f32, seconds: f32) {
        let seconds = if from == to { 0.0 } else { seconds };
        self.eases.insert(
            key,
            Ease {
                from,
                to,
                start: self.clock + delay,
                seconds: seconds.max(f32::EPSILON),
            },
        );
    }

    pub fn hover(&mut self, key: String, over: bool) {
        self.ease(
            Key::Hover(key),
            if over { 1.0 } else { 0.0 },
            if over { 0.16 } else { 0.28 },
        );
    }

    /// Lets the parts of a page enter one after the other.
    pub fn enter_page(&mut self) {
        for section in 0..4 {
            self.play(
                Key::Section(section),
                0.0,
                1.0,
                STAGGER_SECONDS * f32::from(section),
                ENTRANCE_SECONDS,
            );
        }
        self.enter_grid();
    }

    pub fn enter_grid(&mut self) {
        self.play(Key::Grid, 0.0, 1.0, 0.0, 0.5);
    }

    pub fn enter_list(&mut self) {
        self.play(Key::List, 0.0, 1.0, 0.0, 0.35);
    }

    pub fn enter_dialog(&mut self) {
        self.play(Key::Dialog, 0.0, 1.0, 0.0, 0.24);
    }

    /// Strength of one of the three waiting dots; a wave runs across them.
    pub fn dot(&self, index: u8) -> f32 {
        if self.still {
            return 0.7;
        }
        let phase = (self.clock / 1.2 - 0.14 * f32::from(index)) * std::f32::consts::TAU;
        0.3 + 0.7 * (0.5 + 0.5 * phase.sin())
    }
}

/// The value of everything that was never touched.
fn rest(key: &Key) -> f32 {
    if matches!(key, Key::Section(_) | Key::Grid | Key::List) {
        1.0
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eases_turn_around_and_come_to_rest() {
        let mut fx = Fx::default();
        assert!(!fx.animating());
        fx.hover("a".into(), true);
        fx.tick(0.08);
        let halfway = fx.get(&Key::Hover("a".into()));
        assert!(halfway > 0.2 && halfway < 1.0 && fx.animating());
        fx.hover("a".into(), false);
        assert_eq!(fx.get(&Key::Hover("a".into())), halfway);
        fx.tick(1.0);
        assert!(!fx.animating() && fx.eases.is_empty());
    }

    #[test]
    fn without_motion_everything_is_there_at_once() {
        let mut fx = Fx {
            still: true,
            ..Fx::default()
        };
        fx.enter_page();
        fx.ease(Key::Dialog, 1.0, 0.3);
        assert_eq!((fx.get(&Key::Section(3)), fx.get(&Key::Dialog)), (1.0, 1.0));
        assert!(!fx.animating() && fx.settled(&Key::Dialog));
    }
}
