//! The server's HTTP interface. Knows nothing about what is inside the records.

use std::{
    sync::{Arc, RwLock},
    time::Duration,
};

use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::{
    crypto::{self, CryptKey, CryptoError, Principal, SealedRecord},
    server::Server,
};

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum ApiError {
    /// The server cannot be reached.
    #[error("no connection")]
    Offline,
    #[error("the email address or the password is wrong")]
    WrongCredentials,
    /// The session ended, for example because the password was changed elsewhere.
    #[error("signed out")]
    SignedOut,
    /// The free time is over: entries can be read, but not changed.
    #[error("this account can only read")]
    PlanRequired,
    #[error("too many attempts, wait {0} s")]
    TooManyAttempts(u64),
    #[error("the server answered {status}: {message}")]
    Server { status: u16, message: String },
    #[error(transparent)]
    Crypto(#[from] CryptoError),
}

pub type Result<T> = std::result::Result<T, ApiError>;

/// What signing in gives.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub user_id: String,
    pub email: String,
    pub token: String,
    pub refresh_token: String,
    pub current_principal: Principal,
    #[serde(default)]
    pub linked_principals: Vec<Principal>,
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("user_id", &self.user_id)
            .finish_non_exhaustive()
    }
}

#[derive(Deserialize)]
struct Envelope<T> {
    data: Option<T>,
}

/// A kind of record. The name also ties each record's contents to its place.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Table {
    #[serde(rename = "can_do_list")]
    Tasks,
    Projects,
    Calendars,
    #[serde(rename = "calendar_events")]
    Events,
}

impl Table {
    pub const ALL: [Self; 4] = [Self::Calendars, Self::Projects, Self::Events, Self::Tasks];

    pub fn name(self) -> &'static str {
        match self {
            Self::Tasks => "can_do_list",
            Self::Projects => "projects",
            Self::Calendars => "calendars",
            Self::Events => "calendar_events",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|table| table.name() == name)
    }

    fn path(self) -> &'static str {
        match self {
            Self::Tasks => "/api/can-do-list",
            Self::Projects => "/api/projects",
            Self::Calendars => "/api/calendars",
            Self::Events => "/api/calendar-events",
        }
    }
}

/// A record as the server has it: the sealed contents and a few plain columns.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Row {
    pub id: String,
    #[serde(flatten)]
    pub sealed: SealedRecord,
    /// The other columns, such as `project_id` and `display_order`.
    #[serde(flatten)]
    pub columns: serde_json::Map<String, Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Access {
    Full,
    ReadOnly,
}

struct Inner {
    http: reqwest::Client,
    server: Server,
    session: RwLock<Session>,
    /// Held while refreshing, so that several refused calls refresh only once.
    refreshing: tokio::sync::Mutex<()>,
    connection_id: RwLock<Option<String>>,
}

#[derive(Clone)]
pub struct Api(Arc<Inner>);

fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(10))
        .build()
        .expect("the HTTP client needs no outside help")
}

fn offline(error: reqwest::Error) -> ApiError {
    tracing::debug!(%error, "request failed");
    ApiError::Offline
}

async fn read<T: DeserializeOwned>(response: reqwest::Response) -> Result<T> {
    let status = response.status();
    if status.is_success() {
        return response.json().await.map_err(|error| ApiError::Server {
            status: status.as_u16(),
            message: error.to_string(),
        });
    }
    let wait = response
        .headers()
        .get("retry-after")
        .and_then(|value| value.to_str().ok()?.parse().ok())
        .unwrap_or(60);
    let body: Value = response.json().await.unwrap_or_default();
    let message = body["details"]
        .as_str()
        .or(body["error"].as_str())
        .unwrap_or_default()
        .to_owned();
    Err(match status {
        StatusCode::UNAUTHORIZED => ApiError::SignedOut,
        StatusCode::PAYMENT_REQUIRED => ApiError::PlanRequired,
        StatusCode::TOO_MANY_REQUESTS => ApiError::TooManyAttempts(wait),
        StatusCode::BAD_GATEWAY | StatusCode::SERVICE_UNAVAILABLE | StatusCode::GATEWAY_TIMEOUT => {
            ApiError::Offline
        }
        status => ApiError::Server {
            status: status.as_u16(),
            message,
        },
    })
}

/// Signs in. The password stays here; the server gets a key derived from it.
pub async fn sign_in(
    server: Server,
    email: &str,
    password: Zeroizing<String>,
) -> Result<(Api, CryptKey)> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Salt {
        salt_hex: String,
        kdf_version: Option<u32>,
    }
    let http = http();
    let email = crypto::normalize_email(email);
    let missing = || ApiError::Server {
        status: 200,
        message: "empty answer".into(),
    };

    let response = http
        .post(format!("{}/api/auth/salt", server.http_url))
        .json(&json!({ "email": email }))
        .send()
        .await
        .map_err(offline)?;
    let salt: Salt = read::<Envelope<Salt>>(response)
        .await?
        .data
        .ok_or_else(missing)?;
    let key = tokio::task::spawn_blocking(move || {
        CryptKey::derive(&password, &salt.salt_hex, salt.kdf_version.unwrap_or(1))
    })
    .await
    .expect("deriving a key does not panic")?;

    let response = http
        .post(format!("{}/api/auth/login", server.http_url))
        .json(&json!({ "email": email, "authKey": *key.auth_key() }))
        .send()
        .await
        .map_err(offline)?;
    let session = match read::<Envelope<Session>>(response).await {
        Ok(envelope) => envelope.data.ok_or_else(missing)?,
        Err(ApiError::SignedOut) => return Err(ApiError::WrongCredentials),
        Err(error) => return Err(error),
    };
    Ok((Api::new(server, session), key))
}

impl Api {
    pub fn new(server: Server, session: Session) -> Self {
        Self(Arc::new(Inner {
            http: http(),
            server,
            session: RwLock::new(session),
            refreshing: tokio::sync::Mutex::new(()),
            connection_id: RwLock::new(None),
        }))
    }

    pub fn server(&self) -> &Server {
        &self.0.server
    }

    pub fn session(&self) -> Session {
        self.0.session.read().expect("never poisoned").clone()
    }

    /// The live connection's name, so that the server does not send this app its own changes.
    pub fn set_connection_id(&self, id: Option<String>) {
        *self.0.connection_id.write().expect("never poisoned") = id;
    }

    fn token(&self) -> String {
        self.0.session.read().expect("never poisoned").token.clone()
    }

    /// Sends a request and, if the short-lived token has expired, renews it once.
    async fn call<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<T> {
        let used = self.token();
        match self.send(method.clone(), path, body, &used).await {
            Err(ApiError::SignedOut) => {
                self.refresh(&used).await?;
                self.send(method, path, body, &self.token()).await
            }
            other => other,
        }
    }

    async fn send<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
        token: &str,
    ) -> Result<T> {
        let mut request = self
            .0
            .http
            .request(method, format!("{}{path}", self.0.server.http_url))
            .bearer_auth(token);
        if let Some(id) = &*self.0.connection_id.read().expect("never poisoned") {
            request = request.header("X-Connection-Id", id);
        }
        if let Some(body) = body {
            request = request.json(body);
        }
        read(request.send().await.map_err(offline)?).await
    }

    /// Renews the session unless another call already did.
    pub async fn refresh(&self, refused_token: &str) -> Result<()> {
        let _guard = self.0.refreshing.lock().await;
        let session = self.session();
        if session.token != refused_token {
            return Ok(());
        }
        let response = self
            .0
            .http
            .post(format!("{}/api/auth/refresh", self.0.server.http_url))
            .json(&json!({ "refreshToken": session.refresh_token }))
            .send()
            .await
            .map_err(offline)?;
        let renewed = match read::<Envelope<Session>>(response).await {
            Ok(envelope) => envelope.data.ok_or(ApiError::SignedOut)?,
            Err(error @ (ApiError::Offline | ApiError::TooManyAttempts(_))) => return Err(error),
            Err(ApiError::Server { status, message }) if status >= 500 => {
                return Err(ApiError::Server { status, message });
            }
            Err(_) => return Err(ApiError::SignedOut),
        };
        *self.0.session.write().expect("never poisoned") = renewed;
        Ok(())
    }

    pub async fn access(&self) -> Result<Access> {
        #[derive(Deserialize)]
        struct Entitlement {
            access: Access,
        }
        let answer: Value = match self
            .call(Method::GET, "/api/account/entitlement", None)
            .await
        {
            // Servers from before there were plans
            Err(ApiError::Server { status: 404, .. }) => return Ok(Access::Full),
            answer => answer?,
        };
        let entitlement = answer.get("data").cloned().unwrap_or(answer);
        Ok(serde_json::from_value::<Entitlement>(entitlement)
            .map_or(Access::Full, |entitlement| entitlement.access))
    }

    pub async fn list(&self, table: Table) -> Result<Vec<Row>> {
        let path = if table == Table::Projects {
            "/api/projects?all=true"
        } else {
            table.path()
        };
        Ok(self
            .call::<Envelope<Vec<Row>>>(Method::GET, path, None)
            .await?
            .data
            .unwrap_or_default())
    }

    pub async fn get(&self, table: Table, id: &str) -> Result<Row> {
        self.one(Method::GET, &format!("{}/{id}", table.path()), None)
            .await
    }

    pub async fn create(&self, table: Table, body: &Value) -> Result<Row> {
        self.one(Method::POST, table.path(), Some(body)).await
    }

    pub async fn update(&self, table: Table, id: &str, body: &Value) -> Result<Row> {
        self.one(Method::PUT, &format!("{}/{id}", table.path()), Some(body))
            .await
    }

    async fn one(&self, method: Method, path: &str, body: Option<&Value>) -> Result<Row> {
        self.call::<Envelope<Row>>(method, path, body)
            .await?
            .data
            .ok_or_else(|| ApiError::Server {
                status: 200,
                message: "empty answer".into(),
            })
    }

    pub async fn delete(&self, table: Table, id: &str) -> Result<()> {
        match self
            .call::<Value>(Method::DELETE, &format!("{}/{id}", table.path()), None)
            .await
        {
            // Already gone is as good as deleted
            Ok(_) | Err(ApiError::Server { status: 404, .. }) => Ok(()),
            Err(error) => Err(error),
        }
    }

    /// The settings, or none if nothing was saved yet.
    pub async fn settings(&self) -> Result<Option<SealedRecord>> {
        let data = self
            .call::<Envelope<Value>>(Method::GET, "/api/user-settings", None)
            .await?
            .data;
        Ok(data
            .and_then(|data| serde_json::from_value::<SealedRecord>(data).ok())
            .filter(|record| !record.ciphertext_hex.is_empty()))
    }

    pub async fn save_settings(&self, body: &Value) -> Result<()> {
        self.call::<Value>(Method::PUT, "/api/user-settings", Some(body))
            .await
            .map(drop)
    }
}
