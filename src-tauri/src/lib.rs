mod audio;
mod commands;
mod diagnostic_log;
mod diagnostics;
mod settings;

use audio::microphone::MicCapture;
use audio::SystemAudioCapture;
use commands::audio::AudioState;
use commands::local_pipeline::LocalPipelineState;
use commands::local_tts::LocalTtsState;
use commands::openai_realtime::OpenAiState;
use commands::qwen_realtime::QwenState;
use settings::{Settings, SettingsState};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::Manager;

// Set once the frontend has flushed the session (or the exit deadline elapsed),
// so the ExitRequested handler stops preventing exit and the app can quit.
static EXIT_ALLOWED: AtomicBool = AtomicBool::new(false);

#[tauri::command]
fn get_platform_info() -> String {
    // `std::env::consts::ARCH` is the arch of THIS binary, not the CPU. On an
    // Apple Silicon Mac running the x64 build under Rosetta it reports
    // "x86_64", which wrongly blocked the Local MLX engine (MLX runs as a
    // separate native-ARM Python subprocess, so it works fine there).
    // Ask the hardware directly so detection is Rosetta-proof.
    let is_arm_hardware = is_apple_silicon_hardware();
    format!(
        r#"{{"os":"{}","arch":"{}","is_arm_hardware":{},"version":"{}"}}"#,
        std::env::consts::OS,
        std::env::consts::ARCH,
        is_arm_hardware,
        env!("CARGO_PKG_VERSION")
    )
}

/// True only on Apple Silicon hardware (macOS), even when the current process
/// is x86_64 under Rosetta. Uses `sysctl hw.optional.arm64`, which reads the
/// real CPU, not the process translation state. Non-macOS → false.
#[cfg(target_os = "macos")]
fn is_apple_silicon_hardware() -> bool {
    std::process::Command::new("sysctl")
        .args(["-n", "hw.optional.arm64"])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim() == "1")
        .unwrap_or(false)
}

#[cfg(not(target_os = "macos"))]
fn is_apple_silicon_hardware() -> bool {
    false
}

// Called by the frontend after it has flushed the session on exit. Force-exits
// the process; the flag keeps a subsequent ExitRequested from being prevented.
#[tauri::command]
async fn exit_app(app: tauri::AppHandle) -> Result<(), String> {
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || restore_audio_on_exit(&handle))
        .await
        .map_err(|error| error.to_string())?;
    if let Err(error) = &result {
        eprintln!("[audio restore] {error}");
    }
    EXIT_ALLOWED.store(true, Ordering::SeqCst);
    app.exit(0);
    result
}

fn restore_audio_on_exit(app: &tauri::AppHandle) -> Result<(), String> {
    if let Some(state) = app.try_state::<audio::system_devices::SystemAudioRouteState>() {
        state.restore_all()
    } else {
        Ok(())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Load settings from disk (or defaults)
    let initial_settings = Settings::load();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .register_uri_scheme_protocol("audio-source", |context, request| {
            use tauri::Manager;
            let state = context
                .app_handle()
                .state::<commands::audio_file_source::AudioFileSourceState>();
            commands::audio_file_source::serve_audio_source(&state, request)
        })
        .setup(|_app| {
            if let Err(error) = diagnostics::init(_app.path().app_data_dir()?.join("logs")) {
                eprintln!("[diagnostics] {error}");
            }
            _app.manage(audio::system_devices::SystemAudioRouteState::new(
                _app.path().app_data_dir()?,
            ));
            // Dev builds (compiled with the `devtools` feature): auto-open the WebView
            // inspector so JS/console errors are visible. Never compiled into release.
            #[cfg(feature = "devtools")]
            {
                use tauri::Manager;
                if let Some(win) = _app.get_webview_window("main") {
                    win.open_devtools();
                }
            }
            Ok(())
        })
        .manage(SettingsState(Mutex::new(initial_settings)))
        .manage(AudioState {
            system_audio: Mutex::new(SystemAudioCapture::new()),
            microphone: Mutex::new(MicCapture::new()),
            active_receiver: Mutex::new(None),
        })
        .manage(LocalPipelineState {
            process: Mutex::new(None),
        })
        .manage(LocalTtsState::default())
        .manage(OpenAiState::default())
        .manage(QwenState::default())
        .manage(audio::routed::RoutedAudioState::default())
        .manage(commands::audio_file_source::AudioFileSourceState::default())
        .manage(commands::desktop_subtitle::DesktopSubtitleState::default())
        .invoke_handler(tauri::generate_handler![
            commands::settings::get_settings,
            commands::settings::save_settings,
            commands::desktop_subtitle::set_desktop_subtitle,
            commands::desktop_subtitle::get_desktop_subtitle,
            commands::desktop_subtitle_cursor::get_desktop_subtitle_cursor,
            commands::desktop_subtitle::close_desktop_subtitle,
            commands::desktop_subtitle::lock_desktop_subtitle,
            commands::audio::start_capture,
            commands::audio::stop_capture,
            commands::audio::check_permissions,
            commands::routed_audio::list_audio_devices,
            commands::routed_audio::start_duplex_capture,
            commands::routed_audio::stop_duplex_capture,
            commands::routed_audio::start_translation_output,
            commands::routed_audio::write_translation_audio,
            commands::routed_audio::set_translation_mix,
            commands::routed_audio::stop_translation_output,
            commands::system_audio_route::begin_system_audio_route,
            commands::system_audio_route::end_system_audio_route,
            commands::system_audio_route::recover_system_audio_route,
            commands::audio_file_export::export_audio_file_text,
            commands::audio_file_source::audio_file_open_source,
            commands::audio_file_source::audio_file_prepare_part,
            commands::audio_file_source::audio_file_read_part,
            commands::audio_file_source::audio_file_release_part,
            commands::audio_file_source::audio_file_cancel_prepare,
            commands::audio_file_source::audio_file_close_source,
            commands::transcript::save_transcript,
            commands::transcript::open_transcript_dir,
            commands::transcript::list_transcripts,
            commands::transcript::read_transcript,
            commands::session_store::save_session,
            commands::session_store::list_sessions,
            commands::session_store::read_session,
            commands::session_store::read_legacy_session,
            commands::session_store::delete_session,
            commands::session_store::update_session_title,
            commands::session_store::export_session_srt,
            commands::session_store::export_session_txt,
            commands::session_store::search_sessions,
            commands::local_pipeline::start_local_pipeline,
            commands::local_pipeline::send_audio_to_pipeline,
            commands::local_pipeline::stop_local_pipeline,
            commands::local_pipeline::check_mlx_setup,
            commands::local_pipeline::run_mlx_setup,
            commands::edge_tts::edge_tts_speak,
            commands::microsoft_tts::microsoft_list_voices,
            commands::google_free_tts::google_free_tts_speak,
            commands::tiktok_tts::tiktok_tts_speak,
            commands::local_tts::local_tts_speak,
            commands::local_tts::local_tts_list_models,
            commands::local_tts::local_tts_models_dir_path,
            commands::local_tts::local_tts_download_model,
            commands::local_tts::local_tts_delete_model,
            commands::openai_realtime::openai_realtime_start,
            commands::openai_realtime::openai_realtime_send_audio,
            commands::openai_realtime::openai_realtime_stop,
            commands::qwen_realtime::qwen_realtime_start,
            commands::qwen_realtime::qwen_realtime_send_audio,
            commands::qwen_realtime::qwen_realtime_stop,
            diagnostics::write_diagnostic_event,
            diagnostics::get_diagnostic_log_info,
            diagnostics::open_diagnostic_log_dir,
            get_platform_info,
            exit_app,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            // Cmd+Q and Dock → Quit fire app-level ExitRequested (not the
            // window's onCloseRequested). Prevent the first exit, ask the
            // frontend to flush the session, and force-exit after a deadline so
            // a hung flush can never make the app unquittable.
            if let tauri::RunEvent::ExitRequested { ref api, .. } = event {
                if !EXIT_ALLOWED.load(Ordering::SeqCst) {
                    use tauri::{Emitter, Manager};
                    api.prevent_exit();
                    if let Some(win) = app_handle.get_webview_window("main") {
                        let _ = win.emit("app-exit-requested", ());
                    }
                    let handle = app_handle.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(3));
                        if let Err(error) = restore_audio_on_exit(&handle) {
                            eprintln!("[audio restore] {error}");
                        }
                        EXIT_ALLOWED.store(true, Ordering::SeqCst);
                        handle.exit(0);
                    });
                }
            }
            // Covers the native window-destroy fallback when the WebView cannot finish cleanup.
            if let tauri::RunEvent::Exit = event {
                diagnostics::record_native_event("app", "app_exited", Some("app_exit"));
                if let Err(error) = restore_audio_on_exit(app_handle) {
                    eprintln!("[audio restore] {error}");
                }
            }
        });
}
