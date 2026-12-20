use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;
use thiserror::Error;

#[derive(Error, Debug)]
pub enum AppError {
    #[error("Database error: {0}")]
    Database(Box<dyn std::error::Error + Send + Sync>),

    #[error("Authentication error: {0}")]
    Auth(String),

    #[error("Validation error: {0}")]
    Validation(String),

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Conflict: {0}")]
    Conflict(String),

    #[error("JWT error: {0}")]
    Jwt(#[from] jsonwebtoken::errors::Error),

    #[error("Serialization error: {0}")]
    Serialization(#[from] serde_json::Error),

    #[error("SeaORM error: {0}")]
    SeaOrm(#[from] sea_orm::DbErr),

    #[error("Internal server error: {0}")]
    Internal(String),

    /// The account is read-only until it has a plan (see middleware::plan).
    #[error("Plan required: {0}")]
    PlanRequired(String),

    /// Too many attempts; the value is the number of seconds until the next.
    #[error("Too many attempts, retry in {0} s")]
    TooManyRequests(u64),
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        if let AppError::TooManyRequests(retry_after) = self {
            let body = Json(json!({
                "error": "Too many attempts",
                "details": self.to_string(),
            }));
            return (
                StatusCode::TOO_MANY_REQUESTS,
                [(axum::http::header::RETRY_AFTER, retry_after.to_string())],
                body,
            )
                .into_response();
        }

        // A unique key clash (e.g. two requests creating the same thing) is
        // the client's conflict, not a server failure.
        if self.is_unique_violation() {
            tracing::warn!("Unique constraint violation: {self}");
            return (
                StatusCode::CONFLICT,
                Json(json!({ "error": "Resource already exists" })),
            )
                .into_response();
        }

        // `details` carries the reason only for client errors, where it is
        // our own message; server errors are logged here and answered with
        // a generic text, so database and internal messages never leave.
        let (status, error_message, details) = match self {
            AppError::Database(ref err) => {
                tracing::error!("Database error: {:?}", err);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Database error occurred",
                    None,
                )
            }
            AppError::SeaOrm(ref err) => {
                tracing::error!("SeaORM error: {:?}", err);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Database operation failed",
                    None,
                )
            }
            AppError::Internal(ref err) => {
                tracing::error!("Internal error: {:?}", err);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Internal server error",
                    None,
                )
            }
            AppError::Jwt(_) => (StatusCode::UNAUTHORIZED, "Invalid token", None),
            AppError::Auth(_) => (
                StatusCode::UNAUTHORIZED,
                "Authentication failed",
                Some(self.to_string()),
            ),
            AppError::Validation(_) => (
                StatusCode::BAD_REQUEST,
                "Validation failed",
                Some(self.to_string()),
            ),
            AppError::NotFound(_) => (
                StatusCode::NOT_FOUND,
                "Resource not found",
                Some(self.to_string()),
            ),
            AppError::Conflict(_) => (
                StatusCode::CONFLICT,
                "Resource already exists",
                Some(self.to_string()),
            ),
            AppError::Serialization(_) => (
                StatusCode::BAD_REQUEST,
                "Invalid data format",
                Some(self.to_string()),
            ),
            AppError::PlanRequired(_) => (
                StatusCode::PAYMENT_REQUIRED,
                "Plan required",
                Some(self.to_string()),
            ),
            AppError::TooManyRequests(_) => unreachable!("answered above"),
        };

        let body = match details {
            Some(details) => json!({ "error": error_message, "details": details }),
            None => json!({ "error": error_message }),
        };

        (status, Json(body)).into_response()
    }
}

impl AppError {
    fn is_unique_violation(&self) -> bool {
        let db_err = match self {
            AppError::SeaOrm(err) => Some(err),
            AppError::Database(err) => err.downcast_ref::<sea_orm::DbErr>(),
            _ => None,
        };
        matches!(
            db_err.and_then(sea_orm::DbErr::sql_err),
            Some(sea_orm::SqlErr::UniqueConstraintViolation(_))
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;

    async fn body_of(error: AppError) -> (StatusCode, serde_json::Value) {
        let response = error.into_response();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), 1 << 16).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    #[tokio::test]
    async fn server_errors_do_not_reveal_their_cause() {
        for error in [
            AppError::Internal("secret internal detail".to_string()),
            AppError::SeaOrm(sea_orm::DbErr::Custom(
                "relation users has secret".to_string(),
            )),
            AppError::Database(Box::new(sea_orm::DbErr::Custom("secret".to_string()))),
        ] {
            let (status, body) = body_of(error).await;
            assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
            assert!(body.get("details").is_none());
            assert!(!body.to_string().contains("secret"));
        }
    }

    #[tokio::test]
    async fn client_errors_keep_their_reason() {
        let (status, body) =
            body_of(AppError::Validation("kdfVersion must be 1".to_string())).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["details"], "Validation error: kdfVersion must be 1");
    }
}

pub type Result<T> = std::result::Result<T, AppError>;
