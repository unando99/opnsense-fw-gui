//! API credentials live only in the operating system's secure store:
//! macOS Keychain, Windows Credential Manager, or the Linux Secret Service.
//! They are never written to the settings file or sent to the UI.

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};

const SERVICE: &str = "com.opnsensefwgui.app";

#[derive(Clone, Serialize, Deserialize)]
pub struct ApiCredentials {
    pub key: String,
    pub secret: String,
}

impl std::fmt::Debug for ApiCredentials {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ApiCredentials").field("key", &"<redacted>").field("secret", &"<redacted>").finish()
    }
}

fn entry(firewall_id: &str) -> AppResult<keyring::Entry> {
    keyring::Entry::new(SERVICE, &format!("firewall:{firewall_id}"))
        .map_err(|e| AppError::Keyring(e.to_string()))
}

pub fn save(firewall_id: &str, creds: &ApiCredentials) -> AppResult<()> {
    let json = serde_json::to_string(creds).map_err(|e| AppError::Keyring(e.to_string()))?;
    entry(firewall_id)?
        .set_password(&json)
        .map_err(|e| AppError::Keyring(e.to_string()))
}

pub fn load(firewall_id: &str) -> AppResult<ApiCredentials> {
    let json = entry(firewall_id)?.get_password().map_err(|e| match e {
        keyring::Error::NoEntry => AppError::Keyring(
            "No API key is stored for this firewall. Edit it and enter the key again.".into(),
        ),
        other => AppError::Keyring(other.to_string()),
    })?;
    serde_json::from_str(&json).map_err(|e| AppError::Keyring(e.to_string()))
}

pub fn delete(firewall_id: &str) -> AppResult<()> {
    match entry(firewall_id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(AppError::Keyring(e.to_string())),
    }
}
