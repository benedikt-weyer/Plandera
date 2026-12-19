//! Read-only mode for accounts without a plan, on the managed service.
//!
//! With `REQUIRE_PLAN=true`, an account may change its data during the trial
//! (`PLAN_TRIAL_DAYS` after registration, default 14, unless the webpage's
//! admin set another length in `plan_settings`) and while it has an
//! active plan (see `handlers::entitlements`). Otherwise it is read-only: it
//! can still sign in, read and export everything, delete records and its
//! account, change its password and settings, but not create or change
//! records. Self-hosted installs and local development leave `REQUIRE_PLAN`
//! unset, which switches all of this off.

use axum::{
    extract::{Request, State},
    http::Method,
    middleware::Next,
    response::Response,
};
use chrono::{DateTime, Duration, FixedOffset, Utc};
use sea_orm::{ConnectionTrait, EntityTrait};
use std::sync::OnceLock;
use uuid::Uuid;

use crate::{
    auth::{AuthenticatedUser, repository},
    entities::{entitlements, plan_settings},
    errors::{AppError, Result},
    handlers::entitlements::is_active_status,
    state::AppState,
};

const DEFAULT_TRIAL_DAYS: i64 = 14;
/// Upper bound for a trial length set by the admin (ten years).
pub const MAX_TRIAL_DAYS: i64 = 3650;

/// Paths whose creates and updates need a plan.
const GATED_PREFIXES: [&str; 6] = [
    "/api/projects",
    "/api/can-do-list",
    "/api/calendars",
    "/api/calendar-events",
    "/api/countdowns",
    // Creating API users and sharing records with them.
    "/api/auth/api-users",
];

#[derive(Clone, Copy, Debug)]
pub struct PlanPolicy {
    pub require_plan: bool,
    pub trial_days: i64,
}

impl PlanPolicy {
    /// The policy from the environment alone: `REQUIRE_PLAN` and the default
    /// trial length `PLAN_TRIAL_DAYS`.
    pub fn from_env() -> Self {
        static POLICY: OnceLock<PlanPolicy> = OnceLock::new();
        *POLICY.get_or_init(|| PlanPolicy {
            require_plan: std::env::var("REQUIRE_PLAN")
                .map(|value| {
                    matches!(
                        value.trim().to_ascii_lowercase().as_str(),
                        "1" | "true" | "yes"
                    )
                })
                .unwrap_or(false),
            trial_days: std::env::var("PLAN_TRIAL_DAYS")
                .ok()
                .and_then(|value| value.trim().parse().ok())
                .filter(|days: &i64| *days >= 0)
                .unwrap_or(DEFAULT_TRIAL_DAYS),
        })
    }

    /// The policy in effect: the environment's, with the trial length the
    /// admin stored in `plan_settings`, if any.
    pub async fn current<C: ConnectionTrait>(db: &C) -> Result<Self> {
        let policy = Self::from_env();
        Ok(policy.with_trial_days_override(trial_days_override(db).await?))
    }

    pub fn with_trial_days_override(self, trial_days: Option<i64>) -> Self {
        Self {
            trial_days: trial_days.unwrap_or(self.trial_days),
            ..self
        }
    }
}

/// The trial length the admin set, or None to use `PLAN_TRIAL_DAYS`.
pub async fn trial_days_override<C: ConnectionTrait>(db: &C) -> Result<Option<i64>> {
    Ok(plan_settings::Entity::find_by_id(plan_settings::ROW_ID)
        .one(db)
        .await?
        .and_then(|settings| settings.trial_days)
        .map(i64::from))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
    Full,
    ReadOnly,
}

#[derive(Clone, Copy, Debug)]
pub struct AccessInfo {
    pub access: Access,
    pub plan_required: bool,
    /// None when no plan is required.
    pub trial_ends_at: Option<DateTime<FixedOffset>>,
}

/// The access rule itself, free of I/O.
pub fn compute_access(
    policy: PlanPolicy,
    registered_at: DateTime<FixedOffset>,
    has_active_plan: bool,
    now: DateTime<Utc>,
) -> AccessInfo {
    if !policy.require_plan {
        return AccessInfo {
            access: Access::Full,
            plan_required: false,
            trial_ends_at: None,
        };
    }
    let trial_ends_at = registered_at + Duration::days(policy.trial_days);
    let access = if has_active_plan || now < trial_ends_at {
        Access::Full
    } else {
        Access::ReadOnly
    };
    AccessInfo {
        access,
        plan_required: true,
        trial_ends_at: Some(trial_ends_at),
    }
}

pub async fn access_for_user(app_state: &AppState, user_id: Uuid) -> Result<AccessInfo> {
    let policy = PlanPolicy::from_env();
    if !policy.require_plan {
        return Ok(compute_access(
            policy,
            Utc::now().fixed_offset(),
            false,
            Utc::now(),
        ));
    }
    let policy = PlanPolicy::current(&app_state.db.connection).await?;
    let user = repository::find_user_by_id(&app_state.db.connection, user_id)
        .await?
        .ok_or_else(|| AppError::Auth("invalid bearer token".to_string()))?;
    let has_active_plan = entitlements::Entity::find_by_id(user_id)
        .one(&app_state.db.connection)
        .await?
        .is_some_and(|entitlement| is_active_status(&entitlement.status));
    Ok(compute_access(
        policy,
        user.created_at,
        has_active_plan,
        Utc::now(),
    ))
}

/// Whether a request changes data in a way that needs a plan. Reads, deletes
/// and everything about the account itself stay allowed.
pub fn is_gated(method: &Method, path: &str) -> bool {
    let changes_data =
        *method == Method::POST || *method == Method::PUT || *method == Method::PATCH;
    changes_data
        && GATED_PREFIXES
            .iter()
            .any(|prefix| path == *prefix || path.starts_with(&format!("{prefix}/")))
}

/// Runs after `auth_middleware`, which puts the `AuthenticatedUser` in place.
pub async fn plan_middleware(
    State(app_state): State<AppState>,
    req: Request,
    next: Next,
) -> std::result::Result<Response, AppError> {
    if PlanPolicy::from_env().require_plan && is_gated(req.method(), req.uri().path()) {
        let user = req
            .extensions()
            .get::<AuthenticatedUser>()
            .cloned()
            .ok_or_else(|| AppError::Auth("user not found in request".to_string()))?;
        let info = access_for_user(&app_state, user.owner_user_id).await?;
        if info.access == Access::ReadOnly {
            return Err(AppError::PlanRequired(
                "your trial has ended; choose a plan to create and edit items again. You can still view, export and delete your data".to_string(),
            ));
        }
    }
    Ok(next.run(req).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn registered(days_ago: i64) -> DateTime<FixedOffset> {
        (Utc::now() - Duration::days(days_ago)).fixed_offset()
    }

    const ON: PlanPolicy = PlanPolicy {
        require_plan: true,
        trial_days: 14,
    };
    const OFF: PlanPolicy = PlanPolicy {
        require_plan: false,
        trial_days: 14,
    };

    #[test]
    fn off_means_full_access_for_everyone() {
        let info = compute_access(OFF, registered(400), false, Utc::now());
        assert_eq!(info.access, Access::Full);
        assert!(!info.plan_required);
        assert!(info.trial_ends_at.is_none());
    }

    #[test]
    fn trial_then_read_only_unless_paid() {
        assert_eq!(
            compute_access(ON, registered(3), false, Utc::now()).access,
            Access::Full
        );
        assert_eq!(
            compute_access(ON, registered(15), false, Utc::now()).access,
            Access::ReadOnly
        );
        assert_eq!(
            compute_access(ON, registered(15), true, Utc::now()).access,
            Access::Full
        );
    }

    #[test]
    fn admin_trial_length_overrides_the_environment() {
        let longer = ON.with_trial_days_override(Some(30));
        assert_eq!(longer.trial_days, 30);
        assert_eq!(
            compute_access(longer, registered(20), false, Utc::now()).access,
            Access::Full
        );
        let none = ON.with_trial_days_override(Some(0));
        assert_eq!(
            compute_access(none, registered(0), false, Utc::now()).access,
            Access::ReadOnly
        );
        assert_eq!(ON.with_trial_days_override(None).trial_days, 14);
    }

    #[test]
    fn gates_only_creates_and_updates_of_records() {
        assert!(is_gated(&Method::POST, "/api/projects"));
        assert!(is_gated(&Method::PUT, "/api/calendar-events/abc"));
        assert!(is_gated(&Method::POST, "/api/auth/api-users"));
        assert!(is_gated(&Method::POST, "/api/auth/api-users/abc/deks"));
        assert!(!is_gated(&Method::GET, "/api/projects"));
        assert!(!is_gated(&Method::DELETE, "/api/projects/abc"));
        assert!(!is_gated(&Method::DELETE, "/api/auth/account"));
        assert!(!is_gated(&Method::POST, "/api/auth/rotate-password"));
        assert!(!is_gated(&Method::PUT, "/api/user-settings"));
        assert!(!is_gated(&Method::POST, "/api/auth/handover"));
        // "/api/calendars" must not match "/api/calendars-something" by prefix alone.
        assert!(!is_gated(&Method::POST, "/api/calendarsx"));
    }
}
