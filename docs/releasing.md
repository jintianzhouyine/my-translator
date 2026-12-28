# 手动构建和发布

[中文](releasing.md) · [English](releasing.en.md) · [文档目录](README.md)

MyTranslator Studio 的发布组合为 **macOS Apple Silicon（ARM64）+ Windows x64（Intel/AMD 64 位）**。
GitHub Actions 仅接受手动触发，推送代码、推送 tag 或创建 Release 草稿都不会启动构建。

## 在 Windows x64 本地打包

准备 Node.js 20+、Rust stable 及 `x86_64-pc-windows-msvc` 目标、MSVC C++ 生成工具、Windows SDK、curl.exe 和 7-Zip。在 Studio 源码根目录运行下列命令。

```powershell
powershell.exe -NoProfile -File .\scripts\build-windows-x64.ps1
```

[打包脚本](../scripts/build-windows-x64.ps1)会安装锁定的依赖、准备语音库、运行 JavaScript 和原生测试、构建 NSIS 安装包并检查程序架构与版本。安装包和 `SHA256SUMS` 保存在 `dist/windows-x64/v<版本>/`。脚本不会执行安装、推送代码或发布版本。

## 仅构建 Windows x64 安装包

1. 打开 [Build Windows x64 (no release)](https://github.com/jintianzhouyine/my-translator/actions/workflows/windows-x64.yml)，点击 **Run workflow**，选中含 Studio 改动的分支并运行。无需 tag 或 Release 草稿。
2. 在成功运行的 **Artifacts** 区下载 `MyTranslatorStudio-Windows-x64`。解压后可找到 `MyTranslatorStudio_<版本>_x64-setup.exe` 和 `SHA256SUMS`。
3. 参照 [Windows 安装指南](installation_guide_win.md) 核对文件并测试首次导入。这个工作流只上传本次运行的构建产物，不发布 Release，也不会触发应用内更新提示。

## 准备正式发布

1. 同步 `package.json`、`package-lock.json`（顶层及根包）、`src-tauri/Cargo.toml`、
   `src-tauri/Cargo.lock`（本项目条目）及 `src-tauri/tauri.conf.json` 的版本。
2. 创建 `docs/releases/v<版本>.md` 中文发布说明及 `docs/releases/v<版本>.en.md` 英文版，完成相关测试并提交。工作流使用中文文件作为 Release 正文。
3. 将提交和对应的 `v<版本>` tag 推送到 GitHub。不要把已有 tag 指向不同内容。
4. 使用该 tag 创建 Release 草稿，暂不正式发布。没有草稿时，工作流会在构建成功后创建。

## 在 GitHub 触发双平台发布

1. 打开 [Build & Release 工作流](https://github.com/jintianzhouyine/my-translator/actions/workflows/release.yml)。
2. 点击 **Run workflow**，保留 **Use workflow from: main**。
3. 在 **Existing version tag to build and publish** 中填写已有 tag，例如 `v0.10.15`。
4. 再次点击 **Run workflow**。

工作流先校验 tag、应用版本和发布说明，并将 tag 解析为固定的 commit。
macOS 和 Windows 任务都构建该 commit。两个工作流共用 [构建与校验步骤](../.github/workflows/build-installer.yml)，包括 JavaScript 与 Rust 测试、安装打包、二进制架构和版本检查。

两个平台全部通过后，工作流会将安装包文件名中的空格去掉，计算校验值并发布包含以下文件的 Release。

- `MyTranslatorStudio_<版本>_aarch64.dmg`
- `MyTranslatorStudio_<版本>_x64-setup.exe`
- `SHA256SUMS`

构建失败时草稿保持未发布状态，可先查看对应任务的日志。
草稿上传中途失败时可重跑工作流，已上传的同名草稿附件会被替换。
工作流拒绝覆盖已发布的安装包。修复代码时请使用新的版本和 tag。

## 应用内检查更新

在「设置 → 关于与更新 → 应用更新」点击「立即检查」，即可比较本仓库最新正式 Release 和已安装版本。
发现新版后点击「前往 GitHub 下载」，在 Release 页面选择适合自己电脑的安装包后安装。
GitHub 项目仓库和问题反馈也指向 `jintianzhouyine/my-translator`。

当前发布仅提供上述安装包与校验文件，不提供 Tauri 签名自动更新包或 `latest.json`，
应用不会自动下载、安装或重启。网络错误和 GitHub 限流会明确提示，可以稍后重试，
也可以直接访问 [Release 下载页](https://github.com/jintianzhouyine/my-translator/releases/latest)。

## 构建范围

- macOS 使用 `macos-15`（Apple Silicon）/ `aarch64-apple-darwin`。
- Windows 使用 `windows-2022` / `x86_64-pc-windows-msvc`。
- Windows x64 先执行 `scripts/prepare-windows-x64.ps1`，准备官方 sherpa-onnx static-MD 库，与 Rust 默认动态 CRT 匹配。
- 语音库准备会分别打印下载、校验和解压进度。下载具有连接、低速及总时限，最多尝试三次。
- Windows 使用预装 7-Zip 分两阶段解开 bzip2 和 tar，避免 tar.exe 解压停滞。
- 官方压缩包通过大小和 SHA-256 校验后才解压。准备步骤最多运行 25 分钟，失败会明确报告阶段和错误。
- 校验后的库会单独缓存，后续运行可以复用。缓存服务失败不阻止正常下载准备。
- [Windows 并存检查](../tests/windows-coexistence.ps1) 在一次性 Windows 运行器上模拟旧版文件和卸载项，验证 NSIS 安装器拒绝旧目录，并检查默认安装和卸载 Studio 后旧版文件及卸载项仍保留。
- Studio 使用 `MyTranslator Studio`、`my-translator-studio.exe` 和 `com.personal.translator.studio` 分别区分安装与卸载项、进程及用户数据。历史安装包沿用 `MyTranslator_` 前缀。
- 旧 Windows ARM64 安装包保留在历史 Release 中。
- 测试和二进制检查不能替代真实设备上的安装、云端翻译与音频路由验收。

GitHub Actions 的 macOS 14 镜像已于 2026 年 11 月 2 日退役，会报 `macos-14-arm64-us-default is not supported` 等配置错误。本工作流使用 `macos-15`。修改后需要从更新后的 `main` 新建手动运行，重跑旧任务仍会使用旧工作流。参见 [GitHub 退役公告](https://github.com/actions/runner-images/issues/13518) 和 [当前托管运行器列表](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)。
