# Windows Installation and Usage Guide

[简体中文](installation_guide_win.md) | **English** | [Tiếng Việt (legacy)](installation_guide_win_vi.md)

This guide covers **MyTranslator Studio 0.10.15 and later on Windows x64**. You can keep the original MyTranslator installed. Studio imports its settings on first launch. The Chinese labels below match the app.

## Requirements

- Windows 10/11 on a 64-bit Intel/AMD (x64) PC.
- Microsoft Edge WebView2 Runtime; install it if the app reports it missing.
- An internet connection and an API key for your chosen cloud service. Qwen also requires a Model Studio workspace ID and matching service region.
- A separately installed virtual audio driver is needed only for sending translated speech into a meeting app. Caption-only mode does not need one.

Studio installers target x64 PCs. Older Windows ARM64 installers remain in [v0.10.0](https://github.com/jintianzhouyine/my-translator/releases/tag/v0.10.0). Local MLX translation supports Apple Silicon Macs only; choose a cloud engine on Windows. Local Piper TTS is a separate feature and is available on Windows.

Check service prices and quotas in the provider console. Configure only the engine you will use; keys for every service are not required.

## Download and Install

1. Choose a Studio version from [Releases](https://github.com/jintianzhouyine/my-translator/releases) and download `MyTranslatorStudio_<version>_x64-setup.exe` and its matching `SHA256SUMS`. Installers beginning with `MyTranslator_` belong to the earlier app. For a test build, see the [Windows-only workflow](releasing.en.md).
2. Open PowerShell in the download folder and run `Get-FileHash -Algorithm SHA256 ".\MyTranslatorStudio_0.10.15_x64-setup.exe"`, substituting the actual filename. Compare the result with the matching line in `SHA256SUMS`.
3. Run the installer. We recommend the default folder, `%LOCALAPPDATA%\MyTranslator Studio`. You can keep the previous version installed. If you choose a folder containing an old executable, the installer stops. Run it again and select a separate folder.
4. Launch **MyTranslator Studio** from the Start menu. Each version has its own entry under Windows installed apps.

The installer has no publisher certificate, so Windows SmartScreen may show **Windows protected your PC**. After confirming the file comes from this repository, choose **More info → Run anyway** if available. Managed-device policies may prevent this; follow your device's restrictions.

These screenshots show the older installer. Names and languages may differ.

![SmartScreen: More info](user_manual_win/mytrans_win_01.png)

![SmartScreen: Run anyway](user_manual_win/mytrans_win_02.png)

![Finish installation and run the app](user_manual_win/mytrans_win_06.png)

## Importing previous settings

Studio checks for its own `settings.json` first. If it is missing, Studio reads and validates the current Windows user’s old settings file and copies the valid profile to its own folder. Each version saves changes independently from then on.

| Version | Settings file |
| --- | --- |
| Original MyTranslator | `%APPDATA%\com.personal.translator\settings.json` |
| MyTranslator Studio | `%APPDATA%\com.personal.translator.studio\settings.json` |

- The file includes the engine, API keys, languages, call devices, glossaries, narration and caption settings. Keep it private when reporting issues.
- Session history, diagnostic logs, window preferences and local voice model files stay with the original app. Download Piper models again in Studio if you used the old default folder. A custom model folder remains selected. Deleting a model there affects both versions sharing that folder.
- If no previous file exists, Studio starts with defaults. If the previous file cannot be read, repair it and restart Studio before saving to retry import. You can also save a new Studio profile.
- If Studio’s own file cannot be read, Studio blocks saves to protect it. Back up the file, repair the contents or permissions and restart Studio. The previous profile will never replace an existing Studio file.

## Choose and Configure an Engine

After import, check the engine, languages and devices on **实时翻译** (Live Translation). For a new setup, click **选择翻译引擎并配置密钥** (Choose an engine and configure credentials). To change the engine or languages, pause translation and use the controls at the top. Selecting an engine does not automatically capture audio or start a billable cloud session.

| Engine | Configuration | Uses |
| --- | --- | --- |
| **Qwen3.8 实时通话翻译** | Model Studio API key, workspace ID, Beijing or Singapore region | Meeting audio to local captions, your speech to translated audio, separate directional terminology, and audio file translation |
| **Soniox** | Soniox API key | Live transcription and text translation with optional separate TTS |
| **OpenAI Realtime** | OpenAI API key | One-way cloud realtime captions; the current start flow disables voice playback, Soniox-style duplex mode, and separate TTS |

Open **设置 → 翻译引擎** (Settings → Translation Engine), choose an engine, enter its configuration, then click **保存并关闭** (Save & Close). Cloud engines remain selectable without a key, but configuration is validated before starting. A valid-looking key does not confirm model permissions or balance.

### Test Qwen captions first

1. Enter a Model Studio API key, workspace ID, and service region that belong together.
2. Set **我阅读字幕的语言** (My caption language) and initially disable **双向通话** (Duplex).
3. Set **会议播放／恢复设备** (Meeting playback / recovery device) to the headphones actually playing the other participant's audio. Save, play meeting or video audio, then click **开始翻译** (Start Translation).
4. On the live page, choose **双语对照** (Bilingual), **仅译文** (Translation only) or **分栏** (Columns). Find more options in **设置 → 字幕显示** (Settings → Caption display).

### Send translated speech with Qwen

1. Install a virtual audio driver compatible with your system, such as standard VB-CABLE, then click **刷新设备** (Refresh Devices). The driver is not bundled with the app.
2. Enable **双向通话**, choose a physical microphone, and set **对方听到的语言** (Language the other participant hears) to a different language.
3. Set **发给对方的译音输出** (Outgoing translated audio) to the virtual cable's **playback endpoint**, such as `CABLE Input`.
4. With automatic system-device management enabled, standard VB-CABLE (including A/B/C/D) is paired automatically; use **System Default Microphone** in the meeting app. With manual management, choose the cable's matching **recording endpoint**, such as `CABLE Output`, as the meeting microphone.
5. Use physical headphones for both meeting speakers and **会议播放／恢复设备**. Do not use the same virtual cable for meeting playback, or translated speech may be transcribed again.

The **发给对方** (Send to other participant) controls independently enable original and translated speech and adjust each volume. Pause, stop, and normal exit attempt to restore recorded system input, output, and communication defaults. If an original device is disconnected, recovery reports an error and retains its record. After a forced termination, recovery can only be attempted on the next launch.

See the [Qwen duplex guide](qwen-duplex.en.md) for complete setup, manual routing, and Excel terminology imports.

## Everyday Use

- **System audio:** play a video or meeting and click **开始翻译**. No virtual cable is needed just to display system-audio captions. Engines such as Soniox offer System Audio, Microphone, or Both; Qwen uses its separate call configuration.
- **Bilingual captions:** stacked and dual-column original/translation layouts are available; see [live bilingual captions](live-subtitles.en.md).
- **Narration:** text engines can use local Piper or cloud TTS; see the [TTS guide](tts_guide.en.md). Qwen call speech is generated directly by the translation model.
- **Audio files:** open **音频翻译** (Audio Translation) and select a local file. Automatic decoding and splitting require FFmpeg/ffprobe to be available locally, or use **导入已切分音频** (Import Split Audio). Click translations to replay audio and export subtitles; see [audio file translation](audio-file-translation.en.md).
- **History:** use **翻译记录** (Translation History) for saved sessions. Export file-translation results before changing files or quitting.

## Keyboard Shortcuts

Use these when you are not typing into an input, text area, or select control:

| Shortcut | Action |
| --- | --- |
| `Ctrl+Enter` | Run the main live action, such as Start, Resume or End Translation |
| `Ctrl+,` | Open Settings |
| `Esc` | Close Settings or the shortcut sheet |
| `Ctrl+1` / `Ctrl+2` / `Ctrl+3` | System Audio / Microphone / Both for Soniox and OpenAI |
| `Ctrl+T` | Toggle separate TTS where supported |
| `?` | Show shortcut help |

## Troubleshooting

| Problem | What to check |
| --- | --- |
| App cannot launch and reports missing WebView2 | Install [Microsoft WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) as prompted, then reopen the app |
| Microphone is unavailable | Check Windows privacy permissions for the microphone and desktop apps, and confirm the device is available |
| No system-audio captions | Ensure audio is playing and the capture device matches actual meeting playback; check engine configuration, network, and the error message |
| Qwen connection fails | Check that the key, workspace, and region match, then inspect model permissions, balance, and the specific error |
| The other participant cannot hear translated speech | Check translated-speech switch and volume, virtual playback/recording pairing, and the meeting's selected microphone |
| Repeated translations or echo | Use headphones and separate meeting playback from translated-speech output; do not capture system audio from the same virtual cable |
| Wrong defaults after Stop | Check physical input/output in system sound settings, reconnect the original device, and retry recovery; see the Qwen guide |
| Long audio cannot be split | Check FFmpeg/ffprobe or manually import continuous, complete, ordered audio pieces |

## Updates

Under **设置 → 关于与更新 → 应用更新** (Settings → About and Updates → App Updates), click **立即检查** (Check Now). If an update is available, click **前往 GitHub 下载** (Download from GitHub), choose the Studio x64 installer, close Studio and run the installer. Update notices use published Releases only. The app never automatically downloads an installer or restarts to update.
