# 语音朗读（TTS）指南

[中文](tts_guide.md) · [English](tts_guide.en.md) · [越南语旧版](tts_guide_vi.md) · [文档目录](README.md)

语音朗读把译文或「文本朗读」页面的文字合成为声音。它与识别、翻译是不同环节：本地朗读不代表整条翻译链路离线。Qwen 双向通话直接使用模型生成的译音，具体见 [Qwen 配置](qwen-duplex.md)。

## 支持的服务

当前设置中有 7 种提供方：

| 提供方 | 运行位置与凭据 | 语速设置 |
| --- | --- | --- |
| Edge TTS（默认） | 在线，无需自行填写 API Key | -50% 至 +100% |
| Microsoft v2 | 在线，无需自行填写 API Key | -50% 至 +100% |
| Google TTS — 免费 | 在线，可填用户 API Key；也可使用构建时配置的密钥，两者都没有时不可用 | 0.5–2.0 倍，播放端调整 |
| TikTok TTS | 在线，需要 TikTok `sessionid` | 0.5–2.0 倍，播放端调整 |
| 本地离线朗读（Piper） | 本机 CPU；首次需下载声音模型，之后无需接口 | 0.5–3.0 倍 |
| Google Chirp 3 HD | 在线，需要启用 Cloud Text-to-Speech API 的 Google Cloud API Key | 0.5–2.0 倍 |
| ElevenLabs | 在线，需要 ElevenLabs API Key | 当前无独立语速控件 |

界面中的「免费」是服务分类，不保证外部服务长期可用或无限调用。云端提供方会接收待朗读文本；费用、额度、语种和可用性以各服务账号的当前说明为准。旧版文档中的定价、延迟与合成速度不是本项目的当前性能承诺。

## 本地离线朗读

本地实现使用 sherpa-onnx 运行 Piper（VITS）声音模型，包含本地发音处理，合成时不上传文字、不需要 API Key，也不要求独立 GPU。首次下载模型需要联网；实际延迟与内存占用随 CPU、声音模型、文本长度和并行任务变化。

1. 打开「设置 → 语音朗读」，在「朗读服务」中选择「本地离线朗读」。
2. 选择语言筛选声音。当前内置目录提供越南语和英语模型，不包含中文模型；不要把选择本地提供方理解为已经支持所有翻译目标语言。
3. 在「模型文件夹」确认保存位置。点击声音旁的「下载」，文件会直接保存到这里。
4. 下载完成后选中声音，点击「保存并关闭」，再开启译文朗读或到「文本朗读」播放文字。

MyTranslator Studio 的默认声音模型目录为 Windows 上的 `%APPDATA%\com.personal.translator.studio\piper-models` 和 macOS 上的 `~/Library/Application Support/com.personal.translator.studio/piper-models`。导入旧版设置时不复制模型文件。如果旧版使用默认目录，可在 Studio 重新下载。若使用自定义目录，Studio 会沿用这个目录，删除其中的模型会影响共用该目录的版本。

- 下载时显示进度，完成后校验 SHA-256。模型通常为数十 MiB，具体大小见列表。
- 删除按钮会实际删除本地模型，释放磁盘空间。
- 「更改存储位置」和「恢复默认存储位置」只切换当前目录，不会搬迁已下载的模型。
- 已下载模型可以完全离线合成。目录中的声音包括越南语 VAIS1000、25 hours、自定义越南语声音，以及英语 Ryan、Lessac；以应用当前列表和可下载状态为准。

## Edge TTS 与 Microsoft v2

两者都是在线 Microsoft 语音路径，不能在断网时当作离线功能使用。选择提供方、声音和语速后保存即可，不需要自行填写 API Key。Microsoft v2 可以在设置中按越南语或英语筛选声音；Edge 提供方有中文、英语、越南语、日语、韩语等预设声音，例如 Xiaoxiao、Jenny、HoaiMy、Nanami、SunHi。

这类服务的接入方式和可用性可能变化。连接失败时先检查网络，再尝试其他提供方或已下载的本地模型。

## Google TTS — 免费与 TikTok TTS

**Google TTS — 免费** 是实验接入，与 Google Chirp 3 HD 是两个独立选项。在设置中可以填写自己的 Google API Key；未填时只会尝试构建时配置的密钥。没有任何可用密钥时服务不可用，不会使用硬编码的备用密钥。语速由播放端调整。

**TikTok TTS** 需要在设置中填写 `sessionid`，然后选择声音和语速。它同样需要网络；没有有效会话凭据时不能使用。可用声音以设置列表为准。

## Google Cloud TTS — Chirp 3 HD

1. 在 [Google Cloud Console](https://console.cloud.google.com) 新建或选择项目。
2. 为该项目启用 [Cloud Text-to-Speech API](https://console.cloud.google.com/apis/library/texttospeech.googleapis.com)，按账号要求配置结算和权限。
3. 在 [凭据页面](https://console.cloud.google.com/apis/credentials) 创建 API Key，并将其 API 使用范围限制为 Cloud Text-to-Speech API。
4. 在「设置 → 语音朗读」选择「Google Chirp 3 HD」，填入密钥，选择声音、语速，点击「保存并关闭」。

应用提供越南语、英语、日语、韩语和中文的预设声音。具体服务额度和价格请查看自己的 Google Cloud 项目；此指南不固定承诺免费额度。

## ElevenLabs

1. 在 [ElevenLabs](https://elevenlabs.io) 登录或注册，确认账号具备所需 API 使用权限和额度。
2. 在账号的 API Keys 页面创建密钥。
3. 在「设置 → 语音朗读」选择「ElevenLabs」，填入密钥、选择声音并保存。

当前集成支持选择声音，未提供在应用内创建或训练克隆声音的流程；也没有独立语速控件。费用和声音权限由自己的 ElevenLabs 账号决定。

## 使用方式

- **实时译文朗读**：在实时页点击「朗读」，或按 `⌘ T`（Windows 为 `Ctrl+T`）。每次启动时默认关闭。启用后随译文生成进行朗读。
- **适用引擎**：单向的 Soniox／本地 MLX 可以使用独立 TTS。传统双向翻译会禁用该按钮，避免声音反复采集。
- **Qwen 与 OpenAI Realtime**：独立 TTS 按钮不适用。Qwen 出站译音由模型原生生成，受实时页「发给对方」中的「译音」开关控制，不会因为选择 Piper 就改成本地合成。
- **阅读文字**：进入「文本朗读」，选择「朗读声音」，输入或粘贴文字并点击「开始朗读」。可随时暂停或停止，点击「朗读设置」可切换服务。长文本按段合成，失败段会显示错误；此音频路径与实时采集分开。
- **切换提供方**：在「设置 → 语音朗读」选择并保存；使用已下载的本地模型前须确认声音已安装。

## 排查问题

- **没有声音**：检查朗读按钮、系统音量和播放设备；确认提供方凭据或本地模型有效。
- **本地声音找不到**：检查模型文件夹与语言筛选；更改目录不会移动旧模型。
- **Google 报错**：确认 API Key、API 启用状态、项目权限及结算；不要混淆 Google 免费实验选项与 Cloud Chirp 3 HD。
- **Edge／Microsoft／TikTok 连接失败**：确认网络及服务可用性，TikTok 还需有效 `sessionid`。
- **朗读被再次识别**：使用耳机并检查采集设备。降低音量或暂停采集；Windows 的系统声音采集路径可能包含应用自身的播放。

声音模型、云接口和真实设备的效果需要在自己的电脑上试听。本指南描述项目已实现的配置和流程，不代表对所有提供方做过当前账号的端到端验收。
