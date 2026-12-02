//! Save and open dialogs for CSV import/export and config downloads. The user picks the path in a
//! native dialog, so the UI can't read or write arbitrary files.

use crate::error::{AppError, AppResult};
use serde::Serialize;
use tauri_plugin_dialog::DialogExt;

#[derive(Serialize)]
pub struct OpenedFile {
    pub name: String,
    pub contents: String,
}

/// Asks where to save and writes the text there. Returns the path, or None if cancelled.
#[tauri::command]
pub async fn save_text_file(app: tauri::AppHandle, default_name: String, contents: String) -> AppResult<Option<String>> {
    let (label, ext) = if default_name.ends_with(".xml") { ("XML", "xml") } else { ("CSV", "csv") };
    let picked = app
        .dialog()
        .file()
        .add_filter(label, &[ext])
        .set_file_name(default_name.replace(['/', '\\'], "_"))
        .blocking_save_file();
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    std::fs::write(&path, contents).map_err(|e| AppError::Validation(format!("Couldn't save the file: {e}")))?;
    Ok(Some(path.display().to_string()))
}

/// Asks for a CSV file and returns its contents, or None if cancelled.
#[tauri::command]
pub async fn open_text_file(app: tauri::AppHandle) -> AppResult<Option<OpenedFile>> {
    let picked = app.dialog().file().add_filter("CSV", &["csv", "txt"]).blocking_pick_file();
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    let meta = std::fs::metadata(&path).map_err(|e| AppError::Validation(format!("Couldn't open the file: {e}")))?;
    if meta.len() > 10 * 1024 * 1024 {
        return Err(AppError::Validation("That file is over 10 MB, which is too big for a rules CSV.".into()));
    }
    let contents = std::fs::read_to_string(&path)
        .map_err(|e| AppError::Validation(format!("Couldn't read the file as text: {e}")))?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(Some(OpenedFile { name, contents }))
}
