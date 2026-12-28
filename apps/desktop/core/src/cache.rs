//! The copy of the account on this computer, for a quick start and for working offline.
//!
//! It holds what the server holds: encrypted entries and their plain columns.
//! Changes made offline wait in it, already encrypted, until they can be sent.

use std::{fs, io, io::Write, path::PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    api::{Row, Table},
    crypto::SealedRecord,
};

/// Overrides the folder for the app's data, for tests.
pub const DATA_DIR_ENV: &str = "PLANDERA_DATA_DIR";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Copy {
    pub rows: Vec<(Table, Row)>,
    pub settings: Option<SealedRecord>,
    #[serde(default)]
    pub waiting: Vec<Waiting>,
}

/// A change the server does not know yet.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Waiting {
    pub table: Table,
    pub id: String,
    pub action: Action,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum Action {
    Create(Value),
    Update(Value),
    Delete,
}

pub fn data_dir() -> Option<PathBuf> {
    std::env::var_os(DATA_DIR_ENV)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::data_local_dir().map(|dir| dir.join("plandera-desktop")))
}

fn path(user_id: &str) -> Option<PathBuf> {
    // The id comes from the server; only what a UUID can hold becomes a file name
    let name: String = user_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    (!name.is_empty())
        .then(|| data_dir().map(|dir| dir.join(format!("{name}.json"))))
        .flatten()
}

pub fn load(user_id: &str) -> Option<Copy> {
    let bytes = fs::read(path(user_id)?).ok()?;
    serde_json::from_slice(&bytes)
        .inspect_err(|error| tracing::warn!(%error, "the local copy is unreadable"))
        .ok()
}

pub fn save(user_id: &str, copy: &Copy) {
    let Some(path) = path(user_id) else { return };
    let write = || -> io::Result<()> { write_private(&path, &serde_json::to_vec(copy)?) };
    if let Err(error) = write() {
        tracing::warn!(%error, "could not save the local copy");
    }
}

pub fn remove(user_id: &str) {
    if let Some(path) = path(user_id) {
        let _ = fs::remove_file(path);
    }
}

/// Makes sure that only one app at a time writes the copies. None if another one
/// is running; holds until the returned file is dropped.
pub fn lock() -> Option<Option<fs::File>> {
    let open = || -> io::Result<fs::File> {
        let dir = data_dir().ok_or(io::ErrorKind::NotFound)?;
        fs::create_dir_all(&dir)?;
        fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join("lock"))
    };
    match open() {
        Ok(file) => match file.try_lock() {
            Err(fs::TryLockError::WouldBlock) => None,
            _ => Some(Some(file)),
        },
        // Without a folder there are no copies either
        Err(_) => Some(None),
    }
}

/// Replaces a file in one step, readable only by the user.
pub fn write_private(path: &std::path::Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&temporary)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    fs::rename(&temporary, path).inspect_err(|_| drop(fs::remove_file(&temporary)))
}
