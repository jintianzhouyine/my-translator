# Text-to-speech (TTS) guide

[中文](tts_guide.md) · [English](tts_guide.en.md) · [Legacy Vietnamese](tts_guide_vi.md) · [Documentation](README.en.md)

TTS turns translations or text from the **文本朗读** (Text-to-Speech) page into speech. Recognition, translation and speech synthesis are separate steps: local TTS does not make the entire translation pipeline offline. Qwen duplex calls use speech generated directly by the model; see [Qwen configuration](qwen-duplex.en.md).

The current app interface is primarily Chinese. Chinese menu labels below identify the controls shown in the app.

## Available providers

There are seven providers in the current settings:

| Provider | Processing and credentials | Speed setting |
| --- | --- | --- |
| Edge TTS (default) | Online; no user-supplied API key | -50% to +100% |
| Microsoft v2 | Online; no user-supplied API key | -50% to +100% |
| Google TTS — Free | Online; a user API key or a build-time key is required; unavailable without either | 0.5–2.0×, adjusted during playback |
| TikTok TTS | Online; requires a TikTok `sessionid` | 0.5–2.0×, adjusted during playback |
| Local offline TTS (Piper) | Local CPU; download a voice once, then no API is needed | 0.5–3.0× |
| Google Chirp 3 HD | Online; a Google Cloud API key with Cloud Text-to-Speech API enabled | 0.5–2.0× |
| ElevenLabs | Online; requires an ElevenLabs API key | No separate speed control currently |

“Free” is the provider category shown in the app, not a guarantee of permanent availability or unlimited calls. Online providers receive the text to synthesize. Check your provider account for current prices, quotas, languages and availability. Prices, latency figures and synthesis speeds in older documentation are not current performance guarantees from this project.

## Local offline TTS

The local implementation runs Piper (VITS) models through sherpa-onnx, including local phonemization. Synthesis does not upload text, need an API key or require a dedicated GPU. Downloading a voice initially needs internet access. Actual latency and memory use depend on the CPU, model, text length and concurrent workloads.

1. Open **设置 → 语音朗读** (Settings → TTS) and choose **本地离线朗读** (Local offline) under **朗读服务** (Provider).
2. Filter voices by language. The built-in catalog currently offers Vietnamese and English models, not Chinese models. Selecting local TTS does not mean every translation target language is supported.
3. Check **模型文件夹** (Model folder), then click **下载** (Download) beside a voice. Downloads go directly to the selected folder.
4. Select the installed voice, click **保存并关闭** (Save & Close), then enable narration or play text from **文本朗读** (Text-to-Speech).

MyTranslator Studio uses `%APPDATA%\com.personal.translator.studio\piper-models` on Windows and `~/Library/Application Support/com.personal.translator.studio/piper-models` on macOS by default. Settings import leaves voice files in place. If you used the previous default folder, download the models again in Studio. A custom folder stays selected. Deleting a model from a shared folder affects both versions.

- Downloads show progress and are verified with SHA-256. Models are typically tens of MiB; see the list for sizes.
- Deleting a voice removes its files from disk and frees space.
- **更改存储位置** (Change location) and **恢复默认存储位置** (Restore default) switch folders without moving existing models.
- Installed voices work entirely offline. The catalog includes Vietnamese VAIS1000, 25 hours and custom Vietnamese voices, plus English Ryan and Lessac. The current list and download availability in the app are authoritative.

## Edge TTS and Microsoft v2

Both use online Microsoft speech paths and cannot be used as offline features when disconnected. Select the provider, voice and speed, then save; no user-supplied API key is required. Microsoft v2 can filter Vietnamese or English voices. Edge presets include Chinese, English, Vietnamese, Japanese and Korean voices such as Xiaoxiao, Jenny, HoaiMy, Nanami and SunHi.

Their access methods and availability can change. If connections fail, check your network, then try another provider or an installed local voice.

## Google TTS — Free and TikTok TTS

**Google TTS — Free** is an experimental integration, separate from Google Chirp 3 HD. You can supply a Google API key in settings. With no user key, it only attempts the key configured at build time. Without either, the provider is unavailable; there is no hardcoded fallback key. Speed is adjusted during playback.

**TikTok TTS** requires a `sessionid` in settings, followed by a voice and speed selection. It also needs internet access and valid session credentials. The available voices are listed in settings.

## Google Cloud TTS — Chirp 3 HD

1. Create or select a project in [Google Cloud Console](https://console.cloud.google.com).
2. Enable the [Cloud Text-to-Speech API](https://console.cloud.google.com/apis/library/texttospeech.googleapis.com) for that project and configure billing and permissions as required for your account.
3. Create an API key on the [Credentials page](https://console.cloud.google.com/apis/credentials) and restrict its API access to Cloud Text-to-Speech API.
4. In **设置 → 语音朗读** (Settings → TTS), select **Google Chirp 3 HD**, paste the key, choose a voice and speed, then click **保存并关闭** (Save & close).

The app includes preset voices for Vietnamese, English, Japanese, Korean and Chinese. Check your Google Cloud project for current quotas and prices; this guide does not promise a fixed free allowance.

## ElevenLabs

1. Sign in or register at [ElevenLabs](https://elevenlabs.io), and confirm that your account has the required API access and quota.
2. Create a key in the account's API Keys page.
3. Choose **ElevenLabs** under **设置 → 语音朗读** (Settings → TTS), enter the key, select a voice and save.

The current integration selects voices. It does not include an in-app workflow for creating or training cloned voices, or a separate speed control. Billing and voice permissions depend on your ElevenLabs account.

## Using TTS

- Click **朗读** (Narrate) on the live page or press `⌘ T` (`Ctrl+T` on Windows) to read new translations aloud. Narration is off at each launch.
- **Supported engines:** one-way Soniox and local MLX translation can use separate TTS. Traditional two-way translation disables the button to avoid recapturing speech repeatedly.
- **Qwen and OpenAI Realtime:** the separate TTS button does not apply. Qwen generates outgoing speech natively, controlled by **译音** (Translation audio) under **发给对方** (Send to other participant). Selecting Piper does not switch Qwen's output to local synthesis.
- Open **文本朗读** (Text-to-Speech), choose **朗读声音** (Voice), type or paste text, and click **开始朗读** (Start Reading). You can pause or stop playback and switch providers in **朗读设置** (Reading Settings). Long text is synthesized in parts. Failed parts show errors. This playback path is separate from live capture.
- **Changing providers:** choose and save a provider under **设置 → 语音朗读**. Before using local TTS, confirm that the selected voice is installed.

## Troubleshooting

- **No audio:** check the narration switch, system volume and playback device. Verify the provider credentials or installed local model.
- **Local voices missing:** check the model folder and language filter. Changing the folder does not move existing models.
- **Google errors:** check the API key, enabled API, project permissions and billing. Distinguish the Google experimental option from Cloud Chirp 3 HD.
- **Edge/Microsoft/TikTok connection failures:** check the network and provider availability. TikTok also needs a valid `sessionid`.
- **Narration gets transcribed again:** use headphones and check capture devices. Lower the volume or pause capture. The Windows system-audio capture path may include the app's own playback.

Try voices, cloud integrations and real audio devices on your own computer. This guide describes implemented configuration and workflows; it does not establish end-to-end verification with every provider account.
