//! Where the data lives: Plandera's own service, or a server someone runs themselves.

use std::time::Duration;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Server {
    /// The address people open in the browser; it names the server.
    pub app_url: String,
    pub http_url: String,
    pub ws_url: String,
    /// The account pages; none on servers without them.
    pub account_url: Option<String>,
}

impl Server {
    pub fn plandera() -> Self {
        Self {
            app_url: "https://app.plandera.com".into(),
            http_url: "https://api.plandera.com".into(),
            ws_url: "wss://api.plandera.com".into(),
            account_url: Some("https://plandera.com".into()),
        }
    }
}

fn is_local(url: &str) -> bool {
    let Some((_, rest)) = url.split_once("://") else {
        return false;
    };
    let host = rest.split(['/', ':']).next().unwrap_or_default();
    matches!(host, "localhost" | "127.0.0.1")
}

/// What someone typed as an address, as an origin; none if it is no address, or not encrypted.
pub fn origin(address: &str) -> Option<String> {
    let text = address.trim();
    let with_scheme = if text.contains("://") {
        text.to_owned()
    } else {
        format!("https://{text}")
    };
    let (scheme, rest) = with_scheme.split_once("://")?;
    let scheme = scheme.to_lowercase();
    let authority = rest.split(['/', '?', '#']).next()?.to_lowercase();
    let (host, port) = authority
        .split_once(':')
        .map_or((authority.as_str(), None), |(host, port)| {
            (host, Some(port))
        });
    let valid = !host.is_empty()
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        && port.is_none_or(|port| port.parse::<u16>().is_ok());
    let origin = format!("{scheme}://{authority}");
    // Plain http would send the session readable through the network.
    (valid && (scheme == "https" || (scheme == "http" && is_local(&origin)))).then_some(origin)
}

#[derive(Debug, thiserror::Error)]
#[error("no Plandera server there")]
pub struct NotFound;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    backend_http_url: String,
    backend_ws_url: String,
    account_url: Option<String>,
}

/// Asks a Plandera web app for the addresses it uses.
pub async fn find(origin: &str) -> Result<Server, NotFound> {
    if origin == Server::plandera().app_url {
        return Ok(Server::plandera());
    }
    let config: Config = reqwest::Client::new()
        .get(format!("{origin}/api/config"))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| NotFound)?
        .json()
        .await
        .map_err(|_| NotFound)?;
    let usable = self::origin(&config.backend_http_url).is_some()
        && (config.backend_ws_url.starts_with("wss://") || is_local(&config.backend_ws_url))
        // A server set up without its public address names itself "localhost", which is this computer
        && (is_local(origin) || !is_local(&config.backend_http_url));
    if !usable {
        return Err(NotFound);
    }
    Ok(Server {
        app_url: origin.to_owned(),
        http_url: config.backend_http_url.trim_end_matches('/').to_owned(),
        ws_url: config.backend_ws_url.trim_end_matches('/').to_owned(),
        account_url: config.account_url.filter(|url| !url.is_empty()),
    })
}

#[cfg(test)]
mod tests {
    use super::origin;

    #[test]
    fn reads_addresses_and_refuses_unencrypted_ones() {
        assert_eq!(
            origin(" App.Example.org/sign-in?x=1 ").as_deref(),
            Some("https://app.example.org")
        );
        assert_eq!(
            origin("http://localhost:3100").as_deref(),
            Some("http://localhost:3100")
        );
        for wrong in [
            "",
            "http://example.org",
            "ftp://example.org",
            "https://user@example.org",
            "https://a:99999",
            "http://localhost.evil.org",
        ] {
            assert_eq!(origin(wrong), None, "{wrong}");
        }
    }
}
