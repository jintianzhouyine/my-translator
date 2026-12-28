# Manual builds and releases

[中文](releasing.md) · [English](releasing.en.md) · [Documentation](README.en.md)

MyTranslator Studio targets **macOS Apple Silicon (ARM64) and Windows x64 (64-bit Intel/AMD)**.
GitHub Actions builds run only when manually dispatched. Pushing code or tags, or creating a Release draft, does not start a build.

## Build on a Windows x64 PC

Install Node.js 20+, Rust stable with the `x86_64-pc-windows-msvc` target, MSVC C++ Build Tools, the Windows SDK, curl.exe and 7-Zip. Run this from the Studio source root.

```powershell
powershell.exe -NoProfile -File .\scripts\build-windows-x64.ps1
```

The [build script](../scripts/build-windows-x64.ps1) installs locked dependencies, prepares the speech library, runs the JavaScript and native tests, builds NSIS and verifies the application architecture and version. Find the installer and `SHA256SUMS` in `dist/windows-x64/v<version>/`. The script leaves installation and publication to you.

## Build a Windows x64 installer without publishing

1. Open [Build Windows x64 (no release)](https://github.com/jintianzhouyine/my-translator/actions/workflows/windows-x64.yml), click **Run workflow**, choose a branch containing the Studio changes, and run it. No tag or draft Release is required.
2. Download `MyTranslatorStudio-Windows-x64` from **Artifacts** on the successful run. Extract the archive to get `MyTranslatorStudio_<version>_x64-setup.exe` and `SHA256SUMS`.
3. Follow the [Windows installation guide](installation_guide_win.en.md) to verify the file and test settings import. This workflow only uploads artifacts to that run. It does not publish a Release or trigger in-app update notices.

## Prepare a public release

1. Update the version in `package.json`, `package-lock.json` (both the top-level value and root package), `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` (the project entry), and `src-tauri/tauri.conf.json`.
2. Write the Chinese release notes at `docs/releases/v<version>.md` and their English companion at `docs/releases/v<version>.en.md`, complete the relevant checks, and commit the changes. The workflow uses the Chinese file as the Release body.
3. Push the commit and its corresponding `v<version>` tag to GitHub. Do not move an existing version tag to different content.
4. Create a draft Release using that tag. Leave it unpublished. If no draft exists, the workflow creates a Release after a successful build.

## Publish both platforms from GitHub

1. Open the [Build & Release workflow](https://github.com/jintianzhouyine/my-translator/actions/workflows/release.yml).
2. Click **Run workflow** and keep **Use workflow from: main**.
3. Enter an existing tag in **Existing version tag to build and publish**, for example `v0.10.15`.
4. Click **Run workflow** again.

The workflow validates the tag, application version and release notes, then resolves the tag to a fixed commit. Both platform jobs build that commit. Both workflows use the [same build and verification steps](../.github/workflows/build-installer.yml) to run JavaScript and Rust tests, build the installer, and check the binary’s architecture and version.

Once both platforms pass, the workflow removes spaces from the installer filenames, calculates checksums, and publishes a Release with the following files.

- `MyTranslatorStudio_<version>_aarch64.dmg`
- `MyTranslatorStudio_<version>_x64-setup.exe`
- `SHA256SUMS`

A failed build leaves the draft unpublished. Inspect the failed job’s logs before changing the code. Rerunning the workflow after a partial upload replaces draft assets with the same names. The workflow refuses to overwrite installers on a published Release. Code fixes should use a new version and tag.

## In-app update checks

Under **设置 → 关于与更新 → 应用更新** (Settings → About and Updates → App Updates), click **立即检查** (Check Now) to compare the latest published Release with the installed version. If an update is found, click **前往 GitHub 下载** (Download from GitHub), choose the installer for your computer, and install it. The repository and issue links also point to `jintianzhouyine/my-translator`.

Releases provide the installers and checksum file above. They do not include Tauri signed updater packages or `latest.json`. The app does not download, install or restart itself automatically. Network failures and GitHub rate limits show an error, so you can retry later or visit the [latest Release page](https://github.com/jintianzhouyine/my-translator/releases/latest) directly.

## Build details

- macOS uses `macos-15` (Apple Silicon) with `aarch64-apple-darwin`.
- Windows uses `windows-2022` with `x86_64-pc-windows-msvc`.
- Windows x64 first runs `scripts/prepare-windows-x64.ps1` to prepare the official sherpa-onnx static-MD libraries, matching Rust's default dynamic CRT.
- Speech-library preparation reports download, checksum and extraction progress. Downloads have connection, low-speed and total time limits, with up to three attempts.
- Windows uses the preinstalled 7-Zip to unpack bzip2 and tar in two stages, avoiding stalled `tar.exe` extraction.
- Archives must pass size and SHA-256 checks before extraction. The preparation step has a 25-minute limit and reports the failing stage and error.
- Verified libraries have a separate cache for later runs. A cache-service failure does not prevent normal download and preparation.
- The [Windows coexistence check](../tests/windows-coexistence.ps1) simulates the previous installation’s files and uninstall entry on a disposable runner. It verifies that NSIS rejects the old folder and preserves those files and the uninstall entry through a default Studio install and uninstall.
- Studio uses `MyTranslator Studio` for installation and uninstallation, `my-translator-studio.exe` for its process, and `com.personal.translator.studio` for its data. Historical installer names start with `MyTranslator_`.
- Older Windows ARM64 installers remain in historical Releases.
- Tests and binary checks do not replace installation, cloud translation and audio-routing acceptance tests on real devices.

GitHub Actions retired all macOS 14 images on November 2, 2026, causing configuration errors such as `macos-14-arm64-us-default is not supported`. This workflow uses the supported `macos-15` image. Start a new manual run from the updated `main`. Rerunning an old job still uses its old workflow. See the [GitHub retirement announcement](https://github.com/actions/runner-images/issues/13518) and [current hosted runner list](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).
