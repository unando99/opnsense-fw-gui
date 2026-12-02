//! Applies a batch of staged rule changes to a firewall.
//!
//! OPNsense saves each change to its configuration immediately but only enforces
//! it after `filter/apply`. We record the newest configuration-history entry first,
//! so a failed batch, or a user's "Undo last apply", can restore it.

use crate::opnsense::{self, ApiError, Client, RuleFields};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// A rule is addressed by its uuid, or by a temporary id for rules added in this batch.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Change {
    #[serde(rename_all = "camelCase")]
    Add { temp_id: String, fields: RuleFields },
    #[serde(rename_all = "camelCase")]
    Update { rule: String, fields: RuleFields },
    #[serde(rename_all = "camelCase")]
    Delete { rule: String },
    #[serde(rename_all = "camelCase")]
    Toggle { rule: String, enabled: bool },
    /// Place `rule` directly before `before`.
    #[serde(rename_all = "camelCase")]
    MoveBefore { rule: String, before: String },
    /// Place `rule` at the end of its priority group by giving it a later sequence number.
    #[serde(rename_all = "camelCase")]
    MoveToEnd { rule: String, sequence: u32 },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyReport {
    /// Configuration-history entry from before the changes, for undo.
    pub backup: Option<String>,
    pub applied: usize,
    /// Whether the app could still reach the firewall after applying.
    pub reachable: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum ApplyError {
    #[error("Change {index} of {total} failed: {source}. {rollback}")]
    Step { index: usize, total: usize, source: ApiError, rollback: String },
    #[error("{0}")]
    Api(#[from] ApiError),
}

fn resolve<'a>(ids: &'a HashMap<String, String>, r: &'a str) -> &'a str {
    ids.get(r).map(String::as_str).unwrap_or(r)
}

async fn run_one(client: &Client, change: &Change, ids: &mut HashMap<String, String>) -> Result<(), ApiError> {
    match change {
        Change::Add { temp_id, fields } => {
            let uuid = opnsense::add_rule(client, fields).await?;
            ids.insert(temp_id.clone(), uuid);
        }
        Change::Update { rule, fields } => opnsense::set_rule(client, resolve(ids, rule), fields).await?,
        Change::Delete { rule } => opnsense::delete_rule(client, resolve(ids, rule)).await?,
        Change::Toggle { rule, enabled } => opnsense::toggle_rule(client, resolve(ids, rule), *enabled).await?,
        Change::MoveBefore { rule, before } => {
            opnsense::move_rule_before(client, resolve(ids, rule), resolve(ids, before)).await?
        }
        Change::MoveToEnd { rule, sequence } => {
            let mut f = RuleFields::new();
            f.insert("sequence".into(), sequence.to_string().into());
            opnsense::set_rule(client, resolve(ids, rule), &f).await?
        }
    }
    Ok(())
}

pub async fn apply(client: &Client, changes: &[Change]) -> Result<ApplyReport, ApplyError> {
    let backup = opnsense::latest_backup(client).await.ok().flatten();
    let mut ids = HashMap::new();
    for (i, change) in changes.iter().enumerate() {
        if let Err(source) = run_one(client, change, &mut ids).await {
            // Nothing has been enforced yet; put the saved configuration back as it was.
            let rollback = match &backup {
                Some(b) => match opnsense::revert_to_backup(client, b).await {
                    Ok(()) => "No changes were applied.".to_string(),
                    Err(e) => format!("Earlier changes in this batch may be saved but not applied ({e})."),
                },
                None => "Earlier changes in this batch are saved but not applied.".to_string(),
            };
            return Err(ApplyError::Step { index: i + 1, total: changes.len(), source, rollback });
        }
    }
    opnsense::apply_filter(client).await?;
    let reachable = opnsense::test_connection(client).await.is_ok();
    Ok(ApplyReport { backup, applied: changes.len(), reachable })
}

#[cfg(test)]
mod tests {
    use super::Change;

    #[test]
    fn parses_changes_from_the_ui() {
        let json = r#"[
            {"kind":"add","tempId":"new-1","fields":{"action":"pass"}},
            {"kind":"moveBefore","rule":"new-1","before":"00000000-0000-4000-8000-000000000001"},
            {"kind":"toggle","rule":"00000000-0000-4000-8000-000000000002","enabled":false},
            {"kind":"moveToEnd","rule":"00000000-0000-4000-8000-000000000002","sequence":9100}
        ]"#;
        let changes: Vec<Change> = serde_json::from_str(json).unwrap();
        assert_eq!(changes.len(), 4);
        assert!(matches!(changes[1], Change::MoveBefore { .. }));
    }
}
