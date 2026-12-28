//! Holds this crate to what the web app's own code produces.
//! `web-vectors.json` was written by `web-vectors.ts` next to it.

use std::sync::LazyLock;

use plandera_core::{
    crypto::{CryptKey, Keys, Principal, PrincipalKind, SealedRecord, seal_record},
    recurrence::{Pattern, parse_time, to_local},
};
use serde_json::{Value, json};

static WEB: LazyLock<Value> = LazyLock::new(|| {
    // SAFETY: every test goes through here before it does anything else, in particular before reading the time zone.
    unsafe { std::env::set_var("TZ", "Europe/Berlin") };
    serde_json::from_str(include_str!("web-vectors.json")).unwrap()
});

fn keys() -> Keys {
    Keys::new(CryptKey::from_hex(WEB["accounts"][1]["cryptKey"].as_str().unwrap()).unwrap())
}

fn web_record(name: &str) -> SealedRecord {
    let mut record = WEB["record"][name].clone();
    record["wrapped_dek"] = record["wrapped_deks"][0].clone();
    serde_json::from_value(record).unwrap()
}

#[test]
fn derives_the_same_keys_from_a_password() {
    for account in WEB["accounts"].as_array().unwrap() {
        let text = |key: &str| account[key].as_str().unwrap();
        let version = account["kdfVersion"].as_u64().unwrap() as u32;
        let key = CryptKey::derive(text("password"), text("saltHex"), version).unwrap();
        assert_eq!(*key.to_hex(), text("cryptKey"));
        assert_eq!(*key.auth_key(), text("authKey"));
        assert_eq!(Keys::new(key).public_hex(), text("kekPublicKey"));
    }
    assert!(CryptKey::derive("x", "00", 3).is_err());
}

#[test]
fn opens_entries_of_the_web_app() {
    let id = WEB["record"]["id"].as_str().unwrap();
    for name in ["bound", "legacy"] {
        assert_eq!(
            keys()
                .open_record(&web_record(name), "can_do_list", id)
                .unwrap(),
            WEB["record"]["data"],
            "{name}"
        );
    }
}

#[test]
fn refuses_entries_in_the_wrong_place_or_changed_on_the_way() {
    let id = WEB["record"]["id"].as_str().unwrap();
    let bound = web_record("bound");
    assert!(keys().open_record(&bound, "projects", id).is_err());
    assert!(
        keys()
            .open_record(&bound, "can_do_list", "another")
            .is_err()
    );
    let mut changed = bound.clone();
    changed.ciphertext_hex.replace_range(
        40..42,
        if &changed.ciphertext_hex[40..42] == "00" {
            "01"
        } else {
            "00"
        },
    );
    assert!(keys().open_record(&changed, "can_do_list", id).is_err());
}

#[test]
fn opens_its_own_entries() {
    let data = json!({ "content": "Bücher zurückgeben ✓" });
    let sealed = seal_record(
        &data,
        &[("me".into(), keys().public_hex().into())],
        "can_do_list",
        "AB",
    )
    .unwrap();
    let record = SealedRecord {
        ciphertext_hex: sealed.ciphertext_hex,
        nonce_hex: sealed.nonce_hex,
        wrapped_dek: sealed.wrapped_deks.into_iter().next(),
    };
    assert_eq!(
        keys().open_record(&record, "can_do_list", "ab").unwrap(),
        data
    );
}

#[test]
fn encrypts_only_for_keys_it_can_trust() {
    let keys = keys();
    let other =
        Keys::new(CryptKey::from_hex(WEB["accounts"][0]["cryptKey"].as_str().unwrap()).unwrap());
    let principal = |id: &str, kind, key: &str, pin: Option<String>| Principal {
        id: id.into(),
        kind,
        latest_kek_public_key: key.into(),
        kek_pin_hex: pin,
    };
    let me_id = WEB["record"]["me"].as_str().unwrap();
    let me = principal(me_id, PrincipalKind::User, keys.public_hex(), None);
    assert_eq!(
        keys.api_user_pin(me_id, keys.public_hex()),
        WEB["record"]["pin"].as_str().unwrap()
    );

    let pinned = principal(
        "bot",
        PrincipalKind::ApiUser,
        other.public_hex(),
        Some(keys.api_user_pin("bot", other.public_hex())),
    );
    let foreign = principal(
        "evil",
        PrincipalKind::ApiUser,
        other.public_hex(),
        pinned.kek_pin_hex.clone(),
    );
    let recipients = keys
        .recipients(&me, &[me.clone(), pinned, foreign])
        .unwrap();
    assert_eq!(
        recipients
            .iter()
            .map(|(id, _)| id.as_str())
            .collect::<Vec<_>>(),
        [me_id, "bot"]
    );

    // The server claims another key for this account
    let swapped = principal(me_id, PrincipalKind::User, other.public_hex(), None);
    assert!(keys.recipients(&me, &[swapped]).is_err());
}

#[test]
fn repeats_events_on_the_same_dates() {
    let start = parse_time(WEB["recurrence"]["start"].as_str().unwrap()).unwrap();
    for case in WEB["recurrence"]["rules"].as_array().unwrap() {
        let pattern = Pattern::parse(case["rule"].as_str().unwrap(), start);
        assert_eq!(
            pattern.as_ref().map(Pattern::to_rule).as_deref(),
            case["stored"].as_str(),
            "{}",
            case["name"]
        );
        let Some(pattern) = pattern else { continue };
        assert_eq!(Pattern::parse(&pattern.to_rule(), start).unwrap(), pattern);

        let expected: Vec<&str> = case["dates"]
            .as_array()
            .unwrap()
            .iter()
            .map(|date| date.as_str().unwrap())
            .collect();
        let dates: Vec<String> = pattern
            .occurrences(start, None)
            .take(12)
            .map(|time| to_local(time).format("%Y-%m-%dT%H:%M").to_string())
            .collect();
        assert_eq!(dates, expected, "{}", case["name"]);

        // Starting later gives the same dates from there on
        if let Some(from) = expected.get(6) {
            let from = parse_time(from).unwrap();
            let later = pattern
                .occurrences(start, Some(from))
                .find(|time| *time >= from);
            assert_eq!(later, Some(from), "{}", case["name"]);
        }
    }
}
