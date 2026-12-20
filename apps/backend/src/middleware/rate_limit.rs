//! Limits for the endpoints that check a password (an auth key), so it can't
//! be guessed online at full speed.
//!
//! - Every client IP may make `IP_REQUESTS` requests per `IP_WINDOW` to the
//!   sign-in endpoints (salt, login, api-user login, register), which also
//!   slows down probing which emails have an account.
//! - Failed attempts count per account and IP (`FAILURES_PER_IP`) and per
//!   account from anywhere (`FAILURES_PER_ACCOUNT`, higher, so that someone
//!   else's failures don't easily lock the owner out). A success clears the
//!   account's count for that IP.
//!
//! A private, loopback or link-local address (or none) is not used for the
//! per-IP limits: it names a proxy or a network address translation in front
//! of many clients rather than one client, and limiting it would limit all
//! of them together. k3s's default Traefik, for one, hands on the cluster's
//! own address instead of the client's unless its service keeps the source
//! address (`externalTrafficPolicy: Local`). Then only the per-account
//! failure limit applies.
//!
//! The counters live in this process: with several backend replicas each
//! counts on its own, which multiplies the limits by the replica count.
//!
//! The client IP is the connection's peer address, or, behind proxies that
//! append to `X-Forwarded-For` (Traefik does), the address `TRUSTED_PROXY_HOPS`
//! entries from its right end. Only set that to the number of proxies that
//! really are in front: entries further left come from the client and can be
//! made up.

use axum::{
    extract::{ConnectInfo, FromRequestParts},
    http::request::Parts,
};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

use crate::errors::AppError;

pub const IP_REQUESTS: u32 = 60;
pub const IP_WINDOW: Duration = Duration::from_secs(5 * 60);
pub const REGISTRATIONS_PER_IP: u32 = 10;
pub const REGISTRATION_WINDOW: Duration = Duration::from_secs(60 * 60);
pub const FAILURES_PER_IP: u32 = 10;
pub const FAILURES_PER_ACCOUNT: u32 = 50;
pub const FAILURE_WINDOW: Duration = Duration::from_secs(15 * 60);

/// Past this many tracked keys, expired ones are dropped.
const PRUNE_AT: usize = 50_000;

struct Window {
    started: Instant,
    length: Duration,
    count: u32,
}

#[derive(Clone, Default)]
pub struct RateLimiter {
    windows: Arc<Mutex<HashMap<String, Window>>>,
}

impl RateLimiter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Counts one request against `key`; refuses it once `limit` is reached
    /// within `window`.
    pub fn hit(&self, key: &str, limit: u32, window: Duration) -> Result<(), AppError> {
        self.check(key, limit, window, true)
    }

    /// Refuses when `key` already reached `limit` within `window`, without counting.
    pub fn ensure_below(&self, key: &str, limit: u32, window: Duration) -> Result<(), AppError> {
        self.check(key, limit, window, false)
    }

    /// Counts one event (a failed attempt) against `key`.
    pub fn record(&self, key: &str, window: Duration) {
        let _ = self.check(key, u32::MAX, window, true);
    }

    pub fn reset(&self, key: &str) {
        self.windows.lock().unwrap().remove(key);
    }

    fn check(&self, key: &str, limit: u32, window: Duration, count: bool) -> Result<(), AppError> {
        let now = Instant::now();
        let mut windows = self.windows.lock().unwrap();
        if windows.len() >= PRUNE_AT {
            windows.retain(|_, entry| now.duration_since(entry.started) < entry.length);
        }

        let entry = windows.entry(key.to_string()).or_insert(Window {
            started: now,
            length: window,
            count: 0,
        });
        if now.duration_since(entry.started) >= entry.length {
            *entry = Window {
                started: now,
                length: window,
                count: 0,
            };
        }
        if entry.count >= limit {
            let retry_after = entry
                .length
                .saturating_sub(now.duration_since(entry.started));
            return Err(AppError::TooManyRequests(retry_after.as_secs().max(1)));
        }
        if count {
            entry.count = entry.count.saturating_add(1);
        }
        Ok(())
    }
}

/// Whether `ip` may stand for many clients at once (see the module docs).
pub fn is_shared_address(ip: &str) -> bool {
    match ip.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(v4)) => {
            v4.is_private() || v4.is_loopback() || v4.is_link_local() || v4.is_unspecified()
                // 100.64.0.0/10, carrier-grade NAT.
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0xc0) == 64)
        }
        Ok(std::net::IpAddr::V6(v6)) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_shared_address(&v4.to_string());
            }
            v6.is_loopback()
                || v6.is_unspecified()
                || (v6.segments()[0] & 0xfe00) == 0xfc00 // unique local
                || (v6.segments()[0] & 0xffc0) == 0xfe80 // link local
        }
        Err(_) => true,
    }
}

/// The client's IP address, as described in the module docs.
#[derive(Clone, Debug)]
pub struct ClientIp(pub String);

fn trusted_proxy_hops() -> usize {
    static HOPS: OnceLock<usize> = OnceLock::new();
    *HOPS.get_or_init(|| {
        std::env::var("TRUSTED_PROXY_HOPS")
            .ok()
            .and_then(|value| value.trim().parse().ok())
            .unwrap_or(0)
    })
}

pub fn client_ip_from(
    forwarded_for: Option<&str>,
    peer: Option<SocketAddr>,
    trusted_hops: usize,
) -> String {
    if trusted_hops > 0 {
        if let Some(forwarded_for) = forwarded_for {
            let hops: Vec<&str> = forwarded_for
                .split(',')
                .map(str::trim)
                .filter(|hop| !hop.is_empty())
                .collect();
            if hops.len() >= trusted_hops {
                return hops[hops.len() - trusted_hops].to_string();
            }
        }
    }
    peer.map(|addr| addr.ip().to_string())
        .unwrap_or_else(|| "unknown".to_string())
}

impl<S: Send + Sync> FromRequestParts<S> for ClientIp {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        let forwarded_for = parts
            .headers
            .get("x-forwarded-for")
            .and_then(|value| value.to_str().ok());
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|info| info.0);
        Ok(ClientIp(client_ip_from(
            forwarded_for,
            peer,
            trusted_proxy_hops(),
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_past_the_limit_and_says_when_to_retry() {
        let limiter = RateLimiter::new();
        for _ in 0..3 {
            assert!(limiter.hit("k", 3, Duration::from_secs(60)).is_ok());
        }
        match limiter.hit("k", 3, Duration::from_secs(60)) {
            Err(AppError::TooManyRequests(retry_after)) => assert!((1..=60).contains(&retry_after)),
            other => panic!("expected TooManyRequests, got {other:?}"),
        }
        assert!(limiter.hit("other", 3, Duration::from_secs(60)).is_ok());
    }

    #[test]
    fn a_new_window_starts_over() {
        let limiter = RateLimiter::new();
        assert!(limiter.hit("k", 1, Duration::from_millis(20)).is_ok());
        assert!(limiter.hit("k", 1, Duration::from_millis(20)).is_err());
        std::thread::sleep(Duration::from_millis(30));
        assert!(limiter.hit("k", 1, Duration::from_millis(20)).is_ok());
    }

    #[test]
    fn failures_count_only_when_recorded_and_reset_clears_them() {
        let limiter = RateLimiter::new();
        let window = Duration::from_secs(60);
        assert!(limiter.ensure_below("f", 2, window).is_ok());
        assert!(limiter.ensure_below("f", 2, window).is_ok());
        limiter.record("f", window);
        limiter.record("f", window);
        assert!(limiter.ensure_below("f", 2, window).is_err());
        limiter.reset("f");
        assert!(limiter.ensure_below("f", 2, window).is_ok());
    }

    #[test]
    fn addresses_of_proxies_and_private_networks_count_as_shared() {
        for shared in [
            "10.42.0.1",
            "172.16.5.4",
            "192.168.1.2",
            "127.0.0.1",
            "169.254.1.1",
            "100.64.0.9",
            "::1",
            "fd00::1",
            "fe80::1",
            "::ffff:10.0.0.1",
            "unknown",
        ] {
            assert!(is_shared_address(shared), "{shared}");
        }
        for client in [
            "203.0.113.7",
            "198.51.100.2",
            "8.8.8.8",
            "2001:db8::1",
            "::ffff:8.8.8.8",
        ] {
            assert!(!is_shared_address(client), "{client}");
        }
    }

    #[test]
    fn client_ip_trusts_only_the_configured_proxy_hops() {
        let peer: SocketAddr = "10.0.0.5:4000".parse().unwrap();
        // Without trusted proxies the header is ignored: anyone can send it.
        assert_eq!(client_ip_from(Some("1.2.3.4"), Some(peer), 0), "10.0.0.5");
        // One proxy (Traefik) appended the real client; what the client put in front is ignored.
        assert_eq!(
            client_ip_from(Some("6.6.6.6, 203.0.113.7"), Some(peer), 1),
            "203.0.113.7"
        );
        assert_eq!(
            client_ip_from(Some("203.0.113.7, 198.51.100.2"), Some(peer), 2),
            "203.0.113.7"
        );
        // Fewer entries than proxies: the header is not trustworthy.
        assert_eq!(client_ip_from(Some("1.2.3.4"), Some(peer), 2), "10.0.0.5");
        assert_eq!(client_ip_from(None, None, 1), "unknown");
    }
}
