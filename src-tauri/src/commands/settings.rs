use crate::settings::{Settings, SettingsState};
use tauri::State;

/// Get current settings
#[tauri::command]
pub fn get_settings(state: State<'_, SettingsState>) -> Result<Settings, String> {
    state.get()
}

/// Save settings
#[tauri::command]
pub fn save_settings(
    new_settings: Settings,
    state: State<'_, SettingsState>,
) -> Result<(), String> {
    state.save(new_settings)
}
