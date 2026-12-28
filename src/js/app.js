/**
 * App — main application controller
 * Wires together: settings, UI, Soniox client, and audio capture
 */

import { settingsManager } from './settings.js';
import { hasRememberedEngine } from './engine-startup.js';
import { DiagnosticLogger } from './diagnostics.js';
import { isTerminalRealtimeError } from './realtime-recovery.js';
import { TranscriptUI } from './ui.js';
import { DesktopSubtitles } from './desktop-subtitles.js';
import {
    DESKTOP_SUBTITLE_STYLE_PREFIXES, normalizeDesktopSubtitleCursorRadius, normalizeDesktopSubtitleGrouping,
    normalizeDesktopSubtitleMaxTurns, readDesktopSubtitleAppearance,
} from './desktop-subtitle-appearance.js';
import { sonioxClient } from './soniox.js';
import { elevenLabsTTS } from './elevenlabs-tts.js';
import { googleTTS } from './google-tts.js';
import { edgeTTSRust } from './edge-tts.js';
import { microsoftTTS } from './microsoft-tts.js';
import { googleFreeTTS } from './google-free-tts.js';
import { tiktokTTS } from './tiktok-tts.js';
import { localTTS } from './local-tts.js';
import { audioPlayer, readAudioPlayer } from './audio-player.js';
import { Reader } from './reader.js';
import { updater, getAppVersion } from './updater.js';
import { PROJECT_URL, PROJECT_ISSUES_URL, openProjectUrl } from './project-links.js';
import { sessionStore } from './session-store.js';
import {
    ENGINES, liveDirection, OPENAI_TARGETS, LOCAL_SOURCES, bindLanguages, SessionClock,
} from './live-workspace.js';
import { QwenSettingsUI } from './qwen-settings.js';
import { validateQwenCall } from './qwen-call.js';
import { QwenAudioControls, isQwenMixSetting } from './qwen-audio-controls.js';
import { AudioFileTranslation, exportAudioFileText } from './audio-file-translation.js';
import { AudioFileUI } from './audio-file-ui.js';
import { createNativeAudioSource } from './audio-file-native.js';
import { languageName, genderName, voiceDisplayName } from './locale.js';
import {
    initShell, getActivity, setLiveBadge, bindMenu, initWindowModes,
    startAutoHideWatch, stopAutoHideWatch, toggleManualCompact, isAutoHideEnabled, setAutoHideEnabled,
} from './ui-shell.js';

const { invoke, Channel } = window.__TAURI__.core;
const { getCurrentWindow } = window.__TAURI__.window;

// Static fallback for Microsoft v2 voices when the live list endpoint is unreachable.
const MS_VOICE_FALLBACK = [
    { short_name: 'vi-VN-HoaiMyNeural', friendly_name: 'HoaiMy', gender: 'Female', locale: 'vi-VN' },
    { short_name: 'vi-VN-NamMinhNeural', friendly_name: 'NamMinh', gender: 'Male', locale: 'vi-VN' },
    { short_name: 'en-US-JennyNeural', friendly_name: 'Jenny', gender: 'Female', locale: 'en-US' },
    { short_name: 'en-US-GuyNeural', friendly_name: 'Guy', gender: 'Male', locale: 'en-US' },
];

class App {
    constructor() {
        this.isRunning = false;
        this.isStarting = false; // Guard against re-entry
        this._startGeneration = 0;
        this._pendingLiveResume = null;
        this._resumeUsed = false;
        this._connectedSince = null;
        this.currentSource = 'system'; // 'system' | 'microphone' | 'both'
        this.translationMode = 'soniox';
        this.transcriptUI = null;
        this.appWindow = getCurrentWindow();
        this.localPipelineChannel = null;
        this.localPipelineReady = false;
        this.recordingStartTime = null;
        this.sessionStartTime = null;  // Session start timestamp (new Date())
        this.sessionSourceLang = 'auto';
        this.sessionTargetLang = 'vi';
        this.sessionMode = 'one_way';
        this.ttsEnabled = false;  // TTS runtime toggle
        this.isPinned = true;     // Always-on-top state
        this.isCompact = false;   // Compact mode (hide control bar)
        this._navigationVersion = 0;
        this._closing = false;    // Guard so the exit flush runs exactly once
        this.diagnostics = null;
        this._activeToast = null;
        this._pendingToast = null;
    }

    async init() {
        this.diagnostics = new DiagnosticLogger({ invoke, getSettings: () => settingsManager.get(), context: () => ({
            engine: this.translationMode, generation: this._startGeneration, source: this.currentSource,
        }) });
        // Persist the occurrence without serializing arbitrary exception/rejection payloads.
        for (const event of ['error', 'unhandledrejection']) {
            window.addEventListener?.(event, () => {
                void this.diagnostics.record('error', { reason: 'unknown' });
            });
        }
        // Load settings
        await settingsManager.load();

        // Init transcript UI
        const transcriptContainer = document.getElementById('transcript-content');
        this.transcriptUI = new TranscriptUI(transcriptContainer);
        await this._initDesktopSubtitles();

        // Init session store — one session file lives across many Start/Pause
        // cycles; it autosaves while recording and finalizes on Stop or app close.
        const initSettings = settingsManager.get();
        sessionStore.init({
            engine: initSettings.translation_mode || 'soniox',
            sourceLang: initSettings.source_language || 'auto',
            targetLang: initSettings.target_language || 'vi',
        });

        // Check platform — hide Local MLX on non-Apple-Silicon
        await this._checkPlatformSupport();

        this.qwenSettingsUI = new QwenSettingsUI({ invoke,
            onError: (message) => this._showToast(String(message), 'error') });
        this.qwenSettingsUI.init();
        this.qwenSettingsUI.apply(initSettings);
        this.qwenAudioControls = new QwenAudioControls({
            getSettings: () => settingsManager.get(),
            saveSettings: patch => settingsManager.save(patch),
            applyMix: mix => this.qwenCall?.setMix(mix),
            onError: message => this._showToast(message, 'error'),
        });
        this.qwenAudioControls.init();
        try { await invoke('recover_system_audio_route'); }
        catch (error) { this._showToast(`恢复系统音频设备失败：${error}`, 'error'); }

        // Apply saved settings to UI
        this._applySettings(settingsManager.get());

        // Bind event listeners
        this._bindEvents();

        // Flush the session on every close route (window ✕, Cmd+Q, Dock quit).
        await this._bindCloseHooks();

        // Bind keyboard shortcuts
        this._bindKeyboardShortcuts();

        // Subscribe to settings changes
        settingsManager.onChange((settings) => this._applySettings(settings));

        // Init audio player for TTS
        audioPlayer.init();

        // Read mode (in-overlay TTS reader). 'live' = capture→translate→speak; 'read' =
        // paste text → read aloud. Default live. Reader is built lazily on Play.
        this._readMode = 'live';
        this._reader = null;
        this._initReadMode();
        this._initAudioFileTranslation();

        // Wire TTS audio callbacks for every provider (single source of registration
        // so a new provider can never be silently left unwired).
        this._allTTS = [elevenLabsTTS, edgeTTSRust, googleTTS, microsoftTTS, googleFreeTTS, tiktokTTS, localTTS];
        for (const tts of this._allTTS) {
            tts.onAudioChunk = (base64Audio, isFinal) => {
                audioPlayer.enqueue(base64Audio);
            };
            tts.onError = (error) => {
                console.error('[TTS]', error);
                this._showToast(error, 'error');
            };
        }

        // Window position restore disabled — causes issues on Retina displays
        // await this._restoreWindowPosition();

        // Window modes: overlay ↔ expanded (⤢), restores last mode + sizes
        initWindowModes(this.appWindow);

        // Check for updates (non-blocking)
        this._initAboutTab();
        this._checkForUpdates();

        // Prime the engine-specific controls for their first Settings visit.
        this._updateModeUI(settingsManager.get().translation_mode || 'soniox');

        // Show engine picker on first launch
        this._maybeShowEnginePicker();

        this._updateStartButton();
    }

    async _checkPlatformSupport() {
        try {
            // Apple Silicon detection must be Rosetta-proof: the x64 build on an
            // ARM Mac reports arch "x86_64" but is_arm_hardware asks the real CPU.
            // MLX runs as a native-ARM Python subprocess, so it works even when
            // the app binary itself is x64-under-Rosetta.
            const arch = await invoke('get_platform_info');
            const info = JSON.parse(arch);
            this._platformOs = info.os; // 'macos' | 'windows' | 'linux'
            this.isAppleSilicon = info.os === 'macos' && (info.is_arm_hardware === true || info.arch === 'aarch64');
        } catch {
            // Fallback: check via navigator
            this._platformOs = navigator.userAgent.includes('Mac OS X') ? 'macos'
                : navigator.userAgent.includes('Windows') ? 'windows' : 'linux';
            this.isAppleSilicon = navigator.platform === 'MacIntel' &&
                navigator.userAgent.includes('Mac OS X');
        }

        if (!this.isAppleSilicon) {
            // Keep Local MLX SELECTABLE — don't hard-block. We highlight a warning
            // when the user picks it (see _updateModeUI) and stop them at Start
            // (see start()) so they can't crash into an unsupported runtime.
            // Local TTS is CPU-based and unaffected; only the MLX engine needs
            // macOS Apple Silicon.
            const select = document.getElementById('select-translation-mode');
            const localOption = select?.querySelector('option[value="local"]');
            if (localOption) {
                // Platform-accurate label: Mac Intel needs Apple Silicon;
                // Windows/Linux aren't supported at all.
                const reason = this._platformOs === 'macos'
                    ? ' — 需要 Apple Silicon 芯片'
                    : ' — 仅支持 Apple Silicon Mac';
                localOption.textContent += reason;
            }

            // A copied profile is never rewritten merely by launching Studio.
            const button = document.querySelector('[data-engine-class="local"]');
            if (button) button.hidden = true;
        }
    }

    // ─── Event Binding ──────────────────────────────────────

    _bindEvents() {
        // Settings button
        document.getElementById('btn-settings').addEventListener('click', () => {
            this._showView('settings');
        });

        // Back from settings
        document.getElementById('btn-back').addEventListener('click', () => {
            this._showView('overlay');
        });

        // Back from session viewer to session list
        document.getElementById('btn-session-back-to-list').addEventListener('click', () => {
            document.getElementById('sessions-list-panel').style.display = '';
            document.getElementById('session-viewer').style.display = 'none';
        });

        // Copy session content
        document.getElementById('btn-session-copy').addEventListener('click', async () => {
            const content = document.getElementById('session-viewer-content')?.textContent || '';
            if (content) {
                await navigator.clipboard.writeText(content);
                this._showToast('已复制到剪贴板', 'success');
            }
        });

        // Session search box (debounced)
        document.getElementById('read-input').addEventListener('input', event => {
            const count = Array.from(event.target.value).length;
            document.getElementById('read-count').textContent = count.toLocaleString() + ' 字符';
        });
        const searchInput = document.getElementById('input-session-search');
        if (searchInput) {
            let t;
            searchInput.addEventListener('input', (e) => {
                clearTimeout(t);
                const q = e.target.value;
                t = setTimeout(() => this._showSessions(q), 200);
            });
        }

        // Edit session title (inline prompt)
        document.getElementById('btn-session-edit-title')?.addEventListener('click', async () => {
            const cur = this._currentViewedSession;
            if (!cur || cur.isLegacy) {
                this._showToast('旧版记录不支持重命名', 'error');
                return;
            }
            const titleEl = document.getElementById('session-viewer-title');
            const oldTitle = titleEl?.textContent || '';
            const newTitle = prompt('重命名记录：', oldTitle);
            if (newTitle == null || newTitle === oldTitle) return;
            try {
                await invoke('update_session_title', { id: cur.id, title: newTitle });
                if (titleEl) titleEl.textContent = newTitle;
                this._showToast('已重命名', 'success');
            } catch (err) {
                this._showToast(`重命名失败：${err}`, 'error');
            }
        });

        // Export session
        document.getElementById('btn-session-export-srt')?.addEventListener('click', () => this._exportCurrentSession('srt'));
        document.getElementById('btn-session-export-txt')?.addEventListener('click', () => this._exportCurrentSession('txt'));

        // Close button (overlay) — flows through the onCloseRequested hook,
        // which flushes the session before the app exits.
        document.getElementById('btn-close').addEventListener('click', async () => {
            await this._saveWindowPosition();
            await this.appWindow.close();
        });

        document.getElementById('btn-minimize').addEventListener('click', () => this.appWindow.minimize());
        if (this._platformOs !== 'macos') {
            document.querySelectorAll('.shortcut-table kbd').forEach(key => {
                key.textContent = key.textContent.replace('⌘', 'Ctrl + ').replace('↩', 'Enter');
            });
        }
        this._clock = new SessionClock(document.getElementById('live-duration'));
        document.getElementById('btn-show-tools').addEventListener('click', () => this._toggleCompact());
        const openTranslation = () => this._showView('settings');
        for (const id of ['btn-engine-settings', 'btn-call-devices', 'engine-picker']) {
            document.getElementById(id).addEventListener('click', openTranslation);
        }
        document.getElementById('btn-display-settings').addEventListener('click', () => {
            this._moreMenu.close();
            this._showView('settings', 'tab-display');
        });
        this._engineMenu = bindMenu('btn-engine', 'engine-options');
        this._languageMenu = bindMenu('btn-languages', 'language-options');
        bindLanguages({
            getSettings: () => settingsManager.get(),
            menu: this._languageMenu, openSettings: openTranslation,
            apply: patch => this._saveQuickSettings(patch, '语言'),
        });

        // Pin/Unpin button
        document.getElementById('btn-pin').addEventListener('click', () => {
            this._togglePin();
        });

        // Compact mode button
        document.getElementById('btn-compact').addEventListener('click', () => {
            this._toggleCompact();
        });

        for (const [id, mode] of [['btn-bilingual-subtitles', 'single'], ['btn-translation-only', 'translation'], ['btn-view-mode', 'dual']]) {
            document.getElementById(id).addEventListener('click', () => this._chooseSubtitleMode(mode));
        }
        document.getElementById('check-show-original')?.addEventListener('change', (event) => {
            void this._setShowOriginal(event.target.checked);
        });
        this._bindDesktopSubtitleControls();

        // Font size quick controls
        document.getElementById('btn-font-up').addEventListener('click', () => this._adjustFontSize(4));
        document.getElementById('btn-font-down').addEventListener('click', () => this._adjustFontSize(-4));

        // Color dot controls
        document.querySelectorAll('.color-dot').forEach(dot => {
            dot.addEventListener('click', () => {
                document.querySelectorAll('.color-dot').forEach(d => d.classList.remove('active'));
                dot.classList.add('active');
                const color = dot.dataset.color;
                this.transcriptUI.configure({ fontColor: color });
            });
        });

        document.getElementById('btn-start').addEventListener('click', () => this._toggleLive());
        document.getElementById('btn-end').addEventListener('click', () => this._toggleLive(true));
        document.getElementById('btn-pause').addEventListener('click', () => {
            if (this.isRunning) this.pause().catch(err => this._showToast(String(err), 'error'));
        });

        // Source buttons
        // Audio source dropdown (⌘1/2/3 still switch via _setSource)
        document.getElementById('select-audio-source')?.addEventListener('change', (e) => {
            this._setSource(e.target.value);
        });

        // Clear button — clears display only (auto-save happens on stop)
        document.getElementById('btn-clear').addEventListener('click', async () => {
            this.transcriptUI.clear();
            if (this.isRunning) this.transcriptUI.showListening();
        });

        // Copy transcript button
        document.getElementById('btn-copy').addEventListener('click', async () => {
            const text = this.transcriptUI.getPlainText();
            if (text) {
                try {
                    await navigator.clipboard.writeText(text);
                    this._showToast('已复制到剪贴板', 'success');
                } catch { this._showToast('无法访问剪贴板，请选择字幕后手动复制。', 'error'); }
            } else {
                this._showToast('没有可复制的内容', 'info');
            }
        });

        // Open saved transcripts folder (kept for Finder access)
        document.getElementById('btn-open-transcripts').addEventListener('click', async () => {
            try {
                await invoke('open_transcript_dir');
            } catch (err) {
                this._showToast('打开文件夹失败：' + err, 'error');
            }
        });

        // Settings form elements
        this._bindSettingsForm();

        // Toggle API key visibility
        document.getElementById('btn-toggle-key').addEventListener('click', () => {
            const input = document.getElementById('input-api-key');
            input.type = input.type === 'password' ? 'text' : 'password';
        });

        document.getElementById('btn-toggle-openai-key')?.addEventListener('click', () => {
            const input = document.getElementById('input-openai-key');
            if (input) input.type = input.type === 'password' ? 'text' : 'password';
        });
        document.getElementById('btn-toggle-qwen-key')?.addEventListener('click', () => {
            const input = document.getElementById('input-qwen-key');
            input.type = input.type === 'password' ? 'text' : 'password';
        });
        document.getElementById('link-qwen')?.addEventListener('click', (event) => {
            event.preventDefault();
            window.__TAURI__.opener.openUrl('https://bailian.console.aliyun.com/');
        });

        document.getElementById('link-openai')?.addEventListener('click', (e) => {
            e.preventDefault();
            window.__TAURI__.opener.openUrl('https://platform.openai.com/api-keys');
        });

        // Inline key format validation + engine-option enable/disable
        const sonioxInput = document.getElementById('input-api-key');
        const openaiInput = document.getElementById('input-openai-key');
        sonioxInput?.addEventListener('input', () => this._refreshKeyStatus());
        openaiInput?.addEventListener('input', () => this._refreshKeyStatus());

        // Test-connection buttons
        document.getElementById('btn-test-soniox')?.addEventListener('click', () => this._testConnection('soniox'));
        document.getElementById('btn-test-openai')?.addEventListener('click', () => this._testConnection('openai'));

        // Translation mode toggle
        document.getElementById('select-translation-mode').addEventListener('change', (e) => {
            this._updateModeUI(e.target.value);
        });

        document.querySelectorAll('#engine-pill .engine-pill-btn').forEach(button => {
            button.addEventListener('click', () => {
                this._engineMenu.close();
                this._selectEngineClass(button.dataset.engineClass);
            });
        });

        // Translation type toggle (one-way / two-way)
        document.getElementById('select-translation-type')?.addEventListener('change', (e) => {
            this._updateTranslationTypeUI(e.target.value);
        });

        // Soniox link
        document.getElementById('link-soniox').addEventListener('click', (e) => {
            e.preventDefault();
            window.__TAURI__.opener.openUrl('https://console.soniox.com/signup/');
        });

        // Save settings — both top and bottom buttons
        document.getElementById('btn-save-settings').addEventListener('click', () => {
            this._saveSettingsFromForm();
        });
        document.getElementById('btn-save-settings-top')?.addEventListener('click', () => {
            this._saveSettingsFromForm();
        });

        // Slider live updates
        document.getElementById('range-opacity').addEventListener('input', (e) => {
            document.getElementById('opacity-value').textContent = `${e.target.value}%`;
        });

        document.getElementById('range-font-size').addEventListener('input', (e) => {
            document.getElementById('font-size-value').textContent = `${e.target.value}px`;
        });

        document.getElementById('range-max-lines').addEventListener('input', (e) => {
            document.getElementById('max-lines-value').textContent = e.target.value;
        });

        document.getElementById('range-endpoint-delay')?.addEventListener('input', (e) => {
            document.getElementById('endpoint-delay-value').textContent = `${(e.target.value / 1000).toFixed(1)}s`;
        });

        // Toggle ElevenLabs API key visibility
        document.getElementById('btn-toggle-elevenlabs-key')?.addEventListener('click', () => {
            const input = document.getElementById('input-elevenlabs-key');
            input.type = input.type === 'password' ? 'text' : 'password';
        });

        document.getElementById('btn-toggle-google-key')?.addEventListener('click', () => {
            const input = document.getElementById('input-google-tts-key');
            input.type = input.type === 'password' ? 'text' : 'password';
        });

        document.getElementById('btn-toggle-google-free-key')?.addEventListener('click', () => {
            const input = document.getElementById('input-google-free-key');
            input.type = input.type === 'password' ? 'text' : 'password';
        });

        document.querySelectorAll('.settings-card').forEach(button => {
            button.addEventListener('click', () => this._showSettingsScreen(button.dataset.screen));
        });

        // TTS provider toggle — show/hide relevant settings panels
        document.getElementById('select-tts-provider')?.addEventListener('change', (e) => {
            this._updateTTSProviderUI(e.target.value);
        });

        // Edge TTS speed slider
        document.getElementById('range-edge-speed')?.addEventListener('input', (e) => {
            const label = document.getElementById('edge-speed-value');
            const v = parseInt(e.target.value);
            if (label) label.textContent = (v >= 0 ? '+' : '') + v + '%';
        });

        document.getElementById('range-google-speed')?.addEventListener('input', (e) => {
            const label = document.getElementById('google-speed-value');
            if (label) label.textContent = parseFloat(e.target.value).toFixed(1) + 'x';
        });

        // Microsoft v2 speed slider
        document.getElementById('range-microsoft-speed')?.addEventListener('input', (e) => {
            const label = document.getElementById('microsoft-speed-value');
            const v = parseInt(e.target.value);
            if (label) label.textContent = (v >= 0 ? '+' : '') + v + '%';
        });

        // Microsoft v2 language filter — re-fill the voice dropdown for the chosen language
        document.getElementById('select-microsoft-lang')?.addEventListener('change', (e) => {
            this._fillMicrosoftVoices(e.target.value);
        });

        // Local offline: language filter re-renders the voice list
        document.getElementById('select-local-lang')?.addEventListener('change', (e) => {
            this._fillLocalVoices(e.target.value);
        });

        // Local offline: speed slider (0.5x–2.0x)
        document.getElementById('range-local-speed')?.addEventListener('input', (e) => {
            const label = document.getElementById('local-speed-value');
            if (label) label.textContent = parseFloat(e.target.value).toFixed(1) + 'x';
        });

        // Google-free / TikTok: client-side speed sliders (0.5x–2.0x)
        document.getElementById('range-google-free-speed')?.addEventListener('input', (e) => {
            const label = document.getElementById('google-free-speed-value');
            if (label) label.textContent = parseFloat(e.target.value).toFixed(1) + 'x';
        });
        document.getElementById('range-tiktok-speed')?.addEventListener('input', (e) => {
            const label = document.getElementById('tiktok-speed-value');
            if (label) label.textContent = parseFloat(e.target.value).toFixed(1) + 'x';
        });

        // Local offline: change model storage folder
        document.getElementById('btn-local-change-dir')?.addEventListener('click', () => {
            this._maybePickModelsDir();
        });

        // Local offline: reset model folder back to the default app location
        document.getElementById('btn-local-reset-dir')?.addEventListener('click', () => {
            this._resetModelsDir();
        });

        // TikTok: paste a "Copy as cURL" and auto-extract the sessionid cookie into the field
        document.getElementById('input-tiktok-curl')?.addEventListener('input', (e) => {
            const m = e.target.value.match(/sessionid=([^;"'\s\\]+)/i);
            const sidInput = document.getElementById('input-tiktok-session');
            if (m && m[1] && sidInput && sidInput.value !== m[1]) {
                sidInput.value = m[1];
                this._showToast('已从 cURL 提取 sessionid ✓', 'success');
            }
        });

        // Add translation term row
        document.getElementById('btn-add-term')?.addEventListener('click', () => {
            this._addTermRow('', '');
        });

        // Add general context row
        document.getElementById('btn-add-general')?.addEventListener('click', () => {
            this._addGeneralRow('', '');
        });

        // TTS toggle button in overlay
        document.getElementById('btn-tts').addEventListener('click', () => {
            this._toggleTTS();
        });

        // Wire Soniox callbacks. Soniox emits original + translation as
        // separate finals; we FIFO-pair them into the session store so each
        // saved segment has both source and target text.
        this._sonioxOriginalQueue = [];
        sonioxClient.onOriginal = (text, speaker, language) => {
            this.transcriptUI.addOriginal(text, speaker, language);
            this._sonioxOriginalQueue.push(text);
        };

        sonioxClient.onTranslation = (text) => {
            this.transcriptUI.addTranslation(text);
            const src = this._sonioxOriginalQueue.shift() || '';
            sessionStore.addSegment(src, text);
            this._speakIfEnabled(text);
        };

        sonioxClient.onProvisional = (text, speaker, language) => {
            if (text) {
                this.transcriptUI.setProvisional(text, speaker, language);
            } else {
                this.transcriptUI.clearProvisional();
            }
        };

        sonioxClient.onStatusChange = (status) => {
            this._updateStatus(status);
        };

        sonioxClient.onError = (error) => {
            this._showToast(error, 'error');
        };
        sonioxClient.onFatalError = (error) => {
            if (this.translationMode === 'soniox' && this.isRunning) this._failLiveSession(error, false);
        };

        sonioxClient.onConfidence = (avgConfidence) => {
            this.transcriptUI.setConfidence(avgConfidence);
        };
    }

    _bindSettingsForm() {
        // The failure can occur while this form is already open.
        document.getElementById('settings-view')?.addEventListener('change', () => this._interruptLiveResume());
    }

    // ─── Keyboard Shortcuts ─────────────────────────────────

    async _toggleLive(endPaused = false) {
        if (this._interruptLiveResume()) return;
        if (this._isEnding || this._pausePromise || this._sourceSwitching || this._engineSwitchPromise
            || this._quickSave || this._closing || (this.isStarting && !this.isRunning)) return;
        const ending = this.isRunning || endPaused;
        try {
            if (ending) {
                this._isEnding = true;
                this._updateStartButton();
                await this.stopSession();
            } else {
                this.isStarting = true;
                await this.start();
            }
        } catch (error) {
            if (this.isRunning) await this.pause().catch(() => {});
            this._showToast(String(error.message || error), 'error');
            this._updateStatus('error');
        } finally {
            if (ending) this._isEnding = false;
            else this.isStarting = false;
            this._updateStartButton();
        }
    }

    _bindKeyboardShortcuts() {
        document.addEventListener('keydown', e => {
            if (e.isComposing || e.repeat || document.querySelector('dialog[open]')) return;
            const visible = id => document.getElementById(id)?.style.display === '';
            const settingsOpen = !!document.querySelector('#settings-view.active');
            if (document.getElementById('setup-modal')?.style.display === 'flex') return;
            if (visible('shortcut-sheet')) {
                if (e.key === 'Escape') this._toggleShortcutSheet(false);
                return;
            }
            if (e.key === 'Escape') {
                if (settingsOpen) this._showView('overlay');
                else if (this.isCompact) this._toggleCompact();
                return;
            }
            if (settingsOpen || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
            if (e.key === '?' && !e.metaKey && !e.ctrlKey) {
                e.preventDefault();
                this._toggleShortcutSheet(true);
                return;
            }
            if (!e.metaKey && !e.ctrlKey) return;
            const key = e.key.toLowerCase();
            const actions = {
                ',': () => this._showView('settings'),
                m: () => this.appWindow.minimize(),
                p: () => this._togglePin(),
            };
            if (getActivity() === 'live') Object.assign(actions, {
                enter: () => this._toggleLive(),
                '1': () => this._setSource('system'),
                '2': () => this._setSource('microphone'),
                '3': () => this._setSource('both'),
                t: () => this._toggleTTS(),
                d: () => this._toggleCompact(),
            });
            if (Object.hasOwn(actions, key)) {
                e.preventDefault();
                actions[key]();
            }
        });
    }

    _showView(view, screen = 'tab-translation') {
        if (this._savingSettings) return;
        if (view === 'settings' && (this._engineSwitchPromise || this._quickSave || this._sourceSwitching)) {
            this._showToast('正在保存翻译设置，请稍等。', 'info');
            return;
        }
        this._navigationVersion++;
        const settings = view === 'settings';
        const settingsView = document.getElementById('settings-view');
        if (settings) {
            this._interruptLiveResume();
            this.audioFileUI?.onLeave();
            this._languageMenu?.close();
            this._engineMenu?.close();
            this._moreMenu?.close();
            if (getActivity() === 'read') this._stopRead();
        } else {
            this.qwenSettingsUI?.glossaryImporter?.reset();
        }
        document.getElementById('overlay-view').classList.toggle('active', !settings);
        settingsView.classList.toggle('active', settings);
        this._fileSettings = settings && screen === 'audio-file';
        settingsView.classList.toggle('file-only', this._fileSettings);
        if (settings) {
            document.getElementById('settings-title').textContent = this._fileSettings ? '音频翻译 · 百炼与词典' : '设置';
            this._populateSettingsForm();
            if (this._fileSettings) this._updateModeUI('qwen');
            this._showSettingsScreen(this._fileSettings ? 'tab-translation' : screen);
        } else if (getActivity() === 'read') {
            this._populateReadQuickPick();
            this._showReadCapabilityHint();
        }
    }

    _showSettingsScreen(id) {
        document.querySelectorAll('.settings-tab-content').forEach(panel => {
            panel.classList.toggle('active', panel.id === id);
        });
        document.querySelectorAll('.settings-card').forEach(button => {
            const active = button.dataset.screen === id;
            button.classList.toggle('active', active);
            button.setAttribute('aria-current', active ? 'page' : 'false');
        });
        document.querySelector('.settings-body')?.scrollTo(0, 0);
    }

    // These controls are committed together. Desktop subtitles and local model management
    // use their own immediate-save handlers and must not be copied back over newer edits.
    static settingsInputs = {
        soniox_api_key: 'input-api-key', openai_api_key: 'input-openai-key',
        translation_mode: 'select-translation-mode', translation_type: 'select-translation-type',
        source_language: 'select-source-lang', target_language: 'select-target-lang',
        language_a: 'select-lang-a', language_b: 'select-lang-b',
        tts_provider: 'select-tts-provider', tts_voice_id: 'select-tts-voice',
        elevenlabs_api_key: 'input-elevenlabs-key', edge_tts_voice: 'select-edge-voice',
        microsoft_v2_voice: 'select-microsoft-voice', google_tts_voice: 'select-google-voice',
        google_tts_api_key: 'input-google-tts-key', google_free_voice: 'select-google-free-voice',
        google_free_api_key: 'input-google-free-key', tiktok_voice: 'select-tiktok-voice',
        tiktok_session_id: 'input-tiktok-session',
    };

    static settingsSliders = {
        endpoint_delay: 'endpoint-delay', overlay_opacity: 'opacity', font_size: 'font-size',
        max_lines: 'max-lines', edge_tts_speed: 'edge-speed', google_tts_speed: 'google-speed',
        microsoft_v2_speed: 'microsoft-speed', google_free_speed: 'google-free-speed',
        tiktok_speed: 'tiktok-speed', local_tts_speed: 'local-speed',
    };

    _populateSettingsForm() {
        const s = settingsManager.get();
        const run = this.qwenCall?.run;
        // The current system default may be the virtual cable while a managed call is active.
        const routedSettings = run?.routeId && !run.closing && run.settings.qwen_manage_system_devices !== false
            ? { ...s, qwen_microphone_device: run.settings.qwen_microphone_device,
                qwen_system_device: run.settings.qwen_system_device }
            : s;
        this.qwenSettingsUI.apply(routedSettings);

        const keyInput = document.getElementById('input-qwen-key');
        keyInput.type = 'password';
        keyInput.value = s.qwen_api_key || '';
        if (this._fileSettings) {
            this._settingsBaseline = this._readSettingsForm();
            return;
        }

        const mode = s.translation_mode || 'soniox';
        // Reopen the form with the full list, even after cancelling a filtered draft.
        for (const [id, options] of Object.entries(this._languageLists || {})) {
            document.getElementById(id).innerHTML = options;
        }
        for (const [key, id] of Object.entries(App.settingsInputs)) {
            const input = document.getElementById(id);
            if (!input) continue;
            if (key.endsWith('_api_key') || key === 'tiktok_session_id') input.type = 'password';
            input.value = s[key] ?? '';
        }
        this._updateModeUI(mode);
        this._refreshKeyStatus();
        document.getElementById('check-strict-lang').checked = s.language_hints_strict === true;
        for (const radio of document.querySelectorAll('input[name="audio-source"]')) {
            radio.checked = radio.value === (s.audio_source || 'system');
        }
        document.getElementById('check-show-original').checked = s.show_original !== false;

        for (const [key, suffix] of Object.entries(App.settingsSliders)) {
            const slider = document.getElementById('range-' + suffix);
            if (!slider) continue;
            if (s[key] != null) slider.value = key === 'overlay_opacity' ? Math.round(s[key] * 100) : s[key];
            const value = Number(slider.value);
            const label = document.getElementById(suffix + '-value');
            if (!label) continue;
            if (key === 'overlay_opacity') label.textContent = value + '%';
            else if (key === 'endpoint_delay') label.textContent = (value / 1000).toFixed(1) + 's';
            else if (key === 'font_size') label.textContent = value + 'px';
            else if (key === 'max_lines') label.textContent = String(value);
            else if (key === 'edge_tts_speed' || key === 'microsoft_v2_speed') {
                label.textContent = (value >= 0 ? '+' : '') + value + '%';
            } else label.textContent = value.toFixed(1) + 'x';
        }

        const ctx = s.custom_context;
        document.getElementById('context-general-list')?.replaceChildren();
        for (const entry of ctx?.general || []) this._addGeneralRow(entry.key, entry.value);
        document.getElementById('input-context-terms').value = (ctx?.terms || []).join('\n');
        document.getElementById('input-context-text').value = ctx?.text || '';
        document.getElementById('translation-terms-list')?.replaceChildren();
        for (const term of ctx?.translation_terms || []) this._addTermRow(term.source, term.target);

        // A late voice-catalog response can change selection without the user editing it.
        this._microsoftVoiceEdited = false;
        for (const id of ['select-microsoft-lang', 'select-local-lang']) {
            const input = document.getElementById(id);
            if (input) delete input.dataset.init;
        }
        for (const id of ['select-microsoft-voice', 'select-microsoft-lang']) {
            const input = document.getElementById(id);
            if (input) input.onchange = () => { this._microsoftVoiceEdited = true; };
        }
        const pasted = document.getElementById('input-tiktok-curl');
        if (pasted) pasted.value = '';
        this._updateTTSProviderUI(s.tts_provider || 'edge');
        // Compare against what was rendered, not the profile. Selects may lack legacy
        // options and range inputs can round or clamp values on assignment.
        this._settingsBaseline = this._readSettingsForm();
        this._settingsBaseline.microsoft_v2_voice = s.microsoft_v2_voice;
    }

    _readCustomContext() {
        const general = [];
        document.querySelectorAll('#context-general-list .general-row').forEach(row => {
            const key = row.querySelector('.general-key')?.value.trim();
            const value = row.querySelector('.general-value')?.value.trim();
            if (key && value) general.push({ key, value });
        });
        const terms = document.getElementById('input-context-terms').value.split('\n').map(t => t.trim()).filter(Boolean);
        const text = document.getElementById('input-context-text').value.trim();
        const translation_terms = [];
        document.querySelectorAll('#translation-terms-list .term-row').forEach(row => {
            const source = row.querySelector('.term-source')?.value.trim();
            const target = row.querySelector('.term-target')?.value.trim();
            if (source && target) translation_terms.push({ source, target });
        });
        const domain = settingsManager.get().custom_context?.domain;
        if (!domain && !general.length && !terms.length && !text && !translation_terms.length) return null;
        return { domain, general, terms, text: text || null, translation_terms };
    }

    _readSettingsForm() {
        const draft = {
            qwen_api_key: document.getElementById('input-qwen-key').value.trim(),
            ...this.qwenSettingsUI.read({ validateConnection: false, fileOnly: this._fileSettings }),
        };
        if (this._fileSettings) return draft;

        for (const [key, id] of Object.entries(App.settingsInputs)) {
            const input = document.getElementById(id);
            if (!input || (key === 'microsoft_v2_voice' && !this._microsoftVoiceEdited)) continue;
            if (id.startsWith('select-') && !input.value) continue;
            draft[key] = input.value.trim();
        }
        for (const [key, suffix] of Object.entries(App.settingsSliders)) {
            const slider = document.getElementById('range-' + suffix);
            if (!slider || slider.value === '') continue;
            const value = Number(slider.value);
            draft[key] = key === 'overlay_opacity' ? value / 100 : value;
        }
        draft.audio_source = document.querySelector('input[name="audio-source"]:checked')?.value || 'system';
        draft.language_hints_strict = document.getElementById('check-strict-lang').checked;
        draft.custom_context = this._readCustomContext();
        return draft;
    }

    _settingsPatch() {
        const draft = this._readSettingsForm();
        const current = settingsManager.get();
        const patch = {};
        for (const [key, value] of Object.entries(draft)) {
            if (JSON.stringify(value) === JSON.stringify(this._settingsBaseline?.[key])) continue;
            patch[key] = value;
        }

        const qwenChanged = Object.keys(patch).some(key => key.startsWith('qwen_'));
        if (this._fileSettings) {
            if (qwenChanged) {
                if (!draft.qwen_api_key) throw new Error('请填写 Qwen（百炼）API 密钥。');
                this.qwenSettingsUI.read({ fileOnly: true });
            }
            return patch;
        }

        if (draft.translation_mode === 'qwen' && (qwenChanged || patch.translation_mode)) {
            const call = this.qwenSettingsUI.read();
            const run = this.qwenCall?.run;
            if (run?.routeId && !run.closing && run.settings.qwen_manage_system_devices !== false) {
                for (const key of ['qwen_microphone_device', 'qwen_system_device']) {
                    if (call[key] !== current[key]) patch[key] = call[key];
                }
            }
        }
        const selectedEngine = patch.translation_mode || patch[draft.translation_mode + '_api_key'];
        if (selectedEngine && !current.engine_selection_completed) patch.engine_selection_completed = true;
        return patch;
    }

    _affectsLiveCapture(patch) {
        if (this._fileSettings) return false;
        if (patch.translation_mode) return true;
        const mode = settingsManager.get().translation_mode;
        const keys = Object.keys(patch);
        if (mode === 'qwen') return keys.some(key => key.startsWith('qwen_'));
        const fields = ['source_language', 'target_language', 'audio_source', mode + '_api_key'];
        if (mode === 'soniox') fields.push('translation_type', 'language_a', 'language_b');
        if (mode === 'soniox') fields.push('language_hints_strict', 'endpoint_delay', 'custom_context');
        return keys.some(key => fields.includes(key));
    }

    async _saveSettingsFromForm() {
        if (this._savingSettings) return;
        this._savingSettings = true;
        const controls = ['btn-save-settings', 'btn-save-settings-top', 'btn-back']
            .map(id => document.getElementById(id)).filter(Boolean);
        const view = document.getElementById('settings-view');
        controls.forEach(control => { control.disabled = true; });
        view.inert = true;
        try {
            const patch = this._settingsPatch();
            if (Object.keys(patch).length) {
                const affectsLive = this._affectsLiveCapture(patch);
                if (affectsLive) this._interruptLiveResume();
                const pause = affectsLive && (this.isRunning || this.qwenCall?.run || this._pausePromise);
                if (pause) await this.pause();
                await settingsManager.save(patch);
                if (affectsLive) this._hideEnginePicker();
                this._showToast(pause ? '设置已保存，实时翻译已暂停' : '设置已保存', 'success');
            }
        } catch (err) {
            this._showToast('保存失败：' + (err.message || err), 'error');
            return;
        } finally {
            view.inert = false;
            controls.forEach(control => { control.disabled = false; });
            this._savingSettings = false;
        }
        this._showView('overlay');
    }

    // ─── Apply Settings ────────────────────────────────────

    _applySettings(settings) {
        const previous = this._appliedSettings;
        const changed = key => !previous || previous[key] !== settings[key];
        this._appliedSettings = { ...settings };
        const warning = document.getElementById('settings-warning');
        if (warning) {
            warning.hidden = !settingsManager.loadError;
            warning.textContent = settingsManager.loadError || '';
        }
        this._applySubtitleDisplay(settings);
        this._applyDesktopSubtitleDisplay(settings);
        this.qwenAudioControls?.apply(settings);
        if (changed('overlay_opacity')) {
            document.getElementById('overlay-view').style.setProperty('--overlay-opacity', settings.overlay_opacity ?? 1);
        }
        if (changed('font_size') || changed('max_lines')) {
            this.transcriptUI?.configure({ maxLines: settings.max_lines || 5, fontSize: settings.font_size || 16 });
            document.getElementById('font-size-display').textContent = settings.font_size || 16;
        }
        if (changed('audio_source')) {
            this.currentSource = settings.audio_source || 'system';
            this._updateSourceButtons();
        }
        if (previous && Object.keys(settings).every(key => !changed(key) || isQwenMixSetting(key)
            || key.startsWith('desktop_subtitle_') || ['font_size','max_lines','overlay_opacity','show_original'].includes(key))) return;

        this._renderLiveRoute(settings);
        // Audio and display preferences have independent lifetimes.
        const voiceChanged = Object.keys(settings).some(key => changed(key)
            && /^(?:tts_|edge_tts_|elevenlabs_|microsoft_|google_|tiktok_|local_tts_)/.test(key));
        if (this.ttsEnabled && (voiceChanged || changed('translation_mode') || liveDirection(settings).duplex)) {
            for (const provider of this._allTTS || []) provider.disconnect();
            audioPlayer.stop();
            this.ttsEnabled = false;
        }
        this._updateTTSButton();
    }

    _renderLiveRoute(settings) {
        const mode = settings.translation_mode || 'soniox';
        const qwen = mode === 'qwen';
        const direction = liveDirection(settings);
        this._updatePillState(mode);
        document.getElementById('engine-name').textContent = ENGINES[mode];
        const lang = document.getElementById('live-lang');
        lang.textContent = direction.label;
        lang.title = direction.label;
        document.getElementById('direction-name').textContent = direction.duplex
            ? (qwen ? '双向通话 · 我与对方' : '双向翻译') : '翻译语言';
        document.getElementById('select-audio-source').style.display = qwen ? 'none' : '';
        const devices = document.getElementById('btn-call-devices');
        devices.hidden = !qwen;
        devices.textContent = direction.duplex ? '通话设备' : '会议播放设备';
        document.getElementById('btn-tts').style.display = qwen || mode === 'openai' ? 'none' : '';
        this._updateEmptyState();
    }

    _liveSetupIssue(settings) {
        const mode = settings.translation_mode || 'soniox';
        if (mode === 'local' && !this.isAppleSilicon) return '本地 MLX 仅支持 Apple Silicon Mac，请选择其他引擎。';
        if (mode === 'qwen') {
            try { validateQwenCall(settings); }
            catch (error) { return error.message; }
            return '';
        }
        if (mode !== 'local' && !settings[mode + '_api_key']?.trim()) {
            return '请先在设置中填写 ' + ENGINES[mode] + ' API 密钥。';
        }
        const { source, target, duplex } = liveDirection(settings);
        if (duplex && source === target) return '双向翻译需要选择两种不同的语言。';
        if ((mode === 'openai' && !OPENAI_TARGETS.includes(target))
            || (mode === 'local' && !LOCAL_SOURCES.includes(source))) {
            return '当前引擎不支持所选语言，请重新选择。';
        }
        return '';
    }

    _updateEmptyState() {
        const title = document.getElementById('empty-title');
        const hint = document.getElementById('empty-hint');
        if (!title || !hint) return;
        const paused = !!this.sessionStartTime && !this.isRunning;
        const issue = this.isRunning || paused ? '' : this._liveSetupIssue(settingsManager.get());
        if (!this.isRunning && !paused && (!this._diagnosticStatus || this._diagnosticStatus === 'disconnected')) {
            document.getElementById('status-indicator').classList.toggle('unconfigured', !!issue);
            document.getElementById('status-text').textContent = issue ? '待配置' : '就绪';
        }
        title.textContent = this.isRunning ? '正在聆听' : paused ? '翻译已暂停' : '等待开始翻译';
        hint.textContent = this.isRunning ? '等待语音输入…' : paused ? '继续翻译将保留在同一条记录中'
            : issue || '点击下方「开始翻译」，实时字幕将在这里显示';
    }

    // ─── TTS Control ──────────────────────────────────────

    async _toggleTTS() {
        const settings = settingsManager.get();
        if (settings.translation_mode === 'qwen' || settings.translation_mode === 'openai') return;
        const provider = settings.tts_provider || 'edge';

        // Block TTS in two-way mode to prevent audio feedback loop
        if (liveDirection(settings).duplex) {
            this._showToast('双向模式下已禁用朗读，以避免声音被重复采集', 'error');
            return;
        }

        // Local provider: the selected voice must actually be downloaded (async check).
        // Only gate when turning ON (turning off never needs a model).
        if (provider === 'local' && !this.ttsEnabled) {
            const installed = await this._isLocalVoiceInstalled(settings.local_tts_voice);
            if (!installed) {
                this._showToast('请在「设置 → 语音朗读 → 本地」中下载声音模型', 'error');
                this._showView('settings', 'tab-tts');
                return;
            }
        }

        // Check credentials for providers that require them (free providers need none)
        if (provider === 'elevenlabs' && !settings.elevenlabs_api_key) {
            this._showToast('请在「设置 → 语音朗读」中填写 ElevenLabs API 密钥', 'error');
            this._showView('settings', 'tab-tts');
            return;
        }
        if (provider === 'google' && !settings.google_tts_api_key) {
            this._showToast('请在「设置 → 语音朗读」中填写 Google TTS API 密钥', 'error');
            this._showView('settings', 'tab-tts');
            return;
        }
        if (provider === 'tiktok' && !settings.tiktok_session_id) {
            this._showToast('请在「设置 → 语音朗读」中填写 TikTok sessionid', 'error');
            this._showView('settings', 'tab-tts');
            return;
        }

        this.ttsEnabled = !this.ttsEnabled;
        this._updateTTSButton();

        const tts = this._getActiveTTS();

        if (this.ttsEnabled) {
            this._configureTTS(tts, settings);
            if (this.isRunning) {
                tts.connect();
                audioPlayer.resume();
            }
            const label = {
                edge: 'Edge TTS（免费）',
                microsoft: 'Microsoft v2（免费）',
                'google-free': 'Google TTS（免费）',
                tiktok: 'TikTok TTS（免费）',
                local: '本地离线朗读',
                google: 'Google Chirp 3 HD',
                elevenlabs: 'ElevenLabs',
            }[provider] || provider;
            this._showToast(`已开启译文朗读 🔊（${label}）`, 'success');
        } else {
            tts.disconnect();
            audioPlayer.stop();
            this._showToast('已关闭译文朗读 🔇', 'success');
        }
    }

    _getActiveTTS() {
        const provider = settingsManager.get().tts_provider || 'edge';
        const map = {
            edge: edgeTTSRust,
            microsoft: microsoftTTS,
            'google-free': googleFreeTTS,
            tiktok: tiktokTTS,
            local: localTTS,
            google: googleTTS,
            elevenlabs: elevenLabsTTS,
        };
        const tts = map[provider];
        if (!tts) {
            console.warn(`[TTS] Unknown provider "${provider}", falling back to Edge`);
            return edgeTTSRust;
        }
        return tts;
    }

    _configureTTS(tts, settings) {
        const provider = settings.tts_provider || 'edge';
        // Client-side playback speed ONLY for providers whose endpoint has no rate param
        // (Google-free, TikTok). Others apply speed server-side / in the engine → keep 1.0.
        const clientRate =
            provider === 'google-free' ? (settings.google_free_speed || 1.0) :
            provider === 'tiktok' ? (settings.tiktok_speed || 1.0) : 1.0;
        audioPlayer.setPlaybackRate(clientRate);
        if (provider === 'elevenlabs') {
            tts.configure({
                apiKey: settings.elevenlabs_api_key,
                voiceId: settings.tts_voice_id || '21m00Tcm4TlvDq8ikWAM',
            });
        } else if (provider === 'google') {
            const voice = settings.google_tts_voice || 'vi-VN-Chirp3-HD-Aoede';
            const langCode = voice.replace(/-Chirp3.*/, '');
            tts.configure({
                apiKey: settings.google_tts_api_key,
                voice: voice,
                languageCode: langCode,
                speakingRate: settings.google_tts_speed || 1.0,
            });
        } else if (provider === 'microsoft') {
            tts.configure({
                voice: settings.microsoft_v2_voice || 'vi-VN-HoaiMyNeural',
                speed: settings.microsoft_v2_speed !== undefined ? settings.microsoft_v2_speed : 20,
            });
        } else if (provider === 'google-free') {
            tts.configure({
                voice: settings.google_free_voice || 'vi-VN',
                apiKey: settings.google_free_api_key || '',
            });
        } else if (provider === 'tiktok') {
            tts.configure({
                voice: settings.tiktok_voice || 'BV074_streaming',
                sessionId: settings.tiktok_session_id || '',
            });
        } else if (provider === 'local') {
            tts.configure({
                voice: settings.local_tts_voice || 'vi_VN-vais1000-medium',
                speed: settings.local_tts_speed || 1.0,
            });
        } else {
            tts.configure({
                voice: settings.edge_tts_voice || 'vi-VN-HoaiMyNeural',
                speed: settings.edge_tts_speed !== undefined ? settings.edge_tts_speed : 20,
            });
        }
    }

    _addTermRow(source = '', target = '') {
        const list = document.getElementById('translation-terms-list');
        if (!list) return;
        const row = document.createElement('div');
        row.className = 'term-row';
        row.innerHTML = `<input type="text" class="term-source" value="${this._escAttr(source)}" placeholder="原文术语" />` +
            `<input type="text" class="term-target" value="${this._escAttr(target)}" placeholder="对应译文" />` +
            `<button type="button" class="btn-remove-term" title="删除">×</button>`;
        row.querySelector('.btn-remove-term').addEventListener('click', () => row.remove());
        list.appendChild(row);
    }

    _addGeneralRow(key = '', value = '') {
        const list = document.getElementById('context-general-list');
        if (!list) return;
        const row = document.createElement('div');
        row.className = 'general-row';
        row.innerHTML = `<input type="text" class="general-key" value="${this._escAttr(key)}" placeholder="项目（例如：领域）" />` +
            `<input type="text" class="general-value" value="${this._escAttr(value)}" placeholder="内容（例如：医疗）" />` +
            `<button type="button" class="btn-remove-general" title="删除">×</button>`;
        row.querySelector('.btn-remove-general').addEventListener('click', () => row.remove());
        list.appendChild(row);
    }

    _escAttr(str) {
        return this._esc(str).replace(/"/g, '&quot;');
    }

    _esc(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    _updateTTSProviderUI(provider) {
        // Show only the active provider's settings panel.
        const panels = {
            edge: 'tts-edge-settings',
            microsoft: 'tts-microsoft-settings',
            'google-free': 'tts-google-free-settings',
            tiktok: 'tts-tiktok-settings',
            local: 'tts-local-settings',
            google: 'tts-google-settings',
            elevenlabs: 'tts-elevenlabs-settings',
        };
        for (const [id, elId] of Object.entries(panels)) {
            const el = document.getElementById(elId);
            if (el) el.style.display = provider === id ? '' : 'none';
        }
        // Update hint text
        const hint = document.getElementById('tts-provider-hint');
        if (hint) {
            const hints = {
                edge: '免费自然语音，无需 API 密钥',
                microsoft: '免费 — 提供越南语和英语声音，文本会发送至 Microsoft',
                'google-free': '免费实验服务，可能失效；文本会发送至 Google',
                tiktok: '免费 — 需要 TikTok sessionid，文本会发送至 TikTok',
                local: '免费且完全离线 — 请在下方下载声音模型，文本仅在本机处理',
                google: '自然语音 — 需要 Google Cloud API 密钥（每月 100 万字符免费额度）',
                elevenlabs: '高品质语音 — 需要 ElevenLabs API 密钥',
            };
            hint.textContent = hints[provider] || '';
        }
        // Microsoft v2: populate the full voice list dynamically (fallback stays in HTML).
        if (provider === 'microsoft') this._populateMicrosoftVoices();
        // Local: fetch catalog + install state and render the downloadable voice list.
        if (provider === 'local') this._populateLocalVoices();
    }

    /**
     * Fetch Microsoft's vi+en voice list once (cached), then fill the voice dropdown
     * filtered by the selected Language. The Language dropdown keeps the voice list short
     * (Microsoft has ~50 English voices). Default language follows the saved voice's locale.
     */
    async _populateMicrosoftVoices() {
        const langSel = document.getElementById('select-microsoft-lang');
        const saved = settingsManager.get().microsoft_v2_voice || 'vi-VN-HoaiMyNeural';
        // Initialize the Language dropdown from the saved voice's locale (once).
        if (langSel && !langSel.dataset.init) {
            langSel.value = saved.startsWith('en') ? 'en' : 'vi';
            langSel.dataset.init = 'true';
        }
        if (!this._msVoices) {
            try {
                const voices = await microsoftTTS.listVoices();
                this._msVoices = (Array.isArray(voices) && voices.length) ? voices : MS_VOICE_FALLBACK;
            } catch (err) {
                console.warn('[Microsoft v2] voice list fetch failed, using static fallback:', err);
                this._msVoices = MS_VOICE_FALLBACK;
            }
        }
        this._fillMicrosoftVoices(langSel ? langSel.value : 'vi');
    }

    /** Fill #select-microsoft-voice with cached voices for `lang` ("vi"|"en"), restoring saved. */
    _fillMicrosoftVoices(lang) {
        const select = document.getElementById('select-microsoft-voice');
        if (!select) return;
        const saved = settingsManager.get().microsoft_v2_voice;
        const list = (this._msVoices || MS_VOICE_FALLBACK).filter(v => (v.locale || '').startsWith(lang));
        select.innerHTML = '';
        for (const v of list) {
            const opt = document.createElement('option');
            opt.value = v.short_name;
            opt.textContent = `${v.friendly_name}（${genderName(v.gender)}）`;
            select.appendChild(opt);
        }
        // Keep the saved voice if it belongs to this language, else pick the first.
        if (saved && list.some(v => v.short_name === saved)) select.value = saved;
        else if (select.options.length) select.selectedIndex = 0;
    }

    // ─── Local offline (Piper) voice manager ──────────────

    /** Fetch the catalog + install state once per open, then render the list. */
    async _populateLocalVoices() {
        const langSel = document.getElementById('select-local-lang');
        const saved = settingsManager.get().local_tts_voice || 'vi_VN-vais1000-medium';
        if (langSel && !langSel.dataset.init) {
            langSel.value = saved.startsWith('en') ? 'en' : 'vi';
            langSel.dataset.init = 'true';
        }
        // Show the real resolved models folder (per-OS absolute path) so the user can
        // find the files themselves. Falls back to the raw setting if the query fails.
        const dirInput = document.getElementById('input-local-models-dir');
        if (dirInput) {
            try {
                dirInput.value = await invoke('local_tts_models_dir_path');
            } catch {
                dirInput.value = settingsManager.get().local_tts_models_dir || '应用默认位置';
            }
        }
        await this._refreshLocalVoices();
        this._fillLocalVoices(langSel ? langSel.value : 'vi');
    }

    /** (Re)load the catalog + install state from the backend into a cache. */
    async _refreshLocalVoices() {
        try {
            const list = await invoke('local_tts_list_models');
            this._localVoices = Array.isArray(list) ? list : [];
        } catch (err) {
            console.warn('[Local TTS] list failed:', err);
            this._localVoices = [];
        }
        this._localInstalled = new Set(
            (this._localVoices || []).filter(v => v.installed).map(v => v.id)
        );
    }

    /** True if `id` is currently installed (fresh backend check). */
    async _isLocalVoiceInstalled(id) {
        if (!id) return false;
        await this._refreshLocalVoices();
        return this._localInstalled.has(id);
    }

    /** Render the voice rows for `lang` ("vi"|"en") with download/delete controls. */
    _fillLocalVoices(lang) {
        const container = document.getElementById('local-voice-list');
        if (!container) return;
        const saved = settingsManager.get().local_tts_voice;
        const all = this._localVoices || [];
        // Catalog voices filter by the selected language; imported (local) voices are shown
        // regardless of language (their language is unknown).
        const catalogList = all.filter(v => !v.imported && v.lang === lang);
        const importedList = all.filter(v => v.imported);
        container.innerHTML = '';
        if (!catalogList.length && !importedList.length) {
            container.innerHTML = '<p class="hint">此语言暂无可用声音。</p>';
            return;
        }

        const addRow = (v) => {
            const row = document.createElement('div');
            row.className = 'local-voice-row';
            row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:4px 0;';
            const sizeMb = (v.approxSizeBytes / 1e6).toFixed(0);
            if (v.installed) {
                const checked = saved === v.id ? 'checked' : '';
                row.innerHTML =
                    `<label style="flex:1;display:flex;align-items:center;gap:6px;cursor:pointer;">` +
                    `<input type="radio" name="local-voice" value="${v.id}" ${checked} />` +
                    `<span>${this._esc(voiceDisplayName(v.display))}</span></label>` +
                    `<button type="button" class="icon-btn small btn-local-delete" data-id="${v.id}" title="删除">🗑️</button>`;
            } else {
                row.innerHTML =
                    `<span style="flex:1;color:var(--text-muted,#888);">${this._esc(voiceDisplayName(v.display))} · ${sizeMb} MB</span>` +
                    `<span class="local-progress" data-id="${v.id}" style="min-width:64px;text-align:right;"></span>` +
                    `<button type="button" class="icon-btn small btn-local-download" data-id="${v.id}" title="下载">⬇️</button>`;
            }
            container.appendChild(row);
        };

        catalogList.forEach(addRow);
        if (importedList.length) {
            const hdr = document.createElement('p');
            hdr.className = 'hint';
            hdr.style.cssText = 'margin:8px 0 2px;font-weight:600;';
            hdr.textContent = `本地导入的声音 — ${importedList.length}`;
            container.appendChild(hdr);
            importedList.forEach(addRow);
        }

        container.querySelectorAll('.btn-local-download').forEach(btn =>
            btn.addEventListener('click', () => this._downloadLocalVoice(btn.dataset.id))
        );
        container.querySelectorAll('.btn-local-delete').forEach(btn =>
            btn.addEventListener('click', () => this._deleteLocalVoice(btn.dataset.id))
        );
        container.querySelectorAll('input[name="local-voice"]').forEach(radio =>
            radio.addEventListener('change', () => {
                if (radio.checked) settingsManager.save({ local_tts_voice: radio.value });
            })
        );
    }

    /** Download a voice model with live progress, then re-render as installed. */
    async _downloadLocalVoice(id) {
        // Download straight into the default app models folder — no folder prompt.
        // Users who want a custom location can still set it via the Model folder field.
        const progressEl = document.querySelector(`.local-progress[data-id="${id}"]`);
        const btn = document.querySelector(`.btn-local-download[data-id="${id}"]`);
        if (btn) btn.disabled = true;
        const onProgress = new Channel();
        onProgress.onmessage = (msg) => {
            if (!progressEl) return;
            if (msg.phase === 'downloading' && msg.total > 0) {
                progressEl.textContent = `${Math.floor((msg.received / msg.total) * 100)}%`;
            } else if (msg.phase === 'extracting') {
                progressEl.textContent = '…';
            }
        };
        try {
            await invoke('local_tts_download_model', { id, onProgress });
            this._showToast('声音模型已下载 ✓', 'success');
            await this._refreshLocalVoices();
            this._fillLocalVoices(document.getElementById('select-local-lang')?.value || 'vi');
        } catch (err) {
            this._showToast(`下载失败：${err}`, 'error');
            if (btn) btn.disabled = false;
            if (progressEl) progressEl.textContent = '';
        }
    }

    /** Delete an installed voice (real on-device removal), then re-render. */
    async _deleteLocalVoice(id) {
        try {
            await invoke('local_tts_delete_model', { id });
            this._showToast('声音模型已删除', 'success');
            await this._refreshLocalVoices();
            this._fillLocalVoices(document.getElementById('select-local-lang')?.value || 'vi');
        } catch (err) {
            this._showToast(`删除失败：${err}`, 'error');
        }
    }

    /**
     * Open the folder picker; on pick, persist as models dir and refresh.
     * Returns the chosen path, or null if the user cancelled (so callers can abort),
     * or '' if the picker itself failed.
     */
    async _maybePickModelsDir() {
        try {
            const { open } = window.__TAURI__.dialog;
            const picked = await open({ directory: true, multiple: false, title: 'Choose model folder' });
            if (picked === null || picked === undefined) return null; // cancelled
            const dir = Array.isArray(picked) ? picked[0] : picked;
            await settingsManager.save({ local_tts_models_dir: dir });
            const dirInput = document.getElementById('input-local-models-dir');
            if (dirInput) dirInput.value = dir;
            await this._refreshLocalVoices();
            this._fillLocalVoices(document.getElementById('select-local-lang')?.value || 'vi');
            return dir;
        } catch (err) {
            console.warn('[Local TTS] folder pick failed:', err);
            return '';
        }
    }

    /** Reset the model folder back to the default app location and refresh the list. */
    async _resetModelsDir() {
        await settingsManager.save({ local_tts_models_dir: '' });
        const dirInput = document.getElementById('input-local-models-dir');
        if (dirInput) {
            try {
                dirInput.value = await invoke('local_tts_models_dir_path');
            } catch {
                dirInput.value = '应用默认位置';
            }
        }
        await this._refreshLocalVoices();
        this._fillLocalVoices(document.getElementById('select-local-lang')?.value || 'vi');
        this._showToast('模型文件夹已恢复默认位置', 'success');
    }

    _updateTranslationTypeUI(type) {
        const oneway = document.getElementById('section-oneway-langs');
        const twoway = document.getElementById('section-twoway-langs');
        const hintTwoway = document.getElementById('hint-twoway');
        const strictLang = document.getElementById('section-strict-lang');

        if (type === 'two_way') {
            if (oneway) oneway.style.display = 'none';
            if (twoway) twoway.style.display = 'flex';
            if (hintTwoway) hintTwoway.style.display = 'block';
            // Hide strict lang in two-way mode (both languages are specified)
            if (strictLang) strictLang.style.display = 'none';
        } else {
            if (oneway) oneway.style.display = 'flex';
            if (twoway) twoway.style.display = 'none';
            if (hintTwoway) hintTwoway.style.display = 'none';
            if (strictLang) strictLang.style.display = document.getElementById('select-translation-mode').value === 'soniox' ? '' : 'none';
        }
    }

    _updateTTSButton() {
        const btn = document.getElementById('btn-tts');
        if (!btn) return;
        const isTwoWay = liveDirection(settingsManager.get()).duplex;
        btn.classList.toggle('active', this.ttsEnabled);
        btn.classList.toggle('disabled', isTwoWay);
        btn.setAttribute('aria-pressed', String(this.ttsEnabled));
        btn.title = isTwoWay ? '双向模式下已禁用朗读' : '朗读译文（Ctrl / ⌘ + T）';
    }

    _speakIfEnabled(text) {
        if (this.ttsEnabled && text?.trim()) {
            this._getActiveTTS().speak(text);
        }
    }

    // ─── Read Mode (in-overlay TTS reader) ─────────────────

    // Conservative per-provider chunk caps (chars). Local is offline (no endpoint cap);
    // cloud providers use safe values; google-free/tiktok stay well under their real caps
    // (TikTok's Rust command hard-caps at 280). Raise only after measuring a live call.
    static get READ_MAX_LEN() {
        return { local: 400, edge: 200, microsoft: 200, google: 200, 'google-free': 120, tiktok: 120 };
    }

    _initReadMode() {
        // Activity shell: switcher clicks → panels; side effects handled here.
        initShell();
        document.addEventListener('activity-changed', (e) => this._onActivityChanged(e.detail));
        // Overflow menu (⋯) in the Live action row
        this._moreMenu = bindMenu('btn-more', 'more-menu');
        // Menu items that navigate/close: shut the menu after action
        ['btn-compact', 'btn-auto-hide', 'btn-desktop-subtitle-lock'].forEach((id) => {
            document.getElementById(id)?.addEventListener('click', () => this._moreMenu.close());
        });
        // Shortcut sheet (⋯ menu + `?` key; Esc/click-outside closes)
        const sheet = document.getElementById('shortcut-sheet');
        const toggleSheet = show => {
            sheet.style.display = show ? '' : 'none';
            document.getElementById('overlay-view').inert = show;
            if (show) document.getElementById('btn-close-shortcuts').focus();
        };
        document.getElementById('btn-close-shortcuts').addEventListener('click', () => toggleSheet(false));
        document.getElementById('btn-shortcuts')?.addEventListener('click', () => toggleSheet(true));
        sheet?.addEventListener('click', (e) => { if (e.target === sheet) toggleSheet(false); });
        this._toggleShortcutSheet = toggleSheet;

        // Read quick-pick: save the active provider's voice key + re-check capability
        document.getElementById('read-voice-quick')?.addEventListener('change', async (e) => {
            const key = e.target.dataset.key;
            if (!key) return;
            try { await settingsManager.save({ [key]: e.target.value }); }
            catch (err) {
                this._showToast('保存声音失败：' + err, 'error');
                this._populateReadQuickPick();
            }
            this._showReadCapabilityHint();
        });
        // Deep-link to Settings → text-to-speech.
        document.getElementById('btn-read-tts-settings')?.addEventListener('click', () => {
            this._showView('settings', 'tab-tts');
        });
        // Auto-hide toolbar toggle (✓ prefix reflects state; persists in localStorage)
        const autoHideBtn = document.getElementById('btn-auto-hide');
        const renderAutoHide = () => {
            if (autoHideBtn) {
                autoHideBtn.textContent = `${isAutoHideEnabled() ? '✓' : '　'} 翻译时自动隐藏工具栏`;
            }
        };
        renderAutoHide();
        autoHideBtn?.addEventListener('click', () => {
            setAutoHideEnabled(!isAutoHideEnabled());
            renderAutoHide();
        });
        document.getElementById('btn-read-play')?.addEventListener('click', () => {
            // Play doubles as Resume when paused — do NOT rebuild the reader.
            if (this._reader && this._reader.state === 'paused') this._reader.play();
            else this._startRead();
        });
        document.getElementById('btn-read-pause')?.addEventListener('click', () => {
            this._reader?.pause();
        });
        document.getElementById('btn-read-stop')?.addEventListener('click', () => this._stopRead());
    }

    /** Side effects when the activity switcher changes space. Panel visibility
     *  itself is owned by ui-shell; this handles pause/drain/render concerns. */
    _onActivityChanged({ activity, previous }) {
        this._navigationVersion++;
        if (activity === 'read' || activity === 'audio-file') this._interruptLiveResume();
        if (previous === 'audio-file') this.audioFileUI?.onLeave();
        if (activity === 'audio-file' && (this.isRunning || this.isStarting)) {
            void this.pause().catch(error => this._showToast(String(error), 'error'));
        }
        if (previous === 'read' && activity !== 'read') this._exitReadMode();
        if (activity === 'read') this._enterReadMode();
        if (activity === 'library') this._showSessions(document.getElementById('input-session-search').value);
    }

    _initAudioFileTranslation() {
        this.audioFileTranslation = new AudioFileTranslation({
            openSource: window.__TAURI__.core.convertFileSrc ? createNativeAudioSource(window.__TAURI__.core) : undefined,
            onChange: snapshot => this.audioFileUI?.setSnapshot(snapshot),
        });
        const begin = async callback => {
            if (this._isStartingAudioFile) return;
            this._cancelLiveResume();
            this._isStartingAudioFile = true;
            const generation = this._audioFileStartGeneration = (this._audioFileStartGeneration || 0) + 1;
            try {
                this.audioFileUI.onLeave();
                if (this.isRunning || this.isStarting || this._pausePromise) await this.pause();
                if (generation !== this._audioFileStartGeneration) {
                    this.audioFileUI.setSnapshot({ ...this.audioFileTranslation.snapshot, message: '已取消启动，音频未上传。' });
                    return;
                }
                this._stopRead();
                await callback();
            } finally { this._isStartingAudioFile = false; }
        };
        this.audioFileUI = new AudioFileUI({
            document, getSettings: () => settingsManager.get(),
            onBeforePlayback: async () => {
                this._cancelLiveResume();
                if (this.isRunning || this.isStarting || this._pausePromise) await this.pause();
                this._stopRead();
            },
            onChoose: file => this.audioFileTranslation.choose(file),
            onPickSource: window.__TAURI__.core.convertFileSrc ? () => this.audioFileTranslation.chooseNative() : undefined,
            onChooseFiles: files => this.audioFileTranslation.chooseFiles(files),
            onSplit: options => this.audioFileTranslation.split(options),
            onResolvePlayback: segment => this.audioFileTranslation.resolvePlayback(segment),
            onStart: options => begin(() => this.audioFileTranslation.start(settingsManager.get(), options)),
            onRetryPart: id => this.audioFileTranslation.busy ? this.audioFileTranslation.retryPart(id)
                : begin(() => this.audioFileTranslation.retryPart(id, settingsManager.get())),
            onRetryFailed: () => begin(() => this.audioFileTranslation.retryFailed(settingsManager.get())),
            onSkipPart: id => this.audioFileTranslation.skipPart(id),
            onCancel: () => {
                this._audioFileStartGeneration = (this._audioFileStartGeneration || 0) + 1;
                if (this._isStartingAudioFile && !this.audioFileTranslation.busy) {
                    this.audioFileUI.setSnapshot({ ...this.audioFileTranslation.snapshot, state: 'finishing', message: '正在取消启动…' });
                }
                return this.audioFileTranslation.cancel();
            },
            onExport: async options => {
                const snapshot = this.audioFileTranslation.snapshot;
                const content = exportAudioFileText(snapshot.segments, options);
                const partial = snapshot.state !== 'completed' ? '-部分结果' : '';
                const fileName = snapshot.fileName.replace(/\.[^.]+$/, '') + partial + '.audio';
                const path = await invoke('export_audio_file_text', { fileName, format: options.format, content });
                if (path) this._showToast(`已保存字幕／文字：${path}`, 'success');
            },
            onOpenSettings: () => this._showView('settings', 'audio-file'),
            onError: error => this._showToast(String(error?.message || error), 'error'),
        });
        this.audioFileUI.init();
        this.audioFileUI.setSnapshot(this.audioFileTranslation.snapshot);
    }

    async _enterReadMode() {
        // Stop any running Live session AND drain the shared provider's queue so an in-flight
        // Live synth cannot fire onAudioChunk into the Live context after the switch.
        // Panel visibility is owned by ui-shell; here we only hide the Live-only
        // toolbar controls (shared toolbar until the phase-2 consolidation).
        const navigation = this._navigationVersion;
        if (this.isRunning || this._pausePromise) await this.pause();
        if (navigation !== this._navigationVersion || getActivity() !== 'read') return;
        try { this._getActiveTTS().disconnect(); } catch { /* provider may be idle */ }

        this._readMode = 'read'; // legacy alias for getActivity()==='read' checks
        // Live controls now live inside the Live panel, which ui-shell hides —
        // no per-element toggling needed anymore.
        this._resetReadUI();
        this._populateReadQuickPick();
        this._showReadCapabilityHint();
    }

    /**
     * Voice quick-pick in the Read panel — mirrors the active provider's voice
     * options from its Settings select (DRY: one source of options, two views).
     * Local voices come from the installed catalog instead.
     */
    async _populateReadQuickPick() {
        const sel = document.getElementById('read-voice-quick');
        if (!sel) return;
        const s = settingsManager.get();
        const provider = s.tts_provider || 'edge';
        const map = {
            edge: { src: 'select-edge-voice', key: 'edge_tts_voice' },
            microsoft: { src: 'select-microsoft-voice', key: 'microsoft_v2_voice' },
            'google-free': { src: 'select-google-free-voice', key: 'google_free_voice' },
            tiktok: { src: 'select-tiktok-voice', key: 'tiktok_voice' },
            google: { src: 'select-google-voice', key: 'google_tts_voice' },
            elevenlabs: { src: 'select-tts-voice', key: 'tts_voice_id' },
        };
        sel.innerHTML = '';
        if (provider === 'local') {
            await this._refreshLocalVoices();
            const installed = (this._localVoices || []).filter(v => v.installed);
            installed.forEach(v => sel.add(new Option(voiceDisplayName(v.display), v.id)));
            sel.dataset.key = 'local_tts_voice';
            if (s.local_tts_voice) sel.value = s.local_tts_voice;
            sel.disabled = installed.length === 0;
        } else {
            const m = map[provider] || map.edge; // legacy/unknown provider → safe fallback
            const src = document.getElementById(m.src);
            if (src) [...src.options].forEach(o => sel.add(new Option(o.textContent, o.value)));
            sel.dataset.key = m.key;
            const cur = s[m.key];
            if (cur) sel.value = cur;
            sel.disabled = sel.options.length === 0;
        }
    }

    _exitReadMode() {
        this._stopRead();
        this._readMode = 'live';
    }

    _setEl(id, display) {
        const el = document.getElementById(id);
        if (el) el.style.display = display;
    }

    _setSel(selector, display) {
        const el = document.querySelector(selector);
        if (el) el.style.display = display;
    }

    /** Capability = usability, not method existence. Returns {ok, reason, provider}. */
    async _readCapability() {
        const settings = settingsManager.get();
        const provider = settings.tts_provider || 'edge';
        const tts = this._getActiveTTS();
        if (typeof tts.synthesize !== 'function') {
            return { ok: false, reason: '此朗读服务不支持文本朗读模式，请选择 Edge、本地、Microsoft、Google 或 TikTok。' };
        }
        if (provider === 'google' && !settings.google_tts_api_key) {
            return { ok: false, reason: '缺少 Google Cloud API 密钥（设置 → 语音朗读 → Google）。' };
        }
        if (provider === 'tiktok' && !settings.tiktok_session_id) {
            return { ok: false, reason: '缺少 TikTok sessionid（设置 → 语音朗读 → TikTok）。' };
        }
        if (provider === 'local') {
            const installed = await this._isLocalVoiceInstalled(settings.local_tts_voice);
            if (!installed) return { ok: false, reason: '尚未下载本地声音模型（设置 → 语音朗读 → 本地）。' };
        }
        return { ok: true, provider };
    }

    async _showReadCapabilityHint() {
        const hintEl = document.getElementById('read-hint');
        const cap = await this._readCapability();
        const playBtn = document.getElementById('btn-read-play');
        if (this._readMode !== 'read') return;
        if (hintEl) hintEl.textContent = cap.ok ? '' : cap.reason;
        if (playBtn) playBtn.disabled = !cap.ok;
    }

    async _startRead() {
        const navigation = this._navigationVersion;
        if (this._pausePromise) await this._pausePromise;
        const cap = await this._readCapability();
        if (navigation !== this._navigationVersion || getActivity() !== 'read') return;
        if (!cap.ok) { this._showReadCapabilityHint(); return; }

        const text = (document.getElementById('read-input')?.value || '').trim();
        if (!text) { this._showToast('请输入要朗读的文本', 'error'); return; }

        const settings = settingsManager.get();
        const provider = cap.provider;
        const tts = this._getActiveTTS();
        this._configureTTS(tts, settings); // set voice/key/session + client rate

        // Client-side rate: only providers without a server rate param.
        const clientRate = provider === 'google-free' ? (settings.google_free_speed || 1.0)
            : provider === 'tiktok' ? (settings.tiktok_speed || 1.0) : 1.0;
        readAudioPlayer.setReadRate(clientRate);

        const lookahead = provider === 'local' ? 2 : 1;
        const interChunkDelayMs = (provider === 'google-free' || provider === 'tiktok') ? 250 : 0;
        const maxLen = App.READ_MAX_LEN[provider] || 120;

        this._reader?.stop(); // never leak a previous (e.g. paused) reader — it could race audio
        readAudioPlayer.stop();
        this._reader = new Reader({
            synthesize: (t) => tts.synthesize(t),
            player: readAudioPlayer,
            lookahead,
            interChunkDelayMs,
        });
        this._reader.onProgress = (n, total) => this._updateReadProgress(n, total);
        this._reader.onSentence = (i) => this._highlightReadChunk(i);
        this._reader.onChunkError = (i) => this._markReadChunkError(i);
        this._reader.onError = (msg) => this._showToast(msg, 'error');
        this._reader.onState = (state) => this._onReadState(state);

        this._reader.load(text, maxLen);
        if (this._reader.total === 0) { this._showToast('没有可朗读的内容', 'error'); return; }
        this._renderReadChunks(this._reader.chunks);
        this._reader.play();
    }

    _stopRead() {
        this._reader?.stop();
        this._reader = null;
        this._resetReadUI();
    }

    _onReadState(state) {
        if (state === 'playing') this._updateReadControls('playing');
        else if (state === 'paused') this._updateReadControls('paused');
        else if (state === 'done' || state === 'stopped') {
            this._updateReadControls('idle');
        }
    }

    _updateReadControls(mode) {
        document.getElementById('btn-read-play').textContent = mode === 'paused' ? '继续朗读' : '开始朗读';
        document.getElementById('read-voice-quick').disabled = mode !== 'idle';
        if (mode === 'idle') {
            this._setEl('btn-read-play', '');
            this._setEl('btn-read-pause', 'none');
            this._setEl('btn-read-stop', 'none');
            this._setEl('read-input', '');
            this._setEl('read-output', 'none');
        } else if (mode === 'playing') {
            this._setEl('btn-read-play', 'none');
            this._setEl('btn-read-pause', '');
            this._setEl('btn-read-stop', '');
            this._setEl('read-input', 'none');
            this._setEl('read-output', '');
        } else if (mode === 'paused') {
            this._setEl('btn-read-play', ''); // play acts as resume
            this._setEl('btn-read-pause', 'none');
            this._setEl('btn-read-stop', '');
        }
    }

    _resetReadUI() {
        this._updateReadControls('idle');
        const out = document.getElementById('read-output');
        if (out) out.innerHTML = '';
        const prog = document.getElementById('read-progress');
        if (prog) prog.textContent = '';
        const fill = document.getElementById('read-progress-fill');
        if (fill) fill.style.width = '0%';
    }

    /** Build chunk spans with textContent (never innerHTML) — pasted text is untrusted. */
    _renderReadChunks(chunks) {
        const out = document.getElementById('read-output');
        if (!out) return;
        out.innerHTML = '';
        chunks.forEach((c, i) => {
            const span = document.createElement('span');
            span.className = 'read-chunk';
            span.dataset.index = String(i);
            span.textContent = c + ' ';
            out.appendChild(span);
        });
    }

    _highlightReadChunk(index) {
        const out = document.getElementById('read-output');
        if (!out) return;
        out.querySelectorAll('.read-chunk.active').forEach((el) => el.classList.remove('active'));
        const span = out.querySelector(`.read-chunk[data-index="${index}"]`);
        if (span) {
            span.classList.add('active');
            span.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
    }

    _markReadChunkError(index) {
        const span = document.getElementById('read-output')
            ?.querySelector(`.read-chunk[data-index="${index}"]`);
        if (span) span.classList.add('error');
    }

    _updateReadProgress(n, total) {
        const prog = document.getElementById('read-progress');
        if (prog) prog.textContent = `第 ${n}/${total} 段`;
        const fill = document.getElementById('read-progress-fill');
        if (fill) fill.style.width = total ? `${Math.round((n / total) * 100)}%` : '0%';
    }

    // ─── Source Control ────────────────────────────────────

    async _setSource(source) {
        const mode = this.isRunning ? this.translationMode : settingsManager.get().translation_mode;
        if (mode === 'qwen') {
            this._showToast('Qwen 音频设备请在翻译设置中配置。', 'info');
            return;
        }
        const labels = { system: '系统声音', microphone: '麦克风', both: '系统声音与麦克风' };
        if (this._sourceSwitching || this._engineSwitchPromise || this._quickSave || this._isEnding
            || this._pausePromise || this.isStarting || this._closing || source === this.currentSource) {
            this._updateSourceButtons();
            return;
        }
        this._interruptLiveResume();
        const navigation = this._navigationVersion;
        const resume = this.isRunning;
        this._sourceSwitching = true;
        this._updateStartButton();
        try {
            if (resume) await this.pause();
            await settingsManager.save({ audio_source: source });
            this.currentSource = source;
            this._showToast('音频来源：' + labels[source], 'success');
        } catch (err) {
            this._showToast('切换音频来源失败：' + (err.message || err), 'error');
            return;
        } finally {
            this._sourceSwitching = false;
            this._updateSourceButtons();
            this._updateStartButton();
        }
        if (resume && navigation === this._navigationVersion && !this.isRunning
            && getActivity() === 'live' && this._canResumeLiveHere()) await this._toggleLive();
    }

    _updateSourceButtons() {
        const sel = document.getElementById('select-audio-source');
        if (sel) sel.value = this.currentSource;
    }

    async _saveQuickSettings(patch, label) {
        if (this.isRunning || this.isStarting || this._quickSave || this._engineSwitchPromise
            || this._sourceSwitching || this._isEnding || this._pausePromise) return false;
        this._cancelLiveResume();
        this._quickSave = true;
        this._updateStartButton();
        try {
            await settingsManager.save(patch);
            return true;
        } catch (err) {
            this._showToast('保存' + label + '失败：' + (err.message || err), 'error');
            return false;
        } finally {
            this._quickSave = false;
            this._updateStartButton();
        }
    }

    _selectEngineClass(klass) {
        if (this._engineSwitchPromise || this._quickSave || this._sourceSwitching || this._isEnding
            || this.isRunning || this.isStarting || this._pausePromise) return;
        const settings = settingsManager.get();
        const currentMode = settings.translation_mode || 'soniox';
        const nextMode = klass === 'standard' ? 'soniox' : klass;
        if (!Object.hasOwn(ENGINES, nextMode)) return;
        this._cancelLiveResume();
        this._setEnginePillLocked(true);
        const switching = settingsManager.save({ translation_mode: nextMode, engine_selection_completed: true })
            .then(() => {
                const select = document.getElementById('select-translation-mode');
                if (select) select.value = nextMode;
                this._renderLiveRoute(settingsManager.get());
                this._updateModeUI(nextMode);
                this._hideEnginePicker();
                return true;
            })
            .catch(error => {
                this._updateModeUI(currentMode);
                this._showToast(`无法保存引擎设置：${error.message || error}`, 'error');
                return false;
            });
        this._engineSwitchPromise = switching;
        this._updateStartButton();
        void switching.finally(() => {
            if (this._engineSwitchPromise === switching) this._engineSwitchPromise = null;
            this._setEnginePillLocked(this.isRunning || !!this._pausePromise);
            this._updateStartButton();
        });
        return switching;
    }

    _updatePillState(mode) {
        const klass = mode === 'soniox' ? 'standard' : mode;
        document.querySelectorAll('#engine-pill .engine-pill-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.engineClass === klass);
        });
    }

    _setEnginePillLocked(locked) {
        const pill = document.getElementById('engine-pill');
        if (!pill) return;
        pill.dataset.locked = locked ? 'true' : 'false';
        for (const id of ['btn-engine', 'btn-languages']) {
            const button = document.getElementById(id);
            button.disabled = locked;
            button.title = locked ? '暂停后可更改' : (id === 'btn-engine' ? '切换翻译引擎' : '更改翻译方向和语言');
        }
        pill.querySelectorAll('.engine-pill-btn').forEach(btn => { btn.disabled = locked; });
    }

    _showEnginePicker() {
        const picker = document.getElementById('engine-picker');
        if (picker) picker.style.display = '';
    }

    _hideEnginePicker() {
        const picker = document.getElementById('engine-picker');
        if (picker) picker.style.display = 'none';
        this._enginePickerDismissed = true;
    }

    _maybeShowEnginePicker() {
        // Only brand-new, unconfigured users need onboarding. A remembered
        // choice remains valid even if its API key is later cleared or expires.
        if (hasRememberedEngine(settingsManager.get())) {
            this._hideEnginePicker();
            return;
        }
        if (this._enginePickerDismissed) return;
        if (this.isRunning || this.isStarting) return;
        if (this.transcriptUI && this.transcriptUI.hasContent()) return;
        this._showEnginePicker();
    }

    // This method renders a settings draft only. Home controls follow successful saves.
    _updateModeUI(mode) {
        const soniox = mode === 'soniox', qwen = mode === 'qwen';
        const hint = document.getElementById('hint-mode-soniox');
        const unsupported = mode === 'local' && !this.isAppleSilicon;
        hint.classList.toggle('hint-warning', unsupported);
        hint.textContent = {
            soniox: '云端语音识别，支持单向翻译、双向翻译和自定义术语。',
            local: unsupported ? '本地 MLX 仅支持 Apple Silicon Mac，请选择其他引擎。' : '首次使用需下载本地模型，之后可离线翻译。',
            openai: '实时字幕，支持 13 种目标语言。',
            qwen: '双向通话或仅显示对方的字幕，支持独立术语词典。',
        }[mode];
        const visibility = {
            'section-api-key': soniox, 'section-openai-key': mode === 'openai',
            'openai-cost-warning': mode === 'openai', 'section-qwen-key': qwen,
            'section-languages': !qwen, 'section-audio-source': !qwen,
            'section-soniox-context': soniox, 'section-strict-lang': soniox, 'section-endpoint-delay': soniox,
        };
        for (const [id, visible] of Object.entries(visibility)) {
            document.getElementById(id).style.display = visible ? '' : 'none';
        }
        this.qwenSettingsUI?.setVisible(qwen, { fileOnly: this._fileSettings });

        if (qwen) return;
        const type = document.getElementById('select-translation-type');
        type.disabled = !soniox;
        this._updateTranslationTypeUI(soniox ? type.value : 'one_way');
        if (type.parentElement) type.parentElement.hidden = !soniox;
        this._refreshLanguageOptions('select-target-lang', mode === 'openai' ? OPENAI_TARGETS : null, 'vi');
        this._refreshLanguageOptions('select-source-lang', mode === 'local' ? LOCAL_SOURCES : null, 'auto');
    }

    _refreshLanguageOptions(id, allowed, fallback) {
        const select = document.getElementById(id);
        this._languageLists ||= {};
        this._languageLists[id] ||= select.innerHTML;
        const current = select.value;
        select.innerHTML = allowed
            ? allowed.map(code => '<option value="' + code + '">' + languageName(code) + '</option>').join('')
            : this._languageLists[id];
        // Never silently remap an unsupported saved language on an unrelated edit.
        if (allowed && current && !allowed.includes(current)) {
            const option = document.createElement('option');
            option.value = current;
            option.textContent = languageName(current) + '（请重新选择）';
            option.disabled = true;
            select.append(option);
        }
        select.value = current || fallback;
    }

    // ─── API key validation & connection test ─────────────

    // Inline format check — runs on every keystroke. Cheap, no network.
    // Updates: per-field status badge + engine dropdown option enable/disable.
    _refreshKeyStatus() {
        const sonioxKey = document.getElementById('input-api-key')?.value.trim() || '';
        const openaiKey = document.getElementById('input-openai-key')?.value.trim() || '';

        // Soniox keys are opaque hex-like strings, ~32+ chars. Be lenient.
        const sonioxOk = sonioxKey.length >= 20;
        // OpenAI keys start with sk- and are ~50+ chars.
        const openaiOk = /^sk-[A-Za-z0-9_\-]{20,}$/.test(openaiKey);

        const sonioxStatus = document.getElementById('key-status-soniox');
        if (sonioxStatus) {
            sonioxStatus.className = 'key-status ' + (sonioxKey === '' ? '' : sonioxOk ? 'ok' : 'bad');
            sonioxStatus.textContent = sonioxKey === '' ? '' : sonioxOk ? '✓ 格式正确' : '✗ 请检查格式';
        }
        const openaiStatus = document.getElementById('key-status-openai');
        if (openaiStatus) {
            openaiStatus.className = 'key-status ' + (openaiKey === '' ? '' : openaiOk ? 'ok' : 'bad');
            openaiStatus.textContent = openaiKey === '' ? '' : openaiOk ? '✓ 格式正确' : '✗ 应以 sk- 开头';
        }

    }

    // Live ping the provider to verify key actually works.
    async _testConnection(provider) {
        const statusEl = document.getElementById(`key-status-${provider}`);
        const btn = document.getElementById(`btn-test-${provider}`);
        if (!statusEl || !btn) return;

        const inputId = provider === 'soniox' ? 'input-api-key' : 'input-openai-key';
        const key = document.getElementById(inputId)?.value.trim() || '';
        if (!key) {
            statusEl.className = 'key-status bad';
            statusEl.textContent = '✗ 尚未填写';
            return;
        }

        btn.disabled = true;
        statusEl.className = 'key-status checking';
        statusEl.textContent = '… 正在测试';

        try {
            const ok = provider === 'soniox'
                ? await this._pingSoniox(key)
                : await this._pingOpenAi(key);
            statusEl.className = 'key-status ' + (ok ? 'ok' : 'bad');
            statusEl.textContent = ok ? '✓ 连接成功' : '✗ 验证失败';
        } catch (e) {
            statusEl.className = 'key-status bad';
            statusEl.textContent = '✗ ' + (e?.message || '失败');
        } finally {
            btn.disabled = false;
        }
    }

    // Soniox: open WS, send config, wait for first response, close.
    _pingSoniox(apiKey) {
        return new Promise((resolve) => {
            const ws = new WebSocket('wss://stt-rt.soniox.com/transcribe-websocket');
            const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(false); }, 5000);
            ws.onopen = () => {
                ws.send(JSON.stringify({ api_key: apiKey, model: 'stt-rt-v5', audio_format: 'pcm_s16le', sample_rate: 16000, num_channels: 1 }));
            };
            ws.onmessage = (e) => {
                clearTimeout(timer);
                try {
                    const v = JSON.parse(e.data);
                    resolve(!v.error_code);
                } catch { resolve(true); }
                try { ws.close(); } catch {}
            };
            ws.onerror = () => { clearTimeout(timer); resolve(false); };
        });
    }

    // OpenAI: cheap HTTP GET /v1/models with the key.
    async _pingOpenAi(apiKey) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        try {
            const r = await fetch('https://api.openai.com/v1/models', {
                headers: { Authorization: `Bearer ${apiKey}` },
                signal: ctrl.signal,
            });
            return r.ok;
        } catch {
            return false;
        } finally {
            clearTimeout(timer);
        }
    }

    // ─── Start/Stop ────────────────────────────────────────

    async start({ automatic = false } = {}) {
        if (this._closing || this._isEnding || this._sourceSwitching || this._quickSave) return;
        if (!automatic) this._cancelLiveResume();
        if (this.audioFileTranslation?.busy || this._isStartingAudioFile) {
            this._showToast('音频文件正在处理中，请完成或取消后再开始实时翻译。', 'error');
            return;
        }
        this.audioFileUI?.onLeave();
        if (this._engineSwitchPromise && await this._engineSwitchPromise === false) return;
        if (this._pausePromise) await this._pausePromise;
        if (this.isRunning || this._closing || !this._canResumeLiveHere()) return;
        if (!automatic) this._resumeUsed = false;
        this._connectedSince = null;
        const startGeneration = ++this._startGeneration;
        const settings = settingsManager.get();
        this.translationMode = settings.translation_mode || 'soniox';
        console.log('[App] Starting engine:', this.translationMode);

        const issue = this._liveSetupIssue(settings);
        if (issue) {
            this._showToast(issue, 'info');
            this._showView('settings');
            return;
        }
        if (this.ttsEnabled && settings.tts_provider === 'elevenlabs' && !settings.elevenlabs_api_key) {
            this._showToast('请填写 ElevenLabs API 密钥，或关闭朗读。', 'error');
            this._showView('settings', 'tab-tts');
            return;
        }
        const direction = liveDirection(settings);
        if (!this.sessionStartTime) {
            this.transcriptUI.showPlaceholder?.();
            this.sessionStartTime = new Date();
            this._clock?.reset();
        }
        this._languageMenu?.close();
        this._engineMenu?.close();
        this.isRunning = true;
        this.transcriptUI.audioSource = this.currentSource;
        void this.diagnostics?.record('live_started', {
            reason: automatic ? 'auto_failure' : 'requested',
            mode: this.translationMode === 'qwen' && settings.qwen_duplex_enabled !== false ? 'duplex' : 'caption',
        });
        this._updateStartButton();
        this._hideEnginePicker();
        this._setEnginePillLocked(true);
        if (!this.recordingStartTime) this.recordingStartTime = Date.now();

        this.sessionMode = direction.duplex ? 'two_way' : 'one_way';
        this.sessionSourceLang = direction.source;
        this.sessionTargetLang = direction.target;

        // Begin a session chunk — every Start/Stop cycle becomes one chunk in
        // the persistent SessionStore. Engine/lang may have changed since
        // last chunk, so pass them in.
        sessionStore.beginChunk({
            engine: this.translationMode,
            sourceLang: this.sessionSourceLang,
            targetLang: this.sessionTargetLang,
        });

        // A new capture starts its own FIFO, including after an interrupted startup.
        this.transcriptUI.clearProvisional({ resetPending: true });
        if (!this.transcriptUI.hasContent()) this.transcriptUI.showListening();

        if (this.translationMode === 'local') {
            await this._startLocalMode(settings, startGeneration);
        } else if (this.translationMode === 'openai') {
            await this._startOpenAiMode(settings, startGeneration);
        } else if (this.translationMode === 'qwen') {
            await this._startQwenMode(settings, startGeneration);
        } else {
            await this._startSonioxMode(settings, startGeneration);
        }

        // Start TTS if enabled — skipped in realtime modes (built-in audio)
        if (this.isRunning && startGeneration === this._startGeneration && this.ttsEnabled && this.translationMode !== 'openai' && this.translationMode !== 'qwen') {
            const tts = this._getActiveTTS();
            this._configureTTS(tts, settings);
            tts.connect();
            audioPlayer.resume();
        }
    }

    // Engine-specific connection retries run first. A full restart also reopens
    // the audio devices and appends to the same subtitle session.
    async _failLiveSession(message, showToast = true, details) {
        if (!this.isRunning) return;
        if (showToast) this._showToast(message, 'error', details);
        void this.diagnostics?.record('live_failed', { reason: 'auto_failure' });

        const stable = this._connectedSince != null && Date.now() - this._connectedSince >= 60000;
        const canResume = this._canResumeLiveHere() && (!this._resumeUsed || stable) && !isTerminalRealtimeError(message);
        const recovery = canResume ? { engine: this.translationMode, source: this.currentSource, timer: null } : null;
        this._pendingLiveResume = recovery;
        const pausing = this.pause('auto_failure');
        const generation = this._startGeneration;
        try {
            await pausing;
        } catch (error) {
            console.error('[App] Failed to clean up translation:', error);
            if (this._pendingLiveResume === recovery) this._cancelLiveResume();
            if (!this.isRunning && this._startGeneration === generation) this._updateStatus('error');
            return;
        }
        if (this.isRunning || this._closing || generation !== this._startGeneration) return;
        if (!recovery) {
            this._updateStatus('error');
            return;
        }
        if (this._pendingLiveResume !== recovery) return;
        this._updateStatus('recovering');
        void this.diagnostics?.record('retry_scheduled', { reason: 'auto_failure', attempt: 1 });
        recovery.timer = setTimeout(async () => {
            if (this._pendingLiveResume !== recovery) return;
            if (!this._canResumeLiveHere() || this.isRunning || this._engineSwitchPromise
                || this._startGeneration !== generation || this.currentSource !== recovery.source
                || (settingsManager.get().translation_mode || 'soniox') !== recovery.engine) {
                this._cancelLiveResume();
                return;
            }
            this._resumeUsed = true;
            try {
                await this.start({ automatic: true });
            } catch (error) {
                if (this._startGeneration === generation + 1 && this.isRunning) {
                    await this._failLiveSession(`自动恢复失败：${error.message || error}`);
                }
            } finally {
                if (this._pendingLiveResume === recovery) {
                    this._pendingLiveResume = null;
                    this._updateStartButton();
                }
            }
        }, 3000);
    }

    _canResumeLiveHere() {
        const activity = getActivity();
        return !this._closing && !this._isStartingAudioFile && !this.audioFileTranslation?.busy
            && (activity === 'live' || activity === 'library') && !document.querySelector('#settings-view.active');
    }

    _interruptLiveResume() {
        if (!this._cancelLiveResume()) return false;
        // The timer may already have fired. Stop a pending connection/device
        // acquisition through the same generation-aware cleanup as manual Pause.
        if (this.isRunning) void this.pause().catch(error => this._showToast(String(error), 'error'));
        return true;
    }

    _cancelLiveResume() {
        if (!this._pendingLiveResume) return false;
        clearTimeout(this._pendingLiveResume.timer);
        this._pendingLiveResume = null;
        this._updateStartButton();
        if (!this.isRunning) this._updateStatus('disconnected');
        return true;
    }

    async _startLiveCapture(channel, generation = this._startGeneration, probe = false) {
        const active = () => this.isRunning && generation === this._startGeneration;
        if (!active()) return;
        const onError = new Channel();
        onError.onmessage = message => {
            if (!probe && active()) this._failLiveSession(`音频采集已停止：${message}`);
        };
        const starting = Promise.resolve().then(() => {
            if (active()) return invoke('start_capture', { source: this.currentSource, channel, onError });
        });
        this._captureStartPromise = starting;
        try { await starting; }
        finally {
            if (this._captureStartPromise === starting) this._captureStartPromise = null;
        }
    }

    async _startOpenAiMode(settings, startGeneration = this._startGeneration) {
        this._updateStatus('connecting');
        const { OpenAiRealtimeClient } = await import('./openai-realtime-client.js');
        const { OpenAiAudioOutputQueue } = await import('./openai-audio-output-queue.js');
        if (!this.isRunning || startGeneration !== this._startGeneration) return;

        // Tell the UI which provider is active so dual-panel rendering routes
        // provisional text to the correct panel (source vs target).
        this.transcriptUI.provider = 'openai';

        this.openAiOutputQueue = new OpenAiAudioOutputQueue();
        const client = this.openAiClient = new OpenAiRealtimeClient();
        const current = () => this.openAiClient === client;
        const active = () => current() && this.isRunning && startGeneration === this._startGeneration;

        this.openAiClient.onStatusChange = (state) => {
            if (!active()) return;
            if (state === 'ready') this._updateStatus('connected');
            else if (state === 'connecting') this._updateStatus('connecting');
        };
        this.openAiClient.onProvisional = (text) => {
            if (!active()) return;
            this.transcriptUI.setProvisional(text, null, null);
        };
        this.openAiClient.onSourceProvisional = (text) => {
            if (!active()) return;
            // Source-side provisional: keep dual panel responsive while ASR runs.
            this.transcriptUI.setSourceProvisional?.(text);
        };
        this.openAiClient.onSegment = (sourceText, translatedText) => {
            if (!current()) return;
            // Pair source + translation atomically so FIFO matching in addTranslation works.
            if (sourceText) this.transcriptUI.addOriginal(sourceText, null, null);
            this.transcriptUI.addTranslation(translatedText);
            // Atomic write to session store — bypass UI's loose FIFO since
            // OpenAI gives us both texts in one event.
            sessionStore.addSegment(sourceText || '', translatedText || '');
            this.transcriptUI.clearSourceProvisional?.();
            this.transcriptUI.clearProvisional();
        };
        this.openAiClient.onError = (code, msg) => {
            if (!active()) return;
            console.error('[OpenAI Realtime]', code, msg);
            this._failLiveSession(`翻译错误（${code}）：${msg}`);
        };
        this.openAiClient.onWarning = message => {
            if (active()) this._showToast(message, 'error');
        };
        this.openAiClient.onClosed = (reason) => {
            if (active()) this._failLiveSession(`OpenAI 连接已结束：${reason}`);
        };

        try {
            await client.connect({
                apiKey: settings.openai_api_key,
                sourceLanguage: settings.source_language || 'auto',
                targetLanguage: settings.target_language,
                audioOutput: false,
            }, this.openAiOutputQueue);
        } catch (err) {
            if (!active()) return;
            await this._failLiveSession(`OpenAI 连接失败：${err}`);
            return;
        }
        if (!active()) return;

        try {
            let audioBatchCount = 0;
            const channel = new window.__TAURI__.core.Channel();
            channel.onmessage = (pcmData) => {
                if (!active()) return;
                audioBatchCount++;
                if (audioBatchCount <= 3 || audioBatchCount % 50 === 0) {
                    console.log(`[OpenAI capture] batch #${audioBatchCount}, size:`, pcmData?.length || 0);
                }
                const bytes = new Uint8Array(pcmData);
                void client.sendAudio(bytes.buffer).catch(error => {
                    if (active()) this._failLiveSession(`音频发送失败：${error}`);
                });
            };
            console.log('[OpenAI] Starting audio capture, source:', this.currentSource);
            await this._startLiveCapture(channel, startGeneration);
            console.log('[OpenAI] start_capture invoked OK');
        } catch (err) {
            if (!active()) return;
            console.error('Failed to start audio capture:', err);
            await this._failLiveSession(`音频错误：${err}`);
        }
    }

    async _startQwenMode(settings, startGeneration) {
        const [{ QwenRealtimeClient }, { QwenCallController }] = await Promise.all([
            import('./qwen-realtime-client.js'), import('./qwen-call.js'),
        ]);
        if (startGeneration !== this._startGeneration || !this.isRunning) return;
        this.transcriptUI.provider = 'qwen';
        // One controller owns capture, two translation connections and the selected output.
        const call = new QwenCallController({
            invoke, Channel, createClient: () => new QwenRealtimeClient(),
            onWarning: message => this._showToast(message, 'error'),
            onStateChange: (state) => this._updateStatus(state),
            onProvisional: (direction, text, meta) => {
                this.transcriptUI.upsertQwenSegment({
                    id: meta.id, original: meta.sourceText || '', translation: text,
                    direction, speaker: meta.speakerId, language: meta.sourceLanguage,
                });
            },
            onSegment: (direction, original, translation, meta) => {
                this.transcriptUI.upsertQwenSegment({
                    id: meta.id, original, translation, direction, isFinal: true,
                    speaker: meta.speakerId, language: meta.sourceLanguage,
                });
                sessionStore.upsertSegment(meta.id, original, translation, meta);
            },
            onError: (direction, message) => {
                const label = direction === 'outbound' ? '我的译音' : '对方字幕';
                if (this.qwenCall === call) this._failLiveSession(`${label}：${message}`, true, { direction });
            },
        });
        this.qwenCall = call;
        try {
            await call.start({ ...settings, ...this.qwenAudioControls?.settings() });
        } catch (error) {
            if (startGeneration !== this._startGeneration) return;
            await this._failLiveSession(`Qwen 启动失败：${error.message || error}`);
        }
    }

    async _startSonioxMode(settings, startGeneration = this._startGeneration) {
        // Connect to Soniox
        console.log('[App] Connecting to Soniox...');
        this.transcriptUI.provider = 'soniox';
        this._updateStatus('connecting');
        sonioxClient.connect({
            apiKey: settings.soniox_api_key,
            sourceLanguage: settings.source_language,
            targetLanguage: settings.target_language,
            customContext: settings.custom_context,
            translationType: settings.translation_type || 'one_way',
            languageA: settings.language_a,
            languageB: settings.language_b,
            languageHintsStrict: settings.language_hints_strict || false,
            endpointDelay: settings.endpoint_delay || 3000,
        });

        // Start audio capture — Rust batches audio every 200ms, JS just forwards
        try {
            let audioChunkCount = 0;

            const channel = new window.__TAURI__.core.Channel();
            channel.onmessage = (pcmData) => {
                if (!this.isRunning || startGeneration !== this._startGeneration) return;
                audioChunkCount++;
                if (audioChunkCount <= 3 || audioChunkCount % 50 === 0) {
                    console.log(`[Audio] Batch #${audioChunkCount}, size:`, pcmData?.length || 0);
                }
                // Forward batched audio to Soniox
                const bytes = new Uint8Array(pcmData);
                sonioxClient.sendAudio(bytes.buffer);
            };

            console.log('[App] Starting audio capture, source:', this.currentSource);
            await this._startLiveCapture(channel, startGeneration);
            console.log('[App] Audio capture started successfully');
        } catch (err) {
            if (!this.isRunning || startGeneration !== this._startGeneration) return;
            console.error('Failed to start audio capture:', err);
            await this._failLiveSession(`音频错误：${err}`);
        }
    }

    async _startLocalMode(settings, startGeneration = this._startGeneration) {
        const active = () => this.isRunning && startGeneration === this._startGeneration;
        console.log('[App] Starting Local mode (MLX models)...');
        this.transcriptUI.provider = 'soniox';
        this._updateStatus('connecting');

        // Step 0: Check audio permission FIRST (before loading models)
        try {
            await this._startLiveCapture(new Channel(), startGeneration, true);
            if (!active()) return;
            await invoke('stop_capture');
        } catch (err) {
            if (!active()) return;
            console.error('[App] Audio permission check failed:', err);
            await this._failLiveSession(`请授予音频采集权限：${err}`);
            return;
        }

        // Step 1: Check if MLX setup is complete
        try {
            const checkResult = await invoke('check_mlx_setup');
            if (!active()) return;
            const status = JSON.parse(checkResult);
            if (!status.ready) {
                this._showToast('正在配置 MLX 模型（仅首次需要，约 5 GB）…', 'success');
                this.transcriptUI.showStatusMessage('正在下载 MLX 模型（首次配置）…');
                await this._runMlxSetup();
            }
        } catch (err) {
            console.warn('[App] MLX check failed (proceeding anyway):', err);
        }

        if (!active()) return;
        console.log('[App] MLX check passed, starting pipeline...');

        // Step 1: Start pipeline FIRST (independent of audio)
        try {
            this._showToast('正在启动本地翻译…', 'success');

            const channel = this.localPipelineChannel = new window.__TAURI__.core.Channel();
            this.localPipelineReady = false;

            channel.onmessage = (msg) => {
                if (this.localPipelineChannel !== channel) return;
                let data;
                try {
                    data = (typeof msg === 'string') ? JSON.parse(msg) : msg;
                } catch (e) {
                    console.warn('[Local] JSON parse failed:', typeof msg, msg);
                    return;
                }
                try {
                    // Let final text reach the current chunk while the pipeline stops.
                    if (active() || data.type === 'result') this._handleLocalPipelineResult(data);
                } catch (e) {
                    console.error('[Local] Handler error for type:', data?.type, e);
                }
            };

            const sourceLangMap = {
                'auto': 'auto', 'ja': 'Japanese', 'en': 'English',
                'zh': 'Chinese', 'ko': 'Korean', 'vi': 'Vietnamese',
            };
            const sourceLang = sourceLangMap[settings.source_language] || 'Japanese';

            const starting = this._localPipelineStart = invoke('start_local_pipeline', {
                sourceLang: sourceLang,
                targetLang: settings.target_language || 'vi',
                channel: this.localPipelineChannel,
            });
            try { await starting; }
            finally { if (this._localPipelineStart === starting) this._localPipelineStart = null; }
            if (!active()) return;
            console.log('[App] Local pipeline spawned');
        } catch (err) {
            if (!active()) return;
            console.error('Failed to start pipeline:', err);
            await this._failLiveSession(`本地翻译错误：${err}`);
            return;
        }

        // Step 2: Start audio capture
        try {
            const audioChannel = new window.__TAURI__.core.Channel();
            let audioChunkCount = 0;

            audioChannel.onmessage = async (pcmData) => {
                if (!active()) return;
                audioChunkCount++;
                if (audioChunkCount <= 3 || audioChunkCount % 50 === 0) {
                    console.log(`[Local] Audio batch #${audioChunkCount}, size:`, pcmData?.length || 0);
                }
                try {
                    await invoke('send_audio_to_pipeline', { data: Array.from(new Uint8Array(pcmData)) });
                } catch (e) {
                    // Pipeline may not be ready yet
                }
            };

            await this._startLiveCapture(audioChannel, startGeneration);
            console.log('[App] Audio capture started');
        } catch (err) {
            if (!active()) return;
            console.error('Audio capture failed:', err);
            this._failLiveSession(`音频错误：${err}`);
        }
    }

    _handleLocalPipelineResult(data) {
        switch (data.type) {
            case 'ready':
                this.localPipelineReady = true;
                this._updateStatus('connected');
                this.transcriptUI.removeStatusMessage();
                this.transcriptUI.showListening();
                this._showToast('本地模型已就绪！', 'success');
                break;
            case 'result':
                // Chase effect: show original first (gray), then translation (white)
                if (data.original) {
                    this.transcriptUI.addOriginal(data.original);
                }
                // Small delay for visual "chase" effect
                setTimeout(() => {
                if (data.translated) {
                    this.transcriptUI.addTranslation(data.translated);
                    this._speakIfEnabled(data.translated);
                }
                }, 80);
                // Persist atomically — Local pipeline gives both texts in
                // one event so we don't need FIFO pairing.
                sessionStore.addSegment(data.original || '', data.translated || '');
                break;
            case 'status':
                const msg = data.message || '加载中…';
                // Status bar: show compact message (strip [pipeline] prefix)
                const statusText = document.getElementById('status-text');
                if (statusText) {
                    const compact = msg.replace(/^\[pipeline\]\s*/, '');
                    statusText.textContent = compact;
                }
                // Transcript area: only show loading/starting messages, not debug logs
                if (!msg.startsWith('[pipeline]')) {
                    this.transcriptUI.showStatusMessage(msg);
                }
                break;
            case 'done':
                this._updateStatus('disconnected');
                break;
        }
    }

    async _runMlxSetup() {
        const modal = document.getElementById('setup-modal');
        const progressFill = document.getElementById('setup-progress-fill');
        const progressPct = document.getElementById('setup-progress-pct');
        const statusText = document.getElementById('setup-status-text');
        const cancelBtn = document.getElementById('btn-cancel-setup');

        // Step mapping: step name → total progress weight
        const stepWeights = { check: 5, venv: 10, packages: 35, models: 50 };
        let totalProgress = 0;

        const updateStep = (stepName, icon, isActive) => {
            const stepEl = document.getElementById(`step-${stepName}`);
            if (!stepEl) return;
            stepEl.querySelector('.step-icon').textContent = icon;
            stepEl.classList.toggle('active', isActive);
            stepEl.classList.toggle('done', icon === '✅');
        };

        const updateProgress = (pct) => {
            totalProgress = Math.min(100, pct);
            progressFill.style.width = totalProgress + '%';
            progressPct.textContent = Math.round(totalProgress) + '%';
        };

        // Show modal
        modal.style.display = 'flex';

        return new Promise((resolve, reject) => {
            const channel = new window.__TAURI__.core.Channel();

            // Cancel handler
            const onCancel = () => {
                modal.style.display = 'none';
                reject(new Error('已取消配置'));
            };
            cancelBtn.addEventListener('click', onCancel, { once: true });

            channel.onmessage = (msg) => {
                let data;
                try {
                    data = (typeof msg === 'string') ? JSON.parse(msg) : msg;
                } catch (e) {
                    return;
                }

                switch (data.type) {
                    case 'progress':
                        statusText.textContent = data.message || '处理中…';

                        // Update step indicators
                        if (data.step) {
                            // Mark previous steps as done
                            const steps = ['check', 'venv', 'packages', 'models'];
                            const currentIdx = steps.indexOf(data.step);
                            steps.forEach((s, i) => {
                                if (i < currentIdx) updateStep(s, '✅', false);
                                else if (i === currentIdx) updateStep(s, '🔄', true);
                            });

                            if (data.done) {
                                updateStep(data.step, '✅', false);
                            }

                            // Calculate overall progress
                            let pct = 0;
                            steps.forEach((s, i) => {
                                if (i < currentIdx) pct += stepWeights[s];
                                else if (i === currentIdx) {
                                    pct += (data.progress || 0) / 100 * stepWeights[s];
                                }
                            });
                            updateProgress(pct);
                        }
                        break;

                    case 'complete':
                        updateProgress(100);
                        statusText.textContent = '✅ ' + (data.message || '配置完成！');
                        ['check', 'venv', 'packages', 'models'].forEach(s => updateStep(s, '✅', false));

                        // Close modal after brief delay
                        setTimeout(() => {
                            modal.style.display = 'none';
                            resolve();
                        }, 1000);
                        break;

                    case 'error':
                        statusText.textContent = '❌ ' + (data.message || '配置失败');
                        cancelBtn.textContent = '关闭';
                        cancelBtn.removeEventListener('click', onCancel);
                        cancelBtn.addEventListener('click', () => {
                            modal.style.display = 'none';
                            reject(new Error(data.message));
                        }, { once: true });
                        break;

                    case 'log':
                        console.log('[MLX Setup]', data.message);
                        break;
                }
            };

            invoke('run_mlx_setup', { channel })
                .catch(err => {
                    statusText.textContent = '❌ ' + err;
                    modal.style.display = 'none';
                    reject(err);
                });
        });
    }

    // Pause: stop capture and persist the current chunk, but keep the session
    // file open. The next Start appends a new chunk to the same file. Finalizing
    // into a new file is stopSession()'s job.
    pause(reason = 'requested') {
        if (reason !== 'auto_failure' && this._cancelLiveResume() && !this.isRunning) {
            return this._pausePromise || Promise.resolve();
        }
        if (this._pausePromise) return this._pausePromise;
        if (this.isRunning || this.isStarting) {
            void this.diagnostics?.record('live_paused', { reason });
        }
        this._isPausing = true;
        const pausing = this._pause();
        this._pausePromise = pausing;
        return pausing.finally(() => {
            if (this._pausePromise === pausing) this._pausePromise = null;
            this._isPausing = false;
            this._setEnginePillLocked(this.isRunning || !!this._engineSwitchPromise);
            this._updateStartButton();
        });
    }

    async _pause() {
        ++this._startGeneration;
        this.isRunning = false;
        this._updateStartButton();
        this._setEnginePillLocked(true);

        // Qwen owns its stop marker and capture-tail drain, so stop through its controller.
        if (this.translationMode !== 'qwen') {
            const starting = this._captureStartPromise;
            try {
                await invoke('stop_capture');
                if (starting) {
                    // A native start may finish after Stop's first command. Dispose that
                    // late result before allowing another Start or engine switch.
                    await starting.catch(() => {});
                    await invoke('stop_capture');
                }
            } catch (err) {
                console.error('Failed to stop audio capture:', err);
            }
        }

        if (this.translationMode === 'local') {
            // The worker may be spawning while an automatic restart is cancelled.
            try {
                await this._localPipelineStart?.catch(() => {});
                await invoke('stop_local_pipeline');
            } catch (err) {
                console.error('Failed to stop local pipeline:', err);
            }
            this.localPipelineChannel = null;
            this.localPipelineReady = false;
            this.transcriptUI.removeStatusMessage();
            this._updateStatus('disconnected');
        } else if (this.translationMode === 'openai') {
            if (this.openAiClient) {
                try { await this.openAiClient.disconnect(); } catch {}
                this.openAiClient = null;
            }
            if (this.openAiOutputQueue) {
                this.openAiOutputQueue.close();
                this.openAiOutputQueue = null;
            }
            this._updateStatus('disconnected');
        } else if (this.translationMode === 'qwen') {
            if (this.qwenCall) await this.qwenCall.stop();
            this._updateStatus('disconnected');
        } else {
            // Disconnect Soniox
            sonioxClient.disconnect();
        }

        // Keep finalized text visible; the next capture starts a new pending translation queue.
        this.transcriptUI.clearProvisional({ resetPending: true });

        // Stop TTS
        for (const provider of this._allTTS || []) provider.disconnect();
        this.transcriptUI.stopListening?.();

        audioPlayer.stop();

        // Drain any leftover Soniox originals that didn't get paired
        if (this._sonioxOriginalQueue) this._sonioxOriginalQueue.length = 0;

        if (!this._pendingLiveResume) this._updateStatus('disconnected');

        // Close the chunk and persist the whole session (md + json sidecar).
        // Transcript stays on screen — clearSession is no longer called here
        // so user can review & continue in next chunk.
        sessionStore.endChunk();
        const result = await sessionStore.persist();
        if (result === 'saved') {
            const n = sessionStore.totalSegmentCount();
            this._showToast(`已保存 ${n} 段字幕`, 'success');
        } else if (result === 'failed') {
            this._showToast('保存失败，记录仍保留在内存中', 'error');
        }
        // 'skipped' → data already on disk or nothing to save; no toast.

        // sessionStartTime stays — pausing keeps the same session file, which
        // lives across many Start/Pause cycles. stopSession() resets it.
    }

    // Stop: pause (if running), finalize the current session file, then start a
    // fresh session so the next Start writes a new file pair. Keeps the
    // transcript on screen. Never wipes in-memory data on a failed save.
    async stopSession() {
        this._cancelLiveResume();
        if (this._pausePromise) await this._pausePromise;
        else if (this.isRunning) await this.pause();
        else this.transcriptUI.clearProvisional({ resetPending: true });

        if (sessionStore.isEmpty()) {
            this._showToast('没有可保存的内容', 'success');
        } else {
            const result = await sessionStore.endSession();
            if (result === 'failed') {
                // Keep the in-memory session intact so the user can retry Stop.
                this._showToast('保存失败，记录仍保留在内存中', 'error');
                return;
            }
            this._showToast('记录已保存，下次开始时将创建新会话', 'success');
        }

        // Reset session identity: fresh ID + current settings so the next Start
        // writes a new file. Resetting sessionStartTime forces start() to
        // re-stamp the metadata block with the current language pair.
        this.sessionStartTime = null;
        this.recordingStartTime = null;
        this._updateStatus('disconnected');
        this._updateStartButton();
        const settings = settingsManager.get();
        sessionStore.init({
            engine: settings.translation_mode || 'soniox',
            sourceLang: settings.source_language || 'auto',
            targetLang: settings.target_language || 'vi',
        });
    }

    _sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // Save a snapshot first, then drain the provider before finalizing the file.
    async _flushOnExit() {
        // Restore native audio before waiting for file cleanup or cloud final text.
        const pause = this.pause('app_exit').catch(e => console.error('[App] exit flush (pause) failed:', e));
        const mixSaved = this.qwenAudioControls?.flush();
        this._audioFileStartGeneration = (this._audioFileStartGeneration || 0) + 1;
        try { await this.audioFileTranslation?.dispose(); } catch (e) { console.error('[App] audio file cleanup failed:', e); }
        try { await sessionStore.persist(); } catch (e) { console.error('[App] exit snapshot failed:', e); }
        await pause;
        await mixSaved;
        try { await sessionStore.endSession(); } catch (e) { console.error('[App] exit flush (endSession) failed:', e); }
    }

    // Two close routes, one flush:
    //  • window ✕ / appWindow.close() → onCloseRequested (frontend)
    //  • Cmd+Q / Dock quit → Rust RunEvent::ExitRequested emits 'app-exit-requested'
    // Qwen needs time for session.finish to drain. A deadline still bounds hung shutdowns.
    async _bindCloseHooks() {
        await this.appWindow.onCloseRequested(async (event) => {
            if (this._closing) return;
            this._closing = true;
            event.preventDefault();
            await Promise.race([this._flushOnExit(), this._sleep(this.translationMode === 'qwen' ? 26000 : 3000)]);
            try {
                await invoke('exit_app');
            } catch {
                try { await this.appWindow.destroy(); } catch {}
            }
        });

        await this.appWindow.listen('app-exit-requested', async () => {
            if (this._closing) return;
            this._closing = true;
            await Promise.race([this._flushOnExit(), this._sleep(this.translationMode === 'qwen' ? 26000 : 3000)]);
            try { await invoke('exit_app'); } catch {}
        });
    }

    _updateStartButton() {
        const btn = document.getElementById('btn-start');
        const pending = !!this._pendingLiveResume;
        const saving = !!(this._sourceSwitching || this._engineSwitchPromise || this._quickSave);
        const busy = !!(this._isPausing || this._isEnding || saving);
        const paused = !!this.sessionStartTime && !this.isRunning && !pending;
        const stopping = this.isRunning || pending;
        const action = pending ? '取消恢复' : this._isEnding ? '正在结束…' : this._isPausing ? '正在暂停…'
            : this.isRunning ? '结束翻译' : paused ? '继续翻译' : '开始翻译';
        btn.classList.toggle('recording', stopping);
        btn.disabled = !pending && (busy || (this.isStarting && !this.isRunning));
        btn.title = action + '（Ctrl / ⌘ + Enter）';
        document.getElementById('icon-play').style.display = stopping ? 'none' : 'block';
        document.getElementById('icon-stop').style.display = stopping ? 'block' : 'none';
        document.getElementById('btn-start-label').textContent = action;
        document.getElementById('btn-pause').hidden = !this.isRunning || busy || pending;
        document.getElementById('btn-end').hidden = !paused || busy;
        document.getElementById('select-audio-source').disabled = busy || this.isStarting;
        this._setEnginePillLocked(this.isRunning || busy || this.isStarting);
        this._clock?.setRunning(this.isRunning);
        this._updateEmptyState();
    }

    // ─── Transcript Persistence ───────────────────────────────

    _formatDuration(ms) {
        const totalSec = Math.floor(ms / 1000);
        const min = Math.floor(totalSec / 60);
        const sec = totalSec % 60;
        return `${min} 分 ${sec} 秒`;
    }

    async _saveTranscriptFile() {
        const startMs = this.recordingStartTime || Date.now();
        const durationMs = Date.now() - startMs;
        const duration = this._formatDuration(durationMs);

        // Use session metadata captured at start()
        const sourceLang = this.sessionSourceLang || document.getElementById('select-source-lang')?.value || 'auto';
        const targetLang = this.sessionTargetLang || document.getElementById('select-target-lang')?.value || 'vi';
        const mode = this.sessionMode || 'one_way';

        const content = this.transcriptUI.getFullSessionText({
            model: this.translationMode === 'soniox' ? 'Soniox Cloud API' : 'Local MLX Whisper',
            sourceLang,
            targetLang,
            duration,
            mode,
            audioSource: this.currentSource,
        });

        if (!content) return;

        try {
            const path = await invoke('save_transcript', { content });
            const filename = path.split('/').pop();
            this._showToast(`已保存：${filename}`, 'success');
        } catch (err) {
            console.error('Failed to save transcript:', err);
            this._showToast('保存翻译记录失败', 'error');
        }
    }

    // ─── Status ────────────────────────────────────────────

    _updateStatus(status) {
        if (status === 'connected' && this._diagnosticStatus !== 'connected') this._connectedSince = Date.now();
        if (status === 'connecting') {
            if (this._connectedSince != null && Date.now() - this._connectedSince >= 60000) this._resumeUsed = false;
            this._connectedSince = null;
        }
        if (this._diagnosticStatus !== status) {
            this._diagnosticStatus = status;
            void this.diagnostics?.record('state_changed', { state: status });
        }
        const dot = document.getElementById('status-indicator');
        const text = document.getElementById('status-text');

        dot.className = 'status-dot';

        switch (status) {
            case 'recovering':
                dot.classList.add('connecting');
                text.textContent = '已暂停，3 秒后自动恢复';
                break;
            case 'connecting':
                dot.classList.add('connecting');
                text.textContent = '连接中…';
                break;
            case 'connected':
                dot.classList.add('connected');
                text.textContent = '正在聆听';
                break;
            case 'disconnected':
                dot.classList.add('disconnected');
                if (this.sessionStartTime && !this.isRunning) dot.classList.add('paused');
                text.textContent = this.sessionStartTime && !this.isRunning ? '已暂停' : '就绪';
                this._updateEmptyState();
                break;
            case 'error':
                dot.classList.add('error');
                text.textContent = '错误';
                break;
        }
        // Live tab shows a red badge while a session runs so the user sees
        // recording state while browsing saved sessions.
        setLiveBadge(this.isRunning);
        // Auto-hide chrome only while translating (idle 3s → hide, hover/keys → show)
        if (this.isRunning) startAutoHideWatch();
        else stopAutoHideWatch();
    }

    // ─── Window Position ───────────────────────────────────

    async _saveWindowPosition() {
        try {
            const factor = await this.appWindow.scaleFactor();
            const pos = await this.appWindow.outerPosition();
            const size = await this.appWindow.innerSize();
            // Save logical coordinates (physical / scaleFactor)
            localStorage.setItem('window_state', JSON.stringify({
                x: Math.round(pos.x / factor),
                y: Math.round(pos.y / factor),
                width: Math.round(size.width / factor),
                height: Math.round(size.height / factor),
            }));
        } catch (err) {
            console.error('Failed to save window position:', err);
        }
    }

    async _restoreWindowPosition() {
        try {
            const saved = localStorage.getItem('window_state');
            if (!saved) return;

            const state = JSON.parse(saved);
            const { LogicalPosition, LogicalSize } = window.__TAURI__.window;

            // Validate — don't restore if position seems off-screen
            if (state.x < -100 || state.y < -100 || state.x > 5000 || state.y > 3000) {
                console.warn('Saved window position looks off-screen, skipping restore');
                localStorage.removeItem('window_state');
                return;
            }

            if (state.width && state.height && state.width >= 300 && state.height >= 100) {
                await this.appWindow.setSize(new LogicalSize(state.width, state.height));
            }
            if (state.x !== undefined && state.y !== undefined) {
                await this.appWindow.setPosition(new LogicalPosition(state.x, state.y));
            }
        } catch (err) {
            console.error('Failed to restore window position:', err);
            localStorage.removeItem('window_state');
        }
    }

    // ─── Pin / Unpin (Always on Top) ────────────────────

    async _togglePin() {
        this.isPinned = !this.isPinned;
        await this.appWindow.setAlwaysOnTop(this.isPinned);
        const btn = document.getElementById('btn-pin');
        if (btn) btn.classList.toggle('active', this.isPinned);
        this._showToast(this.isPinned ? '窗口已置顶' : '已取消窗口置顶', 'success');
    }

    // ─── Compact Mode ───────────────────────────────

    async _initDesktopSubtitles() {
        this.desktopSubtitles = new DesktopSubtitles({
            invoke,
            onError: message => this._showToast(message, 'error'),
        });
        this.transcriptUI.onChange = snapshot => {
            this.desktopSubtitles.update({ ...snapshot, audioSource: snapshot.audioSource || this.currentSource });
        };
        await this.appWindow.listen?.('desktop-subtitle-closed', () => {
            // Drop queued streaming writes before waiting for an in-progress settings save.
            this.desktopSubtitles.configure({ ...this._desktopSubtitleCurrentSettings(), desktop_subtitle_enabled: false });
            void this._setDesktopSubtitleSettings({ desktop_subtitle_enabled: false });
        });
        await this.appWindow.listen?.('desktop-subtitle-lock-requested', () => {
            this.desktopSubtitles.configure({ ...this._desktopSubtitleCurrentSettings(), desktop_subtitle_locked: true });
            void this._setDesktopSubtitleSettings({ desktop_subtitle_locked: true });
        });
    }

    static desktopSubtitleControls = [
        { id: 'check-desktop-subtitle', key: 'desktop_subtitle_enabled', value: s => s.desktop_subtitle_enabled === true },
        { id: 'check-desktop-subtitle-locked', key: 'desktop_subtitle_locked', value: s => s.desktop_subtitle_locked === true },
        { id: 'check-desktop-subtitle-cursor-reveal', key: 'desktop_subtitle_cursor_reveal', value: s => s.desktop_subtitle_cursor_reveal === true },
        { id: 'range-desktop-subtitle-cursor-radius', key: 'desktop_subtitle_cursor_radius',
            value: s => normalizeDesktopSubtitleCursorRadius(s.desktop_subtitle_cursor_radius), unit: 'px' },
        { id: 'select-desktop-subtitle-grouping', key: 'desktop_subtitle_grouping', value: s => normalizeDesktopSubtitleGrouping(s.desktop_subtitle_grouping) },
        { id: 'select-desktop-subtitle-content', key: 'desktop_subtitle_content', value: s => s.desktop_subtitle_content || 'both' },
        { id: 'select-desktop-subtitle-speaker', key: 'desktop_subtitle_speaker', value: s => s.desktop_subtitle_speaker || 'self' },
        { id: 'range-desktop-subtitle-max-turns', key: 'desktop_subtitle_max_turns',
            value: s => normalizeDesktopSubtitleMaxTurns(s.desktop_subtitle_max_turns), unit: ' 轮' },
        { id: 'range-desktop-subtitle-opacity', key: 'desktop_subtitle_opacity', unit: '%',
            value: (_, appearance) => Math.round(appearance.opacity * 100), parse: value => Number(value) / 100 },
        ...[
            ['select', 'font-family', 'fontFamily'], ['range', 'font-size', 'fontSize', 'px'],
            ['input', 'font-color', 'color'], ['select', 'align', 'align'],
            ['check', 'font-bold', 'bold'], ['check', 'font-italic', 'italic'], ['check', 'font-shadow', 'shadow'],
        ].map(([type, suffix, property, unit]) => ({
            id: `${type}-desktop-subtitle-${suffix}`, styleKey: suffix.replaceAll('-', '_'),
            value: (_, appearance, target) => appearance[target][property], unit,
        })),
    ];

    _desktopSubtitleStyleTarget() {
        return document.querySelector('input[name="subtitle-style-target"]:checked')?.value || 'self';
    }

    _bindDesktopSubtitleControls() {
        for (const radio of document.querySelectorAll('input[name="subtitle-style-target"]')) {
            radio.addEventListener('change', () => this._applyDesktopSubtitleDisplay(settingsManager.get()));
        }
        for (const [id, key] of [['btn-desktop-subtitle', 'desktop_subtitle_enabled'],
            ['btn-desktop-subtitle-lock', 'desktop_subtitle_locked']]) {
            document.getElementById(id)?.addEventListener('click', () => {
                void this._setDesktopSubtitleSettings({ [key]: this._desktopSubtitleCurrentSettings()[key] !== true });
            });
        }
        for (const { id, key, styleKey, parse } of App.desktopSubtitleControls) {
            const control = document.getElementById(id);
            if (!control) continue;
            const read = () => {
                if (parse) return parse(control.value);
                if (control.type === 'checkbox') return control.checked;
                if (control.type === 'range') return Number(control.value);
                return control.value;
            };
            const patch = () => {
                const setting = styleKey ? `${DESKTOP_SUBTITLE_STYLE_PREFIXES[this._desktopSubtitleStyleTarget()]}_${styleKey}` : key;
                return { [setting]: read() };
            };
            if (control.type === 'range' || control.type === 'color') {
                control.addEventListener('input', () => this._previewDesktopSubtitleSettings(patch()));
            }
            control.addEventListener('change', () => { void this._setDesktopSubtitleSettings(patch()); });
        }
    }

    _desktopSubtitleCurrentSettings(settings = settingsManager.get()) {
        return { ...settings, ...this._activeDesktopSubtitlePatch,
            ...this._pendingDesktopSubtitlePatch, ...this._desktopSubtitlePreview };
    }

    _previewDesktopSubtitleSettings(patch) {
        this._desktopSubtitlePreview = { ...this._desktopSubtitlePreview, ...patch };
        this._applyDesktopSubtitleDisplay(settingsManager.get());
    }

    _applyDesktopSubtitleDisplay(settings) {
        settings = this._desktopSubtitleCurrentSettings(settings);
        this.desktopSubtitles?.configure(settings);
        const appearance = readDesktopSubtitleAppearance(settings);
        const target = this._desktopSubtitleStyleTarget();
        for (const { id, value, unit } of App.desktopSubtitleControls) {
            const control = document.getElementById(id);
            if (!control) continue;
            const current = value(settings, appearance, target);
            if (control.type === 'checkbox') control.checked = current;
            else control.value = String(current);
            if (unit) {
                const output = document.getElementById(id.replace('range-', '') + '-value');
                if (output) output.textContent = current + unit;
            }
        }
        const hint = document.getElementById('desktop-subtitle-grouping-hint');
        if (hint) {
            hint.textContent = settings.desktop_subtitle_grouping === 'viewer'
                ? '左栏给我看，显示我的原文和对方的译文。右栏给对方看，显示对方的原文和我的译文。'
                : '左栏显示我的原文和译文，右栏显示对方的原文和译文。';
        }
        const radiusField = document.getElementById('desktop-subtitle-radius-field');
        if (radiusField) radiusField.disabled = settings.desktop_subtitle_cursor_reveal !== true;
        const lock = document.getElementById('btn-desktop-subtitle-lock');
        if (lock) {
            lock.textContent = settings.desktop_subtitle_locked === true
                ? '解锁桌面字幕' : '锁定桌面字幕（鼠标穿透）';
            lock.setAttribute('aria-pressed', String(settings.desktop_subtitle_locked === true));
        }
        const button = document.getElementById('btn-desktop-subtitle');
        if (button) {
            button.setAttribute('aria-pressed', String(settings.desktop_subtitle_enabled === true));
        }
    }

    async _setDesktopSubtitleSettings(patch) {
        for (const [key, value] of Object.entries(patch)) {
            if (this._desktopSubtitlePreview?.[key] === value) delete this._desktopSubtitlePreview[key];
        }
        if (this._savingDesktopSubtitle) {
            this._pendingDesktopSubtitlePatch = { ...this._pendingDesktopSubtitlePatch, ...patch };
            return;
        }
        this._savingDesktopSubtitle = true;
        this._activeDesktopSubtitlePatch = { ...patch };
        const controls = [...App.desktopSubtitleControls.map(field => field.id), 'btn-desktop-subtitle', 'btn-desktop-subtitle-lock']
            .map(id => document.getElementById(id)).filter(Boolean);
        controls.forEach(control => { control.disabled = true; });
        try {
            await settingsManager.save(patch);
            this._activeDesktopSubtitlePatch = null;
            this._applyDesktopSubtitleDisplay(settingsManager.get());
        } catch (error) {
            this._activeDesktopSubtitlePatch = null;
            this._applyDesktopSubtitleDisplay(settingsManager.get());
            this._showToast(`桌面字幕设置保存失败：${error.message || error}`, 'error');
        } finally {
            controls.forEach(control => { control.disabled = false; });
            this._savingDesktopSubtitle = false;
            if (this._pendingDesktopSubtitlePatch) {
                const pending = this._pendingDesktopSubtitlePatch;
                this._pendingDesktopSubtitlePatch = null;
                await this._setDesktopSubtitleSettings(pending);
            }
        }
    }

    _toggleCompact() {
        // Unified with auto-hide in ui-shell — one chrome hide/show mechanism.
        this.isCompact = toggleManualCompact();
    }

    _applySubtitleDisplay(settings) {
        const showOriginal = settings.show_original !== false;
        this.transcriptUI?.configure({ showOriginal });
        const checkbox = document.getElementById('check-show-original');
        if (checkbox) checkbox.checked = showOriginal;
        this._syncViewModeButton();
    }

    async _setShowOriginal(showOriginal) {
        if (this._savingSubtitleDisplay) return;
        this._savingSubtitleDisplay = true;
        const controls = ['check-show-original', 'btn-bilingual-subtitles', 'btn-view-mode', 'btn-translation-only']
            .map(id => document.getElementById(id)).filter(Boolean);
        controls.forEach(control => { control.disabled = true; });
        try {
            await settingsManager.save({ show_original: showOriginal });
            this._applySubtitleDisplay(settingsManager.get());
        } catch (error) {
            this._applySubtitleDisplay(settingsManager.get());
            this._showToast(`字幕设置保存失败：${error.message || error}`, 'error');
        } finally {
            controls.forEach(control => { control.disabled = false; });
            this._savingSubtitleDisplay = false;
        }
    }

    _syncViewModeButton() {
        const original = settingsManager.get().show_original !== false;
        const dual = original && this.transcriptUI?.viewMode === 'dual';
        for (const [id, active] of [['btn-bilingual-subtitles', original && !dual],
            ['btn-translation-only', !original], ['btn-view-mode', dual]]) {
            document.getElementById(id)?.setAttribute('aria-pressed', String(active));
        }
    }

    async _chooseSubtitleMode(mode) {
        const showOriginal = mode !== 'translation';
        if (showOriginal !== (settingsManager.get().show_original !== false)) {
            await this._setShowOriginal(showOriginal);
            if (showOriginal !== (settingsManager.get().show_original !== false)) return;
        }
        if (showOriginal) this.transcriptUI.configure({ viewMode: mode });
        this._syncViewModeButton();
    }

    async _adjustFontSize(delta) {
        const current = this._pendingFontSize ?? this.transcriptUI.fontSize ?? 16;
        const fontSize = Math.max(12, Math.min(140, current + delta));
        this._pendingFontSize = fontSize;
        try { await settingsManager.save({ font_size: fontSize }); }
        catch (err) { this._showToast('保存字号失败：' + err, 'error'); }
        finally {
            if (this._pendingFontSize === fontSize) this._pendingFontSize = null;
        }
    }

    // ─── Session History ───────────────────────────────────

    async _showSessions(query) {
        const listEl = document.getElementById('sessions-list');
        const listPanel = document.getElementById('sessions-list-panel');
        const viewer = document.getElementById('session-viewer');

        if (listPanel) listPanel.style.display = '';
        if (viewer) viewer.style.display = 'none';
        if (!listEl) return;

        const request = this._libraryRequest = (this._libraryRequest || 0) + 1;
        listEl.innerHTML = '<div class="sessions-loading">加载中…</div>';

        try {
            const cmd = query && query.trim() ? 'search_sessions' : 'list_sessions';
            const args = query && query.trim() ? { query: query.trim() } : {};
            const sessions = await invoke(cmd, args);
            if (request !== this._libraryRequest) return;
            if (sessions.length === 0) {
                const label = args.query ? '没有匹配的记录，请尝试其他关键词' : '完成实时翻译后，记录会自动保存在这里';
                listEl.innerHTML = '<div class="sessions-empty"><svg class="icon" aria-hidden="true"><use href="#i-history"/></svg>' + label + '</div>';
                return;
            }

            listEl.innerHTML = sessions.map(s => this._renderSessionItem(s)).join('');

            listEl.querySelectorAll('.session-item').forEach(item => {
                item.addEventListener('click', (e) => {
                    if (e.target.closest('.session-delete-btn')) return;
                    const id = item.dataset.id;
                    const legacy = item.dataset.legacy === '1';
                    this._openSession(id, legacy);
                });
            });
            listEl.querySelectorAll('.session-delete-btn').forEach(btn => {
                btn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    const id = btn.dataset.id;
                    // Block deleting the active session — the next autosave would
                    // just resurrect the file the user deleted.
                    if (id === sessionStore.id) {
                        this._showToast('当前会话正在使用，请先停止再删除', 'error');
                        return;
                    }
                    if (!confirm('确定永久删除这条记录吗？')) return;
                    try {
                        await invoke('delete_session', { id });
                        await this._showSessions(query);
                    } catch (err) {
                        this._showToast(`删除失败：${err}`, 'error');
                    }
                });
            });
        } catch (err) {
            if (request === this._libraryRequest) listEl.textContent = '读取翻译记录失败：' + err;
        }
    }

    _renderSessionItem(s) {
        const title = this._esc(s.title || '未命名记录');
        const created = this._esc(s.created_at || '').slice(0, 16);
        const duration = this._formatSeconds(s.duration_sec || 0);
        const engine = s.engine || 'unknown';
        const engineBadge = s.has_legacy_only
            ? `<span class="session-badge badge-legacy">旧版记录</span>`
            : `<span class="session-badge badge-engine">${this._esc(engine === 'local' ? '本地 MLX' : engine === 'unknown' ? '未知引擎' : engine)}</span>`;
        const langPair = s.source_lang && s.target_lang
            ? `<span class="session-badge">${this._esc(languageName(s.source_lang))} → ${this._esc(languageName(s.target_lang))}</span>`
            : '';
        const segCount = s.segment_count > 0 ? `<span class="session-meta-dim">${s.segment_count} 段字幕</span>` : '';
        const chunks = s.chunk_count > 1 ? `<span class="session-meta-dim">${s.chunk_count} 次录制</span>` : '';
        const delBtn = `<button class="session-delete-btn" title="删除" data-id="${this._escAttr(s.id)}">×</button>`;
        return `<div class="session-item" data-id="${this._escAttr(s.id)}" data-legacy="${s.has_legacy_only ? '1' : '0'}">
            <div class="session-item-row1">
                <span class="session-item-title">${title}</span>
                ${delBtn}
            </div>
            <div class="session-item-row2">
                ${engineBadge}
                ${langPair}
                <span class="session-meta-dim">${created}</span>
                ${duration ? `<span class="session-meta-dim">${duration}</span>` : ''}
                ${segCount}
                ${chunks}
            </div>
        </div>`;
    }

    async _openSession(id, isLegacy = false) {
        const listPanel = document.getElementById('sessions-list-panel');
        const viewer = document.getElementById('session-viewer');
        const title = document.getElementById('session-viewer-title');
        const content = document.getElementById('session-viewer-content');

        if (listPanel) listPanel.style.display = 'none';
        if (viewer) viewer.style.display = '';
        if (title) title.textContent = id;
        if (content) content.textContent = '加载中…';
        this._currentViewedSession = { id, isLegacy };

        try {
            if (isLegacy) {
                const text = await invoke('read_legacy_session', { id });
                if (content) content.textContent = text;
                if (title) title.textContent = id;
            } else {
                const result = await invoke('read_session', { id });
                if (content) content.textContent = result.md;
                if (title) title.textContent = result.json.title || id;
            }
        } catch (err) {
            if (content) content.textContent = `加载记录失败：${err}`;
        }
    }

    _formatSeconds(sec) {
        if (!sec) return '';
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        if (h > 0) return `${h} 小时 ${m} 分钟`;
        if (m > 0) return `${m} 分钟`;
        return `${sec} 秒`;
    }

    async _exportCurrentSession(format) {
        const cur = this._currentViewedSession;
        if (!cur || cur.isLegacy) {
            this._showToast('旧版记录不支持导出', 'error');
            return;
        }
        try {
            const cmd = format === 'srt' ? 'export_session_srt' : 'export_session_txt';
            const text = await invoke(cmd, { id: cur.id });
            const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${cur.id}.${format}`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            this._showToast(`已导出为 .${format}`, 'success');
        } catch (err) {
            this._showToast(`导出失败：${err}`, 'error');
        }
    }

    async _checkForUpdates() {
        updater.onUpdateFound = (version, notes) => this._onUpdateAvailable(version, notes);
        updater.onError = (err) => {
            const statusText = document.getElementById('update-status-text');
            if (statusText) statusText.textContent = `⚠️ 检查更新失败：${err.message || err}`;
        };
        updater.onCheckComplete = (hasUpdate, error) => {
            const checkBtn = document.getElementById('btn-check-update');
            if (checkBtn) {
                checkBtn.classList.remove('spinning');
                checkBtn.disabled = false;
            }
            if (!hasUpdate && !error) {
                const statusText = document.getElementById('update-status-text');
                if (statusText) statusText.textContent = '✅ 当前已是最新版本';
            }
        };
        // Let startup finish; a manual check already in progress is reused.
        setTimeout(() => this._triggerUpdateCheck(), 3000);
    }

    _triggerUpdateCheck() {
        const statusText = document.getElementById('update-status-text');
        const checkBtn = document.getElementById('btn-check-update');
        if (checkBtn?.disabled) return;
        this._pendingUpdateVersion = null;
        const badge = document.getElementById('settings-badge');
        const actions = document.getElementById('update-actions');
        if (badge) badge.style.display = 'none';
        if (actions) actions.style.display = 'none';
        document.getElementById('update-status')?.classList.remove('has-update');
        document.querySelector('.update-hint')?.remove();
        if (statusText) statusText.textContent = '正在检查 GitHub 发布版本…';
        if (checkBtn) {
            checkBtn.classList.add('spinning');
            checkBtn.disabled = true;
        }
        return updater.checkForUpdates();
    }

    _onUpdateAvailable(version, notes) {
        this._pendingUpdateVersion = version;

        // 1. Show badge on settings gear
        const badge = document.getElementById('settings-badge');
        if (badge) badge.style.display = '';

        // 2. Update About tab status
        const statusEl = document.getElementById('update-status');
        const statusText = document.getElementById('update-status-text');
        const actions = document.getElementById('update-actions');
        if (statusEl) statusEl.classList.add('has-update');
        if (statusText) statusText.textContent = `🆕 发现新版本 v${version}`;
        if (actions) actions.style.display = '';

        // 3. Show subtle hint on main screen
        const existing = document.querySelector('.update-hint');
        if (existing) existing.remove();
        const hint = document.createElement('div');
        hint.className = 'update-hint';
        hint.textContent = `发现新版本 v${version}，请前往「设置 → 关于」`;
        hint.addEventListener('click', () => {
            this._showView('settings');
            this._showSettingsScreen('tab-about');
            hint.remove();
        });
        document.body.appendChild(hint);

        // Auto-hide hint after 8 seconds
        setTimeout(() => { if (hint.parentNode) hint.remove(); }, 8000);
    }

    _initAboutTab() {
        void this._refreshDiagnosticLogInfo();
        document.getElementById('btn-open-logs')?.addEventListener('click', async () => {
            const button = document.getElementById('btn-open-logs');
            if (button) button.disabled = true;
            try {
                await this.diagnostics?.flush();
                await invoke('open_diagnostic_log_dir');
                await this._refreshDiagnosticLogInfo();
            } catch (error) {
                this._showToast(`打开日志目录失败：${error.message || error}`, 'error');
            } finally { if (button) button.disabled = false; }
        });
        const versionLabel = document.getElementById('about-version');
        getAppVersion().then(version => {
            if (versionLabel) versionLabel.textContent = `v${version}`;
        }).catch(() => {
            if (versionLabel) versionLabel.textContent = '版本读取失败';
        });

        for (const [id, url] of [['link-github', PROJECT_URL], ['link-issues', PROJECT_ISSUES_URL]]) {
            const link = document.getElementById(id);
            if (link) link.href = url;
            link?.addEventListener('click', async (event) => {
                event.preventDefault();
                try { await openProjectUrl(url); }
                catch (error) { this._showToast(`打开链接失败：${error.message || error}`, 'error'); }
            });
        }
        document.getElementById('btn-check-update')?.addEventListener('click', () => this._triggerUpdateCheck());
        document.getElementById('btn-do-update')?.addEventListener('click', async () => {
            const btn = document.getElementById('btn-do-update');
            if (btn) btn.disabled = true;
            try {
                await updater.openReleasePage();
            } catch (error) {
                this._showToast(`打开下载页面失败：${error.message || error}`, 'error');
            } finally {
                if (btn) btn.disabled = false;
            }
        });
    }

    async _refreshDiagnosticLogInfo() {
        const label = document.getElementById('diagnostic-log-path');
        if (!label) return;
        try {
            const info = await invoke('get_diagnostic_log_info');
            label.textContent = info.directory;
        } catch {
            label.textContent = '日志目录暂不可用，请检查应用数据目录的写入权限。';
        }
    }

    _showToast(message, type = 'success', diagnosticDetails) {
        if (type === 'error') void this.diagnostics?.notice(message, { ...diagnosticDetails, includeDetail: true });
        if (this._activeToast?.type === 'error') {
            // Keep the error readable for its full lifetime. Coalesce later
            // notices, preserving a pending error over a routine status update.
            if (type === 'error' && message === this._activeToast.message) return;
            if (type === 'error' || this._pendingToast?.type !== 'error') {
                this._pendingToast = { message, type };
            }
            return;
        }
        this._renderToast({ message, type });
    }

    _renderToast({ message, type }) {
        if (this._activeToast) {
            clearTimeout(this._activeToast.timer);
            this._activeToast.element.remove();
        }

        const toast = document.createElement('div');
        toast.className = `toast ${type}`;
        toast.textContent = message;
        document.body.appendChild(toast);
        const active = this._activeToast = { message, type, element: toast, timer: null };

        // Count the display time from the frame that makes the notice visible.
        requestAnimationFrame(() => {
            if (this._activeToast !== active) return;
            toast.classList.add('show');
            active.timer = setTimeout(() => {
                if (this._activeToast !== active) return;
                this._activeToast = null;
                toast.classList.remove('show');
                const pending = this._pendingToast;
                this._pendingToast = null;
                if (pending) {
                    toast.remove();
                    this._renderToast(pending);
                } else {
                    setTimeout(() => toast.remove(), 300);
                }
            }, type === 'error' ? 2000 : 3000);
        });
    }
}

// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', () => {
    const app = new App();
    app.init();
});
