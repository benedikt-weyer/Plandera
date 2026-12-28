//! A signed-in account: reads and changes entries, online or not.

use std::{
    collections::HashMap,
    pin::pin,
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use futures::{SinkExt, Stream, StreamExt, channel::mpsc};
use reqwest_websocket::{Message, Upgrade};
use serde_json::{Map, Value, json};
use uuid::Uuid;

use crate::{
    api::{Access, Api, ApiError, Result, Row, Table},
    cache::{self, Action, Copy, Waiting},
    calendar::Change,
    credentials::{self, Credentials},
    crypto::{CryptKey, Keys, NewSealedRecord, SealedRecord, seal_record},
    model::{Data, Delta, Entry, Settings},
};

const SETTINGS: &str = "user_settings";

struct Known {
    row: Row,
    data: Value,
}

#[derive(Default)]
struct State {
    rows: HashMap<(Table, String), Known>,
    settings: Option<(SealedRecord, Value)>,
    waiting: Vec<Waiting>,
}

struct Inner {
    api: Api,
    keys: Keys,
    user_id: String,
    state: Mutex<State>,
    /// One change after the other, so that they reach the server in order.
    changing: tokio::sync::Mutex<()>,
    /// Held while the copy is written, so that an older one never replaces a newer one.
    /// False once the account is forgotten.
    keeps_copy: Mutex<bool>,
}

#[derive(Clone)]
pub struct Account(Arc<Inner>);

/// What the live connection tells.
#[derive(Debug, Clone)]
pub enum Live {
    Connected,
    Disconnected,
    Changed(Vec<Delta>),
    SettingsChanged,
    SignedOut,
}

/// Entries fresh from the server.
#[derive(Debug, Clone)]
pub struct Fresh {
    pub data: Data,
    pub access: Access,
    /// Changes made offline that the server refused.
    pub refused: usize,
}

impl std::fmt::Debug for Account {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Account")
            .field("user_id", &self.0.user_id)
            .finish_non_exhaustive()
    }
}

impl Account {
    /// Opens the account with its local copy, if there is one.
    pub fn open(api: Api, crypt_key: CryptKey) -> Self {
        let keys = Keys::new(crypt_key);
        let user_id = api.session().user_id;
        let mut state = State::default();
        if let Some(copy) = cache::load(&user_id) {
            state.waiting = copy.waiting;
            state.settings = copy.settings.and_then(|record| {
                let data = keys.open_record(&record, SETTINGS, &user_id).ok()?;
                Some((record, data))
            });
            state.rows = open_rows(&keys, copy.rows);
        }
        Self(Arc::new(Inner {
            api,
            keys,
            user_id,
            state: Mutex::new(state),
            changing: tokio::sync::Mutex::new(()),
            keeps_copy: Mutex::new(true),
        }))
    }

    pub fn email(&self) -> String {
        self.0.api.session().email
    }

    pub fn api(&self) -> &Api {
        &self.0.api
    }

    /// What signs in again at the next start.
    pub fn credentials(&self) -> Credentials {
        Credentials {
            server: self.0.api.server().clone(),
            session: self.0.api.session(),
            crypt_key: self.0.keys.crypt_key().to_hex(),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().expect("never poisoned")
    }

    /// How many changes wait for a connection.
    pub fn waiting(&self) -> usize {
        self.state().waiting.len()
    }

    /// Whether there is anything to show before the server answers.
    pub fn has_copy(&self) -> bool {
        self.state()
            .rows
            .keys()
            .any(|(table, _)| *table == Table::Calendars)
    }

    pub fn data(&self) -> Data {
        let state = self.state();
        let entries = state
            .rows
            .iter()
            .filter_map(|((table, _), known)| Entry::read(*table, &known.row, &known.data));
        let settings = state
            .settings
            .as_ref()
            .map_or_else(Settings::default, |(_, data)| Settings::read(data));
        Data::collect(entries, settings)
    }

    /// The stored JSON of an entry.
    pub fn json(&self, table: Table, id: &str) -> Value {
        self.state()
            .rows
            .get(&(table, id.to_owned()))
            .map_or(Value::Null, |known| known.data.clone())
    }

    fn save_copy(&self) {
        let keeps_copy = self
            .0
            .keeps_copy
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !*keeps_copy {
            return;
        }
        let copy = {
            let state = self.state();
            Copy {
                rows: state
                    .rows
                    .iter()
                    .map(|((table, _), known)| (*table, known.row.clone()))
                    .collect(),
                settings: state.settings.as_ref().map(|(record, _)| record.clone()),
                waiting: state.waiting.clone(),
            }
        };
        cache::save(&self.0.user_id, &copy);
    }

    /// Forgets the account on this computer.
    pub fn forget(&self) {
        let mut keeps_copy = self
            .0
            .keeps_copy
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *keeps_copy = false;
        cache::remove(&self.0.user_id);
        if let Err(error) = credentials::clear() {
            tracing::debug!(%error, "nothing to clear");
        }
    }

    // --- reading -------------------------------------------------------------

    /// Sends what waits, then reads everything new.
    pub async fn refresh(&self) -> Result<Fresh> {
        let _guard = self.0.changing.lock().await;
        let refused = self.send_waiting().await?;
        let api = &self.0.api;
        let (calendars, projects, events, tasks, settings, access) = tokio::try_join!(
            api.list(Table::Calendars),
            api.list(Table::Projects),
            api.list(Table::Events),
            api.list(Table::Tasks),
            api.settings(),
            api.access(),
        )?;
        let this = self.clone();
        tokio::task::spawn_blocking(move || {
            let lists = [
                (Table::Calendars, calendars),
                (Table::Projects, projects),
                (Table::Events, events),
                (Table::Tasks, tasks),
            ];
            this.take_over(lists, settings);
            this.save_copy();
        })
        .await
        .expect("decrypting does not panic");
        if access == Access::Full {
            self.ensure_default_calendar().await?;
        }
        Ok(Fresh {
            data: self.data(),
            access,
            refused,
        })
    }

    fn take_over(&self, lists: [(Table, Vec<Row>); 4], settings: Option<SealedRecord>) {
        let mut before = std::mem::take(&mut self.state().rows);
        let mut rows = HashMap::new();
        let mut unknown = Vec::new();
        for (table, list) in lists {
            for row in list {
                let key = (table, row.id.clone());
                match before.remove(&key) {
                    // Decrypted already: only the plain columns can differ
                    Some(known) if known.row.sealed.ciphertext_hex == row.sealed.ciphertext_hex => {
                        rows.insert(
                            key,
                            Known {
                                row,
                                data: known.data,
                            },
                        );
                    }
                    _ => unknown.push((table, row)),
                }
            }
        }
        rows.extend(open_rows(&self.0.keys, unknown));
        let settings = settings.and_then(|record| {
            let data = self.0.keys.open_record(&record, SETTINGS, &self.0.user_id);
            data.inspect_err(|error| tracing::warn!(%error, "unreadable settings"))
                .ok()
                .map(|data| (record, data))
        });
        let mut state = self.state();
        state.rows = rows;
        state.settings = settings;
    }

    /// A new account has no calendar yet; the web app creates the same one.
    async fn ensure_default_calendar(&self) -> Result<()> {
        let data = self.data();
        let own: Vec<_> = data
            .calendars
            .iter()
            .filter(|calendar| !calendar.is_subscribed)
            .collect();
        if own.iter().any(|calendar| calendar.is_default) {
            return Ok(());
        }
        let id = match own.first() {
            Some(calendar) => calendar.id.clone(),
            None => {
                let calendar = json!({ "name": "My Calendar", "color": "#3b82f6", "is_visible": true, "type": "regular" });
                let id = Uuid::new_v4().to_string();
                self.write(Table::Calendars, &id, true, calendar, Map::new())
                    .await?;
                id
            }
        };
        let mut columns = Map::new();
        columns.insert("is_default".into(), true.into());
        self.change(Table::Calendars, &id, Map::new(), columns)
            .await
            .map(drop)
    }

    // --- changing ------------------------------------------------------------

    /// Creates an entry; `columns` are its plain fields. Returns its id too.
    pub async fn create(
        &self,
        table: Table,
        data: Value,
        columns: Map<String, Value>,
    ) -> Result<(String, Vec<Delta>)> {
        let _guard = self.0.changing.lock().await;
        let id = Uuid::new_v4().to_string();
        let deltas = self.write(table, &id, true, data, columns).await?;
        self.save_copy_soon();
        Ok((id, deltas))
    }

    /// Changes fields of an entry; null takes one away.
    pub async fn update(
        &self,
        table: Table,
        id: &str,
        patch: Map<String, Value>,
        columns: Map<String, Value>,
    ) -> Result<Vec<Delta>> {
        let _guard = self.0.changing.lock().await;
        let deltas = self.change(table, id, patch, columns).await?;
        self.save_copy_soon();
        Ok(deltas)
    }

    pub async fn delete(&self, table: Table, id: &str) -> Result<Vec<Delta>> {
        let _guard = self.0.changing.lock().await;
        if self.send_waiting().await.is_ok() {
            match self.0.api.delete(table, id).await {
                Ok(()) => {}
                Err(ApiError::Offline) => self.wait_with(table, id, Action::Delete),
                Err(error) => return Err(error),
            }
        } else {
            self.wait_with(table, id, Action::Delete);
        }
        self.state().rows.remove(&(table, id.to_owned()));
        self.save_copy_soon();
        Ok(vec![Delta::Remove(table, id.to_owned())])
    }

    /// Saves changes to events one after the other.
    pub async fn change_events(&self, changes: Vec<Change>) -> Result<Vec<Delta>> {
        let mut deltas = Vec::new();
        for change in changes {
            deltas.extend(match change {
                Change::Create(data) => self.create(Table::Events, data, Map::new()).await?.1,
                Change::Update(id, patch) => {
                    self.update(Table::Events, &id, patch, Map::new()).await?
                }
                Change::Delete(id) => self.delete(Table::Events, &id).await?,
            });
        }
        Ok(deltas)
    }

    pub async fn save_settings(&self, settings: &Settings) -> Result<()> {
        let _guard = self.0.changing.lock().await;
        // Another device may have changed something this app does not know
        let current = match self.0.api.settings().await? {
            Some(record) => self
                .0
                .keys
                .open_record(&record, SETTINGS, &self.0.user_id)?,
            None => Value::Null,
        };
        let data = settings.write(&current);
        let sealed = self.seal(SETTINGS, &self.0.user_id, &data)?;
        self.0.api.save_settings(&json!(sealed)).await?;
        self.state().settings = own_part(&sealed, &self.0).map(|record| (record, data));
        self.save_copy_soon();
        Ok(())
    }

    async fn change(
        &self,
        table: Table,
        id: &str,
        patch: Map<String, Value>,
        columns: Map<String, Value>,
    ) -> Result<Vec<Delta>> {
        let mut data = Value::Null;
        if !patch.is_empty() {
            // On top of what the server has now, so that a change from elsewhere to another field stays
            data = match self.0.api.get(table, id).await {
                Ok(row) if self.waiting() == 0 => {
                    self.0.keys.open_record(&row.sealed, table.name(), id)?
                }
                Ok(_) | Err(ApiError::Offline) => self.json(table, id),
                Err(error) => return Err(error),
            };
            let object = data
                .as_object_mut()
                .ok_or(crate::crypto::CryptoError::Malformed("entry"))?;
            for (key, value) in patch {
                if value.is_null() {
                    object.remove(&key);
                } else {
                    object.insert(key, value);
                }
            }
        }
        self.write(table, id, false, data, columns).await
    }

    fn seal(&self, table: &str, id: &str, data: &Value) -> Result<NewSealedRecord> {
        let session = self.0.api.session();
        let recipients = self
            .0
            .keys
            .recipients(&session.current_principal, &session.linked_principals)?;
        Ok(seal_record(data, &recipients, table, id)?)
    }

    /// Sends a new state of an entry, or keeps it until there is a connection.
    async fn write(
        &self,
        table: Table,
        id: &str,
        is_new: bool,
        data: Value,
        columns: Map<String, Value>,
    ) -> Result<Vec<Delta>> {
        let sealed = if data.is_null() {
            None
        } else {
            Some(self.seal(table.name(), id, &data)?)
        };
        let mut body = columns.clone();
        if let Some(Value::Object(sealed)) = sealed.as_ref().map(|sealed| json!(sealed)) {
            body.extend(sealed);
        }
        body.insert("id".into(), id.into());
        let body = Value::Object(body);

        let sent = match self.send_waiting().await {
            Ok(_) if is_new => self.0.api.create(table, &body).await,
            Ok(_) => self.0.api.update(table, id, &body).await,
            Err(error) => Err(error),
        };
        let key = (table, id.to_owned());
        let row = match sent {
            Ok(row) => row,
            Err(ApiError::Offline) => {
                self.wait_with(
                    table,
                    id,
                    if is_new {
                        Action::Create(body)
                    } else {
                        Action::Update(body)
                    },
                );
                // What the server would have answered
                let state = self.state();
                let before = state.rows.get(&key).map(|known| known.row.clone());
                let own = sealed.as_ref().and_then(|sealed| own_part(sealed, &self.0));
                let (sealed, mut all_columns) = match (own, before) {
                    (Some(own), Some(before)) => (own, before.columns),
                    (Some(own), None) => {
                        let mut created = Map::new();
                        created.insert(
                            "created_at".into(),
                            crate::recurrence::iso(chrono::Utc::now()).into(),
                        );
                        (own, created)
                    }
                    (None, Some(before)) => (before.sealed, before.columns),
                    (None, None) => return Err(ApiError::Offline),
                };
                all_columns.extend(columns);
                Row {
                    id: id.to_owned(),
                    sealed,
                    columns: all_columns,
                }
            }
            Err(error) => return Err(error),
        };
        let mut state = self.state();
        let data = if data.is_null() {
            state
                .rows
                .get(&key)
                .map_or(Value::Null, |known| known.data.clone())
        } else {
            data
        };
        let delta = Entry::read(table, &row, &data).map(Delta::Put);
        state.rows.insert(key, Known { row, data });
        Ok(delta.into_iter().collect())
    }

    fn wait_with(&self, table: Table, id: &str, action: Action) {
        let mut state = self.state();
        if action == Action::Delete {
            let never_sent = state
                .waiting
                .iter()
                .any(|waiting| waiting.id == id && matches!(waiting.action, Action::Create(_)));
            state.waiting.retain(|waiting| waiting.id != id);
            if never_sent {
                return;
            }
        }
        state.waiting.push(Waiting {
            table,
            id: id.to_owned(),
            action,
        });
    }

    /// Sends the changes made offline, in order. Returns how many the server refused.
    async fn send_waiting(&self) -> Result<usize> {
        let mut refused = 0;
        loop {
            let Some(next) = self.state().waiting.first().cloned() else {
                return Ok(refused);
            };
            let api = &self.0.api;
            let result = match &next.action {
                Action::Create(body) => match api.create(next.table, body).await {
                    // Sent before, but the answer got lost
                    Err(ApiError::Server { status: 409, .. }) => {
                        api.update(next.table, &next.id, body).await.map(drop)
                    }
                    other => other.map(drop),
                },
                Action::Update(body) => api.update(next.table, &next.id, body).await.map(drop),
                Action::Delete => api.delete(next.table, &next.id).await,
            };
            match result {
                Ok(()) => {}
                // Would fail now, but not for good
                Err(
                    error @ (ApiError::Offline
                    | ApiError::SignedOut
                    | ApiError::PlanRequired
                    | ApiError::TooManyAttempts(_)),
                ) => return Err(error),
                Err(ApiError::Server { status, message }) if status >= 500 => {
                    return Err(ApiError::Server { status, message });
                }
                Err(error) => {
                    tracing::warn!(%error, table = next.table.name(), "the server refused a change made offline");
                    refused += 1;
                }
            }
            let mut state = self.state();
            if state.waiting.first() == Some(&next) {
                state.waiting.remove(0);
            }
            drop(state);
            self.save_copy_soon();
        }
    }

    /// Writing the file must not hold up the change itself.
    fn save_copy_soon(&self) {
        let this = self.clone();
        tokio::task::spawn_blocking(move || this.save_copy());
    }

    // --- live ----------------------------------------------------------------

    /// Changes from other devices, for as long as the stream is read. Reconnects by itself.
    pub fn live(self) -> impl Stream<Item = Live> + Send {
        let (mut sender, receiver) = mpsc::channel(64);
        let run = async move {
            let mut pause = 1;
            loop {
                let token = self.0.api.session().token;
                match self.listen(&token, &mut sender).await {
                    Ok(()) => pause = 1,
                    Err(ApiError::SignedOut) => match self.0.api.refresh(&token).await {
                        Err(ApiError::SignedOut) => {
                            let _ = sender.send(Live::SignedOut).await;
                            return;
                        }
                        Ok(()) if pause == 1 => {
                            pause = 2;
                            continue;
                        }
                        _ => {}
                    },
                    Err(error) => tracing::debug!(%error, "no live connection"),
                }
                self.0.api.set_connection_id(None);
                if sender.send(Live::Disconnected).await.is_err() {
                    return;
                }
                tokio::time::sleep(Duration::from_secs(pause)).await;
                pause = (pause * 2).min(60);
            }
        };
        // The connection lives as long as someone reads: both are polled together
        futures::stream::select(
            receiver,
            futures::stream::once(run).filter_map(|()| async { None }),
        )
    }

    async fn listen(&self, token: &str, sender: &mut mpsc::Sender<Live>) -> Result<()> {
        let failed = |error: reqwest_websocket::Error| {
            tracing::debug!(%error, "live connection");
            ApiError::Offline
        };
        // No limit on the whole call: the connection is meant to stay
        // Web sockets start as HTTP/1.1; most servers would offer HTTP/2 instead
        let client = reqwest::Client::builder()
            .http1_only()
            .connect_timeout(Duration::from_secs(10))
            .build()
            .map_err(|_| ApiError::Offline)?;
        let address = format!("{}/ws", self.0.api.server().ws_url);
        let response = client.get(address).upgrade().send().await.map_err(failed)?;
        let mut socket = pin!(response.into_websocket().await.map_err(failed)?);
        socket
            .send(Message::Text(json!({ "token": token }).to_string()))
            .await
            .map_err(failed)?;

        loop {
            // Without a sign of life for this long, the network is probably gone
            let message = match tokio::time::timeout(Duration::from_secs(90), socket.next()).await {
                Ok(Some(message)) => message.map_err(failed)?,
                Ok(None) => return Ok(()),
                Err(_) => {
                    socket
                        .send(Message::Ping(Vec::new().into()))
                        .await
                        .map_err(failed)?;
                    continue;
                }
            };
            let Message::Text(text) = message else {
                continue;
            };
            let Ok(message) = serde_json::from_str::<Value>(&text) else {
                continue;
            };
            let news = match message["type"].as_str() {
                Some("auth_success") => {
                    self.0
                        .api
                        .set_connection_id(message["connection_id"].as_str().map(str::to_owned));
                    Live::Connected
                }
                Some("auth_error") => return Err(ApiError::SignedOut),
                _ if message["table"] == SETTINGS => Live::SettingsChanged,
                _ => match self.take_message(&message) {
                    Some(delta) => Live::Changed(vec![delta]),
                    None => continue,
                },
            };
            if sender.send(news).await.is_err() {
                return Ok(());
            }
        }
    }

    fn take_message(&self, message: &Value) -> Option<Delta> {
        let table = Table::from_name(message["table"].as_str()?)?;
        let id = message["record_id"]
            .as_str()
            .or(message["data"]["id"].as_str())?
            .to_owned();
        let key = (table, id.clone());
        let delta = if message["event_type"] == "DELETE" {
            self.state().rows.remove(&key);
            Delta::Remove(table, id)
        } else {
            let row: Row = serde_json::from_value(message["data"].clone()).ok()?;
            let data = self
                .0
                .keys
                .open_record(&row.sealed, table.name(), &id)
                .inspect_err(
                    |error| tracing::warn!(%error, table = table.name(), "unreadable entry"),
                )
                .ok()?;
            let entry = Entry::read(table, &row, &data)?;
            self.state().rows.insert(key, Known { row, data });
            Delta::Put(entry)
        };
        self.save_copy_soon();
        Some(delta)
    }
}

/// The part of a new record that this account reads, as the server would send it.
fn own_part(sealed: &NewSealedRecord, inner: &Inner) -> Option<SealedRecord> {
    let own = sealed
        .wrapped_deks
        .iter()
        .find(|wrapped| wrapped.kek_public_key == inner.keys.public_hex())?;
    Some(SealedRecord {
        ciphertext_hex: sealed.ciphertext_hex.clone(),
        nonce_hex: sealed.nonce_hex.clone(),
        wrapped_dek: Some(own.clone()),
    })
}

/// Decrypts on all cores. Entries this account cannot read are left out.
fn open_rows(keys: &Keys, rows: Vec<(Table, Row)>) -> HashMap<(Table, String), Known> {
    let threads = std::thread::available_parallelism()
        .map_or(1, usize::from)
        .min(8);
    let size = rows.len().div_ceil(threads).max(1);
    let mut parts: Vec<Vec<(Table, Row)>> = Vec::new();
    let mut rows = rows.into_iter().peekable();
    while rows.peek().is_some() {
        parts.push(rows.by_ref().take(size).collect());
    }
    std::thread::scope(|scope| {
        let workers: Vec<_> = parts
            .into_iter()
            .map(|part| {
                scope.spawn(move || {
                    part.into_iter()
                        .filter_map(|(table, row)| match keys.open_record(&row.sealed, table.name(), &row.id) {
                            Ok(data) => Some(((table, row.id.clone()), Known { row, data })),
                            Err(error) => {
                                tracing::warn!(%error, table = table.name(), "unreadable entry");
                                None
                            }
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        workers
            .into_iter()
            .flat_map(|worker| worker.join().expect("decrypting does not panic"))
            .collect()
    })
}
