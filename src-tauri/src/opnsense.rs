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
    #[error("The firewall rejected the change: {0}")]
    Rejected(String),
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
            ApiError::Rejected(_) => "rejected",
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

    /// GET `/api/<path>` and return the body as text, for file downloads.
    pub async fn get_text(&self, path: &str) -> Result<String, ApiError> {
        let resp = self
            .http
            .get(format!("{}/api/{path}", self.base))
            .basic_auth(&self.creds.key, Some(&self.creds.secret))
            .send()
            .await
            .map_err(classify_transport_error)?;
        match resp.status().as_u16() {
            200..=299 => resp.text().await.map_err(|e| ApiError::Decode(e.to_string())),
            401 => Err(ApiError::Unauthorized),
            403 => Err(ApiError::Forbidden(format!("/api/{path}"))),
            404 => Err(ApiError::EndpointMissing(format!("/api/{path}"))),
            code => Err(ApiError::Http { status: code, body: String::new() }),
        }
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
    /// Alias definitions, so the matrix can tell which zones an alias like IOT_NET covers.
    pub alias_items: Vec<serde_json::Value>,
    /// Interface addresses (`interfaces/overview/interfacesInfo`), for each zone's subnets.
    pub interface_info: Vec<serde_json::Value>,
}

#[derive(Debug, serde::Deserialize)]
struct CategoryList {
    #[serde(default)]
    rows: Vec<serde_json::Value>,
}

/// Loads all rules (including automatic and legacy rules) plus the lookups used for filtering.
pub async fn load_ruleset(client: &Client) -> Result<Ruleset, ApiError> {
    let all = search_body(-1);
    let (rules, interfaces, groups, categories, alias_items, interface_info) = tokio::join!(
        client.post::<_, SearchResponse>("firewall/filter/searchRule", &all),
        client.get::<serde_json::Value>("firewall/filter/getInterfaceList", &[]),
        client.post::<_, SearchResponse>("firewall/group/searchItem", &all),
        client.get::<CategoryList>("firewall/filter/listCategories", &[]),
        client.post::<_, SearchResponse>("firewall/alias/searchItem", &all),
        client.post::<_, SearchResponse>("interfaces/overview/interfacesInfo", &all),
    );
    Ok(Ruleset {
        rules: rules?.rows,
        interfaces: interfaces?,
        // Groups and categories only enrich filtering, so a missing privilege isn't fatal.
        groups: groups.map(|g| g.rows).unwrap_or_default(),
        categories: categories.map(|c| c.rows).unwrap_or_default(),
        // Without these the matrix falls back to treating aliases as partial matches.
        alias_items: alias_items.map(|a| a.rows).unwrap_or_default(),
        interface_info: interface_info.map(|i| i.rows).unwrap_or_default(),
    })
}

// ---------------------------------------------------------------------------
// Rule changes
// ---------------------------------------------------------------------------

/// Rule fields as OPNsense's flat string form, e.g. `{"action": "pass", "interface": "lan"}`.
pub type RuleFields = serde_json::Map<String, serde_json::Value>;

/// OPNsense mutations return `{"result": "saved"|"failed"|"deleted", "validations": {...}}`
/// or `{"status": "ok"|"error", "message": ...}`. Turn failures into readable errors.
pub(crate) fn check_result(v: serde_json::Value, ok: &[&str]) -> Result<serde_json::Value, ApiError> {
    let outcome = v.get("result").or_else(|| v.get("status")).and_then(|r| r.as_str()).unwrap_or("");
    if ok.contains(&outcome) {
        return Ok(v);
    }
    let mut msgs: Vec<String> = Vec::new();
    if let Some(vals) = v.get("validations").and_then(|x| x.as_object()) {
        for (field, msg) in vals {
            let field = field.rsplit('.').next().unwrap_or(field).replace('_', " ");
            match msg {
                serde_json::Value::Array(items) => {
                    msgs.extend(items.iter().filter_map(|m| m.as_str()).map(|m| format!("{field}: {m}")))
                }
                other => msgs.push(format!("{field}: {}", other.as_str().unwrap_or(&other.to_string()))),
            }
        }
    }
    if let Some(m) = v.get("message").and_then(|m| m.as_str()) {
        msgs.push(m.to_string());
    }
    if msgs.is_empty() {
        msgs.push(format!("unexpected response {v}"));
    }
    Err(ApiError::Rejected(msgs.join("; ")))
}

pub(crate) fn uuid_path(uuid: &str) -> Result<&str, ApiError> {
    let ok = uuid.len() == 36 && uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    if ok { Ok(uuid) } else { Err(ApiError::Rejected(format!("invalid rule id {uuid}"))) }
}

/// Creates a rule and returns its uuid.
pub async fn add_rule(client: &Client, fields: &RuleFields) -> Result<String, ApiError> {
    let v = client.post("firewall/filter/addRule", &serde_json::json!({ "rule": fields })).await?;
    let v = check_result(v, &["saved"])?;
    v.get("uuid").and_then(|u| u.as_str()).map(str::to_string).ok_or_else(|| ApiError::Decode("no uuid returned".into()))
}

pub async fn set_rule(client: &Client, uuid: &str, fields: &RuleFields) -> Result<(), ApiError> {
    let path = format!("firewall/filter/setRule/{}", uuid_path(uuid)?);
    check_result(client.post(&path, &serde_json::json!({ "rule": fields })).await?, &["saved"]).map(|_| ())
}

pub async fn delete_rule(client: &Client, uuid: &str) -> Result<(), ApiError> {
    let path = format!("firewall/filter/delRule/{}", uuid_path(uuid)?);
    check_result(client.post(&path, &serde_json::json!({})).await?, &["deleted"]).map(|_| ())
}

pub async fn toggle_rule(client: &Client, uuid: &str, enabled: bool) -> Result<(), ApiError> {
    let path = format!("firewall/filter/toggleRule/{}/{}", uuid_path(uuid)?, if enabled { 1 } else { 0 });
    check_result(client.post(&path, &serde_json::json!({})).await?, &["Enabled", "Disabled", "saved"]).map(|_| ())
}

/// Moves `uuid` so it sits directly before `target` (both must be in the same priority group).
pub async fn move_rule_before(client: &Client, uuid: &str, target: &str) -> Result<(), ApiError> {
    let path = format!("firewall/filter/moveRuleBefore/{}/{}", uuid_path(uuid)?, uuid_path(target)?);
    check_result(client.post(&path, &serde_json::json!({})).await?, &["ok"]).map(|_| ())
}

/// Reloads the packet filter so saved rule changes take effect.
pub async fn apply_filter(client: &Client) -> Result<(), ApiError> {
    let v: serde_json::Value = client.post("firewall/filter/apply", &serde_json::json!({})).await?;
    let status = v.get("status").and_then(|s| s.as_str()).unwrap_or("");
    if status.trim().eq_ignore_ascii_case("error") {
        return Err(ApiError::Rejected("the firewall could not reload its rules".into()));
    }
    Ok(())
}

/// Newest entry in the firewall's configuration history (System › Configuration › History).
pub async fn latest_backup(client: &Client) -> Result<Option<String>, ApiError> {
    let v: serde_json::Value = client.get("core/backup/backups/this", &[]).await?;
    Ok(v.get("items")
        .and_then(|i| i.as_array())
        .and_then(|items| items.first())
        .and_then(|item| item.get("id"))
        .and_then(|id| id.as_str())
        .map(str::to_string))
}

fn backup_name(backup: &str) -> Result<&str, ApiError> {
    let ok = backup.starts_with("config-")
        && backup.ends_with(".xml")
        && backup.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if ok { Ok(backup) } else { Err(ApiError::Rejected(format!("invalid backup name {backup}"))) }
}

/// The configuration history: `{items: [{id, time, time_iso, description, username, filesize}]}`, newest first.
pub async fn list_backups(client: &Client) -> Result<serde_json::Value, ApiError> {
    client.get("core/backup/backups/this", &[]).await
}

/// One history entry as config.xml text.
pub async fn download_backup(client: &Client, backup: &str) -> Result<String, ApiError> {
    client.get_text(&format!("core/backup/download/this/{}", backup_name(backup)?)).await
}

/// Unified diff from `older` to `newer`, one line per entry.
pub async fn diff_backups(client: &Client, newer: &str, older: &str) -> Result<Vec<String>, ApiError> {
    let path = format!("core/backup/diff/this/{}/{}", backup_name(newer)?, backup_name(older)?);
    let v: serde_json::Value = client.get(&path, &[]).await?;
    Ok(v.get("items")
        .and_then(|i| i.as_array())
        .map(|items| items.iter().filter_map(|l| l.as_str()).map(unescape_html).collect())
        .unwrap_or_default())
}

/// The diff endpoint HTML-escapes each line.
fn unescape_html(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#039;", "'").replace("&amp;", "&")
}

pub async fn delete_backup(client: &Client, backup: &str) -> Result<(), ApiError> {
    let v = client.post(&format!("core/backup/deleteBackup/{}", backup_name(backup)?), &serde_json::json!({})).await?;
    check_result(v, &["deleted"]).map(|_| ())
}

/// A blank rule with every field's choices, e.g. the gateways and schedules that can be picked.
pub async fn rule_template(client: &Client) -> Result<serde_json::Value, ApiError> {
    client.get("firewall/filter/getRule", &[]).await
}

/// Restores a configuration history entry and reloads the filter.
pub async fn revert_to_backup(client: &Client, backup: &str) -> Result<(), ApiError> {
    let backup = backup_name(backup)?;
    let v = client.post(&format!("core/backup/revertBackup/{backup}"), &serde_json::json!({})).await?;
    check_result(v, &["reverted"])?;
    apply_filter(client).await
}

/// Address choices for the rule editor: networks, interface addresses and aliases.
pub async fn network_options(client: &Client) -> Result<serde_json::Value, ApiError> {
    client.get("firewall/filter/listNetworkSelectOptions", &[]).await
}

#[cfg(test)]
mod tests {
    use super::normalize_url;

    #[test]
    fn checks_backup_names_and_unescapes_diffs() {
        assert!(super::backup_name("config-1764640000.1234.xml").is_ok());
        assert!(super::backup_name("config-../x.xml").is_err());
        assert!(super::backup_name("other.xml").is_err());
        assert_eq!(super::unescape_html("&lt;rule&gt; &amp;&quot;"), "<rule> &\"");
    }

    #[test]
    fn adds_https_and_strips_path() {
        assert_eq!(normalize_url("192.168.1.1/").unwrap(), "https://192.168.1.1");
        assert_eq!(normalize_url(" https://fw.lan:8443/ui/ ").unwrap(), "https://fw.lan:8443");
        assert_eq!(normalize_url("[fd00::1]:444").unwrap(), "https://[fd00::1]:444");
    }

    #[test]
    fn reports_validation_messages() {
        let v = serde_json::json!({"result": "failed", "validations": {"rule.source_net": "Invalid network"}});
        let err = super::check_result(v, &["saved"]).unwrap_err().to_string();
        assert!(err.contains("source net: Invalid network"), "{err}");
        assert!(super::check_result(serde_json::json!({"result": "saved"}), &["saved"]).is_ok());
    }

    #[test]
    fn rejects_bad_ids() {
        assert!(super::uuid_path("../core/x").is_err());
        assert!(super::uuid_path("00000000-0000-4000-8000-000000000001").is_ok());
    }

    #[test]
    fn rejects_plain_http_and_empty() {
        assert!(normalize_url("http://192.168.1.1").is_err());
        assert!(normalize_url("   ").is_err());
    }
}
