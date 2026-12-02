use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const WINDOW_LABEL: &str = "desktop-subtitle";
const DEFAULT_HEIGHT: f64 = 180.0;

/// Only the selected visible text crosses into the subtitle webview.
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct DesktopSubtitlePayload {
    pub enabled: bool,
    pub rows: Vec<SubtitleRow>,
    pub locked: bool,
    pub appearance: DesktopSubtitleAppearance,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct SubtitleRow {
    pub speaker: String,
    pub original: String,
    pub translation: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct DesktopSubtitleAppearance {
    pub opacity: f64,
    #[serde(rename = "self")]
    pub own: SubtitleTextStyle,
    pub peer: SubtitleTextStyle,
}

impl Default for DesktopSubtitleAppearance {
    fn default() -> Self {
        Self {
            opacity: 1.0,
            own: Default::default(),
            peer: Default::default(),
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct SubtitleTextStyle {
    pub font_family: String,
    pub font_size: u32,
    pub color: String,
    pub align: String,
    pub bold: bool,
    pub italic: bool,
}

impl Default for SubtitleTextStyle {
    fn default() -> Self {
        Self {
            font_family: "system".to_string(),
            font_size: 32,
            color: "#fff4a8".to_string(),
            align: "center".to_string(),
            bold: true,
            italic: false,
        }
    }
}

impl SubtitleTextStyle {
    fn normalize(&mut self) {
        self.font_size = self.font_size.clamp(16, 64);
        if !matches!(
            self.font_family.as_str(),
            "system" | "sans" | "serif" | "mono"
        ) {
            self.font_family = "system".to_string();
        }
        if !matches!(self.align.as_str(), "left" | "center" | "right") {
            self.align = "center".to_string();
        }
        let color = self.color.as_bytes();
        if color.len() != 7 || color[0] != b'#' || !color[1..].iter().all(u8::is_ascii_hexdigit) {
            self.color = "#fff4a8".to_string();
        }
    }
}

impl DesktopSubtitleAppearance {
    fn normalized(mut self) -> Self {
        self.opacity = if self.opacity.is_finite() {
            self.opacity.clamp(0.2, 1.0)
        } else {
            1.0
        };
        self.own.normalize();
        self.peer.normalize();
        self
    }
}

impl DesktopSubtitlePayload {
    /// Allow one line per available text in each turn; longer sentences can scroll.
    fn preferred_height(&self) -> f64 {
        let mut height = DEFAULT_HEIGHT;
        for speaker in ["我", "对方", "混合音频"] {
            let mut column: f64 = 64.0; // Window padding and speaker heading.
            let style = if speaker == "对方" {
                &self.appearance.peer
            } else {
                &self.appearance.own
            };
            let line_height = f64::from(style.font_size) * 1.32;
            let visible_turns = self
                .rows
                .iter()
                .filter(|row| row.speaker == speaker)
                .filter_map(
                    |row| match (row.original.is_empty(), row.translation.is_empty()) {
                        (true, true) => None,
                        (false, false) => Some(2.0 * line_height + 3.0),
                        _ => Some(line_height),
                    },
                );
            for (index, turn_height) in visible_turns.enumerate() {
                column += turn_height;
                if index > 0 {
                    column += 10.0;
                }
            }
            height = height.max(column.ceil());
        }
        height
    }
}

struct WindowSizing {
    last_preferred: f64,
    auto_height: Option<f64>,
}

impl Default for WindowSizing {
    fn default() -> Self {
        Self {
            last_preferred: 0.0,
            auto_height: Some(DEFAULT_HEIGHT),
        }
    }
}

impl WindowSizing {
    fn fit(&mut self, window: &tauri::WebviewWindow, preferred: f64) -> tauri::Result<()> {
        let Some(last_height) = self.auto_height else {
            return Ok(());
        };
        if preferred == self.last_preferred {
            return Ok(());
        }
        let scale = window.scale_factor()?;
        let size = window.inner_size()?;
        // Respect a manual height, including on subsequent streaming updates.
        if (f64::from(size.height) / scale - last_height).abs() > 1.0 {
            self.auto_height = None;
            return Ok(());
        }
        let Some(monitor) = window.current_monitor()? else {
            return Ok(());
        };
        let area = monitor.work_area();
        let limit = (f64::from(area.size.height) * 0.65).max(DEFAULT_HEIGHT * scale);
        let height = (preferred * scale).min(limit).round() as u32;
        if height != size.height {
            let pos = window.outer_position()?;
            let top = area.position.y;
            let bottom = top + area.size.height as i32;
            let y = (pos.y + size.height as i32 - height as i32)
                .clamp(top, (bottom - height as i32).max(top));
            window.set_size(tauri::PhysicalSize::new(size.width, height))?;
            self.auto_height = Some(f64::from(height) / scale);
            window.set_position(tauri::PhysicalPosition::new(pos.x, y))?;
        }
        self.last_preferred = preferred;
        Ok(())
    }
}

#[derive(Default)]
pub struct DesktopSubtitleState(
    pub Mutex<DesktopSubtitlePayload>,
    tokio::sync::Mutex<WindowSizing>,
);

fn hide_and_notify(app: &AppHandle) -> Result<(), String> {
    app.state::<DesktopSubtitleState>()
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .enabled = false;
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        window.hide().map_err(|error| error.to_string())?;
    }
    app.emit_to("main", "desktop-subtitle-closed", ())
        .map_err(|error| error.to_string())
}

/// Called asynchronously so creating the webview never blocks the UI thread.
#[tauri::command]
pub async fn set_desktop_subtitle(
    app: AppHandle,
    state: State<'_, DesktopSubtitleState>,
    payload: DesktopSubtitlePayload,
) -> Result<(), String> {
    let mut sizing = state.1.lock().await;
    let payload = DesktopSubtitlePayload {
        appearance: payload.appearance.normalized(),
        ..payload
    };
    *state.0.lock().map_err(|error| error.to_string())? = payload.clone();

    if !payload.enabled {
        if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
            window.hide().map_err(|error| error.to_string())?;
        }
        return Ok(());
    }

    let window = match app.get_webview_window(WINDOW_LABEL) {
        Some(window) => window,
        None => {
            let monitor = app
                .get_webview_window("main")
                .and_then(|window| window.current_monitor().ok().flatten())
                .or_else(|| app.primary_monitor().ok().flatten());
            let mut builder = WebviewWindowBuilder::new(
                &app,
                WINDOW_LABEL,
                WebviewUrl::App("desktop-subtitle.html".into()),
            )
            .title("桌面字幕")
            .transparent(true)
            .decorations(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            .focused(false)
            .focusable(false)
            .accept_first_mouse(true)
            .visible(false)
            .shadow(false)
            .resizable(true)
            .maximizable(false)
            .minimizable(false)
            .inner_size(900.0, DEFAULT_HEIGHT)
            .min_inner_size(320.0, 120.0);
            if let Some(monitor) = monitor {
                let scale = monitor.scale_factor();
                let area = monitor.work_area();
                let width = (f64::from(area.size.width) / scale - 32.0).clamp(320.0, 900.0);
                let x = f64::from(area.position.x) / scale
                    + (f64::from(area.size.width) / scale - width) / 2.0;
                let y = f64::from(area.position.y) / scale
                    + (f64::from(area.size.height) / scale - DEFAULT_HEIGHT - 40.0).max(0.0);
                builder = builder.inner_size(width, DEFAULT_HEIGHT).position(x, y);
            }
            let window = builder.build().map_err(|error| error.to_string())?;
            let close_app = app.clone();
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    if let Err(error) = hide_and_notify(&close_app) {
                        eprintln!("[desktop subtitle] {error}");
                    }
                }
            });
            window
        }
    };
    // Sizing is best-effort. Keep sending captions if the window manager constrains placement.
    if let Err(error) = sizing.fit(&window, payload.preferred_height()) {
        eprintln!("[desktop subtitle] resize: {error}");
    }
    window
        .set_resizable(!payload.locked)
        .map_err(|error| error.to_string())?;
    window
        .set_ignore_cursor_events(payload.locked)
        .map_err(|error| error.to_string())?;
    app.emit_to(WINDOW_LABEL, "desktop-subtitle-update", &payload)
        .map_err(|error| error.to_string())?;
    if !window.is_visible().map_err(|error| error.to_string())? {
        window.show().map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// Read after registering the event listener, covering updates sent while loading.
#[tauri::command]
pub fn get_desktop_subtitle(
    state: State<'_, DesktopSubtitleState>,
) -> Result<DesktopSubtitlePayload, String> {
    Ok(state.0.lock().map_err(|error| error.to_string())?.clone())
}

#[tauri::command]
pub fn close_desktop_subtitle(app: AppHandle) -> Result<(), String> {
    hide_and_notify(&app)
}

/// Let the main window serialize this change after any in-flight text update.
#[tauri::command]
pub fn lock_desktop_subtitle(app: AppHandle) -> Result<(), String> {
    app.emit_to("main", "desktop-subtitle-lock-requested", ())
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::{DesktopSubtitleAppearance, DesktopSubtitlePayload};

    #[test]
    fn independently_styled_duplex_rows_survive_snapshot_roundtrip() {
        let value = serde_json::json!({
            "enabled": true, "locked": true,
            "rows": [
                {"speaker":"我","original":"你好！","translation":"Hello!"},
                {"speaker":"对方","original":"Hi!","translation":"嗨！"}
            ],
            "appearance": {
                "opacity":0.6,
                "self":{"fontFamily":"serif","fontSize":48,"color":"#Aa88ff","align":"left","bold":false,"italic":true},
                "peer":{"fontFamily":"mono","fontSize":36,"color":"#3311ff","align":"right","bold":true,"italic":false}
            }
        });
        let payload: DesktopSubtitlePayload = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(payload.appearance.clone().normalized(), payload.appearance);
        assert_eq!(serde_json::to_value(payload).unwrap(), value);
        assert!(!DesktopSubtitlePayload::default().enabled);
    }

    #[test]
    fn partial_appearance_keeps_defaults_and_normalizes_unsafe_values() {
        let payload: DesktopSubtitlePayload = serde_json::from_value(serde_json::json!({
            "appearance": {
                "opacity":0.01,
                "self":{"align":"url(x)"},
                "peer":{"fontSize":200,"fontFamily":"unknown","color":"url(x)"}
            }
        }))
        .unwrap();
        let appearance = payload.appearance.normalized();
        assert_eq!(appearance.opacity, 0.2);
        assert_eq!(appearance.own.align, "center");
        assert_eq!(appearance.own.font_size, 32);
        assert_eq!(appearance.peer.font_size, 64);
        assert_eq!(appearance.peer.font_family, "system");
        assert_eq!(appearance.peer.color, "#fff4a8");
        assert!(appearance.peer.bold);
        assert!(!appearance.peer.italic);
        let invalid_opacity = DesktopSubtitleAppearance {
            opacity: f64::NAN,
            ..DesktopSubtitleAppearance::default()
        };
        assert_eq!(invalid_opacity.normalized().opacity, 1.0);
    }

    #[test]
    fn preferred_height_fits_the_longest_column_at_the_requested_font_sizes() {
        let mut payload: DesktopSubtitlePayload = serde_json::from_value(serde_json::json!({
            "rows": [{"speaker":"我", "original":"A", "translation":"甲"}],
            "appearance": {"self":{"fontSize":64},"peer":{"fontSize":56}}
        }))
        .unwrap();
        let first = payload.preferred_height();
        assert!(first >= 64.0 + 128.0 * 1.32);
        let mut peer = payload.rows[0].clone();
        peer.speaker = "对方".to_string();
        payload.rows.push(peer.clone());
        assert_eq!(payload.preferred_height(), first);
        peer.original.clear();
        payload.rows.push(peer);
        assert_eq!(
            payload.preferred_height(),
            (64.0_f64 + 168.0 * 1.32 + 3.0 + 10.0).ceil()
        );
    }
}
