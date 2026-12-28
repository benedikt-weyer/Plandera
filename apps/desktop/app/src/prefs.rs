//! What this computer remembers besides the account: looks, the last list, reminders already shown.
//! Nothing in here comes from the entries themselves.

use std::path::PathBuf;

use plandera_core::{cache, server::Server};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Look {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum View {
    Day,
    #[default]
    Week,
    Month,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Prefs {
    pub look: Look,
    pub view: View,
    pub less_motion: bool,
    /// Without the to-dos beside the calendar.
    pub calendar_only: bool,
    pub language: Option<String>,
    pub server: Option<Server>,
    pub email: String,
    /// Projects whose sub-projects are shown.
    pub open_projects: Vec<String>,
    /// Keys of reminders that were shown; they hold ids and times only.
    pub reminded: Vec<String>,
}

fn path() -> Option<PathBuf> {
    cache::data_dir().map(|dir| dir.join("preferences.json"))
}

impl Prefs {
    pub fn load() -> Self {
        path()
            .and_then(|path| std::fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub fn save(&self) {
        let Some(path) = path() else { return };
        let bytes = serde_json::to_vec_pretty(self).expect("plain data");
        if let Err(error) = cache::write_private(&path, &bytes) {
            tracing::warn!(%error, "could not save the preferences");
        }
    }
}
