//! Looks up the newest GitHub release, so the app can point to a manual
//! download when a signed automatic update isn't available.

use crate::error::{AppError, AppResult};
use serde::Serialize;
use std::time::Duration;

const LATEST: &str = "https://api.github.com/repos/unando99/opnsense-fw-gui/releases/latest";

#[derive(Serialize)]
pub struct Release {
    /// Version without the leading "v", e.g. "0.1.31".
    pub version: String,
    /// The release page.
    pub url: String,
}

#[tauri::command]
pub async fn latest_release() -> AppResult<Release> {
    let fail = |e: reqwest::Error| AppError::Validation(format!("Couldn't reach GitHub: {e}"));
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent(concat!("opnsense-fw-gui/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(fail)?;
    let resp = client
        .get(LATEST)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(fail)?
        .error_for_status()
        .map_err(fail)?;
    let v: serde_json::Value = resp.json().await.map_err(fail)?;
    let tag = v.get("tag_name").and_then(|t| t.as_str()).unwrap_or_default();
    let url = v.get("html_url").and_then(|t| t.as_str()).unwrap_or_default();
    if tag.is_empty() || !url.starts_with("https://github.com/") {
        return Err(AppError::Validation("GitHub didn't return a release.".into()));
    }
    Ok(Release { version: tag.trim_start_matches('v').to_string(), url: url.to_string() })
}
