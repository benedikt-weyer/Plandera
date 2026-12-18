//! Paid plans. The webpage runs Stripe and reports each user's plan here
//! through `PUT /api/internal/entitlements/{user_id}`, authenticated with the
//! shared `INTERNAL_API_TOKEN`; the app reads its own plan through
//! `GET /api/account/entitlement`.

use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, header},
};
use chrono::{DateTime, Utc};
use sea_orm::{EntityTrait, Set, sea_query::OnConflict};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use subtle::ConstantTimeEq;
use uuid::Uuid;

use crate::{
    auth::{AuthenticatedUser, repository},
    entities::entitlements,
    errors::{AppError, Result},
    models::ApiResponse,
    state::AppState,
};

/// Stripe subscription statuses that unlock the paid plan.
const ACTIVE_STATUSES: [&str; 2] = ["active", "trialing"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntitlementResponse {
    pub plan: String,
    pub status: String,
    pub active: bool,
    pub current_period_end: Option<String>,
    pub cancel_at_period_end: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyEntitlementResponse {
    #[serde(flatten)]
    pub entitlement: EntitlementResponse,
    /// "full" or "read_only" (see middleware::plan).
    pub access: &'static str,
    /// False on self-hosted installs and in local development.
    pub plan_required: bool,
    pub trial_ends_at: Option<String>,
}

impl EntitlementResponse {
    fn free() -> Self {
        Self {
            plan: "free".to_string(),
            status: "none".to_string(),
            active: false,
            current_period_end: None,
            cancel_at_period_end: false,
        }
    }
}

/// Whether a Stripe subscription status unlocks the plan.
pub fn is_active_status(status: &str) -> bool {
    ACTIVE_STATUSES.contains(&status)
}

impl From<entitlements::Model> for EntitlementResponse {
    fn from(value: entitlements::Model) -> Self {
        let active = is_active_status(&value.status);
        Self {
            plan: value.plan,
            status: value.status,
            active,
            current_period_end: value.current_period_end.map(|end| end.to_rfc3339()),
            cancel_at_period_end: value.cancel_at_period_end,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PutEntitlementRequest {
    pub plan: String,
    pub status: String,
    pub current_period_end: Option<DateTime<Utc>>,
    #[serde(default)]
    pub cancel_at_period_end: bool,
}

/// `GET /api/account/entitlement`: the signed-in user's plan.
pub async fn get_my_entitlement(
    State(app_state): State<AppState>,
    authenticated_user: AuthenticatedUser,
) -> Result<Json<ApiResponse<MyEntitlementResponse>>> {
    let entitlement = entitlements::Entity::find_by_id(authenticated_user.owner_user_id)
        .one(&app_state.db.connection)
        .await?;
    let info =
        crate::middleware::plan::access_for_user(&app_state, authenticated_user.owner_user_id)
            .await?;

    Ok(Json(ApiResponse::new(MyEntitlementResponse {
        entitlement: entitlement.map_or_else(EntitlementResponse::free, Into::into),
        access: match info.access {
            crate::middleware::plan::Access::Full => "full",
            crate::middleware::plan::Access::ReadOnly => "read_only",
        },
        plan_required: info.plan_required,
        trial_ends_at: info.trial_ends_at.map(|end| end.to_rfc3339()),
    })))
}

/// `PUT /api/internal/entitlements/{user_id}`: sets a user's plan. Only the
/// webpage calls this, with `Authorization: Bearer <INTERNAL_API_TOKEN>`.
pub async fn put_entitlement(
    State(app_state): State<AppState>,
    Path(user_id): Path<Uuid>,
    headers: HeaderMap,
    Json(request): Json<PutEntitlementRequest>,
) -> Result<Json<ApiResponse<EntitlementResponse>>> {
    authorize_internal(&headers)?;

    let plan = validate_label("plan", &request.plan)?;
    let status = validate_label("status", &request.status)?;

    if repository::find_user_by_id(&app_state.db.connection, user_id)
        .await?
        .is_none()
    {
        return Err(AppError::NotFound("user not found".to_string()));
    }

    let model = entitlements::ActiveModel {
        user_id: Set(user_id),
        plan: Set(plan),
        status: Set(status),
        current_period_end: Set(request.current_period_end.map(|end| end.fixed_offset())),
        cancel_at_period_end: Set(request.cancel_at_period_end),
        updated_at: Set(Utc::now().fixed_offset()),
    };

    entitlements::Entity::insert(model)
        .on_conflict(
            OnConflict::column(entitlements::Column::UserId)
                .update_columns([
                    entitlements::Column::Plan,
                    entitlements::Column::Status,
                    entitlements::Column::CurrentPeriodEnd,
                    entitlements::Column::CancelAtPeriodEnd,
                    entitlements::Column::UpdatedAt,
                ])
                .to_owned(),
        )
        .exec(&app_state.db.connection)
        .await?;

    let stored = entitlements::Entity::find_by_id(user_id)
        .one(&app_state.db.connection)
        .await?
        .ok_or_else(|| AppError::Internal("entitlement missing after upsert".to_string()))?;

    Ok(Json(ApiResponse::new(stored.into())))
}

fn internal_api_token() -> Option<&'static str> {
    static TOKEN: OnceLock<Option<String>> = OnceLock::new();
    TOKEN
        .get_or_init(|| {
            std::env::var("INTERNAL_API_TOKEN")
                .ok()
                .map(|token| token.trim().to_string())
                .filter(|token| token.len() >= 32)
        })
        .as_deref()
}

fn authorize_internal(headers: &HeaderMap) -> Result<()> {
    // Without a configured token the internal API is switched off.
    let expected = internal_api_token()
        .ok_or_else(|| AppError::Auth("internal API is not configured".to_string()))?;
    let provided = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .ok_or_else(|| AppError::Auth("missing internal token".to_string()))?;

    if bool::from(provided.as_bytes().ct_eq(expected.as_bytes())) {
        Ok(())
    } else {
        Err(AppError::Auth("invalid internal token".to_string()))
    }
}

fn validate_label(field: &str, value: &str) -> Result<String> {
    let value = value.trim();
    let well_formed = !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if well_formed {
        Ok(value.to_string())
    } else {
        Err(AppError::Validation(format!(
            "{field} must be 1-64 characters of letters, digits, '_' or '-'"
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn active_only_for_paying_statuses() {
        let model = |status: &str| entitlements::Model {
            user_id: Uuid::nil(),
            plan: "personal_managed_monthly".to_string(),
            status: status.to_string(),
            current_period_end: None,
            cancel_at_period_end: false,
            updated_at: Utc::now().fixed_offset(),
        };
        assert!(EntitlementResponse::from(model("active")).active);
        assert!(EntitlementResponse::from(model("trialing")).active);
        assert!(!EntitlementResponse::from(model("past_due")).active);
        assert!(!EntitlementResponse::from(model("canceled")).active);
    }

    #[test]
    fn validate_label_rejects_odd_input() {
        assert!(validate_label("plan", "business_managed").is_ok());
        assert!(validate_label("plan", "").is_err());
        assert!(validate_label("plan", "a b").is_err());
        assert!(validate_label("plan", &"x".repeat(65)).is_err());
    }
}
