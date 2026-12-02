//! Minimal OPNsense REST API client.
//!
//! Requests authenticate with HTTP basic auth (API key as user, API secret as
//! password), as documented at https://docs.opnsense.org/development/how-tos/api.html.

use crate::secrets::ApiCredentials;
use crate::store::Firewall;
use serde::{de::DeserializeOwned, Serialize};
use std::time::Duration;

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("The firewall rejected the API key or secret (HTTP 401). Check that both were copied correctly.")]
    Unauthorized,
    #[error("The API key works but its user lacks permission for {0} (HTTP 403). Add the firewall privileges listed in the setup instructions.")]
    Forbidden(String),
    #[error("The firewall does not offer {0} (HTTP 404). This app needs the latest OPNsense release.")]
    EndpointMissing(String),
    #[error("The firewall's TLS certificate is not trusted: {0}. If it uses OPNsense's default self-signed certificate, enable \"Allow self-signed certificate\".")]
    Tls(String),
    #[error("Could not reach the firewall: {0}")]
    Network(String),
    #[error("The firewall returned HTTP {status}: {body}")]
    Http { status: u16, body: String },
    #[error("Unexpected response from the firewall: {0}")]
    Decode(String),
}

impl ApiError {
    pub fn kind(&self) -> &'static str {
        match self {
            ApiError::Unauthorized => "unauthorized",
            ApiError::Forbidden(_) => "forbidden",
            ApiError::EndpointMissing(_) => "endpoint_missing",
            ApiError::Tls(_) => "tls",
            ApiError::Network(_) => "network",
            ApiError::Http { .. } => "http",
            ApiError::Decode(_) => "decode",
        }
    }
}

/// Normalizes user input like `192.168.1.1/` or `https://fw.lan:8443/ui` to an
/// `https://host[:port]` base URL. Plain HTTP is refused because basic auth
/// would send the API secret in clear text.
pub fn normalize_url(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Enter the firewall's address.".into());
    }
    let with_scheme = if trimmed.contains("://") { trimmed.to_string() } else { format!("https://{trimmed}") };
    let parsed = url::Url::parse(&with_scheme).map_err(|e| format!("That address isn't valid: {e}"))?;
    if parsed.scheme() != "https" {
        return Err("Use an https:// address. Plain http would send your API secret unencrypted.".into());
    }
    let host = parsed.host_str().ok_or("That address has no host name.")?;
    let host = if host.contains(':') && !host.starts_with('[') { format!("[{host}]") } else { host.to_string() };
    Ok(match parsed.port() {
        Some(port) => format!("https://{host}:{port}"),
        None => format!("https://{host}"),
    })
}

pub struct Client {
    http: reqwest::Client,
    base: String,
    creds: ApiCredentials,
}

impl Client {
    pub fn new(url: &str, allow_insecure_tls: bool, creds: ApiCredentials) -> Result<Self, ApiError> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(8))
            .tls_danger_accept_invalid_certs(allow_insecure_tls)
            .user_agent(concat!("opnsense-fw-gui/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| ApiError::Network(e.to_string()))?;
        Ok(Self { http, base: url.trim_end_matches('/').to_string(), creds })
    }

    pub fn for_firewall(fw: &Firewall, creds: ApiCredentials) -> Result<Self, ApiError> {
        Self::new(&fw.url, fw.allow_insecure_tls, creds)
    }

    /// GET `/api/<path>` and decode the JSON response.
    pub async fn get<T: DeserializeOwned>(&self, path: &str, query: &[(&str, &str)]) -> Result<T, ApiError> {
        let req = self.http.get(format!("{}/api/{path}", self.base)).query(query);
        self.send(path, req).await
    }

    /// POST `/api/<path>` with a JSON body and decode the JSON response.
    pub async fn post<B: Serialize, T: DeserializeOwned>(&self, path: &str, body: &B) -> Result<T, ApiError> {
        let req = self.http.post(format!("{}/api/{path}", self.base)).json(body);
        self.send(path, req).await
    }

    async fn send<T: DeserializeOwned>(&self, path: &str, req: reqwest::RequestBuilder) -> Result<T, ApiError> {
        let resp = req
            .basic_auth(&self.creds.key, Some(&self.creds.secret))
            .send()
            .await
            .map_err(classify_transport_error)?;
        let status = resp.status();
        match status.as_u16() {
            200..=299 => {}
            401 => return Err(ApiError::Unauthorized),
            403 => return Err(ApiError::Forbidden(format!("/api/{path}"))),
            404 => return Err(ApiError::EndpointMissing(format!("/api/{path}"))),
            code => {
                let body = resp.text().await.unwrap_or_default();
                return Err(ApiError::Http { status: code, body: body.chars().take(300).collect() });
            }
        }
        resp.json::<T>().await.map_err(|e| ApiError::Decode(e.to_string()))
    }
}

fn classify_transport_error(e: reqwest::Error) -> ApiError {
    // Walk the source chain: TLS failures surface as nested rustls errors.
    let mut chain = e.to_string();
    let mut src = std::error::Error::source(&e);
    while let Some(s) = src {
        chain.push_str(": ");
        chain.push_str(&s.to_string());
        src = s.source();
    }
    let lower = chain.to_lowercase();
    if lower.contains("certificate") || lower.contains("tls") || lower.contains("handshake") {
        ApiError::Tls(chain)
    } else if e.is_timeout() {
        ApiError::Network("the connection timed out. Check the address and that this computer can reach the firewall.".into())
    } else {
        ApiError::Network(chain)
    }
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchResponse {
    #[serde(default)]
    total: u64,
    #[serde(default)]
    rows: Vec<serde_json::Value>,
}

/// Search parameters. OPNsense reads paging from the POST body, so searches are POSTed.
fn search_body(row_count: i64) -> serde_json::Value {
    serde_json::json!({ "current": 1, "rowCount": row_count, "searchPhrase": "" })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionReport {
    /// Number of firewall rules the API key can see.
    pub rule_count: u64,
    pub alias_count: u64,
}

/// Checks that the firewall is reachable, the key is valid, and the key's user can
/// read the firewall rule and alias APIs this app depends on.
pub async fn test_connection(client: &Client) -> Result<ConnectionReport, ApiError> {
    let body = search_body(1);
    let (rules, aliases) = tokio::join!(
        client.post::<_, SearchResponse>("firewall/filter/searchRule", &body),
        client.post::<_, SearchResponse>("firewall/alias/searchItem", &body),
    );
    Ok(ConnectionReport { rule_count: rules?.total, alias_count: aliases?.total })
}

/// Everything the rules grid needs. Rule rows are passed through as OPNsense returns
/// them so the UI can show fields this app doesn't model yet.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ruleset {
    pub rules: Vec<serde_json::Value>,
    /// Output of `getInterfaceList`: floating, groups, interfaces and "any" sections.
    pub interfaces: serde_json::Value,
    /// Interface groups with their members, so selecting an interface can include
    /// rules on groups it belongs to. Empty if the key can't read groups.
    pub groups: Vec<serde_json::Value>,
    pub categories: Vec<serde_json::Value>,
}

#[derive(Debug, serde::Deserialize)]
struct CategoryList {
    #[serde(default)]
    rows: Vec<serde_json::Value>,
}

/// Loads all rules (including automatic and legacy rules) plus the lookups used for filtering.
pub async fn load_ruleset(client: &Client) -> Result<Ruleset, ApiError> {
    let all = search_body(-1);
    let (rules, interfaces, groups, categories) = tokio::join!(
        client.post::<_, SearchResponse>("firewall/filter/searchRule", &all),
        client.get::<serde_json::Value>("firewall/filter/getInterfaceList", &[]),
        client.post::<_, SearchResponse>("firewall/group/searchItem", &all),
        client.get::<CategoryList>("firewall/filter/listCategories", &[]),
    );
    Ok(Ruleset {
        rules: rules?.rows,
        interfaces: interfaces?,
        // Groups and categories only enrich filtering, so a missing privilege isn't fatal.
        groups: groups.map(|g| g.rows).unwrap_or_default(),
        categories: categories.map(|c| c.rows).unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::normalize_url;

    #[test]
    fn adds_https_and_strips_path() {
        assert_eq!(normalize_url("192.168.1.1/").unwrap(), "https://192.168.1.1");
        assert_eq!(normalize_url(" https://fw.lan:8443/ui/ ").unwrap(), "https://fw.lan:8443");
        assert_eq!(normalize_url("[fd00::1]:444").unwrap(), "https://[fd00::1]:444");
    }

    #[test]
    fn rejects_plain_http_and_empty() {
        assert!(normalize_url("http://192.168.1.1").is_err());
        assert!(normalize_url("   ").is_err());
    }
}
