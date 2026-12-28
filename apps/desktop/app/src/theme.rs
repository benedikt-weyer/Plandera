//! Colours of the style guide and how things look.

use iced::{
    Background, Border, Color, Font, Shadow, Theme, Vector, font,
    overlay::menu,
    theme,
    widget::{button, container, pick_list, text_editor, text_input, toggler},
};

pub const FONT: Font = Font::with_name("Rubik");
pub const MEDIUM: Font = Font {
    weight: font::Weight::Medium,
    ..FONT
};
pub const BOLD: Font = Font {
    weight: font::Weight::Semibold,
    ..FONT
};

/// What new projects and calendars can look like.
pub const SWATCHES: [&str; 10] = [
    "#3b82f6", "#009be5", "#0d9488", "#16a34a", "#84a017", "#d99a0b", "#ea6a1f", "#dc2626",
    "#c026a3", "#7c5cdb",
];

#[derive(Debug, Clone, Copy)]
pub struct Colors {
    pub dark: bool,
    pub page: Color,
    pub surface: Color,
    pub sunk: Color,
    pub ink: Color,
    pub soft: Color,
    pub line: Color,
    pub strong: Color,
    pub action: Color,
    pub on_action: Color,
    pub done: Color,
    pub alert: Color,
}

const fn rgb(value: u32) -> Color {
    Color::from_rgb8((value >> 16) as u8, (value >> 8) as u8, value as u8)
}

pub const LIGHT: Colors = Colors {
    dark: false,
    page: rgb(0xeef2f5),
    surface: rgb(0xffffff),
    sunk: rgb(0xe3e9ed),
    ink: rgb(0x26313a),
    soft: rgb(0x55636e),
    line: rgb(0xd5dce2),
    strong: rgb(0x74828d),
    action: rgb(0x3d4952),
    on_action: rgb(0xffffff),
    done: rgb(0x009be5),
    alert: rgb(0xb3321c),
};

pub const DARK: Colors = Colors {
    dark: true,
    page: rgb(0x161d23),
    surface: rgb(0x1f2830),
    sunk: rgb(0x10161b),
    ink: rgb(0xeef2f5),
    soft: rgb(0xa9b6c0),
    line: rgb(0x34414b),
    strong: rgb(0x7c8b97),
    action: rgb(0xeef2f5),
    on_action: rgb(0x1f2830),
    done: rgb(0x009be5),
    alert: rgb(0xff9b85),
};

pub fn alpha(color: Color, alpha: f32) -> Color {
    Color {
        a: color.a * alpha.clamp(0.0, 1.0),
        ..color
    }
}

pub fn mix(from: Color, to: Color, t: f32) -> Color {
    let t = t.clamp(0.0, 1.0);
    let between = |from: f32, to: f32| from + (to - from) * t;
    Color {
        r: between(from.r, to.r),
        g: between(from.g, to.g),
        b: between(from.b, to.b),
        a: between(from.a, to.a),
    }
}

/// The colour a person chose for a project or calendar.
pub fn chosen(text: &str, fallback: Color) -> Color {
    let hex = text.trim_start_matches('#');
    if hex.len() == 6 {
        u32::from_str_radix(hex, 16).map_or(fallback, rgb)
    } else {
        fallback
    }
}

impl Colors {
    pub fn theme(&self) -> Theme {
        Theme::custom(
            if self.dark {
                "Plandera dark"
            } else {
                "Plandera light"
            }
            .to_owned(),
            theme::Palette {
                background: self.page,
                text: self.ink,
                primary: self.done,
                success: self.done,
                warning: self.alert,
                danger: self.alert,
            },
        )
    }

    fn round(color: Color, width: f32, radius: f32) -> Border {
        Border {
            color,
            width,
            radius: radius.into(),
        }
    }

    pub fn fill(color: Color, radius: f32) -> impl Fn(&Theme) -> container::Style {
        move |_| container::Style {
            background: Some(Background::Color(color)),
            border: Self::round(Color::TRANSPARENT, 0.0, radius),
            ..Default::default()
        }
    }

    /// A surface that rises a little with `glow`.
    pub fn card(self, glow: f32) -> impl Fn(&Theme) -> container::Style {
        move |_| container::Style {
            background: Some(Background::Color(self.surface)),
            border: Self::round(mix(self.line, self.strong, glow * 0.7), 1.0, 12.0),
            shadow: Shadow {
                color: alpha(Color::BLACK, if self.dark { 0.35 } else { 0.10 } * glow),
                offset: Vector::new(0.0, 3.0 * glow),
                blur_radius: 14.0 * glow,
            },
            ..Default::default()
        }
    }

    pub fn dialog(self) -> impl Fn(&Theme) -> container::Style {
        move |_| container::Style {
            background: Some(Background::Color(self.surface)),
            border: Self::round(self.line, 1.0, 16.0),
            shadow: Shadow {
                color: alpha(Color::BLACK, 0.28),
                offset: Vector::new(0.0, 14.0),
                blur_radius: 40.0,
            },
            ..Default::default()
        }
    }

    pub fn primary(self) -> impl Fn(&Theme, button::Status) -> button::Style {
        move |_, status| {
            let color = match status {
                button::Status::Hovered => mix(self.action, self.done, 0.35),
                button::Status::Pressed => mix(self.action, self.done, 0.6),
                button::Status::Disabled => alpha(self.action, 0.45),
                button::Status::Active => self.action,
            };
            Self::button(Some(color), self.on_action, Color::TRANSPARENT)
        }
    }

    /// For what stands next to the main action.
    pub fn quiet(self) -> impl Fn(&Theme, button::Status) -> button::Style {
        self.tinted(self.ink)
    }

    pub fn danger(self) -> impl Fn(&Theme, button::Status) -> button::Style {
        self.tinted(self.alert)
    }

    fn tinted(self, color: Color) -> impl Fn(&Theme, button::Status) -> button::Style {
        move |_, status| {
            let strength = match status {
                button::Status::Hovered => 0.08,
                button::Status::Pressed => 0.15,
                _ => 0.0,
            };
            let faded = if status == button::Status::Disabled {
                alpha(color, 0.45)
            } else {
                color
            };
            Self::button(Some(alpha(color, strength)), faded, Color::TRANSPARENT)
        }
    }

    pub fn outlined(self) -> impl Fn(&Theme, button::Status) -> button::Style {
        let quiet = self.quiet();
        move |theme, status| button::Style {
            border: Self::round(self.line, 1.0, 9.0),
            ..quiet(theme, status)
        }
    }

    /// A row in a list; stays marked while it is the chosen one.
    pub fn entry(self, chosen: bool) -> impl Fn(&Theme, button::Status) -> button::Style {
        move |_, status| {
            let strength = match status {
                _ if chosen => 0.10,
                button::Status::Hovered => 0.05,
                button::Status::Pressed => 0.12,
                _ => 0.0,
            };
            Self::button(
                Some(alpha(self.ink, strength)),
                self.ink,
                Color::TRANSPARENT,
            )
        }
    }

    /// Text only, for things with a background of their own.
    pub fn bare(self) -> impl Fn(&Theme, button::Status) -> button::Style {
        move |_, _| Self::button(None, self.ink, Color::TRANSPARENT)
    }

    fn button(background: Option<Color>, text_color: Color, border: Color) -> button::Style {
        button::Style {
            background: background.map(Background::Color),
            text_color,
            border: Self::round(border, 0.0, 9.0),
            ..Default::default()
        }
    }

    pub fn input(self) -> impl Fn(&Theme, text_input::Status) -> text_input::Style {
        move |_, status| text_input::Style {
            background: Background::Color(if self.dark { self.sunk } else { self.surface }),
            border: match status {
                text_input::Status::Focused { .. } => Self::round(self.done, 1.5, 9.0),
                text_input::Status::Hovered => Self::round(self.strong, 1.0, 9.0),
                _ => Self::round(mix(self.line, self.strong, 0.35), 1.0, 9.0),
            },
            icon: self.soft,
            placeholder: alpha(self.soft, 0.8),
            value: self.ink,
            selection: alpha(self.done, 0.3),
        }
    }

    pub fn editor(self) -> impl Fn(&Theme, text_editor::Status) -> text_editor::Style {
        move |_, status| text_editor::Style {
            background: Background::Color(if self.dark { self.sunk } else { self.surface }),
            border: match status {
                text_editor::Status::Focused { .. } => Self::round(self.done, 1.5, 9.0),
                text_editor::Status::Hovered => Self::round(self.strong, 1.0, 9.0),
                _ => Self::round(mix(self.line, self.strong, 0.35), 1.0, 9.0),
            },
            placeholder: alpha(self.soft, 0.8),
            value: self.ink,
            selection: alpha(self.done, 0.3),
        }
    }

    pub fn select(self) -> impl Fn(&Theme, pick_list::Status) -> pick_list::Style {
        move |_, status| pick_list::Style {
            text_color: self.ink,
            placeholder_color: self.soft,
            handle_color: self.soft,
            background: Background::Color(if self.dark { self.sunk } else { self.surface }),
            border: match status {
                pick_list::Status::Opened { .. } => Self::round(self.done, 1.5, 9.0),
                pick_list::Status::Hovered => Self::round(self.strong, 1.0, 9.0),
                pick_list::Status::Active => {
                    Self::round(mix(self.line, self.strong, 0.35), 1.0, 9.0)
                }
            },
        }
    }

    pub fn menu(self) -> impl Fn(&Theme) -> menu::Style {
        move |_| menu::Style {
            background: Background::Color(self.surface),
            border: Self::round(self.line, 1.0, 9.0),
            text_color: self.ink,
            selected_text_color: self.ink,
            selected_background: Background::Color(mix(self.surface, self.done, 0.18)),
            shadow: Shadow {
                color: alpha(Color::BLACK, 0.2),
                offset: Vector::new(0.0, 6.0),
                blur_radius: 18.0,
            },
        }
    }

    pub fn toggle(self) -> impl Fn(&Theme, toggler::Status) -> toggler::Style {
        move |theme, status| {
            let on = matches!(
                status,
                toggler::Status::Active { is_toggled: true }
                    | toggler::Status::Hovered { is_toggled: true }
                    | toggler::Status::Disabled { is_toggled: true }
            );
            toggler::Style {
                background: Background::Color(if on { self.done } else { self.strong }),
                foreground: Background::Color(Color::WHITE),
                ..toggler::default(theme, status)
            }
        }
    }
}
