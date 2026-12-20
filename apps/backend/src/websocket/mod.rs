use axum::{
    extract::{
        State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    response::Response,
};
use futures_util::{sink::SinkExt, stream::StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::{RwLock, broadcast};
use uuid::Uuid;

use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};

use crate::{
    auth::{AuthService, PrincipalKind},
    db::Database,
};

pub fn extract_connection_id(headers: &axum::http::HeaderMap) -> Option<Uuid> {
    headers
        .get("x-connection-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| Uuid::parse_str(s).ok())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebSocketMessage {
    pub event_type: String,
    pub table: String,
    pub user_id: Uuid,
    pub record_id: Option<Uuid>,
    pub data: Option<serde_json::Value>,
}

/// Sent to a connection whose session was revoked; the connection closes
/// right after it.
pub const SESSION_REVOKED_EVENT: &str = "SESSION_REVOKED";

#[derive(Clone)]
pub struct WebSocketConnection {
    pub tx: broadcast::Sender<WebSocketMessage>,
    pub connection_id: Uuid,
    /// The principal that authenticated this connection: the owner or one of
    /// the owner's api users.
    pub principal_id: Uuid,
    pub is_api_user: bool,
}

#[derive(Clone)]
pub struct WebSocketState {
    pub connections: Arc<RwLock<HashMap<Uuid, Vec<WebSocketConnection>>>>,
    db: Database,
}

impl WebSocketState {
    pub fn new(db: Database) -> Self {
        Self {
            connections: Arc::new(RwLock::new(HashMap::new())),
            db,
        }
    }

    pub async fn add_connection(&self, owner_user_id: Uuid, connection: WebSocketConnection) {
        let mut connections = self.connections.write().await;
        connections
            .entry(owner_user_id)
            .or_insert_with(Vec::new)
            .push(connection);
    }

    pub async fn remove_connection(&self, user_id: &Uuid, connection_id: &Uuid) {
        let mut connections = self.connections.write().await;
        if let Some(user_conns) = connections.get_mut(user_id) {
            user_conns.retain(|conn| &conn.connection_id != connection_id);
            if user_conns.is_empty() {
                connections.remove(user_id);
            }
        }
    }

    /// Closes the account's connections whose session was revoked: all of
    /// one principal's (`principal_id`), or all of the account's; `keep` is
    /// the connection of the request that caused it, which goes on.
    pub async fn disconnect(
        &self,
        owner_user_id: &Uuid,
        principal_id: Option<Uuid>,
        keep: Option<Uuid>,
    ) {
        let mut connections = self.connections.write().await;
        let Some(user_conns) = connections.get_mut(owner_user_id) else {
            return;
        };
        user_conns.retain(|conn| {
            let revoked = principal_id.is_none_or(|id| id == conn.principal_id)
                && Some(conn.connection_id) != keep;
            if revoked {
                let _ = conn.tx.send(WebSocketMessage {
                    event_type: SESSION_REVOKED_EVENT.to_string(),
                    table: String::new(),
                    user_id: *owner_user_id,
                    record_id: None,
                    data: None,
                });
            }
            !revoked
        });
        if user_conns.is_empty() {
            connections.remove(owner_user_id);
        }
    }

    /// Sends a change to the account's connections. Each recipient gets the
    /// record with its own wrapped DEK (not the writer's). An api user only
    /// hears about records shared with it, and not about deletions (its wraps
    /// are gone by then, so whether it could reach the record is unknown).
    pub async fn broadcast_to_user(
        &self,
        user_id: &Uuid,
        message: WebSocketMessage,
        exclude_connection_id: Option<Uuid>,
    ) {
        let connections = self.connections.read().await;
        let Some(user_conns) = connections.get(user_id) else {
            return;
        };
        let targets: Vec<&WebSocketConnection> = user_conns
            .iter()
            .filter(|conn| Some(conn.connection_id) != exclude_connection_id)
            .collect();
        if targets.is_empty() {
            return;
        }

        let wraps = match (message.record_id, &message.data) {
            (Some(record_id), Some(_)) => {
                let principals: Vec<Uuid> = targets.iter().map(|conn| conn.principal_id).collect();
                match crate::entities::deks::Entity::find()
                    .filter(crate::entities::deks::Column::ResourceId.eq(record_id))
                    .filter(crate::entities::deks::Column::UserId.is_in(principals))
                    .all(&self.db.connection)
                    .await
                {
                    Ok(rows) => rows
                        .into_iter()
                        .map(|row| (row.user_id, row))
                        .collect::<HashMap<_, _>>(),
                    Err(error) => {
                        tracing::error!("Failed to load wraps for a websocket broadcast: {error}");
                        return;
                    }
                }
            }
            _ => HashMap::new(),
        };

        for conn in targets {
            let wrap = wraps.get(&conn.principal_id);
            if conn.is_api_user && (message.data.is_none() || wrap.is_none()) {
                continue;
            }

            let mut personal = message.clone();
            if let Some(serde_json::Value::Object(data)) = personal.data.as_mut() {
                if data.contains_key("wrapped_dek") {
                    data.insert(
                        "wrapped_dek".to_string(),
                        wrap.cloned()
                            .map(crate::handlers::dek_support::to_wrapped_dek_payload)
                            .and_then(|payload| serde_json::to_value(payload).ok())
                            .unwrap_or(serde_json::Value::Null),
                    );
                }
            }

            if let Err(e) = conn.tx.send(personal) {
                tracing::warn!(
                    "Failed to send WebSocket message to connection {}: {}",
                    conn.connection_id,
                    e
                );
            }
        }
    }
}

pub async fn websocket_handler(
    ws: WebSocketUpgrade,
    State(app_state): State<crate::state::AppState>,
) -> Response {
    let auth_service = app_state.auth_service.clone();
    let ws_state = app_state.ws_state.clone();
    ws.on_upgrade(move |socket| websocket_connection(socket, auth_service, ws_state))
}

async fn websocket_connection(
    socket: WebSocket,
    auth_service: AuthService,
    ws_state: WebSocketState,
) {
    let (mut sender, mut receiver) = socket.split();
    let (tx, mut rx) = broadcast::channel::<WebSocketMessage>(100);

    // Generate a unique connection ID for this WebSocket
    let connection_id = Uuid::new_v4();

    // Handle authentication
    let mut user_id: Option<Uuid> = None;

    // Authentication flow
    if let Some(msg) = receiver.next().await {
        if let Ok(Message::Text(text)) = msg {
            if let Ok(auth_msg) = serde_json::from_str::<serde_json::Value>(&text) {
                if let Some(token) = auth_msg.get("token").and_then(|t| t.as_str()) {
                    if let Ok(authenticated_user) =
                        auth_service.authenticate_access_token_current(token).await
                    {
                        let owner_user_id = authenticated_user.owner_user_id;
                        user_id = Some(owner_user_id);
                        tracing::info!(
                            "WebSocket authentication successful for owner: {} with connection_id: {}",
                            owner_user_id,
                            connection_id
                        );
                        ws_state
                            .add_connection(
                                owner_user_id,
                                WebSocketConnection {
                                    tx: tx.clone(),
                                    connection_id,
                                    principal_id: authenticated_user.principal_id,
                                    is_api_user: authenticated_user.principal_kind
                                        == PrincipalKind::ApiUser,
                                },
                            )
                            .await;

                        // Send authentication success with connection_id
                        let auth_response = serde_json::json!({
                            "type": "auth_success",
                            "user_id": owner_user_id,
                            "connection_id": connection_id
                        });

                        if sender
                            .send(Message::Text(auth_response.to_string().into()))
                            .await
                            .is_err()
                        {
                            tracing::error!(
                                "Failed to send auth success message to user: {}",
                                owner_user_id
                            );
                            return;
                        }
                        tracing::info!(
                            "Sent auth success message to user: {} with connection_id: {}",
                            owner_user_id,
                            connection_id
                        );
                    } else {
                        tracing::warn!("WebSocket authentication failed for token");
                    }
                }
            }
        }
    }

    if user_id.is_none() {
        // Authentication failed
        let auth_error = serde_json::json!({
            "type": "auth_error",
            "message": "Authentication failed"
        });

        let _ = sender
            .send(Message::Text(auth_error.to_string().into()))
            .await;
        return;
    }

    let user_id = user_id.unwrap();

    // Spawn task to handle outgoing messages
    let mut send_task = tokio::spawn(async move {
        while let Ok(msg) = rx.recv().await {
            let revoked = msg.event_type == SESSION_REVOKED_EVENT;
            if let Ok(json) = serde_json::to_string(&msg) {
                if sender.send(Message::Text(json.into())).await.is_err() {
                    break;
                }
            }
            if revoked {
                let _ = sender.send(Message::Close(None)).await;
                break;
            }
        }
    });

    // Handle incoming messages
    let mut recv_task = tokio::spawn(async move {
        while let Some(msg) = receiver.next().await {
            match msg {
                Ok(Message::Text(text)) => {
                    // Handle incoming messages (e.g., subscriptions)
                    tracing::debug!("Received WebSocket message: {}", text);
                }
                Ok(Message::Close(_)) => {
                    break;
                }
                _ => {}
            }
        }
    });

    // Wait for either task to finish
    tokio::select! {
        _ = (&mut send_task) => {
            recv_task.abort();
        },
        _ = (&mut recv_task) => {
            send_task.abort();
        }
    }

    // Clean up connection
    ws_state.remove_connection(&user_id, &connection_id).await;
    tracing::info!(
        "WebSocket connection closed for user: {} with connection_id: {}",
        user_id,
        connection_id
    );
}
