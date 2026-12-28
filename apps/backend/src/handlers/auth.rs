use axum::{
    extract::{Path, State},
    http::HeaderMap,
    response::Json,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    auth::{
        AuthenticatedUser, PrincipalKind,
        recovery::{RecoveryKeyMaterial, RecoveryStatus},
        service::{
            ApiUserLoginCommand, ApiUserPinCommand, ApiUserRecord, AuthSession,
            CreateApiUserCommand, KekMetadata, KekMigrationStatus, LinkedPrincipal, LoginCommand,
            PrincipalSummary, ProvisionApiUserDekCommand, RegisterCommand,
            ResourceWrappedDekCommand, RotatePasswordCommand, SaltMaterial,
        },
    },
    errors::{AppError, Result},
    middleware::rate_limit::{self, ClientIp, RateLimiter},
    models::{ApiResponse, EncryptedPayload, WrappedDekPayload},
    state::AppState,
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterRequest {
    pub email: String,
    pub auth_key: String,
    pub kek_public_key: String,
    pub salt_hex: String,
    #[serde(default)]
    pub kdf_version: Option<i32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaltRequest {
    pub email: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginRequest {
    pub email: String,
    pub auth_key: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiUserLoginRequest {
    pub username: String,
    pub auth_key: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshRequest {
    pub refresh_token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RotatePasswordRequest {
    pub current_auth_key: String,
    pub kek_public_key: String,
    pub new_auth_key: String,
    #[serde(default)]
    pub new_kdf_version: Option<i32>,
    #[serde(default)]
    pub rewrapped_deks: Vec<ResourceWrappedDekEntry>,
    #[serde(default)]
    pub api_user_pins: Vec<ApiUserPinEntry>,
    #[serde(default)]
    pub recovery: Option<RecoveryKeyEntry>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceWrappedDekEntry {
    pub resource_id: Uuid,
    pub wrapped_dek: WrappedDekPayload,
}

/// Not `Debug`: the auth key must not end up in a log.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryKeyEntry {
    pub auth_key: String,
    pub sealed_crypt_key: String,
    pub sealed_recovery_key: String,
}

impl From<RecoveryKeyEntry> for RecoveryKeyMaterial {
    fn from(value: RecoveryKeyEntry) -> Self {
        Self {
            auth_key: value.auth_key,
            sealed_crypt_key: value.sealed_crypt_key,
            sealed_recovery_key: value.sealed_recovery_key,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetRecoveryKeyRequest {
    pub current_auth_key: String,
    #[serde(flatten)]
    pub recovery: RecoveryKeyEntry,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveRecoveryKeyRequest {
    pub current_auth_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenRecoveryRequest {
    pub email: String,
    pub auth_key: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryStatusResponse {
    pub created_at: String,
    pub sealed_recovery_key: String,
}

impl From<RecoveryStatus> for RecoveryStatusResponse {
    fn from(value: RecoveryStatus) -> Self {
        Self {
            created_at: value.created_at,
            sealed_recovery_key: value.sealed_recovery_key,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedRecoveryResponse {
    pub session: AuthSessionResponse,
    pub sealed_crypt_key: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiUserPinEntry {
    pub api_user_id: Uuid,
    pub kek_pin_hex: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RewrapOwnerDeksRequest {
    pub rewrapped_deks: Vec<ResourceWrappedDekEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetApiUserPinRequest {
    pub kek_pin_hex: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateApiUserRequest {
    pub api_user_id: Uuid,
    pub auth_key: String,
    pub kek_public_key: String,
    pub encrypted_label: EncryptedPayload,
    pub encrypted_label_deks: Vec<WrappedDekPayload>,
    #[serde(default)]
    pub kek_pin_hex: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvisionApiUserDeksRequest {
    pub deks: Vec<ProvisionApiUserDekEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvisionApiUserDekEntry {
    pub resource_id: Uuid,
    pub wrapped_dek: WrappedDekPayload,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KekMetadataResponse {
    pub kek_epoch_version: i32,
    pub kek_public_key: String,
}

impl From<KekMetadata> for KekMetadataResponse {
    fn from(value: KekMetadata) -> Self {
        Self {
            kek_epoch_version: value.kek_epoch_version,
            kek_public_key: value.kek_public_key,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrincipalSummaryResponse {
    pub id: Uuid,
    pub kind: PrincipalKind,
    pub email: Option<String>,
    pub username: Option<String>,
}

impl From<PrincipalSummary> for PrincipalSummaryResponse {
    fn from(value: PrincipalSummary) -> Self {
        Self {
            id: value.id,
            kind: value.kind,
            email: value.email,
            username: value.username,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedPrincipalResponse {
    pub id: Uuid,
    pub kind: PrincipalKind,
    pub email: Option<String>,
    pub username: Option<String>,
    pub latest_kek_epoch_version: i32,
    pub latest_kek_public_key: String,
    pub kek_pin_hex: Option<String>,
}

impl From<LinkedPrincipal> for LinkedPrincipalResponse {
    fn from(value: LinkedPrincipal) -> Self {
        Self {
            id: value.id,
            kind: value.kind,
            email: value.email,
            username: value.username,
            latest_kek_epoch_version: value.latest_kek_epoch_version,
            latest_kek_public_key: value.latest_kek_public_key,
            kek_pin_hex: value.kek_pin_hex,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthSessionResponse {
    pub current_principal: PrincipalSummaryResponse,
    pub kek_metadatas: Vec<KekMetadataResponse>,
    pub linked_principals: Vec<LinkedPrincipalResponse>,
    pub token: String,
    pub refresh_token: String,
    pub user_id: Uuid,
    pub email: String,
}

impl From<AuthSession> for AuthSessionResponse {
    fn from(value: AuthSession) -> Self {
        Self {
            current_principal: value.current_principal.into(),
            kek_metadatas: value.kek_metadatas.into_iter().map(Into::into).collect(),
            linked_principals: value
                .linked_principals
                .into_iter()
                .map(Into::into)
                .collect(),
            token: value.token,
            refresh_token: value.refresh_token,
            user_id: value.user_id,
            email: value.email,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaltResponse {
    pub salt_hex: String,
    pub kdf_version: i32,
}

impl From<SaltMaterial> for SaltResponse {
    fn from(value: SaltMaterial) -> Self {
        Self {
            salt_hex: value.salt_hex,
            kdf_version: value.kdf_version,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KekMigrationStatusResponse {
    pub all_deks_use_latest_kek: bool,
    pub latest_kek_dek_count: u64,
    pub latest_kek_epoch_version: i32,
    pub latest_kek_public_key: String,
    pub pending_dek_count: u64,
    pub total_dek_count: u64,
}

impl From<KekMigrationStatus> for KekMigrationStatusResponse {
    fn from(value: KekMigrationStatus) -> Self {
        Self {
            all_deks_use_latest_kek: value.all_deks_use_latest_kek,
            latest_kek_dek_count: value.latest_kek_dek_count,
            latest_kek_epoch_version: value.latest_kek_epoch_version,
            latest_kek_public_key: value.latest_kek_public_key,
            pending_dek_count: value.pending_dek_count,
            total_dek_count: value.total_dek_count,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiUserRecordResponse {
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

impl From<ApiUserRecord> for ApiUserRecordResponse {
    fn from(value: ApiUserRecord) -> Self {
        Self {
            created_at: value.created_at,
            encrypted_label: value.encrypted_label,
            encrypted_label_dek: value.encrypted_label_dek,
            id: value.id,
            latest_kek_epoch_version: value.latest_kek_epoch_version,
            latest_kek_public_key: value.latest_kek_public_key,
            kek_pin_hex: value.kek_pin_hex,
            updated_at: value.updated_at,
            username: value.username,
        }
    }
}

/// Runs a password check under the failure limits of `account` (see
/// middleware::rate_limit): refused while too many attempts failed lately;
/// a failure is counted, a success clears the count for this IP.
async fn with_failure_limit<T>(
    limiter: &RateLimiter,
    ip: &str,
    account: &str,
    attempt: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    // An address shared by many clients (see middleware::rate_limit) gets no
    // per-IP count of its own; the per-account limit still applies.
    let per_ip = (!rate_limit::is_shared_address(ip)).then(|| format!("fail:{account}:{ip}"));
    let per_account = format!("fail:{account}");
    if let Some(per_ip) = &per_ip {
        limiter.ensure_below(
            per_ip,
            rate_limit::FAILURES_PER_IP,
            rate_limit::FAILURE_WINDOW,
        )?;
    }
    limiter.ensure_below(
        &per_account,
        rate_limit::FAILURES_PER_ACCOUNT,
        rate_limit::FAILURE_WINDOW,
    )?;

    match attempt.await {
        Err(AppError::Auth(message)) => {
            if let Some(per_ip) = &per_ip {
                limiter.record(per_ip, rate_limit::FAILURE_WINDOW);
            }
            limiter.record(&per_account, rate_limit::FAILURE_WINDOW);
            Err(AppError::Auth(message))
        }
        Ok(value) => {
            if let Some(per_ip) = &per_ip {
                limiter.reset(per_ip);
            }
            Ok(value)
        }
        Err(error) => Err(error),
    }
}

/// Per-IP limits, skipped for an address shared by many clients.
fn limit_per_ip(
    app_state: &AppState,
    ip: &ClientIp,
    scope: &str,
    limit: u32,
    window: std::time::Duration,
) -> Result<()> {
    if rate_limit::is_shared_address(&ip.0) {
        return Ok(());
    }
    app_state
        .rate_limiter
        .hit(&format!("{scope}:{}", ip.0), limit, window)
}

fn limit_sign_in_requests(app_state: &AppState, ip: &ClientIp) -> Result<()> {
    limit_per_ip(
        app_state,
        ip,
        "sign-in",
        rate_limit::IP_REQUESTS,
        rate_limit::IP_WINDOW,
    )
}

pub async fn register(
    State(app_state): State<AppState>,
    ip: ClientIp,
    Json(request): Json<RegisterRequest>,
) -> Result<Json<ApiResponse<AuthSessionResponse>>> {
    limit_sign_in_requests(&app_state, &ip)?;
    limit_per_ip(
        &app_state,
        &ip,
        "register",
        rate_limit::REGISTRATIONS_PER_IP,
        rate_limit::REGISTRATION_WINDOW,
    )?;
    let session = app_state
        .auth_service
        .register(RegisterCommand {
            email: request.email,
            auth_key: request.auth_key,
            kek_public_key: request.kek_public_key,
            salt_hex: request.salt_hex,
            kdf_version: request.kdf_version,
        })
        .await?;

    Ok(Json(ApiResponse::with_message(
        session.into(),
        "Account created successfully",
    )))
}

pub async fn salt(
    State(app_state): State<AppState>,
    ip: ClientIp,
    Json(request): Json<SaltRequest>,
) -> Result<Json<ApiResponse<SaltResponse>>> {
    limit_sign_in_requests(&app_state, &ip)?;
    let salt_material = app_state.auth_service.salt(&request.email).await?;
    Ok(Json(ApiResponse::new(salt_material.into())))
}

pub async fn login(
    State(app_state): State<AppState>,
    ip: ClientIp,
    Json(request): Json<LoginRequest>,
) -> Result<Json<ApiResponse<AuthSessionResponse>>> {
    limit_sign_in_requests(&app_state, &ip)?;
    let account = format!("user:{}", request.email.trim().to_ascii_lowercase());
    let session = with_failure_limit(
        &app_state.rate_limiter,
        &ip.0,
        &account,
        app_state.auth_service.login(LoginCommand {
            email: request.email,
            auth_key: request.auth_key,
        }),
    )
    .await?;

    Ok(Json(ApiResponse::with_message(
        session.into(),
        "Login successful",
    )))
}

pub async fn login_api_user(
    State(app_state): State<AppState>,
    ip: ClientIp,
    Json(request): Json<ApiUserLoginRequest>,
) -> Result<Json<ApiResponse<AuthSessionResponse>>> {
    limit_sign_in_requests(&app_state, &ip)?;
    let account = format!("api-user:{}", request.username.trim().to_ascii_lowercase());
    let session = with_failure_limit(
        &app_state.rate_limiter,
        &ip.0,
        &account,
        app_state.auth_service.login_api_user(ApiUserLoginCommand {
            username: request.username,
            auth_key: request.auth_key,
        }),
    )
    .await?;

    Ok(Json(ApiResponse::with_message(
        session.into(),
        "Login successful",
    )))
}

pub async fn refresh(
    State(app_state): State<AppState>,
    Json(request): Json<RefreshRequest>,
) -> Result<Json<ApiResponse<AuthSessionResponse>>> {
    let session = app_state
        .auth_service
        .refresh_session(&request.refresh_token)
        .await?;
    Ok(Json(ApiResponse::new(session.into())))
}

fn to_rewrap_commands(entries: Vec<ResourceWrappedDekEntry>) -> Vec<ResourceWrappedDekCommand> {
    entries
        .into_iter()
        .map(|entry| ResourceWrappedDekCommand {
            resource_id: entry.resource_id,
            wrapped_dek: entry.wrapped_dek,
        })
        .collect()
}

/// `POST /api/auth/rotate-password`: changes the password and rewraps every
/// key of the account in one step (see `AuthService::rotate_password`). All
/// other sessions of the account end.
pub async fn rotate_password(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
    ip: ClientIp,
    headers: HeaderMap,
    Json(request): Json<RotatePasswordRequest>,
) -> Result<Json<ApiResponse<AuthSessionResponse>>> {
    // A stolen access token must not be enough to guess the current password.
    let account = format!("rotate:{}", authenticated_user.owner_user_id);
    let session = with_failure_limit(
        &app_state.rate_limiter,
        &ip.0,
        &account,
        app_state.auth_service.rotate_password(
            &authenticated_user,
            RotatePasswordCommand {
                current_auth_key: request.current_auth_key,
                kek_public_key: request.kek_public_key,
                new_auth_key: request.new_auth_key,
                new_kdf_version: request.new_kdf_version,
                rewrapped_deks: to_rewrap_commands(request.rewrapped_deks),
                api_user_pins: request
                    .api_user_pins
                    .into_iter()
                    .map(|pin| ApiUserPinCommand {
                        api_user_id: pin.api_user_id,
                        kek_pin_hex: pin.kek_pin_hex,
                    })
                    .collect(),
                recovery: request.recovery.map(Into::into),
            },
        ),
    )
    .await?;
    app_state
        .ws_state
        .disconnect(
            &authenticated_user.owner_user_id,
            None,
            crate::websocket::extract_connection_id(&headers),
        )
        .await;

    Ok(Json(ApiResponse::with_message(
        session.into(),
        "Password updated",
    )))
}

/// `GET /api/auth/recovery`: the account's recovery phrase, null without one.
pub async fn get_recovery_key(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
) -> Result<Json<ApiResponse<Option<RecoveryStatusResponse>>>> {
    let status = app_state
        .auth_service
        .recovery_status(&authenticated_user)
        .await?;
    Ok(Json(ApiResponse::new(status.map(Into::into))))
}

/// `PUT /api/auth/recovery`: sets or replaces the recovery phrase.
pub async fn set_recovery_key(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
    ip: ClientIp,
    Json(request): Json<SetRecoveryKeyRequest>,
) -> Result<Json<ApiResponse<RecoveryStatusResponse>>> {
    let account = format!("rotate:{}", authenticated_user.owner_user_id);
    let status = with_failure_limit(
        &app_state.rate_limiter,
        &ip.0,
        &account,
        app_state.auth_service.set_recovery_key(
            &authenticated_user,
            &request.current_auth_key,
            request.recovery.into(),
        ),
    )
    .await?;
    Ok(Json(ApiResponse::new(status.into())))
}

/// `POST /api/auth/recovery/remove`: the account has no recovery phrase any more.
pub async fn remove_recovery_key(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
    ip: ClientIp,
    Json(request): Json<RemoveRecoveryKeyRequest>,
) -> Result<Json<ApiResponse<()>>> {
    let account = format!("rotate:{}", authenticated_user.owner_user_id);
    with_failure_limit(
        &app_state.rate_limiter,
        &ip.0,
        &account,
        app_state
            .auth_service
            .remove_recovery_key(&authenticated_user, &request.current_auth_key),
    )
    .await?;
    Ok(Json(ApiResponse::new(())))
}

/// `POST /api/auth/recovery/open`: signs in with the recovery phrase's auth
/// key and hands out the sealed crypt key (see `auth::recovery`).
pub async fn open_recovery(
    State(app_state): State<AppState>,
    ip: ClientIp,
    Json(request): Json<OpenRecoveryRequest>,
) -> Result<Json<ApiResponse<OpenedRecoveryResponse>>> {
    limit_sign_in_requests(&app_state, &ip)?;
    let account = format!("recovery:{}", request.email.trim().to_ascii_lowercase());
    let opened = with_failure_limit(
        &app_state.rate_limiter,
        &ip.0,
        &account,
        app_state
            .auth_service
            .open_recovery(&request.email, &request.auth_key),
    )
    .await?;
    Ok(Json(ApiResponse::new(OpenedRecoveryResponse {
        session: opened.session.into(),
        sealed_crypt_key: opened.sealed_crypt_key,
    })))
}

/// `GET /api/auth/owner-deks`: every wrapped DEK of the owner.
pub async fn list_owner_deks(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
) -> Result<Json<ApiResponse<Vec<ResourceWrappedDekEntry>>>> {
    let deks = app_state
        .auth_service
        .list_owner_deks(&authenticated_user)
        .await?;
    Ok(Json(ApiResponse::new(
        deks.into_iter()
            .map(|dek| ResourceWrappedDekEntry {
                resource_id: dek.resource_id,
                wrapped_dek: dek.wrapped_dek,
            })
            .collect(),
    )))
}

/// `POST /api/auth/owner-deks`: moves leftover wraps of the owner to the
/// latest KEK (after a password change raced with a write elsewhere).
pub async fn rewrap_owner_deks(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
    Json(request): Json<RewrapOwnerDeksRequest>,
) -> Result<Json<ApiResponse<u64>>> {
    let count = app_state
        .auth_service
        .rewrap_owner_deks(
            &authenticated_user,
            to_rewrap_commands(request.rewrapped_deks),
        )
        .await?;
    Ok(Json(ApiResponse::new(count)))
}

/// `PUT /api/auth/api-users/{id}/pin`: the owner's pin of the api user's KEK.
pub async fn set_api_user_pin(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
    Path(id): Path<Uuid>,
    Json(request): Json<SetApiUserPinRequest>,
) -> Result<Json<ApiResponse<ApiUserRecordResponse>>> {
    let api_user = app_state
        .auth_service
        .set_api_user_pin(&authenticated_user, id, &request.kek_pin_hex)
        .await?;
    Ok(Json(ApiResponse::new(api_user.into())))
}

pub async fn list_linked_principals(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
) -> Result<Json<ApiResponse<Vec<LinkedPrincipalResponse>>>> {
    let principals = app_state
        .auth_service
        .list_linked_principals(&authenticated_user)
        .await?;
    Ok(Json(ApiResponse::new(
        principals.into_iter().map(Into::into).collect(),
    )))
}

pub async fn kek_migration_status(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
) -> Result<Json<ApiResponse<KekMigrationStatusResponse>>> {
    let status = app_state
        .auth_service
        .get_kek_migration_status(&authenticated_user)
        .await?;
    Ok(Json(ApiResponse::new(status.into())))
}

pub async fn list_api_users(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
) -> Result<Json<ApiResponse<Vec<ApiUserRecordResponse>>>> {
    let api_users = app_state
        .auth_service
        .list_api_users(&authenticated_user)
        .await?;
    Ok(Json(ApiResponse::new(
        api_users.into_iter().map(Into::into).collect(),
    )))
}

pub async fn get_api_user(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
    Path(id): Path<Uuid>,
) -> Result<Json<ApiResponse<ApiUserRecordResponse>>> {
    let api_user = app_state
        .auth_service
        .get_api_user(&authenticated_user, id)
        .await?;
    Ok(Json(ApiResponse::new(api_user.into())))
}

pub async fn create_api_user(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
    Json(request): Json<CreateApiUserRequest>,
) -> Result<Json<ApiResponse<ApiUserRecordResponse>>> {
    let api_user = app_state
        .auth_service
        .create_api_user(
            &authenticated_user,
            CreateApiUserCommand {
                api_user_id: request.api_user_id,
                auth_key: request.auth_key,
                kek_public_key: request.kek_public_key,
                encrypted_label: request.encrypted_label,
                encrypted_label_deks: request.encrypted_label_deks,
                kek_pin_hex: request.kek_pin_hex,
            },
        )
        .await?;

    Ok(Json(ApiResponse::with_message(
        api_user.into(),
        "Api user created successfully",
    )))
}

pub async fn delete_api_user(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
    Path(id): Path<Uuid>,
) -> Result<Json<ApiResponse<()>>> {
    app_state
        .auth_service
        .delete_api_user(&authenticated_user, id)
        .await?;
    app_state
        .ws_state
        .disconnect(&authenticated_user.owner_user_id, Some(id), None)
        .await;
    Ok(Json(ApiResponse::with_message(
        (),
        "Api user deleted successfully",
    )))
}

pub async fn provision_api_user_deks(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
    Path(id): Path<Uuid>,
    Json(request): Json<ProvisionApiUserDeksRequest>,
) -> Result<Json<ApiResponse<ApiUserRecordResponse>>> {
    let commands = request
        .deks
        .into_iter()
        .map(|entry| ProvisionApiUserDekCommand {
            resource_id: entry.resource_id,
            wrapped_dek: entry.wrapped_dek,
        })
        .collect();

    let api_user = app_state
        .auth_service
        .provision_api_user_deks(&authenticated_user, id, commands)
        .await?;

    Ok(Json(ApiResponse::with_message(
        api_user.into(),
        "Api user provisioned successfully",
    )))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeResponse {
    pub id: Uuid,
    pub owner_user_id: Uuid,
    pub kind: PrincipalKind,
    pub email: String,
}

pub async fn me(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
) -> Result<Json<ApiResponse<MeResponse>>> {
    let owner = crate::auth::repository::find_user_by_id(
        &app_state.db.connection,
        authenticated_user.owner_user_id,
    )
    .await?
    .ok_or_else(|| crate::errors::AppError::Auth("invalid bearer token".to_string()))?;

    Ok(Json(ApiResponse::new(MeResponse {
        id: authenticated_user.principal_id,
        owner_user_id: authenticated_user.owner_user_id,
        kind: authenticated_user.principal_kind,
        email: owner.email,
    })))
}

pub async fn delete_account(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
) -> Result<Json<ApiResponse<()>>> {
    app_state
        .auth_service
        .delete_account(&authenticated_user)
        .await?;
    app_state
        .ws_state
        .disconnect(&authenticated_user.owner_user_id, None, None)
        .await;
    Ok(Json(ApiResponse::with_message(
        (),
        "Account deleted successfully",
    )))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateHandoverRequest {
    /// The crypt key, encrypted in the browser with a key that only travels
    /// in the URL fragment (base64url). Optional: without it the receiving
    /// site gets a session but must ask for the password to decrypt.
    pub encrypted_payload: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoverTicketResponse {
    pub code: String,
    pub expires_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeemHandoverRequest {
    pub code: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeemedHandoverResponse {
    pub session: AuthSessionResponse,
    pub encrypted_payload: Option<String>,
}

/// `POST /api/auth/handover`: a one-time code for moving this session to the
/// other Plandera site (app <-> account pages).
pub async fn create_handover(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
    Json(request): Json<CreateHandoverRequest>,
) -> Result<Json<ApiResponse<HandoverTicketResponse>>> {
    let ticket = app_state
        .auth_service
        .create_handover(&authenticated_user, request.encrypted_payload)
        .await?;
    Ok(Json(ApiResponse::new(HandoverTicketResponse {
        code: ticket.code,
        expires_at: ticket.expires_at,
    })))
}

/// `POST /api/auth/handover/redeem`: exchanges a handover code (once) for a
/// new session and the sender's encrypted payload.
pub async fn redeem_handover(
    State(app_state): State<AppState>,
    Json(request): Json<RedeemHandoverRequest>,
) -> Result<Json<ApiResponse<RedeemedHandoverResponse>>> {
    let redeemed = app_state
        .auth_service
        .redeem_handover(request.code.trim())
        .await?;
    Ok(Json(ApiResponse::with_message(
        RedeemedHandoverResponse {
            session: redeemed.session.into(),
            encrypted_payload: redeemed.encrypted_payload,
        },
        "Login successful",
    )))
}
