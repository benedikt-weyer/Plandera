//! What Plandera's desktop app does without its window.
//!
//! The server and the web app set the rules; this crate follows them: the
//! encryption (`crypto`), the HTTP interface (`api`), when events repeat
//! (`recurrence`, `calendar`), the to-do lists (`tasks`) and `reminders`.
//! `account` puts them together.

pub mod account;
pub mod api;
pub mod cache;
pub mod calendar;
pub mod credentials;
pub mod crypto;
pub mod model;
pub mod recurrence;
pub mod reminders;
pub mod server;
pub mod tasks;
