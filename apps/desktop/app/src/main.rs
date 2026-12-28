// Without this, Windows opens a console next to the app
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod carry;
mod dialogs;
mod fx;
mod grid;
mod notify;
mod pages;
mod parts;
mod prefs;
#[cfg(test)]
mod shots;
mod t;
mod theme;

use app::App;
use iced::{Size, window};
use tracing_subscriber::EnvFilter;

const FONTS: [&[u8]; 3] = [
    include_bytes!("../assets/fonts/Rubik_400Regular.ttf"),
    include_bytes!("../assets/fonts/Rubik_500Medium.ttf"),
    include_bytes!("../assets/fonts/Rubik_600SemiBold.ttf"),
];

fn main() -> iced::Result {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "warn".into()))
        .init();

    // Two at the same time would overwrite each other's copy of the account
    let Some(_lock) = plandera_core::cache::lock() else {
        t::set_language(
            &prefs::Prefs::load()
                .language
                .unwrap_or_else(t::system_language),
        );
        notify::show(&[notify::Notice {
            title: "Plandera".into(),
            body: t::already_open().into(),
        }]);
        return Ok(());
    };

    let app = iced::application(App::boot, App::update, App::view)
        .title("Plandera")
        .theme(App::theme)
        .subscription(App::subscription)
        .default_font(theme::FONT)
        .font(iced_fonts::LUCIDE_FONT_BYTES)
        .antialiasing(true)
        .window(window::Settings {
            size: Size::new(1360.0, 860.0),
            min_size: Some(Size::new(860.0, 560.0)),
            #[cfg(target_os = "linux")]
            platform_specific: window::settings::PlatformSpecific {
                application_id: "plandera".into(),
                ..Default::default()
            },
            ..Default::default()
        });
    FONTS
        .into_iter()
        .fold(app, |app, font| app.font(font))
        .run()
}
