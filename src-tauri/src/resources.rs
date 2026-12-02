//! Generic access to OPNsense's MVC "grid" controllers used by the aliases,
//! zones (interface groups) and NAT screens.
//!
//! Only the controllers listed in [`Resource`] can be reached, so the UI can't
//! be used to call arbitrary API paths.

use crate::opnsense::{check_result, uuid_path, ApiError, Client};
use serde::Deserialize;
use serde_json::{json, Map, Value};

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Resource {
    Alias,
    Group,
    PortForward,
    Outbound,
    OneToOne,
}

struct Spec {
    /// Controller path, e.g. `firewall/alias`.
    controller: &'static str,
    /// `Item` or `Rule`: the noun in addItem/setRule/...
    noun: &'static str,
    /// Key that wraps the fields in get/set bodies.
    root: &'static str,
    /// Endpoint that makes saved changes take effect.
    apply: &'static str,
    /// Destination NAT stores `disabled` rather than `enabled`.
    inverted_toggle: bool,
    movable: bool,
}

impl Resource {
    fn spec(self) -> Spec {
        match self {
            Resource::Alias => Spec {
                controller: "firewall/alias",
                noun: "Item",
                root: "alias",
                apply: "firewall/alias/reconfigure",
                inverted_toggle: false,
                movable: false,
            },
            Resource::Group => Spec {
                controller: "firewall/group",
                noun: "Item",
                root: "group",
                apply: "firewall/group/reconfigure",
                inverted_toggle: false,
                movable: false,
            },
            Resource::PortForward => Spec {
                controller: "firewall/d_nat",
                noun: "Rule",
                root: "rule",
                apply: "firewall/filter/apply",
                inverted_toggle: true,
                movable: true,
            },
            Resource::Outbound => Spec {
                controller: "firewall/source_nat",
                noun: "Rule",
                root: "rule",
                apply: "firewall/filter/apply",
                inverted_toggle: false,
                movable: true,
            },
            Resource::OneToOne => Spec {
                controller: "firewall/one_to_one",
                noun: "Rule",
                root: "rule",
                apply: "firewall/filter/apply",
                inverted_toggle: false,
                movable: true,
            },
        }
    }
}

fn path(s: &Spec, verb: &str) -> String {
    format!("{}/{verb}{}", s.controller, s.noun)
}

/// All rows of the grid.
pub async fn search(client: &Client, r: Resource) -> Result<Vec<Value>, ApiError> {
    let s = r.spec();
    let v: Value = client.post(&path(&s, "search"), &json!({ "current": 1, "rowCount": -1 })).await?;
    Ok(v.get("rows").and_then(|r| r.as_array()).cloned().unwrap_or_default())
}

/// One item with its option lists (an empty uuid returns defaults for a new item).
pub async fn get(client: &Client, r: Resource, uuid: Option<&str>) -> Result<Value, ApiError> {
    let s = r.spec();
    let p = match uuid {
        Some(u) => format!("{}/{}", path(&s, "get"), uuid_path(u)?),
        None => path(&s, "get"),
    };
    let v: Value = client.get(&p, &[]).await?;
    Ok(v.get(s.root).cloned().unwrap_or(v))
}

/// Creates (no uuid) or updates an item; returns its uuid.
pub async fn save(client: &Client, r: Resource, uuid: Option<&str>, fields: Map<String, Value>) -> Result<String, ApiError> {
    let s = r.spec();
    let body = json!({ s.root: fields });
    match uuid {
        Some(u) => {
            let p = format!("{}/{}", path(&s, "set"), uuid_path(u)?);
            check_result(client.post(&p, &body).await?, &["saved"])?;
            Ok(u.to_string())
        }
        None => {
            let v = check_result(client.post(&path(&s, "add"), &body).await?, &["saved"])?;
            v.get("uuid").and_then(|u| u.as_str()).map(str::to_string).ok_or_else(|| ApiError::Decode("no uuid returned".into()))
        }
    }
}

pub async fn delete(client: &Client, r: Resource, uuid: &str) -> Result<(), ApiError> {
    let s = r.spec();
    let p = format!("{}/{}", path(&s, "del"), uuid_path(uuid)?);
    check_result(client.post(&p, &json!({})).await?, &["deleted"]).map(|_| ())
}

pub async fn toggle(client: &Client, r: Resource, uuid: &str, enabled: bool) -> Result<(), ApiError> {
    let s = r.spec();
    if r == Resource::Group {
        return Err(ApiError::Rejected("zones can't be switched off".into()));
    }
    let flag = if s.inverted_toggle { !enabled } else { enabled };
    let p = format!("{}/{}/{}", path(&s, "toggle"), uuid_path(uuid)?, if flag { 1 } else { 0 });
    check_result(client.post(&p, &json!({})).await?, &["Enabled", "Disabled", "saved"]).map(|_| ())
}

pub async fn move_before(client: &Client, r: Resource, uuid: &str, target: &str) -> Result<(), ApiError> {
    let s = r.spec();
    if !s.movable {
        return Err(ApiError::Rejected("this list has no order".into()));
    }
    let p = format!("{}/moveRuleBefore/{}/{}", s.controller, uuid_path(uuid)?, uuid_path(target)?);
    let v: Value = client.get(&p, &[]).await?;
    check_result(v, &["ok"]).map(|_| ())
}

/// Makes saved changes take effect.
pub async fn apply(client: &Client, r: Resource) -> Result<(), ApiError> {
    let s = r.spec();
    let v: Value = client.post(s.apply, &json!({})).await?;
    let status = v.get("status").and_then(|x| x.as_str()).unwrap_or("ok");
    if status.trim().eq_ignore_ascii_case("error") || status.to_lowercase().contains("fail") {
        return Err(ApiError::Rejected(format!("the firewall could not apply the change ({status})")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_paths() {
        let s = Resource::PortForward.spec();
        assert_eq!(path(&s, "search"), "firewall/d_nat/searchRule");
        assert_eq!(path(&Resource::Alias.spec(), "set"), "firewall/alias/setItem");
        let r: Resource = serde_json::from_str("\"oneToOne\"").unwrap();
        assert_eq!(r, Resource::OneToOne);
    }
}
