use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Translation term: source → target mapping for Soniox
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct TranslationTerm {
    pub source: String,
    pub target: String,
}

/// Custom context for Soniox — provides domain-specific hints
#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct CustomContext {
    pub domain: Option<String>,
    pub general: Vec<ContextEntry>,
    pub text: Option<String>,
    pub terms: Vec<String>,
    pub translation_terms: Vec<TranslationTerm>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ContextEntry {
    pub key: String,
    pub value: String,
}

/// App settings — persisted to JSON
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct Settings {
    /// Soniox API key
    pub soniox_api_key: String,
    /// OpenAI API key (for gpt-realtime-translate)
    pub openai_api_key: String,
    /// Alibaba Cloud DashScope API key (for Qwen LiveTranslate Flash)
    #[serde(default)]
    pub qwen_api_key: String,
    pub qwen_workspace_id: String,
    pub qwen_region: String,
    pub qwen_duplex_enabled: bool,
    pub qwen_my_language: String,
    pub qwen_peer_language: String,
    pub qwen_microphone_device: String,
    pub qwen_system_device: String,
    pub qwen_output_device: String,
    pub qwen_manage_system_devices: bool,
    pub qwen_original_enabled: bool,
    pub qwen_original_volume: f64,
    pub qwen_translated_enabled: bool,
    pub qwen_translated_volume: f64,
    pub qwen_glossary_outbound: BTreeMap<String, String>,
    pub qwen_glossary_inbound: BTreeMap<String, String>,
    /// Source language: "auto" or ISO 639-1 code
    pub source_language: String,
    /// Target language: ISO 639-1 code
    pub target_language: String,
    pub translation_type: String,
    pub language_a: String,
    pub language_b: String,
    pub language_hints_strict: bool,
    pub endpoint_delay: u32,
    /// Audio source: "system" | "microphone" | "both"
    pub audio_source: String,
    /// Overlay opacity: 0.0 - 1.0
    pub overlay_opacity: f64,
    /// Font size in px
    pub font_size: u32,
    /// Max transcript lines to display
    pub max_lines: u32,
    /// Whether to show original text alongside translation
    pub show_original: bool,
    /// Independent lyrics-style desktop subtitle preferences.
    pub desktop_subtitle_enabled: bool,
    /// "both" | "original" | "translation"
    pub desktop_subtitle_content: String,
    /// "self" | "peer" | "both"
    pub desktop_subtitle_speaker: String,
    pub desktop_subtitle_max_turns: u32,
    pub desktop_subtitle_grouping: String,
    pub desktop_subtitle_opacity: f64,
    pub desktop_subtitle_align: String,
    pub desktop_subtitle_font_family: String,
    pub desktop_subtitle_font_size: u32,
    pub desktop_subtitle_font_color: String,
    pub desktop_subtitle_font_bold: bool,
    pub desktop_subtitle_font_italic: bool,
    pub desktop_subtitle_font_shadow: bool,
    // Optional style fields let older profiles inherit the saved speaker styles on load.
    pub desktop_subtitle_peer_font_family: Option<String>,
    pub desktop_subtitle_peer_font_size: Option<u32>,
    pub desktop_subtitle_peer_font_color: Option<String>,
    pub desktop_subtitle_peer_font_bold: Option<bool>,
    pub desktop_subtitle_peer_font_italic: Option<bool>,
    pub desktop_subtitle_peer_font_shadow: Option<bool>,
    pub desktop_subtitle_peer_align: Option<String>,
    pub desktop_subtitle_translation_font_family: Option<String>,
    pub desktop_subtitle_translation_font_size: Option<u32>,
    pub desktop_subtitle_translation_font_color: Option<String>,
    pub desktop_subtitle_translation_font_bold: Option<bool>,
    pub desktop_subtitle_translation_font_italic: Option<bool>,
    pub desktop_subtitle_translation_font_shadow: Option<bool>,
    pub desktop_subtitle_translation_align: Option<String>,
    pub desktop_subtitle_peer_translation_font_family: Option<String>,
    pub desktop_subtitle_peer_translation_font_size: Option<u32>,
    pub desktop_subtitle_peer_translation_font_color: Option<String>,
    pub desktop_subtitle_peer_translation_font_bold: Option<bool>,
    pub desktop_subtitle_peer_translation_font_italic: Option<bool>,
    pub desktop_subtitle_peer_translation_font_shadow: Option<bool>,
    pub desktop_subtitle_peer_translation_align: Option<String>,
    pub desktop_subtitle_locked: bool,
    pub desktop_subtitle_cursor_reveal: bool,
    pub desktop_subtitle_cursor_radius: u32,
    /// Translation mode: "soniox" | "local" | "openai" | "qwen"
    pub translation_mode: String,
    pub engine_selection_completed: bool,
    /// Optional custom context for better transcription
    pub custom_context: Option<CustomContext>,
    /// ElevenLabs API key for TTS narration
    pub elevenlabs_api_key: String,
    /// Whether TTS narration is enabled
    pub tts_enabled: bool,
    /// TTS provider: "edge" | "microsoft" | "google-free" | "tiktok" | "google" | "elevenlabs"
    pub tts_provider: String,
    /// ElevenLabs voice ID
    pub tts_voice_id: String,
    /// TTS speed multiplier (Web Speech)
    pub tts_speed: f64,
    /// Edge TTS voice name
    pub edge_tts_voice: String,
    /// Edge TTS speed percentage
    pub edge_tts_speed: i32,
    /// Auto-read new translations aloud
    pub tts_auto_read: bool,
    /// Google Cloud TTS API key
    pub google_tts_api_key: String,
    /// Google TTS voice name
    pub google_tts_voice: String,
    /// Google TTS speaking rate
    pub google_tts_speed: f64,
    /// Microsoft v2 (Edge endpoint, dynamic voice list) selected voice
    pub microsoft_v2_voice: String,
    /// Microsoft v2 speed percentage (reuses edge synth)
    pub microsoft_v2_speed: i32,
    /// Google Free (android-tts) language token, e.g. "vi-VN" | "en-US"
    pub google_free_voice: String,
    /// Optional user Google API key for Google Free. When set, overrides the build-time
    /// GOOGLE_FREE_TTS_KEY. Empty → fall back to the build-time key (if any).
    #[serde(default)]
    pub google_free_api_key: String,
    /// Google Free client-side playback speed (endpoint has no rate param). 1.0 = normal.
    #[serde(default = "default_local_tts_speed")]
    pub google_free_speed: f32,
    /// TikTok TTS speaker code, e.g. "BV074_streaming"
    pub tiktok_voice: String,
    /// TikTok client-side playback speed (endpoint has no rate param). 1.0 = normal.
    #[serde(default = "default_local_tts_speed")]
    pub tiktok_speed: f32,
    /// TikTok sessionid cookie (user-supplied; required by the endpoint)
    pub tiktok_session_id: String,
    /// Local offline (Piper/sherpa-onnx) selected voice id, e.g. "vi_VN-vais1000-medium"
    #[serde(default)]
    pub local_tts_voice: String,
    /// Local offline TTS speed (1.0 = normal). Piper length-scale is applied inversely.
    #[serde(default = "default_local_tts_speed")]
    pub local_tts_speed: f32,
    /// Folder where local TTS models are stored; empty = default app-data location.
    #[serde(default)]
    pub local_tts_models_dir: String,
    /// OpenAI Realtime: when true server generates translated audio.
    /// Default false — speaker → mic feedback loop on shared devices.
    #[serde(default)]
    pub openai_audio_output: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            soniox_api_key: String::new(),
            openai_api_key: String::new(),
            qwen_api_key: String::new(),
            qwen_workspace_id: String::new(),
            qwen_region: "cn-beijing".to_string(),
            qwen_duplex_enabled: true,
            qwen_my_language: "zh".to_string(),
            qwen_peer_language: "en".to_string(),
            qwen_microphone_device: String::new(),
            qwen_system_device: String::new(),
            qwen_output_device: String::new(),
            qwen_manage_system_devices: true,
            qwen_original_enabled: false,
            qwen_original_volume: 1.0,
            qwen_translated_enabled: true,
            qwen_translated_volume: 1.0,
            qwen_glossary_outbound: BTreeMap::new(),
            qwen_glossary_inbound: BTreeMap::new(),
            source_language: "auto".to_string(),
            target_language: "vi".to_string(),
            translation_type: "one_way".to_string(),
            language_a: "ja".to_string(),
            language_b: "vi".to_string(),
            language_hints_strict: false,
            endpoint_delay: 3000,
            audio_source: "system".to_string(),
            overlay_opacity: 0.85,
            font_size: 16,
            max_lines: 5,
            show_original: true,
            desktop_subtitle_enabled: false,
            desktop_subtitle_content: "both".to_string(),
            desktop_subtitle_speaker: "self".to_string(),
            desktop_subtitle_max_turns: 1,
            desktop_subtitle_grouping: "speaker".to_string(),
            desktop_subtitle_opacity: 1.0,
            desktop_subtitle_align: "center".to_string(),
            desktop_subtitle_font_family: "system".to_string(),
            desktop_subtitle_font_size: 32,
            desktop_subtitle_font_color: "#fff4a8".to_string(),
            desktop_subtitle_font_bold: true,
            desktop_subtitle_font_italic: false,
            desktop_subtitle_font_shadow: true,
            desktop_subtitle_peer_font_family: None,
            desktop_subtitle_peer_font_size: None,
            desktop_subtitle_peer_font_color: None,
            desktop_subtitle_peer_font_bold: None,
            desktop_subtitle_peer_font_italic: None,
            desktop_subtitle_peer_font_shadow: None,
            desktop_subtitle_peer_align: None,
            desktop_subtitle_translation_font_family: None,
            desktop_subtitle_translation_font_size: None,
            desktop_subtitle_translation_font_color: None,
            desktop_subtitle_translation_font_bold: None,
            desktop_subtitle_translation_font_italic: None,
            desktop_subtitle_translation_font_shadow: None,
            desktop_subtitle_translation_align: None,
            desktop_subtitle_peer_translation_font_family: None,
            desktop_subtitle_peer_translation_font_size: None,
            desktop_subtitle_peer_translation_font_color: None,
            desktop_subtitle_peer_translation_font_bold: None,
            desktop_subtitle_peer_translation_font_italic: None,
            desktop_subtitle_peer_translation_font_shadow: None,
            desktop_subtitle_peer_translation_align: None,
            desktop_subtitle_locked: false,
            desktop_subtitle_cursor_reveal: false,
            desktop_subtitle_cursor_radius: 80,
            translation_mode: "soniox".to_string(),
            engine_selection_completed: false,
            custom_context: None,
            elevenlabs_api_key: String::new(),
            tts_enabled: false,
            tts_provider: "edge".to_string(),
            tts_voice_id: "21m00Tcm4TlvDq8ikWAM".to_string(),
            tts_speed: 1.2,
            edge_tts_voice: "vi-VN-HoaiMyNeural".to_string(),
            edge_tts_speed: 50,
            tts_auto_read: true,
            google_tts_api_key: String::new(),
            google_tts_voice: "vi-VN-Chirp3-HD-Aoede".to_string(),
            google_tts_speed: 1.0,
            microsoft_v2_voice: "vi-VN-HoaiMyNeural".to_string(),
            microsoft_v2_speed: 20,
            google_free_voice: "vi-VN".to_string(),
            google_free_api_key: String::new(),
            google_free_speed: 1.0,
            tiktok_voice: "BV074_streaming".to_string(),
            tiktok_speed: 1.0,
            tiktok_session_id: String::new(),
            local_tts_voice: "vi_VN-vais1000-medium".to_string(),
            local_tts_speed: 1.0,
            local_tts_models_dir: String::new(),
            openai_audio_output: false,
        }
    }
}

/// Serde default for `local_tts_speed` (field-level default would give 0.0).
fn default_local_tts_speed() -> f32 {
    1.0
}

const LEGACY_ID: &str = "com.personal.translator";
const SETTINGS_FILE: &str = "settings.json";

// Do not put serde errors or file contents into IPC responses. They can contain credentials.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum LoadError {
    Studio,
    Legacy,
    Import,
}

impl LoadError {
    fn message(self) -> String {
        match self {
            Self::Studio => "无法读取 Studio 的 settings.json。为保护已有配置，已暂停保存。请修复文件或访问权限后重启。",
            Self::Legacy => "无法读取旧版 settings.json。可修复后重启以重试导入，或直接保存新的 Studio 配置。",
            Self::Import => "无法创建 Studio 配置。旧版配置未改动，请检查目录写入权限后重启。",
        }
        .to_string()
    }
}

/// Stage a private, complete file on the same volume before publishing it.
fn stage(directory: &Path, data: &[u8]) -> io::Result<tempfile::NamedTempFile> {
    fs::create_dir_all(directory)?;
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    file.write_all(data)?;
    file.as_file().sync_all()?;
    Ok(file)
}

fn decode(bytes: &[u8], error: LoadError) -> Result<Settings, LoadError> {
    // Older Windows editors sometimes add a UTF-8 BOM. A Serde struct can
    // also accept a positional array, which has never been a settings file.
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    if !bytes.trim_ascii_start().starts_with(b"{") {
        return Err(error);
    }
    serde_json::from_slice(bytes).map_err(|_| error)
}

fn load(directory: &Path) -> Result<Settings, LoadError> {
    let legacy = directory.with_file_name(LEGACY_ID);
    // Even an accidental development identifier override must not write into the old profile.
    if directory
        .file_name()
        .is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case(LEGACY_ID))
        || matches!((directory.canonicalize(), legacy.canonicalize()), (Ok(a), Ok(b)) if a == b)
    {
        return Err(LoadError::Studio);
    }
    let path = directory.join(SETTINGS_FILE);
    match fs::read(&path) {
        Ok(bytes) => return decode(&bytes, LoadError::Studio),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(LoadError::Studio),
    }

    let bytes = match fs::read(legacy.join(SETTINGS_FILE)) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Settings::default()),
        Err(_) => return Err(LoadError::Legacy),
    };
    // Validate before copying. Keep the original bytes, including any fields we don't know.
    let imported = decode(&bytes, LoadError::Legacy)?;
    let copy = stage(directory, &bytes).map_err(|_| LoadError::Import)?;
    match copy.persist_noclobber(&path) {
        Ok(_) => Ok(imported),
        // A second launch may have completed migration or saved settings first.
        Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {
            let current = fs::read(path).map_err(|_| LoadError::Studio)?;
            decode(&current, LoadError::Studio)
        }
        Err(_) => Err(LoadError::Import),
    }
}

/// `directory` comes from Tauri's app_config_dir and follows its bundle identifier.
pub struct SettingsState {
    directory: PathBuf,
    pub current: Mutex<Result<Settings, LoadError>>,
}

impl SettingsState {
    pub fn open(directory: PathBuf) -> Self {
        Self {
            current: Mutex::new(load(&directory)),
            directory,
        }
    }

    pub fn get(&self) -> Result<Settings, String> {
        self.current
            .lock()
            .map_err(|_| "无法读取设置")?
            .clone()
            .map_err(LoadError::message)
    }

    pub fn models_path(&self) -> Result<PathBuf, String> {
        let current = self.current.lock().map_err(|_| "无法读取设置")?;
        let configured = match &*current {
            Ok(settings) => settings.local_tts_models_dir.trim(),
            Err(LoadError::Legacy) => "",
            Err(error) => return Err(error.message()),
        };
        if configured.is_empty() {
            Ok(self.directory.join("piper-models"))
        } else {
            Ok(PathBuf::from(configured))
        }
    }

    pub fn save(&self, settings: Settings) -> Result<(), String> {
        let mut current = self.current.lock().map_err(|_| "无法保存设置")?;
        if let Err(error) = &*current {
            if *error != LoadError::Legacy {
                return Err(error.message());
            }
        }
        let bytes = serde_json::to_vec_pretty(&settings).map_err(|_| "设置格式无效")?;
        let file =
            stage(&self.directory, &bytes).map_err(|e| format!("无法写入 Studio 配置：{e}"))?;
        file.persist(self.directory.join(SETTINGS_FILE))
            .map_err(|e| format!("无法保存 Studio 配置：{}", e.error))?;
        *current = Ok(settings);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{Settings, SettingsState, LEGACY_ID, SETTINGS_FILE};
    use std::fs;
    use std::path::PathBuf;

    fn profiles() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let legacy = root.path().join(LEGACY_ID);
        let studio = root.path().join("com.personal.translator.studio");
        fs::create_dir(&legacy).unwrap();
        (root, legacy.join(SETTINGS_FILE), studio)
    }

    #[test]
    fn first_launch_imports_valid_legacy_settings_once_and_never_writes_back() {
        let (_root, legacy, studio) = profiles();
        let sample = r#"{
            "translation_mode":"qwen",
            "qwen_api_key":"test-only",
            "qwen_glossary_outbound":{"示例":"Example"},
            "desktop_subtitle_font_size":38,
            "unrecognized_field":1
        }"#;
        fs::write(&legacy, sample).unwrap();

        let state = SettingsState::open(studio.clone());
        let mut imported = state.get().unwrap();
        assert_eq!(imported.translation_mode, "qwen");
        assert_eq!(imported.qwen_api_key, "test-only");
        assert_eq!(imported.qwen_glossary_outbound["示例"], "Example");
        assert_eq!(imported.desktop_subtitle_font_size, 38);
        assert_eq!(imported.qwen_region, "cn-beijing");
        assert_eq!(state.models_path().unwrap(), studio.join("piper-models"));
        assert_eq!(
            fs::read_to_string(studio.join(SETTINGS_FILE)).unwrap(),
            sample
        );

        fs::write(&legacy, r#"{"translation_mode":"openai"}"#).unwrap();
        assert_eq!(
            SettingsState::open(studio.clone())
                .get()
                .unwrap()
                .translation_mode,
            "qwen"
        );

        imported.target_language = "ja".to_string();
        state.save(imported).unwrap();
        assert_eq!(
            SettingsState::open(studio).get().unwrap().target_language,
            "ja"
        );
        assert_eq!(
            fs::read_to_string(legacy).unwrap(),
            r#"{"translation_mode":"openai"}"#
        );
    }

    #[test]
    fn clean_install_reads_defaults_and_saves_only_to_studio() {
        let (_root, legacy, studio) = profiles();
        fs::remove_dir(legacy.parent().unwrap()).unwrap();
        let state = SettingsState::open(studio.clone());
        let mut settings = state.get().unwrap();
        assert_eq!(settings.translation_mode, "soniox");
        settings.local_tts_models_dir = studio.join("custom").to_string_lossy().into_owned();
        state.save(settings).unwrap();
        assert_eq!(state.models_path().unwrap(), studio.join("custom"));
        assert!(studio.join(SETTINGS_FILE).exists());
        assert!(!legacy.parent().unwrap().exists());
    }

    #[test]
    fn invalid_studio_profile_is_never_replaced_or_silently_downgraded() {
        let (_root, legacy, studio) = profiles();
        fs::write(legacy, r#"{"translation_mode":"openai"}"#).unwrap();
        fs::create_dir(&studio).unwrap();
        let path = studio.join(SETTINGS_FILE);
        fs::write(&path, r#"{"font_size":"sensitive-value"}"#).unwrap();
        let state = SettingsState::open(studio);
        let error = state.get().unwrap_err();
        assert!(error.contains("Studio"));
        assert!(!error.contains("sensitive-value"));
        assert!(state.save(Settings::default()).is_err());
        assert_eq!(
            fs::read_to_string(path).unwrap(),
            r#"{"font_size":"sensitive-value"}"#
        );
    }

    #[test]
    fn repaired_legacy_profile_is_imported_on_retry_including_windows_bom() {
        let (_root, legacy, studio) = profiles();
        fs::write(&legacy, "[]").unwrap();
        assert!(SettingsState::open(studio.clone()).get().is_err());
        let data = "\u{FEFF} {\"target_language\":\"ko\"}";
        fs::write(&legacy, data).unwrap();
        assert_eq!(
            SettingsState::open(studio.clone())
                .get()
                .unwrap()
                .target_language,
            "ko"
        );
        assert_eq!(
            fs::read_to_string(studio.join(SETTINGS_FILE)).unwrap(),
            data
        );
        assert_eq!(
            SettingsState::open(studio).get().unwrap().target_language,
            "ko"
        );
    }

    #[test]
    fn invalid_legacy_profile_allows_saving_an_independent_studio_profile() {
        let (_root, legacy, studio) = profiles();
        fs::write(&legacy, "{").unwrap();
        let state = SettingsState::open(studio.clone());
        assert!(state.get().unwrap_err().contains("旧版"));
        assert!(!studio.join(SETTINGS_FILE).exists());
        state.save(Settings::default()).unwrap();
        assert!(state.get().is_ok());
        assert_eq!(fs::read_to_string(legacy).unwrap(), "{");
    }

    #[test]
    fn accidental_legacy_directory_override_cannot_modify_it() {
        let (_root, legacy, _) = profiles();
        fs::write(&legacy, "{}").unwrap();
        let state = SettingsState::open(legacy.parent().unwrap().to_path_buf());
        assert!(state.get().is_err());
        assert!(state.save(Settings::default()).is_err());
        assert_eq!(fs::read_to_string(legacy).unwrap(), "{}");
    }

    #[test]
    fn old_settings_receive_qwen_defaults_without_losing_existing_values() {
        let settings: Settings = serde_json::from_str(
            r#"{"qwen_api_key":"test-key","target_language":"ja","translation_mode":"qwen"}"#,
        )
        .unwrap();
        assert_eq!(settings.qwen_api_key, "test-key");
        assert_eq!(settings.target_language, "ja");
        assert_eq!(settings.qwen_region, "cn-beijing");
        assert!(settings.qwen_duplex_enabled);
        assert_eq!(settings.qwen_my_language, "zh");
        assert!(settings.qwen_output_device.is_empty());
        assert!(settings.qwen_glossary_outbound.is_empty());
        assert!(settings.qwen_manage_system_devices);
        assert!(!settings.qwen_original_enabled);
        assert!(settings.qwen_translated_enabled);
        assert_eq!(settings.qwen_original_volume, 1.0);
        assert_eq!(settings.qwen_translated_volume, 1.0);
        assert!(!settings.engine_selection_completed);
        assert!(!settings.desktop_subtitle_enabled);
        assert_eq!(settings.desktop_subtitle_content, "both");
        assert_eq!(settings.desktop_subtitle_speaker, "self");
        assert_eq!(settings.desktop_subtitle_grouping, "speaker");
        assert!(!settings.desktop_subtitle_cursor_reveal);
        assert_eq!(settings.desktop_subtitle_cursor_radius, 80);
        assert!(settings.desktop_subtitle_font_shadow);
        assert_eq!(settings.desktop_subtitle_translation_font_size, None);
        assert_eq!(settings.desktop_subtitle_peer_translation_font_size, None);
        assert_eq!(settings.desktop_subtitle_max_turns, 1);
        assert_eq!(settings.desktop_subtitle_align, "center");
        assert_eq!(settings.desktop_subtitle_peer_font_size, None);
        assert_eq!(settings.desktop_subtitle_opacity, 1.0);
        assert_eq!(settings.desktop_subtitle_font_family, "system");
        assert_eq!(settings.desktop_subtitle_font_size, 32);
        assert_eq!(settings.desktop_subtitle_font_color, "#fff4a8");
        assert!(settings.desktop_subtitle_font_bold);
        assert!(!settings.desktop_subtitle_font_italic);
        assert!(!settings.desktop_subtitle_locked);
    }

    #[test]
    fn desktop_speaker_preferences_survive_roundtrip() {
        let original = serde_json::json!({
            "desktop_subtitle_font_family": "mono",
            "desktop_subtitle_font_size": 28,
            "desktop_subtitle_font_color": "#abcdef",
            "desktop_subtitle_max_turns": 4,
            "desktop_subtitle_align": "right",
            "desktop_subtitle_peer_font_family": "serif",
            "desktop_subtitle_peer_font_size": 41,
            "desktop_subtitle_peer_font_color": "#123456",
            "desktop_subtitle_peer_font_bold": true,
            "desktop_subtitle_peer_font_italic": false,
            "desktop_subtitle_peer_align": "left",
            "desktop_subtitle_grouping": "viewer",
            "desktop_subtitle_cursor_reveal": true,
            "desktop_subtitle_cursor_radius": 130,
            "desktop_subtitle_font_shadow": false,
            "desktop_subtitle_peer_font_shadow": true,
            "desktop_subtitle_translation_font_family": "sans",
            "desktop_subtitle_translation_font_size": 33,
            "desktop_subtitle_translation_font_color": "#aaa111",
            "desktop_subtitle_translation_font_bold": false,
            "desktop_subtitle_translation_font_italic": true,
            "desktop_subtitle_translation_font_shadow": true,
            "desktop_subtitle_translation_align": "center",
            "desktop_subtitle_peer_translation_font_family": "system",
            "desktop_subtitle_peer_translation_font_size": 39,
            "desktop_subtitle_peer_translation_font_color": "#aaaaaa",
            "desktop_subtitle_peer_translation_font_bold": true,
            "desktop_subtitle_peer_translation_font_italic": false,
            "desktop_subtitle_peer_translation_font_shadow": false,
            "desktop_subtitle_peer_translation_align": "right",
        });
        let settings: Settings = serde_json::from_value(original.clone()).unwrap();
        let saved = serde_json::to_value(settings).unwrap();
        for (key, value) in original.as_object().unwrap() {
            assert_eq!(&saved[key], value, "setting {key} was changed");
        }
    }

    #[test]
    fn directional_glossaries_and_translation_options_survive_roundtrip() {
        let original = serde_json::json!({
            "qwen_workspace_id": "workspace-test",
            "qwen_region": "ap-southeast-1",
            "qwen_duplex_enabled": false,
            "qwen_my_language": "ja",
            "qwen_peer_language": "en",
            "qwen_microphone_device": "microphone-id",
            "qwen_system_device": "headphones-id",
            "qwen_output_device": "virtual-id",
            "qwen_manage_system_devices": false,
            "qwen_original_enabled": true,
            "qwen_original_volume": 0.35,
            "qwen_translated_enabled": false,
            "qwen_translated_volume": 0.75,
            "engine_selection_completed": true,
            "desktop_subtitle_enabled": true,
            "desktop_subtitle_content": "original",
            "desktop_subtitle_speaker": "peer",
            "desktop_subtitle_opacity": 0.5,
            "desktop_subtitle_font_family": "mono",
            "desktop_subtitle_font_size": 24,
            "desktop_subtitle_font_color": "#ffffff",
            "desktop_subtitle_font_bold": false,
            "desktop_subtitle_font_italic": true,
            "desktop_subtitle_locked": true,
            "qwen_glossary_outbound": {"产品名": "ProductName"},
            "qwen_glossary_inbound": {"ProductName": "产品名"},
            "translation_type": "two_way",
            "language_a": "en",
            "language_b": "zh",
            "language_hints_strict": true,
            "endpoint_delay": 800,
            "custom_context": {
                "general": [{"key": "domain", "value": "software"}],
                "terms": ["ProductName"],
                "text": "产品演示",
                "translation_terms": [{"source": "产品名", "target": "ProductName"}]
            }
        });
        let settings: Settings = serde_json::from_value(original.clone()).unwrap();
        let saved = serde_json::to_value(settings).unwrap();
        for (key, value) in original.as_object().unwrap() {
            if key == "custom_context" {
                for (context_key, context_value) in value.as_object().unwrap() {
                    assert_eq!(&saved[key][context_key], context_value);
                }
            } else {
                assert_eq!(&saved[key], value, "setting {key} was changed");
            }
        }
    }
}
