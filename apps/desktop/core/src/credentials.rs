//! Where the session and the crypt key are kept between two starts.
//!
//! In the system's keychain (Secret Service on Linux, Keychain on macOS,
//! Credential Manager on Windows). Unlike the template, there is no fallback to
//! a file: a file any program of the user can read would hold the key to every
//! entry. Without a keychain the app asks for the password at each start.

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::{api::Session, server::Server};

const SERVICE: &str = "plandera-desktop";
const USER: &str = "session";

/// Set to `none` to never touch the keychain, for tests.
pub const STORE_ENV: &str = "PLANDERA_KEYCHAIN";

#[derive(Clone, Serialize, Deserialize)]
pub struct Credentials {
    pub server: Server,
    pub session: Session,
    pub crypt_key: Zeroizing<String>,
}

#[derive(Debug, thiserror::Error)]
#[error("the keychain cannot be used: {0}")]
pub struct KeychainError(String);

fn entry() -> Result<keyring::Entry, KeychainError> {
    if std::env::var(STORE_ENV).is_ok_and(|mode| mode == "none") {
        return Err(KeychainError("switched off".into()));
    }
    keyring::Entry::new(SERVICE, USER).map_err(|error| KeychainError(error.to_string()))
}

/// Blocking: the system may ask the user to unlock the keychain.
pub fn load() -> Result<Option<Credentials>, KeychainError> {
    match entry()?.get_password() {
        Ok(text) => Ok(serde_json::from_str(&Zeroizing::new(text)).ok()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(KeychainError(error.to_string())),
    }
}

/// Blocking, see [`load`].
pub fn save(credentials: &Credentials) -> Result<(), KeychainError> {
    let text =
        serde_json::to_string(credentials).map_err(|error| KeychainError(error.to_string()))?;
    entry()?
        .set_password(&Zeroizing::new(text))
        .map_err(|error| KeychainError(error.to_string()))
}

/// Blocking, see [`load`].
pub fn clear() -> Result<(), KeychainError> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(KeychainError(error.to_string())),
    }
}
