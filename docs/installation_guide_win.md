# Windows 安装与使用指南

**简体中文** | [English](installation_guide_win.en.md) | [Tiếng Việt（旧版）](installation_guide_win_vi.md)

本指南适用于 **MyTranslator Studio 0.10.15 起的 Windows x64 版本**。Studio 可以与旧版 MyTranslator 并存，首次启动时会自动读取旧版设置。

## 准备条件

- Windows 10/11，Intel/AMD 64 位（x64）电脑。
- Microsoft Edge WebView2 Runtime；应用提示缺失时需先安装。
- 网络，以及所选云服务的 API Key。Qwen 还需要百炼业务空间 ID 和匹配的服务地域。
- 只有向会议软件发送译音时，才需要另外安装虚拟音频驱动；仅看字幕不需要。

Studio 安装包面向 x64 电脑。旧 Windows ARM64 安装包保留在 [v0.10.0](https://github.com/jintianzhouyine/my-translator/releases/tag/v0.10.0)。本地 MLX 翻译仅支持 Apple Silicon Mac，Windows 请使用云端引擎；本地 Piper TTS 是单独的功能，可在 Windows 使用。

云服务费用和额度以服务商控制台为准。只需配置准备使用的引擎，无需为所有服务申请密钥。

## 下载与安装

1. 在 [Releases](https://github.com/jintianzhouyine/my-translator/releases) 选择 Studio 版本，下载 `MyTranslatorStudio_<版本>_x64-setup.exe` 和同一版本的 `SHA256SUMS`。以 `MyTranslator_` 开头的是旧版安装包。也可通过 [Windows 单独构建流程](releasing.md) 获取测试包。
2. 在下载目录打开 PowerShell，运行 `Get-FileHash -Algorithm SHA256 ".\MyTranslatorStudio_0.10.15_x64-setup.exe"`，将文件名换成实际版本，确认结果与 `SHA256SUMS` 对应行一致后再安装。
3. 双击安装包，建议保留默认目录 `%LOCALAPPDATA%\MyTranslator Studio`。无需卸载旧版。手动选中含旧版程序的目录时，安装器会中止安装，请重新运行并选择独立目录。
4. 从开始菜单启动 **MyTranslator Studio**。两版在 Windows 应用列表中各有独立的卸载项。

安装包未使用发行者证书签名，Windows SmartScreen 可能显示「Windows 已保护你的电脑」。确认文件来自本仓库后，若系统提供此选项，可点击「更多信息」→「仍要运行」。企业管理策略可能不允许继续，需遵循本机限制。

以下截图来自旧版，安装程序名称和界面语言可能不同。

![SmartScreen 提示中的更多信息](user_manual_win/mytrans_win_01.png)

![SmartScreen 提示中的仍要运行](user_manual_win/mytrans_win_02.png)

![安装完成并运行应用](user_manual_win/mytrans_win_06.png)

## 旧版配置如何导入

Studio 首先检查自己的 `settings.json`。如果文件尚不存在，就从当前 Windows 用户的旧版目录读取并校验配置，将有效文件复制到 Studio 目录。后续两版分别保存设置，互不回写。

| 版本 | 配置文件 |
| --- | --- |
| 旧版 MyTranslator | `%APPDATA%\com.personal.translator\settings.json` |
| MyTranslator Studio | `%APPDATA%\com.personal.translator.studio\settings.json` |

- 翻译引擎、API 密钥、语言、通话设备、词典、朗读和字幕设置随文件导入。配置含敏感信息，请勿随问题反馈一起发送。
- 翻译记录、诊断日志、窗口偏好和本地语音模型文件不复制。旧版默认目录中的 Piper 模型可在 Studio 重新下载。若旧版指定了自定义模型目录，Studio 会沿用该目录，在其中删除模型会影响共用目录的版本。
- 找不到旧版配置时，Studio 使用默认设置。若提示旧版文件无法读取，可在保存新配置前修复旧文件并重启 Studio 以重试，也可直接保存一份新配置。
- 若 Studio 已有配置无法读取，将暂停保存以保护文件。请先备份该文件，修复内容或访问权限后重启。旧版配置不会覆盖已有的 Studio 文件。

## 选择与配置引擎

导入成功后，在「实时翻译」确认引擎、语言和设备。首次配置可点击「选择翻译引擎并配置密钥」。以后可在实时页顶部切换引擎和语言，翻译中请先暂停。选择引擎不会自动采集声音或启动云端付费会话。

| 引擎 | 配置 | 使用方式 |
| --- | --- | --- |
| **Qwen3.8 实时通话翻译** | 百炼 API Key、业务空间 ID、北京或新加坡地域 | 对方声音转本机字幕，自己的声音生成译音；支持分方向词典和音频文件翻译 |
| **Soniox** | Soniox API Key | 实时识别与文字翻译；可启用独立 TTS |
| **OpenAI Realtime** | OpenAI API Key | 单向云端实时字幕；当前启动流程关闭语音播放，也不使用 Soniox 的双向模式或独立 TTS |

打开「设置 → 翻译引擎」，选择所需引擎，填写配置并「保存并关闭」。未填写密钥时仍可选择云引擎，但开始前会校验配置；密钥格式提示不代表模型权限或余额已验证。

### 先测试 Qwen 字幕

1. 填写同一地域的百炼 API Key、业务空间 ID 与服务地域。
2. 设置「我阅读字幕的语言」，先关闭「双向通话」。
3. 将「会议播放／恢复设备」选为实际播放对方声音的耳机，保存后播放会议或视频音频，再点击「开始翻译」。
4. 在实时页选择「双语对照」查看原文和译文，也可切换「仅译文」或「分栏」。更多选项见「设置 → 字幕显示」。

### 用 Qwen 把译音发给对方

1. 安装与电脑系统兼容的虚拟音频驱动，例如标准 VB-CABLE，然后点击「刷新设备」。驱动不包含在本应用中。
2. 开启「双向通话」，选择真实麦克风，把「对方听到的语言」设为另一种语言。
3. 把「发给对方的译音输出」设为虚拟线的**播放端**，例如 `CABLE Input`。
4. 保持自动管理系统默认设备开启时，标准 VB-CABLE（含 A/B/C/D）可自动配对，会议软件选择「系统默认麦克风」。手动管理时，会议麦克风需选择对应的**录音端**，例如 `CABLE Output`。
5. 会议扬声器与「会议播放／恢复设备」均使用真实耳机，不能设为同一条虚拟线，以免把译音再次识别。

实时页的「发给对方」有原声和译音的独立开关及音量。暂停、停止或正常退出时，自动管理会尝试恢复记录的系统输入、输出和通信设备；原设备断开时会提示失败并保留恢复记录。强制结束只能在下次启动时尝试恢复。

完整设置、手动路由和 Excel 词典导入见 [Qwen 双向通话指南](qwen-duplex.md)。

## 日常使用

- **系统声音**：播放视频或会议声音并点击「开始翻译」，无需为单纯的系统声音字幕安装虚拟音频线。Soniox 等引擎可选择系统声音、麦克风或两者；Qwen 使用独立通话配置。
- **双语字幕**：支持原文／译文上下或双栏显示，见 [实时双语字幕](live-subtitles.md)。
- **朗读译文**：文字引擎可以使用本地 Piper 或云端 TTS，见 [TTS 指南](tts_guide.md)。Qwen 的通话译音由翻译模型直接生成。
- **音频文件**：在「音频翻译」选择本地文件。自动解码和切分需要本机可找到 FFmpeg／ffprobe，或使用「导入已切分音频」。支持点击译文回放以及字幕导出，见 [音频文件翻译](audio-file-translation.md)。
- **历史记录**：在「翻译记录」查看保存的会话；文件翻译结果应在换文件或退出前自行导出。

## 常用快捷键

在未向输入框、文本框或下拉框输入内容时使用：

| 快捷键 | 操作 |
| --- | --- |
| `Ctrl+Enter` | 执行实时页主按钮操作，如开始、继续或结束翻译 |
| `Ctrl+,` | 打开设置 |
| `Esc` | 关闭设置或快捷键说明 |
| `Ctrl+1` / `Ctrl+2` / `Ctrl+3` | Soniox 和 OpenAI 的系统声音／麦克风／两者 |
| `Ctrl+T` | 切换独立 TTS（支持的引擎） |
| `?` | 查看快捷键说明 |

## 常见问题

| 问题 | 检查方向 |
| --- | --- |
| 应用无法启动并提示 WebView2 | 按错误提示安装 [Microsoft WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/)，然后重新打开应用 |
| 无法使用麦克风 | 检查 Windows 隐私设置中的麦克风及桌面应用访问权限，并确认设备可用 |
| 没有系统声音字幕 | 确认正在播放声音，采集设备与实际会议播放设备一致；检查引擎配置、网络及错误信息 |
| Qwen 连接失败 | 核对密钥、业务空间和地域一致，检查账号模型权限、余额及具体错误 |
| 对方听不到译音 | 检查译音开关和音量、虚拟设备播放端／录音端是否对应，以及会议是否使用预期麦克风 |
| 重复翻译或回声 | 用耳机，分开会议播放设备与译音输出，不要从同一虚拟线采集系统声音 |
| 停止后默认设备异常 | 在系统声音设置确认真实输入／输出，重连原设备后重试恢复；详见 Qwen 指南 |
| 长音频不能切分 | 检查 FFmpeg／ffprobe，或手动导入连续、完整且有序的已切分文件 |

## 检查更新

在「设置 → 关于与更新 → 应用更新」点击「立即检查」。如有新版本，点击「前往 GitHub 下载」，选择 Studio 的 x64 安装包，关闭 Studio 后再运行安装程序。更新提示只参考正式 Release。应用不会自动下载安装包或重启。
