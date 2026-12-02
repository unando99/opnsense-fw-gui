//! Non-secret firewall profiles, stored as JSON in the app's config directory.

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Firewall {
    pub id: String,
    pub name: String,
    /// Normalized base URL, e.g. `https://192.168.1.1` or `https://fw.lan:8443`.
    pub url: String,
    /// Accept self-signed or otherwise untrusted TLS certificates.
    #[serde(default)]
    pub allow_insecure_tls: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct StoreFile {
    #[serde(default)]
    firewalls: Vec<Firewall>,
}

pub struct Store {
    path: PathBuf,
    data: StoreFile,
}

impl Store {
    pub fn open(path: PathBuf) -> AppResult<Self> {
        let data = match std::fs::read_to_string(&path) {
            Ok(s) => serde_json::from_str(&s).map_err(|e| AppError::Storage(e.to_string()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => StoreFile::default(),
            Err(e) => return Err(AppError::Storage(e.to_string())),
        };
        Ok(Self { path, data })
    }

    fn persist(&self) -> AppResult<()> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| AppError::Storage(e.to_string()))?;
        }
        let json = serde_json::to_string_pretty(&self.data).map_err(|e| AppError::Storage(e.to_string()))?;
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, json).map_err(|e| AppError::Storage(e.to_string()))?;
        std::fs::rename(&tmp, &self.path).map_err(|e| AppError::Storage(e.to_string()))
    }

    pub fn list(&self) -> Vec<Firewall> {
        self.data.firewalls.clone()
    }

    pub fn get(&self, id: &str) -> AppResult<Firewall> {
        self.data.firewalls.iter().find(|f| f.id == id).cloned().ok_or(AppError::NotFound)
    }

    pub fn upsert(&mut self, fw: Firewall) -> AppResult<()> {
        match self.data.firewalls.iter_mut().find(|f| f.id == fw.id) {
            Some(existing) => *existing = fw,
            None => self.data.firewalls.push(fw),
        }
        self.persist()
    }

    pub fn remove(&mut self, id: &str) -> AppResult<()> {
        let before = self.data.firewalls.len();
        self.data.firewalls.retain(|f| f.id != id);
        if self.data.firewalls.len() == before {
            return Err(AppError::NotFound);
        }
        self.persist()
    }
}
