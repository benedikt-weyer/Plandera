use axum::{
    extract::FromRequestParts,
    http::{header, request::Parts},
};
use chrono::Utc;
use jsonwebtoken::{DecodingKey, EncodingKey, Header, Validation, decode, encode};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, EntityTrait, PaginatorTrait, QueryFilter,
    QuerySelect, Set, TransactionTrait, sea_query::Expr,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha512};
use std::env;
use std::future::ready;
use subtle::ConstantTimeEq;
use uuid::Uuid;

use crate::{
    auth::{
        PrincipalKind,
        recovery::{self, RecoveryKeyMaterial},
        repository,
    },
    db::Database,
    deks,
    entities::{deks as deks_entity, prelude::*, session_handovers, users},
    errors::{AppError, Result},
    models::{
        EncryptedPayload, WrappedDekPayload, map_wrapped_deks, normalize_kek_public_key,
        validate_encrypted_payload,
    },
    state::AppState,
};

pub struct RegisterCommand {
    pub email: String,
    pub auth_key: String,
    pub kek_public_key: String,
    pub salt_hex: String,
    /// The password hashing settings the keys were derived with; clients
    /// from before versions existed send none, which means 1.
    pub kdf_version: Option<i32>,
}

/// The newest password hashing settings (see the migration that added
/// `kdf_version`): what new accounts and every password change use.
pub const LATEST_KDF_VERSION: i32 = 2;

fn validate_kdf_version(kdf_version: i32) -> Result<i32> {
    if (1..=LATEST_KDF_VERSION).contains(&kdf_version) {
        Ok(kdf_version)
    } else {
        Err(AppError::Validation(format!(
            "kdfVersion must be between 1 and {LATEST_KDF_VERSION}"
        )))
    }
}

pub struct LoginCommand {
    pub email: String,
    pub auth_key: String,
}

pub struct ApiUserLoginCommand {
    pub username: String,
    pub auth_key: String,
}

pub struct RotatePasswordCommand {
    /// Proof of the current password: its auth key.
    pub current_auth_key: String,
    pub kek_public_key: String,
    pub new_auth_key: String,
    /// The password hashing settings of the new auth key and KEK; none keeps
    /// the account's current ones.
    pub new_kdf_version: Option<i32>,
    /// Every wrap the owner has, rewrapped for the new KEK. The rotation is
    /// refused unless it covers all of them, so no record is left wrapped
    /// only for a key that is about to be gone.
    pub rewrapped_deks: Vec<ResourceWrappedDekCommand>,
    /// New pins (made with the new crypt key) for the api users the owner
    /// still trusts; any other api user loses its pin.
    pub api_user_pins: Vec<ApiUserPinCommand>,
    /// The recovery phrase's seals for the new crypt key; required if the
    /// account has a phrase.
    pub recovery: Option<RecoveryKeyMaterial>,
}

pub struct ResourceWrappedDekCommand {
    pub resource_id: Uuid,
    pub wrapped_dek: WrappedDekPayload,
}

pub struct ApiUserPinCommand {
    pub api_user_id: Uuid,
    pub kek_pin_hex: String,
}

pub struct OwnerWrappedDek {
    pub resource_id: Uuid,
    pub wrapped_dek: WrappedDekPayload,
}

pub struct CreateApiUserCommand {
    pub api_user_id: Uuid,
    pub auth_key: String,
    pub kek_public_key: String,
    pub encrypted_label: EncryptedPayload,
    pub encrypted_label_deks: Vec<WrappedDekPayload>,
    pub kek_pin_hex: Option<String>,
}

pub struct ProvisionApiUserDekCommand {
    pub resource_id: Uuid,
    pub wrapped_dek: WrappedDekPayload,
}

pub struct AuthSession {
    pub current_principal: PrincipalSummary,
    pub kek_metadatas: Vec<KekMetadata>,
    pub linked_principals: Vec<LinkedPrincipal>,
    pub token: String,
    pub refresh_token: String,
    pub user_id: Uuid,
    pub email: String,
}

pub struct SaltMaterial {
    pub salt_hex: String,
    pub kdf_version: i32,
}

pub struct KekMigrationStatus {
    pub all_deks_use_latest_kek: bool,
    pub latest_kek_dek_count: u64,
    pub latest_kek_epoch_version: i32,
    pub latest_kek_public_key: String,
    pub pending_dek_count: u64,
    pub total_dek_count: u64,
}

#[derive(Clone, Debug)]
pub struct KekMetadata {
    pub kek_epoch_version: i32,
    pub kek_public_key: String,
}

#[derive(Clone, Debug)]
pub struct PrincipalSummary {
    pub id: Uuid,
    pub kind: PrincipalKind,
    pub email: Option<String>,
    pub username: Option<String>,
}

#[derive(Clone, Debug)]
pub struct LinkedPrincipal {
    pub id: Uuid,
    pub kind: PrincipalKind,
    pub email: Option<String>,
    pub username: Option<String>,
    pub latest_kek_epoch_version: i32,
    pub latest_kek_public_key: String,
    pub kek_pin_hex: Option<String>,
}

pub struct ApiUserRecord {
    pub created_at: String,
    pub encrypted_label: EncryptedPayload,
    pub encrypted_label_dek: WrappedDekPayload,
    pub id: Uuid,
    pub latest_kek_epoch_version: i32,
    pub latest_kek_public_key: String,
    pub kek_pin_hex: Option<String>,
    pub updated_at: String,
    pub username: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Claims {
    sub: String,
    owner_user_id: String,
    email: String,
    principal_kind: PrincipalKind,
    token_type: TokenType,
    /// The owner's session version at issue (0 for api users, and in
    /// tokens from before this claim existed).
    #[serde(default)]
    session_version: i32,
    exp: usize,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum TokenType {
    Access,
    Refresh,
}

#[derive(Clone, Debug)]
pub struct AuthenticatedUser {
    pub principal_id: Uuid,
    pub owner_user_id: Uuid,
    pub principal_kind: PrincipalKind,
}

#[derive(Clone)]
pub struct AuthService {
    pub(super) db: Database,
    jwt_secret: String,
    access_ttl_minutes: i64,
    refresh_ttl_minutes: i64,
}

impl AuthService {
    pub fn new(db: Database) -> Self {
        let jwt_secret =
            env::var("JWT_SECRET").expect("JWT_SECRET environment variable must be set");
        let access_ttl_minutes = env::var("JWT_ACCESS_TTL_MINUTES")
            .unwrap_or_else(|_| "15".to_string())
            .parse()
            .unwrap_or(15);
        let refresh_ttl_minutes = env::var("JWT_REFRESH_TTL_MINUTES")
            .unwrap_or_else(|_| "43200".to_string()) // 30 days
            .parse()
            .unwrap_or(43_200);

        Self {
            db,
            jwt_secret,
            access_ttl_minutes,
            refresh_ttl_minutes,
        }
    }

    /// Checks the signature, expiry and type of an access token only. Use
    /// `authenticate_access_token_current` to also refuse revoked tokens.
    #[cfg(test)]
    pub fn authenticate_access_token(&self, token: &str) -> Result<AuthenticatedUser> {
        self.authenticate_token(token, TokenType::Access)
            .map(|(user, _)| user)
    }

    /// An access token that is valid and not revoked: its user still exists
    /// with the same session version (no password change since), or its api
    /// user still exists.
    pub async fn authenticate_access_token_current(
        &self,
        token: &str,
    ) -> Result<AuthenticatedUser> {
        let (user, session_version) = self.authenticate_token(token, TokenType::Access)?;
        self.ensure_not_revoked(&user, session_version).await?;
        Ok(user)
    }

    async fn ensure_not_revoked(
        &self,
        user: &AuthenticatedUser,
        session_version: i32,
    ) -> Result<()> {
        let revoked = || AppError::Auth("the session was revoked".to_string());
        match user.principal_kind {
            PrincipalKind::User => {
                let owner = repository::find_user_by_id(&self.db.connection, user.owner_user_id)
                    .await?
                    .ok_or_else(revoked)?;
                if user.principal_id != user.owner_user_id
                    || owner.session_version != session_version
                {
                    return Err(revoked());
                }
            }
            PrincipalKind::ApiUser => {
                repository::find_api_user_by_id(&self.db.connection, user.principal_id)
                    .await?
                    .filter(|api_user| api_user.user_id == user.owner_user_id)
                    .ok_or_else(revoked)?;
            }
        }
        Ok(())
    }

    fn authenticate_refresh_token(&self, token: &str) -> Result<(AuthenticatedUser, i32)> {
        self.authenticate_token(token, TokenType::Refresh)
    }

    fn authenticate_token(
        &self,
        token: &str,
        required_token_type: TokenType,
    ) -> Result<(AuthenticatedUser, i32)> {
        let token_data = decode::<Claims>(
            token,
            &DecodingKey::from_secret(self.jwt_secret.as_bytes()),
            &Validation::default(),
        )
        .map_err(|_| AppError::Auth("invalid bearer token".to_string()))?;

        if token_data.claims.token_type != required_token_type {
            let message = match required_token_type {
                TokenType::Access => "an access token is required",
                TokenType::Refresh => "a refresh token is required",
            };

            return Err(AppError::Auth(message.to_string()));
        }

        Ok((
            AuthenticatedUser {
                principal_id: Uuid::parse_str(&token_data.claims.sub)
                    .map_err(|_| AppError::Auth("invalid bearer token".to_string()))?,
                owner_user_id: Uuid::parse_str(&token_data.claims.owner_user_id)
                    .map_err(|_| AppError::Auth("invalid bearer token".to_string()))?,
                principal_kind: token_data.claims.principal_kind,
            },
            token_data.claims.session_version,
        ))
    }

    pub async fn refresh_session(&self, refresh_token: &str) -> Result<AuthSession> {
        let (authenticated_user, session_version) =
            self.authenticate_refresh_token(refresh_token)?;

        match authenticated_user.principal_kind {
            PrincipalKind::User => {
                let user = repository::find_user_by_id(
                    &self.db.connection,
                    authenticated_user.owner_user_id,
                )
                .await?
                .filter(|user| {
                    user.session_version == session_version
                        && authenticated_user.principal_id == user.id
                })
                .ok_or_else(|| AppError::Auth("invalid bearer token".to_string()))?;
                let kek_metadatas = repository::list_kek_metadata_for_user(
                    &self.db.connection,
                    authenticated_user.principal_id,
                )
                .await?;

                self.build_auth_session(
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
                .await
            }
            PrincipalKind::ApiUser => {
                let api_user = repository::find_api_user_by_id(
                    &self.db.connection,
                    authenticated_user.principal_id,
                )
                .await?
                .filter(|api_user| api_user.user_id == authenticated_user.owner_user_id)
                .ok_or_else(|| AppError::Auth("invalid bearer token".to_string()))?;
                let owner_user = repository::find_user_by_id(&self.db.connection, api_user.user_id)
                    .await?
                    .ok_or_else(|| {
                        AppError::Internal("missing owner user for refresh token".to_string())
                    })?;
                let kek_metadatas =
                    repository::list_kek_metadata_for_user(&self.db.connection, api_user.id)
                        .await?;

                self.build_auth_session(
                    &owner_user,
                    repository::PrincipalRecord {
                        principal_id: api_user.id,
                        owner_user_id: api_user.user_id,
                        kind: PrincipalKind::ApiUser,
                        email: None,
                        username: Some(api_user.username.clone()),
                    },
                    kek_metadatas,
                )
                .await
            }
        }
    }

    pub async fn register(&self, command: RegisterCommand) -> Result<AuthSession> {
        let email = normalize_email(&command.email)?;
        validate_auth_key(&command.auth_key)?;
        let kek_public_key = normalize_kek_public_key(&command.kek_public_key)?;
        let auth_salt = normalize_auth_salt(&command.salt_hex)?;
        let kdf_version = validate_kdf_version(command.kdf_version.unwrap_or(1))?;

        // The KEK public key is the primary key of its table; a key already in
        // use (a client reusing keys) is a conflict, not a server error.
        if crate::entities::kek_metadata::Entity::find_by_id(kek_public_key.clone())
            .one(&self.db.connection)
            .await
            .map_err(|e| AppError::Database(e.into()))?
            .is_some()
        {
            return Err(AppError::Conflict(
                "this encryption key is already registered".to_string(),
            ));
        }

        if repository::find_user_by_email(&self.db.connection, &email)
            .await?
            .is_some()
        {
            return Err(AppError::Validation(
                "an account already exists for this email".to_string(),
            ));
        }

        let now = Utc::now().fixed_offset();
        let transaction = self
            .db
            .connection
            .begin()
            .await
            .map_err(|e| AppError::Database(e.into()))?;

        let new_user = repository::insert_user(
            &transaction,
            email,
            hash_auth_key(&command.auth_key),
            auth_salt,
            kdf_version,
            now,
        )
        .await?;
        let initial_kek_metadata =
            repository::insert_kek_metadata(&transaction, new_user.id, kek_public_key, 1, now)
                .await?;

        transaction
            .commit()
            .await
            .map_err(|e| AppError::Database(e.into()))?;

        self.build_auth_session(
            &new_user,
            repository::PrincipalRecord {
                principal_id: new_user.id,
                owner_user_id: new_user.id,
                kind: PrincipalKind::User,
                email: Some(new_user.email.clone()),
                username: None,
            },
            vec![initial_kek_metadata],
        )
        .await
    }

    /// The salt and password hashing settings to derive an account's keys.
    ///
    /// An email without an account gets an answer of the same shape: a
    /// salt derived from the email and a server secret (the same every
    /// time) and the latest settings, so the answer does not tell whether
    /// the account exists. The login with it then fails like a wrong password.
    pub async fn salt(&self, email: &str) -> Result<SaltMaterial> {
        let email = normalize_email(email)?;

        let account = repository::find_user_by_email(&self.db.connection, &email)
            .await?
            .and_then(|user| user.auth_salt.clone().map(|salt| (salt, user.kdf_version)));

        Ok(match account {
            Some((auth_salt, kdf_version)) => SaltMaterial {
                salt_hex: normalize_auth_salt(&auth_salt)?,
                kdf_version,
            },
            None => SaltMaterial {
                salt_hex: decoy_salt(&self.jwt_secret, &email),
                kdf_version: LATEST_KDF_VERSION,
            },
        })
    }

    pub async fn login(&self, command: LoginCommand) -> Result<AuthSession> {
        let email = normalize_email(&command.email)?;
        validate_auth_key(&command.auth_key)?;

        let user = repository::find_user_by_email(&self.db.connection, &email)
            .await?
            .ok_or_else(|| AppError::Auth(INVALID_LOGIN.to_string()))?;
        assert_auth_key_matches(&command.auth_key, &user.auth_key_hash)?;

        let kek_metadatas =
            repository::list_kek_metadata_for_user(&self.db.connection, user.id).await?;

        self.build_auth_session(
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
        .await
    }

    pub async fn login_api_user(&self, command: ApiUserLoginCommand) -> Result<AuthSession> {
        let username = normalize_username(&command.username)?;
        validate_auth_key(&command.auth_key)?;

        let api_user = repository::find_api_user_by_username(&self.db.connection, &username)
            .await?
            .ok_or_else(|| AppError::Auth(INVALID_LOGIN.to_string()))?;
        assert_auth_key_matches(&command.auth_key, &api_user.auth_key_hash)?;

        let owner_user = repository::find_user_by_id(&self.db.connection, api_user.user_id)
            .await?
            .ok_or_else(|| {
                AppError::Internal("missing owner user for api user login".to_string())
            })?;
        let kek_metadatas =
            repository::list_kek_metadata_for_user(&self.db.connection, api_user.id).await?;

        self.build_auth_session(
            &owner_user,
            repository::PrincipalRecord {
                principal_id: api_user.id,
                owner_user_id: api_user.user_id,
                kind: PrincipalKind::ApiUser,
                email: None,
                username: Some(api_user.username.clone()),
            },
            kek_metadatas,
        )
        .await
    }

    /// Changes the password in one transaction: checks the current auth
    /// key, stores the new one, registers the new KEK, replaces every wrap of
    /// the owner with its rewrapped copy for the new KEK and re-pins the api
    /// users. It fails (and changes nothing) unless afterwards no wrap of the
    /// owner is left on an older KEK. All earlier sessions are revoked.
    pub async fn rotate_password(
        &self,
        authenticated_user: &AuthenticatedUser,
        command: RotatePasswordCommand,
    ) -> Result<AuthSession> {
        require_user_principal(authenticated_user)?;
        let owner_id = authenticated_user.owner_user_id;

        validate_auth_key(&command.current_auth_key)?;
        validate_auth_key(&command.new_auth_key)?;
        let kek_public_key = normalize_kek_public_key(&command.kek_public_key)?;

        let transaction = self
            .db
            .connection
            .begin()
            .await
            .map_err(|e| AppError::Database(e.into()))?;
        // Locks the user row, so two rotations of one account run one after the other.
        let user = Users::find_by_id(owner_id)
            .lock_exclusive()
            .one(&transaction)
            .await
            .map_err(|e| AppError::Database(e.into()))?
            .ok_or_else(|| AppError::Auth("invalid bearer token".to_string()))?;
        assert_auth_key_matches(&command.current_auth_key, &user.auth_key_hash)?;

        recovery::reseal_for_rotation(&transaction, owner_id, command.recovery).await?;

        let existing_keks = repository::list_kek_metadata_for_user(&transaction, owner_id).await?;
        if existing_keks
            .iter()
            .any(|metadata| metadata.kek_public_key == kek_public_key)
        {
            return Err(AppError::Validation(
                "the new password must differ from the current and earlier passwords".to_string(),
            ));
        }
        let next_epoch_version = existing_keks
            .iter()
            .map(|metadata| metadata.kek_epoch_version)
            .max()
            .unwrap_or(0)
            + 1;
        let now = Utc::now().fixed_offset();

        let owned_resource_ids: std::collections::HashSet<Uuid> = Deks::find()
            .filter(deks_entity::Column::UserId.eq(owner_id))
            .all(&transaction)
            .await
            .map_err(|e| AppError::Database(e.into()))?
            .into_iter()
            .map(|row| row.resource_id)
            .collect();
        let rewrapped = validate_owner_rewraps(
            command.rewrapped_deks,
            owner_id,
            &kek_public_key,
            &owned_resource_ids,
        )?;

        let kdf_version = match command.new_kdf_version {
            Some(version) => validate_kdf_version(version)?,
            None => user.kdf_version,
        };
        let updated_user = repository::rotate_user_auth_key_hash(
            &transaction,
            user,
            hash_auth_key(&command.new_auth_key),
            kdf_version,
        )
        .await?;
        repository::insert_kek_metadata(
            &transaction,
            owner_id,
            kek_public_key.clone(),
            next_epoch_version,
            now,
        )
        .await?;
        deks::upsert_wrapped_deks(&transaction, rewrapped, now).await?;

        let stale_wraps = Deks::find()
            .filter(deks_entity::Column::UserId.eq(owner_id))
            .filter(deks_entity::Column::KekPublicKey.ne(kek_public_key.clone()))
            .count(&transaction)
            .await
            .map_err(|e| AppError::Database(e.into()))?;
        if stale_wraps > 0 {
            transaction
                .rollback()
                .await
                .map_err(|e| AppError::Database(e.into()))?;
            return Err(AppError::Conflict(format!(
                "{stale_wraps} record(s) were not rewrapped for the new password (they changed meanwhile); fetch the wraps again and retry"
            )));
        }

        let mut pins: std::collections::HashMap<Uuid, String> = std::collections::HashMap::new();
        for pin in command.api_user_pins {
            pins.insert(pin.api_user_id, normalize_kek_pin(&pin.kek_pin_hex)?);
        }
        let api_users = repository::list_api_users_for_owner(&transaction, owner_id).await?;
        if let Some(unknown) = pins
            .keys()
            .find(|id| !api_users.iter().any(|api_user| api_user.id == **id))
        {
            return Err(AppError::Validation(format!(
                "apiUserPins names {unknown}, which is not an api user of this account"
            )));
        }
        for api_user in api_users {
            let pin = pins.remove(&api_user.id);
            repository::set_api_user_pin(&transaction, api_user, pin).await?;
        }

        transaction
            .commit()
            .await
            .map_err(|e| AppError::Database(e.into()))?;

        let kek_metadatas =
            repository::list_kek_metadata_for_user(&self.db.connection, owner_id).await?;

        self.build_auth_session(
            &updated_user,
            repository::PrincipalRecord {
                principal_id: updated_user.id,
                owner_user_id: updated_user.id,
                kind: PrincipalKind::User,
                email: Some(updated_user.email.clone()),
                username: None,
            },
            kek_metadatas,
        )
        .await
    }

    /// Every wrapped DEK of the signed-in owner (all resource kinds,
    /// including api-user labels and the settings row): what a password
    /// change has to rewrap.
    pub async fn list_owner_deks(
        &self,
        authenticated_user: &AuthenticatedUser,
    ) -> Result<Vec<OwnerWrappedDek>> {
        require_user_principal(authenticated_user)?;

        Ok(Deks::find()
            .filter(deks_entity::Column::UserId.eq(authenticated_user.owner_user_id))
            .all(&self.db.connection)
            .await
            .map_err(|e| AppError::Database(e.into()))?
            .into_iter()
            .map(|row| OwnerWrappedDek {
                resource_id: row.resource_id,
                wrapped_dek: crate::handlers::dek_support::to_wrapped_dek_payload(row),
            })
            .collect())
    }

    /// Replaces wraps of the owner that are still on an older KEK with copies
    /// for the latest one (a record written by another device while the
    /// password changed). Only existing wraps of the owner are touched.
    pub async fn rewrap_owner_deks(
        &self,
        authenticated_user: &AuthenticatedUser,
        rewrapped_deks: Vec<ResourceWrappedDekCommand>,
    ) -> Result<u64> {
        require_user_principal(authenticated_user)?;
        let owner_id = authenticated_user.owner_user_id;
        let latest_kek = repository::list_kek_metadata_for_user(&self.db.connection, owner_id)
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| {
                AppError::Internal("missing kek metadata for the account".to_string())
            })?;
        let owned_resource_ids: std::collections::HashSet<Uuid> = Deks::find()
            .filter(deks_entity::Column::UserId.eq(owner_id))
            .all(&self.db.connection)
            .await
            .map_err(|e| AppError::Database(e.into()))?
            .into_iter()
            .map(|row| row.resource_id)
            .collect();
        let rewrapped = validate_owner_rewraps(
            rewrapped_deks,
            owner_id,
            &latest_kek.kek_public_key,
            &owned_resource_ids,
        )?;
        let count = rewrapped.len() as u64;
        deks::upsert_wrapped_deks(&self.db.connection, rewrapped, Utc::now().fixed_offset())
            .await?;
        Ok(count)
    }

    /// Stores the owner's pin of an api user's KEK (see the migration that
    /// added `kek_pin_hex`). The server can't check it; the owner's client does.
    pub async fn set_api_user_pin(
        &self,
        authenticated_user: &AuthenticatedUser,
        api_user_id: Uuid,
        kek_pin_hex: &str,
    ) -> Result<ApiUserRecord> {
        require_user_principal(authenticated_user)?;
        let pin = normalize_kek_pin(kek_pin_hex)?;
        let api_user = repository::find_api_user_by_id(&self.db.connection, api_user_id)
            .await?
            .filter(|api_user| api_user.user_id == authenticated_user.owner_user_id)
            .ok_or_else(|| AppError::NotFound("api user not found".to_string()))?;
        let api_user =
            repository::set_api_user_pin(&self.db.connection, api_user, Some(pin)).await?;

        self.build_api_user_record(authenticated_user.principal_id, api_user)
            .await
    }

    pub async fn list_linked_principals(
        &self,
        authenticated_user: &AuthenticatedUser,
    ) -> Result<Vec<LinkedPrincipal>> {
        repository::list_linked_principals_for_owner(
            &self.db.connection,
            authenticated_user.owner_user_id,
        )
        .await?
        .into_iter()
        .map(map_linked_principal)
        .collect()
    }

    pub async fn get_kek_migration_status(
        &self,
        authenticated_user: &AuthenticatedUser,
    ) -> Result<KekMigrationStatus> {
        let kek_metadatas = repository::list_kek_metadata_for_user(
            &self.db.connection,
            authenticated_user.principal_id,
        )
        .await?;
        let latest_kek = kek_metadatas
            .iter()
            .max_by_key(|metadata| metadata.kek_epoch_version)
            .ok_or_else(|| {
                AppError::Internal("missing kek metadata for the account".to_string())
            })?;

        let total_deks = Deks::find()
            .filter(deks_entity::Column::UserId.eq(authenticated_user.principal_id))
            .all(&self.db.connection)
            .await
            .map_err(|e| AppError::Database(e.into()))?;
        let total_latest_kek_deks = total_deks
            .iter()
            .filter(|dek| dek.kek_public_key == latest_kek.kek_public_key)
            .count() as u64;
        let pending_dek_count = (total_deks.len() as u64).saturating_sub(total_latest_kek_deks);

        Ok(KekMigrationStatus {
            all_deks_use_latest_kek: pending_dek_count == 0,
            latest_kek_dek_count: total_latest_kek_deks,
            latest_kek_epoch_version: latest_kek.kek_epoch_version,
            latest_kek_public_key: latest_kek.kek_public_key.clone(),
            pending_dek_count,
            total_dek_count: total_deks.len() as u64,
        })
    }

    pub async fn list_api_users(
        &self,
        authenticated_user: &AuthenticatedUser,
    ) -> Result<Vec<ApiUserRecord>> {
        require_user_principal(authenticated_user)?;

        let api_users = repository::list_api_users_for_owner(
            &self.db.connection,
            authenticated_user.owner_user_id,
        )
        .await?;
        let mut output = Vec::with_capacity(api_users.len());

        for api_user in api_users {
            output.push(
                self.build_api_user_record(authenticated_user.principal_id, api_user)
                    .await?,
            );
        }

        Ok(output)
    }

    pub async fn get_api_user(
        &self,
        authenticated_user: &AuthenticatedUser,
        api_user_id: Uuid,
    ) -> Result<ApiUserRecord> {
        require_user_principal(authenticated_user)?;

        let api_user = repository::find_api_user_by_id(&self.db.connection, api_user_id)
            .await?
            .filter(|api_user| api_user.user_id == authenticated_user.owner_user_id)
            .ok_or_else(|| AppError::NotFound("api user not found".to_string()))?;

        self.build_api_user_record(authenticated_user.principal_id, api_user)
            .await
    }

    pub async fn create_api_user(
        &self,
        authenticated_user: &AuthenticatedUser,
        command: CreateApiUserCommand,
    ) -> Result<ApiUserRecord> {
        require_user_principal(authenticated_user)?;
        validate_auth_key(&command.auth_key)?;
        let kek_public_key = normalize_kek_public_key(&command.kek_public_key)?;
        validate_encrypted_payload(&command.encrypted_label, "encryptedLabel")?;
        let label_deks = map_wrapped_deks(&command.encrypted_label_deks)?;
        let kek_pin_hex = command
            .kek_pin_hex
            .as_deref()
            .map(normalize_kek_pin)
            .transpose()?;

        if repository::find_api_user_by_id(&self.db.connection, command.api_user_id)
            .await?
            .is_some()
        {
            return Err(AppError::Validation(
                "an api user already exists for this id".to_string(),
            ));
        }

        let linked_principals = repository::list_linked_principals_for_owner(
            &self.db.connection,
            authenticated_user.owner_user_id,
        )
        .await?;
        let owner_principal = linked_principals
            .iter()
            .find(|principal| principal.principal.principal_id == authenticated_user.owner_user_id)
            .ok_or_else(|| AppError::Internal("missing owner principal metadata".to_string()))?;

        validate_label_deks(
            &label_deks,
            authenticated_user.owner_user_id,
            command.api_user_id,
            &owner_principal.latest_kek.kek_public_key,
            &kek_public_key,
        )?;

        let now = Utc::now().fixed_offset();
        let transaction = self
            .db
            .connection
            .begin()
            .await
            .map_err(|e| AppError::Database(e.into()))?;

        let api_user = repository::insert_api_user(
            &transaction,
            repository::NewApiUserRecord {
                id: command.api_user_id,
                owner_user_id: authenticated_user.owner_user_id,
                username: generate_api_username(command.api_user_id),
                auth_key_hash: hash_auth_key(&command.auth_key),
                label_algorithm: command.encrypted_label.algorithm.trim().to_owned(),
                label_ciphertext_hex: command
                    .encrypted_label
                    .ciphertext_hex
                    .trim()
                    .to_ascii_lowercase(),
                label_nonce_hex: command
                    .encrypted_label
                    .nonce_hex
                    .trim()
                    .to_ascii_lowercase(),
                label_version: command.encrypted_label.version,
                kek_pin_hex,
                created_at: now,
                updated_at: now,
            },
        )
        .await?;

        repository::insert_kek_metadata(&transaction, api_user.id, kek_public_key.clone(), 1, now)
            .await?;
        deks::upsert_wrapped_deks(
            &transaction,
            label_deks
                .into_iter()
                .map(|wrapped_dek| deks::ResourceWrappedDek {
                    resource_id: api_user.id,
                    wrapped_dek,
                })
                .collect(),
            now,
        )
        .await?;

        transaction
            .commit()
            .await
            .map_err(|e| AppError::Database(e.into()))?;

        self.build_api_user_record(authenticated_user.principal_id, api_user)
            .await
    }

    pub async fn delete_api_user(
        &self,
        authenticated_user: &AuthenticatedUser,
        api_user_id: Uuid,
    ) -> Result<()> {
        require_user_principal(authenticated_user)?;

        let api_user = repository::find_api_user_by_id(&self.db.connection, api_user_id)
            .await?
            .filter(|api_user| api_user.user_id == authenticated_user.owner_user_id)
            .ok_or_else(|| AppError::NotFound("api user not found".to_string()))?;

        let transaction = self
            .db
            .connection
            .begin()
            .await
            .map_err(|e| AppError::Database(e.into()))?;

        delete_api_user_records(&transaction, api_user.id).await?;

        transaction
            .commit()
            .await
            .map_err(|e| AppError::Database(e.into()))?;

        Ok(())
    }

    pub async fn delete_account(&self, authenticated_user: &AuthenticatedUser) -> Result<()> {
        require_user_principal(authenticated_user)?;

        let transaction = self
            .db
            .connection
            .begin()
            .await
            .map_err(|e| AppError::Database(e.into()))?;

        let api_users =
            repository::list_api_users_for_owner(&transaction, authenticated_user.owner_user_id)
                .await?;
        for api_user in api_users {
            delete_api_user_records(&transaction, api_user.id).await?;
        }

        deks::delete_wrapped_deks_for_principal(&transaction, authenticated_user.owner_user_id)
            .await?;
        repository::delete_kek_metadata_for_user(&transaction, authenticated_user.owner_user_id)
            .await?;
        repository::delete_user(&transaction, authenticated_user.owner_user_id).await?;

        transaction
            .commit()
            .await
            .map_err(|e| AppError::Database(e.into()))?;

        Ok(())
    }

    pub async fn provision_api_user_deks(
        &self,
        authenticated_user: &AuthenticatedUser,
        api_user_id: Uuid,
        commands: Vec<ProvisionApiUserDekCommand>,
    ) -> Result<ApiUserRecord> {
        require_user_principal(authenticated_user)?;

        let api_user = repository::find_api_user_by_id(&self.db.connection, api_user_id)
            .await?
            .filter(|api_user| api_user.user_id == authenticated_user.owner_user_id)
            .ok_or_else(|| AppError::NotFound("api user not found".to_string()))?;
        let latest_kek = repository::list_kek_metadata_for_user(&self.db.connection, api_user.id)
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| {
                AppError::Internal("missing kek metadata for the api user".to_string())
            })?;

        let mut wrapped_deks = Vec::with_capacity(commands.len());
        for command in commands {
            // A resource only counts as owned by this account if the owner
            // principal already has a wrap for it — that's how it got
            // created in the first place, so this is sufficient proof of
            // ownership without re-checking all six resource tables.
            let owner_wrap = deks::find_wrapped_dek(
                &self.db.connection,
                command.resource_id,
                authenticated_user.owner_user_id,
            )
            .await?;
            if owner_wrap.is_none() {
                return Err(AppError::Validation(
                    "resourceId must reference a resource owned by the account".to_string(),
                ));
            }

            let wrapped_dek = crate::models::map_wrapped_dek(&command.wrapped_dek)?;

            if wrapped_dek.user_id != api_user.id {
                return Err(AppError::Validation(
                    "wrappedDeks.userId must match the provisioned api user".to_string(),
                ));
            }

            if wrapped_dek.kek_public_key != latest_kek.kek_public_key {
                return Err(AppError::Validation(
                    "wrappedDeks.kekId must match the api user's latest KEK id".to_string(),
                ));
            }

            wrapped_deks.push(deks::ResourceWrappedDek {
                resource_id: command.resource_id,
                wrapped_dek,
            });
        }

        let now = Utc::now().fixed_offset();
        deks::upsert_wrapped_deks(&self.db.connection, wrapped_deks, now).await?;

        self.build_api_user_record(authenticated_user.principal_id, api_user)
            .await
    }

    pub(super) async fn build_auth_session(
        &self,
        owner_user: &users::Model,
        current_principal: repository::PrincipalRecord,
        kek_metadatas: Vec<crate::entities::kek_metadata::Model>,
    ) -> Result<AuthSession> {
        let linked_principals =
            repository::list_linked_principals_for_owner(&self.db.connection, owner_user.id)
                .await?
                .into_iter()
                .map(map_linked_principal)
                .collect::<Result<Vec<_>>>()?;

        Ok(AuthSession {
            current_principal: map_principal_summary(&current_principal),
            kek_metadatas: kek_metadatas.into_iter().map(map_kek_metadata).collect(),
            linked_principals,
            token: self.issue_token(&current_principal, owner_user, TokenType::Access)?,
            refresh_token: self.issue_token(&current_principal, owner_user, TokenType::Refresh)?,
            user_id: owner_user.id,
            email: owner_user.email.clone(),
        })
    }

    async fn build_api_user_record(
        &self,
        current_principal_id: Uuid,
        api_user: crate::entities::api_users::Model,
    ) -> Result<ApiUserRecord> {
        let latest_kek = repository::list_kek_metadata_for_user(&self.db.connection, api_user.id)
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| {
                AppError::Internal("missing kek metadata for the api user".to_string())
            })?;
        let encrypted_label_dek =
            deks::find_wrapped_dek(&self.db.connection, api_user.id, current_principal_id)
                .await?
                .ok_or_else(|| {
                    AppError::Internal("missing label dek for the current principal".to_string())
                })?;

        Ok(ApiUserRecord {
            created_at: api_user.created_at.to_rfc3339(),
            encrypted_label: EncryptedPayload {
                algorithm: api_user.label_algorithm,
                ciphertext_hex: api_user.label_ciphertext_hex,
                nonce_hex: api_user.label_nonce_hex,
                version: api_user.label_version,
            },
            encrypted_label_dek: WrappedDekPayload {
                user_id: encrypted_label_dek.user_id,
                kek_public_key: encrypted_label_dek.kek_public_key,
                algorithm: encrypted_label_dek.algorithm,
                kem_ciphertext_hex: encrypted_label_dek.kem_ciphertext_hex,
                wrapped_dek_hex: encrypted_label_dek.wrapped_dek_hex,
                nonce_hex: encrypted_label_dek.nonce_hex,
                version: encrypted_label_dek.version,
            },
            id: api_user.id,
            latest_kek_epoch_version: latest_kek.kek_epoch_version,
            latest_kek_public_key: latest_kek.kek_public_key,
            kek_pin_hex: api_user.kek_pin_hex,
            updated_at: api_user.updated_at.to_rfc3339(),
            username: api_user.username,
        })
    }

    fn issue_token(
        &self,
        current_principal: &repository::PrincipalRecord,
        owner_user: &users::Model,
        token_type: TokenType,
    ) -> Result<String> {
        let ttl_minutes = match token_type {
            TokenType::Access => self.access_ttl_minutes,
            TokenType::Refresh => self.refresh_ttl_minutes,
        };
        let expires_at = Utc::now()
            .checked_add_signed(chrono::Duration::minutes(ttl_minutes))
            .ok_or_else(|| {
                AppError::Internal("failed to calculate the session expiry".to_string())
            })?;
        let claims = Claims {
            sub: current_principal.principal_id.to_string(),
            owner_user_id: current_principal.owner_user_id.to_string(),
            email: owner_user.email.clone(),
            principal_kind: current_principal.kind,
            token_type,
            session_version: match current_principal.kind {
                PrincipalKind::User => owner_user.session_version,
                PrincipalKind::ApiUser => 0,
            },
            exp: expires_at.timestamp() as usize,
        };

        encode(
            &Header::default(),
            &claims,
            &EncodingKey::from_secret(self.jwt_secret.as_bytes()),
        )
        .map_err(|_| AppError::Internal("failed to issue the session token".to_string()))
    }
}

async fn delete_api_user_records<C>(db: &C, api_user_id: Uuid) -> Result<()>
where
    C: ConnectionTrait,
{
    deks::delete_wrapped_deks_for_principal(db, api_user_id).await?;
    repository::delete_kek_metadata_for_user(db, api_user_id).await?;
    repository::delete_api_user(db, api_user_id).await?;

    Ok(())
}

pub(super) fn normalize_email(email: &str) -> Result<String> {
    let normalized = email.trim().to_ascii_lowercase();
    if normalized.is_empty() || !normalized.contains('@') {
        return Err(AppError::Validation(
            "a valid email address is required".to_string(),
        ));
    }

    Ok(normalized)
}

fn normalize_username(username: &str) -> Result<String> {
    let normalized = username.trim().to_ascii_lowercase();

    if normalized.is_empty() {
        return Err(AppError::Validation(
            "a valid username is required".to_string(),
        ));
    }

    Ok(normalized)
}

pub(super) fn validate_auth_key(auth_key: &str) -> Result<()> {
    if auth_key.trim().len() < 32 {
        return Err(AppError::Validation(
            "authKey must be a non-empty derived key string".to_string(),
        ));
    }

    Ok(())
}

pub(super) fn assert_auth_key_matches(auth_key: &str, auth_key_hash: &str) -> Result<()> {
    let supplied_hash = hash_auth_key(auth_key);
    if supplied_hash
        .as_bytes()
        .ct_eq(auth_key_hash.as_bytes())
        .unwrap_u8()
        != 1
    {
        return Err(AppError::Auth(INVALID_LOGIN.to_string()));
    }

    Ok(())
}

/// A pin is an HMAC-SHA256 tag: 32 bytes, hex.
fn normalize_kek_pin(kek_pin_hex: &str) -> Result<String> {
    let normalized = kek_pin_hex.trim().to_ascii_lowercase();
    match hex::decode(&normalized) {
        Ok(bytes) if bytes.len() == 32 => Ok(normalized),
        _ => Err(AppError::Validation(
            "kekPinHex must be 32 bytes of hex".to_string(),
        )),
    }
}

/// Checks rewrapped DEKs of the owner: each targets the owner and
/// `kek_public_key`, names a resource the owner already has a wrap for, and
/// appears once.
fn validate_owner_rewraps(
    rewrapped_deks: Vec<ResourceWrappedDekCommand>,
    owner_id: Uuid,
    kek_public_key: &str,
    owned_resource_ids: &std::collections::HashSet<Uuid>,
) -> Result<Vec<deks::ResourceWrappedDek>> {
    let mut seen = std::collections::HashSet::new();
    let mut output = Vec::with_capacity(rewrapped_deks.len());
    for entry in rewrapped_deks {
        let wrapped_dek = crate::models::map_wrapped_dek(&entry.wrapped_dek)?;
        if wrapped_dek.user_id != owner_id {
            return Err(AppError::Validation(
                "rewrappedDeks must all be wrapped for the account owner".to_string(),
            ));
        }
        if wrapped_dek.kek_public_key != kek_public_key {
            return Err(AppError::Validation(
                "rewrappedDeks must all be wrapped for the new KEK".to_string(),
            ));
        }
        if !owned_resource_ids.contains(&entry.resource_id) {
            return Err(AppError::Validation(
                "rewrappedDeks names a resource the account has no key for".to_string(),
            ));
        }
        if !seen.insert(entry.resource_id) {
            return Err(AppError::Validation(
                "rewrappedDeks names a resource twice".to_string(),
            ));
        }
        output.push(deks::ResourceWrappedDek {
            resource_id: entry.resource_id,
            wrapped_dek,
        });
    }
    Ok(output)
}

fn normalize_auth_salt(auth_salt: &str) -> Result<String> {
    const AUTH_SALT_BYTES: usize = 16;

    let normalized = auth_salt.trim().to_ascii_lowercase();
    let decoded = hex::decode(&normalized).map_err(|_| {
        AppError::Validation("saltHex must be a valid hexadecimal string".to_string())
    })?;

    if decoded.len() != AUTH_SALT_BYTES {
        return Err(AppError::Validation(
            "saltHex must contain a 16-byte password salt".to_string(),
        ));
    }

    Ok(normalized)
}

/// One message for every failed login, whether the account exists or not.
const INVALID_LOGIN: &str = "invalid email or password";

/// A stand-in salt for an email without an account: 16 bytes, always the
/// same for the same email, not predictable without the server secret.
fn decoy_salt(server_secret: &str, email: &str) -> String {
    let digest = Sha512::new()
        .chain_update(b"plandera:decoy-salt:v1\0")
        .chain_update(server_secret.as_bytes())
        .chain_update(b"\0")
        .chain_update(email.as_bytes())
        .finalize();
    hex::encode(&digest[..16])
}

pub(super) fn hash_auth_key(auth_key: &str) -> String {
    hex::encode(Sha512::digest(auth_key.as_bytes()))
}

fn map_kek_metadata(metadata: crate::entities::kek_metadata::Model) -> KekMetadata {
    KekMetadata {
        kek_epoch_version: metadata.kek_epoch_version,
        kek_public_key: metadata.kek_public_key,
    }
}

fn map_principal_summary(principal: &repository::PrincipalRecord) -> PrincipalSummary {
    PrincipalSummary {
        id: principal.principal_id,
        kind: principal.kind,
        email: principal.email.clone(),
        username: principal.username.clone(),
    }
}

fn map_linked_principal(
    linked_principal: repository::LinkedPrincipalRecord,
) -> Result<LinkedPrincipal> {
    Ok(LinkedPrincipal {
        id: linked_principal.principal.principal_id,
        kind: linked_principal.principal.kind,
        email: linked_principal.principal.email,
        username: linked_principal.principal.username,
        latest_kek_epoch_version: linked_principal.latest_kek.kek_epoch_version,
        latest_kek_public_key: linked_principal.latest_kek.kek_public_key,
        kek_pin_hex: linked_principal.kek_pin_hex,
    })
}

pub(super) fn require_user_principal(authenticated_user: &AuthenticatedUser) -> Result<()> {
    if authenticated_user.principal_kind != PrincipalKind::User {
        return Err(AppError::Validation(
            "this action requires a primary user session".to_string(),
        ));
    }

    Ok(())
}

fn generate_api_username(api_user_id: Uuid) -> String {
    let compact = api_user_id.simple().to_string();
    format!("api-{}", &compact[..16])
}

fn validate_label_deks(
    wrapped_deks: &[deks::WrappedDek],
    owner_user_id: Uuid,
    api_user_id: Uuid,
    owner_kek_public_key: &str,
    api_user_kek_public_key: &str,
) -> Result<()> {
    if wrapped_deks.len() != 2 {
        return Err(AppError::Validation(
            "encryptedLabelDeks must contain exactly the owner and api user wraps".to_string(),
        ));
    }

    let owner_wrapped_dek = wrapped_deks
        .iter()
        .find(|wrapped_dek| wrapped_dek.user_id == owner_user_id)
        .ok_or_else(|| {
            AppError::Validation("encryptedLabelDeks must contain the owner wrap".to_string())
        })?;
    let api_wrapped_dek = wrapped_deks
        .iter()
        .find(|wrapped_dek| wrapped_dek.user_id == api_user_id)
        .ok_or_else(|| {
            AppError::Validation("encryptedLabelDeks must contain the api user wrap".to_string())
        })?;

    if owner_wrapped_dek.kek_public_key != owner_kek_public_key {
        return Err(AppError::Validation(
            "encryptedLabelDeks owner wrap must target the owner's latest KEK id".to_string(),
        ));
    }

    if api_wrapped_dek.kek_public_key != api_user_kek_public_key {
        return Err(AppError::Validation(
            "encryptedLabelDeks api user wrap must target the api user's KEK id".to_string(),
        ));
    }

    Ok(())
}

impl FromRequestParts<AppState> for AuthenticatedUser {
    type Rejection = AppError;

    fn from_request_parts(
        parts: &mut Parts,
        _state: &AppState,
    ) -> impl std::future::Future<Output = std::result::Result<Self, Self::Rejection>> + Send {
        let result = parts
            .extensions
            .get::<AuthenticatedUser>()
            .cloned()
            .ok_or_else(|| AppError::Auth("user not found in request".to_string()));

        ready(result)
    }
}

/// How long a handover code can be redeemed. The receiving page redeems it
/// right after the redirect, so this only has to cover one page load.
const HANDOVER_TTL_SECONDS: i64 = 120;
/// Upper bound for the browser-encrypted payload (a crypt key plus AES-GCM
/// overhead is well under 200 characters).
const MAX_HANDOVER_PAYLOAD_LEN: usize = 4096;

pub struct HandoverTicket {
    pub code: String,
    pub expires_at: String,
}

pub struct RedeemedHandover {
    pub session: AuthSession,
    pub encrypted_payload: Option<String>,
}

impl AuthService {
    /// Creates a one-time code that lets the other Plandera site take over
    /// this user's session (a fresh access and refresh token pair).
    ///
    /// `encrypted_payload` is the user's crypt key, encrypted in the browser
    /// with a key that only travels in the URL fragment; the server stores it
    /// without being able to read it.
    pub async fn create_handover(
        &self,
        authenticated_user: &AuthenticatedUser,
        encrypted_payload: Option<String>,
    ) -> Result<HandoverTicket> {
        if authenticated_user.principal_kind != PrincipalKind::User {
            return Err(AppError::Auth(
                "only the account owner can hand over a session".to_string(),
            ));
        }
        if let Some(payload) = &encrypted_payload {
            let well_formed = !payload.is_empty()
                && payload.len() <= MAX_HANDOVER_PAYLOAD_LEN
                && payload
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
            if !well_formed {
                return Err(AppError::Validation(
                    "encryptedPayload must be base64url, at most 4096 characters".to_string(),
                ));
            }
        }

        let mut code_bytes = [0u8; 32];
        rand::RngCore::fill_bytes(&mut rand::rng(), &mut code_bytes);
        let code = base64::Engine::encode(
            &base64::engine::general_purpose::URL_SAFE_NO_PAD,
            code_bytes,
        );

        let now = Utc::now().fixed_offset();
        let expires_at = now + chrono::Duration::seconds(HANDOVER_TTL_SECONDS);

        // Expired codes are useless; drop them as we go.
        session_handovers::Entity::delete_many()
            .filter(session_handovers::Column::ExpiresAt.lt(now))
            .exec(&self.db.connection)
            .await?;

        session_handovers::ActiveModel {
            id: Set(Uuid::new_v4()),
            code_hash: Set(hash_handover_code(&code)),
            user_id: Set(authenticated_user.owner_user_id),
            encrypted_payload: Set(encrypted_payload),
            created_at: Set(now),
            expires_at: Set(expires_at),
            consumed_at: Set(None),
        }
        .insert(&self.db.connection)
        .await?;

        Ok(HandoverTicket {
            code,
            expires_at: expires_at.to_rfc3339(),
        })
    }

    /// Redeems a handover code once and signs its user in. A code that is
    /// unknown, expired or already used fails the same way.
    pub async fn redeem_handover(&self, code: &str) -> Result<RedeemedHandover> {
        let invalid = || AppError::Auth("invalid or expired handover code".to_string());
        if code.len() != 43
            || !code
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err(invalid());
        }

        let code_hash = hash_handover_code(code);
        let now = Utc::now().fixed_offset();

        // Claim the code atomically, so it works once even with several
        // backend replicas racing for it.
        let claimed = session_handovers::Entity::update_many()
            .col_expr(session_handovers::Column::ConsumedAt, Expr::value(now))
            .filter(session_handovers::Column::CodeHash.eq(code_hash.clone()))
            .filter(session_handovers::Column::ConsumedAt.is_null())
            .filter(session_handovers::Column::ExpiresAt.gt(now))
            .exec(&self.db.connection)
            .await?;
        if claimed.rows_affected != 1 {
            return Err(invalid());
        }

        let handover = session_handovers::Entity::find()
            .filter(session_handovers::Column::CodeHash.eq(code_hash))
            .one(&self.db.connection)
            .await?
            .ok_or_else(invalid)?;
        let user = repository::find_user_by_id(&self.db.connection, handover.user_id)
            .await?
            .ok_or_else(invalid)?;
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

        Ok(RedeemedHandover {
            session,
            encrypted_payload: handover.encrypted_payload,
        })
    }
}

fn hash_handover_code(code: &str) -> String {
    hex::encode(Sha512::digest(code.as_bytes()))
}

/// Pulls the bearer token directly out of the Authorization header — used by
/// the auth middleware itself before `AuthenticatedUser` has been inserted
/// into the request extensions.
pub fn extract_bearer_token(parts: &Parts) -> Result<&str> {
    let authorization_header = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| AppError::Auth("missing bearer token".to_string()))?;

    authorization_header
        .strip_prefix("Bearer ")
        .or_else(|| authorization_header.strip_prefix("bearer "))
        .ok_or_else(|| AppError::Auth("missing bearer token".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_email_trims_and_lowercases() {
        assert_eq!(
            normalize_email("  USER@Example.COM  ").unwrap(),
            "user@example.com"
        );
    }

    #[test]
    fn normalize_email_rejects_missing_at_symbol() {
        assert!(normalize_email("not-an-email").is_err());
    }

    #[test]
    fn validate_auth_key_accepts_32_character_key() {
        assert!(validate_auth_key(&"a".repeat(32)).is_ok());
    }

    #[test]
    fn validate_auth_key_rejects_short_key() {
        assert!(validate_auth_key("short-key").is_err());
    }

    #[test]
    fn normalize_auth_salt_trims_and_lowercases() {
        assert_eq!(
            normalize_auth_salt("  AABBCCDDEEFF00112233445566778899  ").unwrap(),
            "aabbccddeeff00112233445566778899"
        );
    }

    #[test]
    fn normalize_auth_salt_rejects_invalid_hex() {
        assert!(normalize_auth_salt("not-hex").is_err());
    }

    #[test]
    fn normalize_auth_salt_rejects_wrong_byte_length() {
        assert!(normalize_auth_salt("aabbccdd").is_err());
    }

    #[test]
    fn hash_auth_key_is_deterministic_and_distinguishes_input() {
        let a = hash_auth_key("client-derived-auth-key-material");
        let b = hash_auth_key("client-derived-auth-key-material");
        let c = hash_auth_key("different-material");

        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_eq!(a.len(), 128); // SHA-512 hex digest
    }

    #[test]
    fn assert_auth_key_matches_rejects_wrong_key() {
        let hash = hash_auth_key("correct-key");
        assert!(assert_auth_key_matches("correct-key", &hash).is_ok());
        assert!(assert_auth_key_matches("wrong-key", &hash).is_err());
    }

    #[test]
    fn normalize_kek_public_key_requires_1184_bytes() {
        let valid = "aa".repeat(1184);
        let invalid = "aa".repeat(100);

        assert!(normalize_kek_public_key(&valid).is_ok());
        assert!(normalize_kek_public_key(&invalid).is_err());
    }

    #[test]
    fn issue_and_authenticate_access_token_round_trips() {
        let service = AuthService {
            db: Database {
                connection: sea_orm::DatabaseConnection::Disconnected,
            },
            jwt_secret: "test-secret-for-unit-tests".to_string(),
            access_ttl_minutes: 15,
            refresh_ttl_minutes: 43_200,
        };
        let owner_id = Uuid::new_v4();
        let owner = users::Model {
            id: owner_id,
            email: "person@example.com".to_string(),
            auth_key_hash: "unused".to_string(),
            auth_salt: None,
            session_version: 0,
            kdf_version: 1,
            created_at: chrono::Utc::now().fixed_offset(),
            updated_at: chrono::Utc::now().fixed_offset(),
        };
        let principal = repository::PrincipalRecord {
            principal_id: owner_id,
            owner_user_id: owner_id,
            kind: PrincipalKind::User,
            email: Some(owner.email.clone()),
            username: None,
        };

        let token = service
            .issue_token(&principal, &owner, TokenType::Access)
            .unwrap();
        let authenticated = service.authenticate_access_token(&token).unwrap();

        assert_eq!(authenticated.principal_id, owner_id);
        assert_eq!(authenticated.owner_user_id, owner_id);
        assert_eq!(authenticated.principal_kind, PrincipalKind::User);

        // A refresh token must not authenticate as an access token.
        let refresh_token = service
            .issue_token(&principal, &owner, TokenType::Refresh)
            .unwrap();
        assert!(service.authenticate_access_token(&refresh_token).is_err());
    }

    fn test_service(secret: &str, access_ttl_minutes: i64) -> AuthService {
        AuthService {
            db: Database {
                connection: sea_orm::DatabaseConnection::Disconnected,
            },
            jwt_secret: secret.to_string(),
            access_ttl_minutes,
            refresh_ttl_minutes: 43_200,
        }
    }

    fn test_principal() -> (users::Model, repository::PrincipalRecord) {
        let owner_id = Uuid::new_v4();
        let owner = users::Model {
            id: owner_id,
            email: "person@example.com".to_string(),
            auth_key_hash: "unused".to_string(),
            auth_salt: None,
            session_version: 0,
            kdf_version: 1,
            created_at: chrono::Utc::now().fixed_offset(),
            updated_at: chrono::Utc::now().fixed_offset(),
        };
        let principal = repository::PrincipalRecord {
            principal_id: owner_id,
            owner_user_id: owner_id,
            kind: PrincipalKind::User,
            email: Some(owner.email.clone()),
            username: None,
        };
        (owner, principal)
    }

    fn b64url(bytes: &[u8]) -> String {
        base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, bytes)
    }

    #[test]
    fn access_token_cannot_be_used_as_refresh_token() {
        let service = test_service("test-secret-for-unit-tests", 15);
        let (owner, principal) = test_principal();
        let access = service
            .issue_token(&principal, &owner, TokenType::Access)
            .unwrap();

        assert!(service.authenticate_refresh_token(&access).is_err());
    }

    #[test]
    fn token_signed_with_another_secret_is_rejected() {
        let (owner, principal) = test_principal();
        let forged = test_service("attacker-secret", 15)
            .issue_token(&principal, &owner, TokenType::Access)
            .unwrap();

        assert!(
            test_service("test-secret-for-unit-tests", 15)
                .authenticate_access_token(&forged)
                .is_err()
        );
    }

    #[test]
    fn token_with_changed_claims_is_rejected() {
        let service = test_service("test-secret-for-unit-tests", 15);
        let (owner, principal) = test_principal();
        let token = service
            .issue_token(&principal, &owner, TokenType::Access)
            .unwrap();
        let parts: Vec<&str> = token.split('.').collect();

        // Same signature, but the claims now name another user.
        let other = Uuid::new_v4().to_string();
        let claims = serde_json::json!({
            "sub": other,
            "ownerUserId": other,
            "email": "victim@example.com",
            "principalKind": "user",
            "tokenType": "access",
            "exp": (Utc::now().timestamp() + 600) as usize,
        });
        let tampered = format!(
            "{}.{}.{}",
            parts[0],
            b64url(claims.to_string().as_bytes()),
            parts[2]
        );

        assert!(service.authenticate_access_token(&tampered).is_err());
    }

    #[test]
    fn unsigned_alg_none_token_is_rejected() {
        let service = test_service("test-secret-for-unit-tests", 15);
        let id = Uuid::new_v4().to_string();
        let header = b64url(br#"{"alg":"none","typ":"JWT"}"#);
        let claims = serde_json::json!({
            "sub": id,
            "ownerUserId": id,
            "email": "victim@example.com",
            "principalKind": "user",
            "tokenType": "access",
            "exp": (Utc::now().timestamp() + 600) as usize,
        });
        let token = format!("{header}.{}.", b64url(claims.to_string().as_bytes()));

        assert!(service.authenticate_access_token(&token).is_err());
    }

    #[test]
    fn expired_token_is_rejected() {
        // Ten minutes in the past, well beyond jsonwebtoken's 60 s leeway.
        let service = test_service("test-secret-for-unit-tests", -10);
        let (owner, principal) = test_principal();
        let token = service
            .issue_token(&principal, &owner, TokenType::Access)
            .unwrap();

        assert!(service.authenticate_access_token(&token).is_err());
    }

    #[test]
    fn decoy_salt_is_stable_per_email_and_secret_and_looks_real() {
        let a = decoy_salt("secret", "nobody@example.com");
        assert_eq!(a, decoy_salt("secret", "nobody@example.com"));
        assert_ne!(a, decoy_salt("secret", "somebody@example.com"));
        assert_ne!(a, decoy_salt("other secret", "nobody@example.com"));
        // Same shape as a real salt: passes the same check.
        assert_eq!(normalize_auth_salt(&a).unwrap(), a);
    }

    #[test]
    fn kdf_versions_outside_the_known_range_are_refused() {
        assert!(validate_kdf_version(1).is_ok());
        assert!(validate_kdf_version(LATEST_KDF_VERSION).is_ok());
        assert!(validate_kdf_version(0).is_err());
        assert!(validate_kdf_version(LATEST_KDF_VERSION + 1).is_err());
    }

    #[test]
    fn auth_key_hash_comparison_rejects_prefix_and_empty_hash() {
        let hash = hash_auth_key(&"k".repeat(64));

        assert!(assert_auth_key_matches(&"k".repeat(64), &hash[..64]).is_err());
        assert!(assert_auth_key_matches(&"k".repeat(64), "").is_err());
    }
}
