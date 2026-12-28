//! The recovery phrase: a second way into an account whose password is lost.
//!
//! The browser makes a random key (shown as 12 words) and derives two keys
//! from it: an auth key, of which the server keeps a hash, and a key that
//! seals the account's crypt key. Whoever proves the auth key gets a session
//! and the sealed crypt key, opens it in the browser, and sets a new password
//! through the normal `rotate_password`. The server can open neither seal.
//!
//! The crypt key changes with the password, so a password change has to bring
//! a new seal along (`RecoveryKeyMaterial`); `rotate_password` refuses one that
//! would leave an outdated seal behind.

use chrono::Utc;
use sea_orm::{ActiveModelTrait, ConnectionTrait, EntityTrait, QuerySelect, Set, TransactionTrait};
use uuid::Uuid;

use super::{
    PrincipalKind, repository,
    service::{
        AuthService, AuthSession, AuthenticatedUser, assert_auth_key_matches, hash_auth_key,
        normalize_email, require_user_principal, validate_auth_key,
    },
};
use crate::{
    entities::{prelude::*, recovery_keys, users},
    errors::{AppError, Result},
};

/// One message for every failed recovery, whether the account exists, has a
/// phrase or not.
const INVALID_RECOVERY: &str = "invalid email address or recovery phrase";

/// A sealed key is well below this; the limit only keeps junk out.
const MAX_SEALED_LENGTH: usize = 1024;

/// What the browser makes from a recovery phrase, for the account's current
/// crypt key or, in a password change, for the next one.
pub struct RecoveryKeyMaterial {
    pub auth_key: String,
    pub sealed_crypt_key: String,
    pub sealed_recovery_key: String,
}

pub struct RecoveryStatus {
    pub created_at: String,
    pub sealed_recovery_key: String,
}

pub struct OpenedRecovery {
    pub session: AuthSession,
    pub sealed_crypt_key: String,
}

impl AuthService {
    /// The account's recovery phrase, or None without one.
    pub async fn recovery_status(
        &self,
        authenticated_user: &AuthenticatedUser,
    ) -> Result<Option<RecoveryStatus>> {
        require_user_principal(authenticated_user)?;
        Ok(
            find_recovery_key(&self.db.connection, authenticated_user.owner_user_id)
                .await?
                .map(|row| RecoveryStatus {
                    created_at: row.created_at.to_rfc3339(),
                    sealed_recovery_key: row.sealed_recovery_key,
                }),
        )
    }

    /// Sets the recovery phrase; an earlier one stops working. Needs the
    /// password's auth key, so that a borrowed session cannot add a phrase.
    pub async fn set_recovery_key(
        &self,
        authenticated_user: &AuthenticatedUser,
        current_auth_key: &str,
        material: RecoveryKeyMaterial,
    ) -> Result<RecoveryStatus> {
        validate_auth_key(&material.auth_key)?;
        validate_sealed(&material.sealed_crypt_key)?;
        validate_sealed(&material.sealed_recovery_key)?;

        let transaction = self
            .db
            .connection
            .begin()
            .await
            .map_err(|e| AppError::Database(e.into()))?;
        // The lock keeps a password change from running in between, which
        // would leave a seal of the old crypt key.
        let owner = lock_owner(&transaction, authenticated_user, current_auth_key).await?;
        RecoveryKeys::delete_by_id(owner.id)
            .exec(&transaction)
            .await
            .map_err(|e| AppError::Database(e.into()))?;
        let now = Utc::now().fixed_offset();
        let row = recovery_keys::ActiveModel {
            user_id: Set(owner.id),
            auth_key_hash: Set(hash_auth_key(&material.auth_key)),
            sealed_crypt_key: Set(material.sealed_crypt_key),
            sealed_recovery_key: Set(material.sealed_recovery_key),
            created_at: Set(now),
            updated_at: Set(now),
        }
        .insert(&transaction)
        .await
        .map_err(|e| AppError::Database(e.into()))?;
        transaction
            .commit()
            .await
            .map_err(|e| AppError::Database(e.into()))?;

        Ok(RecoveryStatus {
            created_at: row.created_at.to_rfc3339(),
            sealed_recovery_key: row.sealed_recovery_key,
        })
    }

    pub async fn remove_recovery_key(
        &self,
        authenticated_user: &AuthenticatedUser,
        current_auth_key: &str,
    ) -> Result<()> {
        let transaction = self
            .db
            .connection
            .begin()
            .await
            .map_err(|e| AppError::Database(e.into()))?;
        let owner = lock_owner(&transaction, authenticated_user, current_auth_key).await?;
        RecoveryKeys::delete_by_id(owner.id)
            .exec(&transaction)
            .await
            .map_err(|e| AppError::Database(e.into()))?;
        transaction
            .commit()
            .await
            .map_err(|e| AppError::Database(e.into()))
    }

    /// Exchanges the phrase's auth key for a session and the sealed crypt key.
    pub async fn open_recovery(&self, email: &str, auth_key: &str) -> Result<OpenedRecovery> {
        let invalid = || AppError::Auth(INVALID_RECOVERY.to_string());
        let email = normalize_email(email)?;
        validate_auth_key(auth_key)?;

        let user = repository::find_user_by_email(&self.db.connection, &email)
            .await?
            .ok_or_else(invalid)?;
        let recovery = find_recovery_key(&self.db.connection, user.id)
            .await?
            .ok_or_else(invalid)?;
        assert_auth_key_matches(auth_key, &recovery.auth_key_hash).map_err(|_| invalid())?;

        let kek_metadatas =
            repository::list_kek_metadata_for_user(&self.db.connection, user.id).await?;
        let session = self
            .build_auth_session(
                &user,
                repository::PrincipalRecord {
                    principal_id: user.id,
                    owner_user_id: user.id,
                    kind: PrincipalKind::User,
                    email: Some(user.email.clone()),
                    username: None,
                },
                kek_metadatas,
            )
            .await?;

        Ok(OpenedRecovery {
            session,
            sealed_crypt_key: recovery.sealed_crypt_key,
        })
    }
}

/// The part of a password change that keeps the recovery phrase working. Runs
/// in its transaction, with the user row locked.
pub(super) async fn reseal_for_rotation<C>(
    db: &C,
    owner_id: Uuid,
    reseal: Option<RecoveryKeyMaterial>,
) -> Result<()>
where
    C: ConnectionTrait,
{
    match (find_recovery_key(db, owner_id).await?, reseal) {
        (None, None) => Ok(()),
        // A client from before recovery phrases existed.
        (Some(_), None) => Err(AppError::Validation(
            "this account has a recovery phrase, which this version of the app would break; reload the page and try again".to_string(),
        )),
        (Some(row), Some(reseal))
            if assert_auth_key_matches(&reseal.auth_key, &row.auth_key_hash).is_ok() =>
        {
            validate_sealed(&reseal.sealed_crypt_key)?;
            validate_sealed(&reseal.sealed_recovery_key)?;
            let mut active: recovery_keys::ActiveModel = row.into();
            active.sealed_crypt_key = Set(reseal.sealed_crypt_key);
            active.sealed_recovery_key = Set(reseal.sealed_recovery_key);
            active.updated_at = Set(Utc::now().fixed_offset());
            active
                .update(db)
                .await
                .map_err(|e| AppError::Database(e.into()))?;
            Ok(())
        }
        // Replaced or removed since the client read it: it reads again and retries.
        (_, Some(_)) => Err(AppError::Conflict(
            "the recovery phrase changed meanwhile; read it again and retry".to_string(),
        )),
    }
}

async fn find_recovery_key<C>(db: &C, user_id: Uuid) -> Result<Option<recovery_keys::Model>>
where
    C: ConnectionTrait,
{
    RecoveryKeys::find_by_id(user_id)
        .one(db)
        .await
        .map_err(|e| AppError::Database(e.into()))
}

/// Locks the account's row and checks its current password's auth key.
async fn lock_owner<C>(
    db: &C,
    authenticated_user: &AuthenticatedUser,
    current_auth_key: &str,
) -> Result<users::Model>
where
    C: ConnectionTrait,
{
    require_user_principal(authenticated_user)?;
    validate_auth_key(current_auth_key)?;
    let owner = Users::find_by_id(authenticated_user.owner_user_id)
        .lock_exclusive()
        .one(db)
        .await
        .map_err(|e| AppError::Database(e.into()))?
        .ok_or_else(|| AppError::Auth("invalid bearer token".to_string()))?;
    assert_auth_key_matches(current_auth_key, &owner.auth_key_hash)?;
    Ok(owner)
}

fn validate_sealed(sealed: &str) -> Result<()> {
    if sealed.is_empty() || sealed.len() > MAX_SEALED_LENGTH || !sealed.is_ascii() {
        return Err(AppError::Validation(
            "a sealed key is missing or malformed".to_string(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sealed_keys_have_a_sane_size() {
        assert!(validate_sealed("v1.00ff.00ff").is_ok());
        assert!(validate_sealed("").is_err());
        assert!(validate_sealed(&"a".repeat(MAX_SEALED_LENGTH + 1)).is_err());
        assert!(validate_sealed("ü").is_err());
    }
}
