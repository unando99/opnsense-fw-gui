mod changes;
mod error;
mod files;
mod opnsense;
mod release;
mod resources;
mod secrets;
mod store;

use error::{AppError, AppResult};
use opnsense::{Client, ConnectionReport, Ruleset};
use resources::Resource;
use secrets::ApiCredentials;
use serde::Deserialize;
use std::sync::Mutex;
use store::{Firewall, Store};
use tauri::Manager;

type StoreState = Mutex<Store>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FirewallInput {
    /// Present when editing an existing firewall.
    id: Option<String>,
    name: String,
    url: String,
    #[serde(default)]
    allow_insecure_tls: bool,
    /// Optional when editing: omit both to keep the stored key.
    api_key: Option<String>,
    api_secret: Option<String>,
}

fn credentials_from(key: Option<String>, secret: Option<String>) -> AppResult<Option<ApiCredentials>> {
    let key = key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
    let secret = secret.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    match (key, secret) {
        (Some(key), Some(secret)) => Ok(Some(ApiCredentials { key, secret })),
        (None, None) => Ok(None),
        _ => Err(AppError::Validation("Enter both the API key and the API secret.".into())),
    }
}

#[tauri::command]
fn list_firewalls(store: tauri::State<'_, StoreState>) -> Vec<Firewall> {
    store.lock().unwrap().list()
}

/// Tests credentials before they are saved, so the add dialog can give feedback.
#[tauri::command]
async fn test_new_connection(
    url: String,
    allow_insecure_tls: bool,
    api_key: Option<String>,
    api_secret: Option<String>,
) -> AppResult<ConnectionReport> {
    let url = opnsense::normalize_url(&url).map_err(AppError::Validation)?;
    let creds = credentials_from(api_key, api_secret)?
        .ok_or_else(|| AppError::Validation("Enter the API key and secret to test the connection.".into()))?;
    let client = Client::new(&url, allow_insecure_tls, creds)?;
    Ok(opnsense::test_connection(&client).await?)
}

#[tauri::command]
async fn test_firewall(id: String, store: tauri::State<'_, StoreState>) -> AppResult<ConnectionReport> {
    let fw = store.lock().unwrap().get(&id)?;
    let client = Client::for_firewall(&fw, secrets::load(&fw.id)?)?;
    Ok(opnsense::test_connection(&client).await?)
}

#[tauri::command]
async fn load_ruleset(id: String, store: tauri::State<'_, StoreState>) -> AppResult<Ruleset> {
    let fw = store.lock().unwrap().get(&id)?;
    let client = Client::for_firewall(&fw, secrets::load(&fw.id)?)?;
    Ok(opnsense::load_ruleset(&client).await?)
}

fn client_for(id: &str, store: &tauri::State<'_, StoreState>) -> AppResult<Client> {
    let fw = store.lock().unwrap().get(id)?;
    Ok(Client::for_firewall(&fw, secrets::load(&fw.id)?)?)
}

/// Saves staged rule changes on the firewall, applies them, and re-checks the connection.
#[tauri::command]
async fn apply_changes(
    id: String,
    changes: Vec<changes::Change>,
    store: tauri::State<'_, StoreState>,
) -> AppResult<changes::ApplyReport> {
    let client = client_for(&id, &store)?;
    changes::apply(&client, &changes).await.map_err(|e| match e {
        changes::ApplyError::Api(api) => AppError::Api(api),
        step => AppError::Apply(step.to_string()),
    })
}

/// Restores the configuration saved before the last apply.
#[tauri::command]
async fn undo_apply(id: String, backup: String, store: tauri::State<'_, StoreState>) -> AppResult<()> {
    let client = client_for(&id, &store)?;
    Ok(opnsense::revert_to_backup(&client, &backup).await?)
}

#[tauri::command]
async fn network_options(id: String, store: tauri::State<'_, StoreState>) -> AppResult<serde_json::Value> {
    let client = client_for(&id, &store)?;
    Ok(opnsense::network_options(&client).await?)
}

/// Rows of an aliases, zones or NAT list.
#[tauri::command]
async fn resource_search(id: String, resource: Resource, store: tauri::State<'_, StoreState>) -> AppResult<Vec<serde_json::Value>> {
    let client = client_for(&id, &store)?;
    Ok(resources::search(&client, resource).await?)
}

/// One item with its option lists; no uuid gives defaults for a new item.
#[tauri::command]
async fn resource_get(
    id: String,
    resource: Resource,
    uuid: Option<String>,
    store: tauri::State<'_, StoreState>,
) -> AppResult<serde_json::Value> {
    let client = client_for(&id, &store)?;
    Ok(resources::get(&client, resource, uuid.as_deref()).await?)
}

#[tauri::command]
async fn resource_save(
    id: String,
    resource: Resource,
    uuid: Option<String>,
    fields: serde_json::Map<String, serde_json::Value>,
    store: tauri::State<'_, StoreState>,
) -> AppResult<String> {
    let client = client_for(&id, &store)?;
    Ok(resources::save(&client, resource, uuid.as_deref(), fields).await?)
}

#[tauri::command]
async fn resource_delete(id: String, resource: Resource, uuid: String, store: tauri::State<'_, StoreState>) -> AppResult<()> {
    let client = client_for(&id, &store)?;
    Ok(resources::delete(&client, resource, &uuid).await?)
}

#[tauri::command]
async fn resource_toggle(
    id: String,
    resource: Resource,
    uuid: String,
    enabled: bool,
    store: tauri::State<'_, StoreState>,
) -> AppResult<()> {
    let client = client_for(&id, &store)?;
    Ok(resources::toggle(&client, resource, &uuid, enabled).await?)
}

#[tauri::command]
async fn resource_move(
    id: String,
    resource: Resource,
    uuid: String,
    before: String,
    store: tauri::State<'_, StoreState>,
) -> AppResult<()> {
    let client = client_for(&id, &store)?;
    Ok(resources::move_before(&client, resource, &uuid, &before).await?)
}

/// Makes saved changes to a list take effect.
#[tauri::command]
async fn resource_apply(id: String, resource: Resource, store: tauri::State<'_, StoreState>) -> AppResult<()> {
    let client = client_for(&id, &store)?;
    Ok(resources::apply(&client, resource).await?)
}

/// Newest configuration history entry, recorded before the first edit so it can be undone.
#[tauri::command]
async fn config_checkpoint(id: String, store: tauri::State<'_, StoreState>) -> AppResult<Option<String>> {
    let client = client_for(&id, &store)?;
    Ok(opnsense::latest_backup(&client).await?)
}

/// Restores a configuration history entry and re-applies the given list.
#[tauri::command]
async fn resource_revert(
    id: String,
    resource: Resource,
    backup: String,
    store: tauri::State<'_, StoreState>,
) -> AppResult<()> {
    let client = client_for(&id, &store)?;
    opnsense::revert_to_backup(&client, &backup).await?;
    Ok(resources::apply(&client, resource).await?)
}

/// Gateways, schedules and other choices for rule fields.
#[tauri::command]
async fn rule_template(id: String, store: tauri::State<'_, StoreState>) -> AppResult<serde_json::Value> {
    let client = client_for(&id, &store)?;
    Ok(opnsense::rule_template(&client).await?)
}

#[tauri::command]
async fn backup_list(id: String, store: tauri::State<'_, StoreState>) -> AppResult<serde_json::Value> {
    let client = client_for(&id, &store)?;
    Ok(opnsense::list_backups(&client).await?)
}

#[tauri::command]
async fn backup_download(id: String, backup: String, store: tauri::State<'_, StoreState>) -> AppResult<String> {
    let client = client_for(&id, &store)?;
    Ok(opnsense::download_backup(&client, &backup).await?)
}

#[tauri::command]
async fn backup_diff(
    id: String,
    newer: String,
    older: String,
    store: tauri::State<'_, StoreState>,
) -> AppResult<Vec<String>> {
    let client = client_for(&id, &store)?;
    Ok(opnsense::diff_backups(&client, &newer, &older).await?)
}

#[tauri::command]
async fn backup_delete(id: String, backup: String, store: tauri::State<'_, StoreState>) -> AppResult<()> {
    let client = client_for(&id, &store)?;
    Ok(opnsense::delete_backup(&client, &backup).await?)
}

/// Restores a configuration history entry and reloads the firewall rules.
#[tauri::command]
async fn backup_restore(id: String, backup: String, store: tauri::State<'_, StoreState>) -> AppResult<()> {
    let client = client_for(&id, &store)?;
    Ok(opnsense::revert_to_backup(&client, &backup).await?)
}

#[tauri::command]
fn save_firewall(input: FirewallInput, store: tauri::State<'_, StoreState>) -> AppResult<Firewall> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::Validation("Give the firewall a name.".into()));
    }
    let url = opnsense::normalize_url(&input.url).map_err(AppError::Validation)?;
    let creds = credentials_from(input.api_key, input.api_secret)?;

    let mut store = store.lock().unwrap();
    let id = match &input.id {
        Some(id) => store.get(id)?.id,
        None => {
            if creds.is_none() {
                return Err(AppError::Validation("Enter the API key and secret.".into()));
            }
            uuid::Uuid::new_v4().to_string()
        }
    };
    // Write the secret first so a profile never exists without its key.
    if let Some(creds) = &creds {
        secrets::save(&id, creds)?;
    }
    let fw = Firewall { id, name, url, allow_insecure_tls: input.allow_insecure_tls };
    store.upsert(fw.clone())?;
    Ok(fw)
}

#[tauri::command]
fn remove_firewall(id: String, store: tauri::State<'_, StoreState>) -> AppResult<()> {
    let mut store = store.lock().unwrap();
    store.get(&id)?;
    secrets::delete(&id)?;
    store.remove(&id)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let dir = app.path().app_config_dir()?;
            let store = Store::open(dir.join("firewalls.json"))?;
            app.manage::<StoreState>(Mutex::new(store));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_firewalls,
            test_new_connection,
            test_firewall,
            load_ruleset,
            apply_changes,
            undo_apply,
            network_options,
            save_firewall,
            remove_firewall,
            resource_search,
            resource_get,
            resource_save,
            resource_delete,
            resource_toggle,
            resource_move,
            resource_apply,
            config_checkpoint,
            resource_revert,
            rule_template,
            backup_list,
            backup_download,
            backup_diff,
            backup_delete,
            backup_restore,
            files::save_text_file,
            files::save_binary_file,
            files::open_text_file,
            release::latest_release
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
