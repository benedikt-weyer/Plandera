//! The whole way to a real server and back. Needs a test server and an account
//! on it, and is skipped without:
//!
//!   PLANDERA_TEST_SERVER=http://localhost:3101 PLANDERA_TEST_EMAIL=… PLANDERA_TEST_PASSWORD=… cargo test --test server
//!
//! Writes into the account: never use a real one.

use std::{env, pin::pin, time::Duration};

use futures::StreamExt;
use plandera_core::{
    account::{Account, Live},
    api::{Api, ApiError, Table, sign_in},
    model::{Delta, Entry},
    server::Server,
};
use serde_json::{Map, Value, json};

fn object(value: Value) -> Map<String, Value> {
    value.as_object().unwrap().clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn saves_reads_and_hears_changes_also_after_being_offline() {
    let Ok(url) = env::var("PLANDERA_TEST_SERVER") else {
        return;
    };
    let (email, password) = (
        env::var("PLANDERA_TEST_EMAIL").unwrap(),
        env::var("PLANDERA_TEST_PASSWORD").unwrap(),
    );
    let folder = env::temp_dir().join(format!("plandera-test-{}", std::process::id()));
    // SAFETY: nothing else runs in this program yet that reads them.
    unsafe {
        env::set_var("PLANDERA_DATA_DIR", &folder);
        env::set_var("PLANDERA_KEYCHAIN", "none");
    }
    let server = Server {
        app_url: url.clone(),
        http_url: url.clone(),
        ws_url: url.replacen("http", "ws", 1),
        account_url: None,
    };

    assert_eq!(
        sign_in(server.clone(), &email, "wrong password".to_owned().into())
            .await
            .err(),
        Some(ApiError::WrongCredentials)
    );
    let (api, key) = sign_in(
        server.clone(),
        &format!(" {} ", email.to_uppercase()),
        password.into(),
    )
    .await
    .unwrap();
    let account = Account::open(api, key.clone());
    let before = account.refresh().await.unwrap().data;
    assert!(before.default_calendar().is_some());

    // A second device
    let other = Account::open(
        Api::new(server.clone(), account.api().session()),
        key.clone(),
    );
    other.refresh().await.unwrap();
    let mut live = pin!(other.clone().live());
    let mut hear = async || {
        tokio::time::timeout(Duration::from_secs(10), live.next())
            .await
            .unwrap()
            .unwrap()
    };
    assert!(matches!(hear().await, Live::Connected));

    let (id, _) = account
        .create(
            Table::Tasks,
            json!({ "content": "Fenster putzen", "impact": 4, "future": [1] }),
            object(json!({ "display_order": 70 })),
        )
        .await
        .unwrap();
    let Live::Changed(deltas) = hear().await else {
        panic!("no news")
    };
    assert!(
        matches!(&deltas[0], Delta::Put(Entry::Task(task)) if task.id == id && task.content == "Fenster putzen" && task.display_order == 70)
    );

    // Both change another field: nothing gets lost
    other
        .update(
            Table::Tasks,
            &id,
            object(json!({ "completed": true })),
            Map::new(),
        )
        .await
        .unwrap();
    // Both devices share a folder here, and only here: the first has to be done writing
    tokio::time::sleep(Duration::from_millis(500)).await;
    account
        .update(
            Table::Tasks,
            &id,
            object(json!({ "content": "Alle Fenster putzen", "impact": null })),
            Map::new(),
        )
        .await
        .unwrap();
    let read = account.json(Table::Tasks, &id);
    assert_eq!(
        read,
        json!({ "content": "Alle Fenster putzen", "completed": true, "future": [1] })
    );

    // Without a connection: the same account at an address where nobody answers
    let nowhere = Server {
        http_url: "http://127.0.0.1:9".into(),
        ..server.clone()
    };
    tokio::time::sleep(Duration::from_millis(500)).await; // The copy is written in the background
    let offline = Account::open(Api::new(nowhere, account.api().session()), key.clone());
    assert!(offline.has_copy());
    assert_eq!(
        offline.data().task(&id).unwrap().content,
        "Alle Fenster putzen"
    );
    let (made, deltas) = offline
        .create(
            Table::Tasks,
            json!({ "content": "Unterwegs notiert" }),
            object(json!({ "display_order": 71 })),
        )
        .await
        .unwrap();
    assert_eq!(deltas.len(), 1);
    offline
        .update(
            Table::Tasks,
            &made,
            object(json!({ "my_day": true })),
            Map::new(),
        )
        .await
        .unwrap();
    offline.delete(Table::Tasks, &id).await.unwrap();
    assert_eq!(offline.waiting(), 3);
    assert!(matches!(offline.refresh().await, Err(ApiError::Offline)));
    tokio::time::sleep(Duration::from_millis(500)).await;

    // Started again with a connection
    let back = Account::open(Api::new(server, account.api().session()), key);
    assert_eq!(back.waiting(), 3);
    let fresh = back.refresh().await.unwrap();
    assert_eq!((back.waiting(), fresh.refused), (0, 0));
    assert!(fresh.data.task(&id).is_none());
    assert!(fresh.data.task(&made).unwrap().my_day);
    let elsewhere = account.refresh().await.unwrap().data;
    assert_eq!(elsewhere.task(&made).unwrap().content, "Unterwegs notiert");

    let mut settings = elsewhere.settings.clone();
    settings.reminders.day_time = 8 * 60;
    account.save_settings(&settings).await.unwrap();
    assert_eq!(back.refresh().await.unwrap().data.settings, settings);

    back.delete(Table::Tasks, &made).await.unwrap();
    std::fs::remove_dir_all(folder).unwrap();
}
