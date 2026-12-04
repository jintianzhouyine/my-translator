use tauri::{PhysicalPosition, WebviewWindow};

fn relative_position(
    cursor: PhysicalPosition<f64>,
    cursor_scale: f64,
    origin: PhysicalPosition<i32>,
    window_scale: f64,
) -> [f64; 2] {
    let cursor = cursor.to_logical::<f64>(cursor_scale);
    let origin = origin.to_logical::<f64>(window_scale);
    [cursor.x - origin.x, cursor.y - origin.y]
}

/// Read the mouse independently of hit testing, in logical pixels from the content's top left.
#[tauri::command]
pub fn get_desktop_subtitle_cursor(window: WebviewWindow) -> Result<[f64; 2], String> {
    if window.label() != "desktop-subtitle" {
        return Err("Only the subtitle window can request its cursor position".into());
    }
    let message = |error: tauri::Error| error.to_string();
    let window_scale = window.scale_factor().map_err(message)?;
    // Tao on macOS scales global mouse coordinates using the primary screen, and
    // the window's content origin using its own backing scale. Undo each separately.
    #[cfg(target_os = "macos")]
    let cursor_scale = window
        .primary_monitor()
        .map_err(message)?
        .map_or(window_scale, |monitor| monitor.scale_factor());
    // On Windows both positions share the virtual desktop's physical pixel space.
    #[cfg(not(target_os = "macos"))]
    let cursor_scale = window_scale;
    Ok(relative_position(
        window.cursor_position().map_err(message)?,
        cursor_scale,
        window.inner_position().map_err(message)?,
        window_scale,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accounts_for_different_screen_scales_and_negative_origins() {
        // A 1x macOS display to the left and above the primary 2x display.
        let origin = PhysicalPosition::new(-1200, -300);
        let cursor = PhysicalPosition::new(-2200.0, -500.0);
        assert_eq!(relative_position(cursor, 2.0, origin, 1.0), [100.0, 50.0]);

        // Physical coordinates for a Windows display at 125%.
        let cursor = PhysicalPosition::new(-1075.0, -237.5);
        assert_eq!(relative_position(cursor, 1.25, origin, 1.25), [100.0, 50.0]);
    }
}
