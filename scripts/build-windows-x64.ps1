# Local Windows build. Requires Node.js 20+, Rust with the x64 MSVC target,
# Visual C++ Build Tools, the Windows SDK, curl.exe and 7-Zip.
# The installer is only packaged and checksummed. Never run it on the build host.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run this script on Windows.' }

function Invoke-StudioBuildCommand([string]$Program, [string[]]$Arguments) {
    Write-Host "> $Program $Arguments"
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program $Arguments failed with exit code $LASTEXITCODE" }
}

$target = 'x86_64-pc-windows-msvc'
$root = Split-Path -Parent $PSScriptRoot
$oldTarget = $env:CARGO_TARGET_DIR
$oldLibraries = $env:SHERPA_ONNX_LIB_DIR
Push-Location -LiteralPath $root
try {
    # Keep Tauri's output and verify-release.mjs pointed at the same build.
    $env:CARGO_TARGET_DIR = Join-Path $root 'src-tauri/target'
    Invoke-StudioBuildCommand 'node.exe' @('-e', "if (parseInt(process.versions.node) < 20) throw Error('Node.js 20+ required')")
    Invoke-StudioBuildCommand 'npm.cmd' @('ci')

    & (Join-Path $PSScriptRoot 'prepare-windows-x64.ps1')

    Invoke-StudioBuildCommand 'npm.cmd' @('test')
    Invoke-StudioBuildCommand 'cargo.exe' @('test', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', '--lib', '--target', $target)
    Invoke-StudioBuildCommand 'npm.cmd' @('run', 'tauri', '--', 'build', '--target', $target, '--bundles', 'nsis')
    Invoke-StudioBuildCommand 'node.exe' @('scripts/verify-release.mjs', $target)

    # A local build tree can contain other versions. Stage only the current one.
    $config = Get-Content -LiteralPath 'src-tauri/tauri.conf.json' -Encoding UTF8 -Raw | ConvertFrom-Json
    $version = $config.version
    $name = "$($config.productName)_${version}_x64-setup.exe"
    $source = Join-Path $env:CARGO_TARGET_DIR "$target/release/bundle/nsis/$name"
    if ((Get-Item -LiteralPath $source).Length -eq 0) { throw 'The installer is empty.' }
    $output = Join-Path $root "dist/windows-x64/v$version"
    [IO.Directory]::CreateDirectory($output) | Out-Null
    $name = $name.Replace(' ', '')
    $installer = Join-Path $output $name
    $sums = Join-Path $output 'SHA256SUMS'
    Copy-Item -LiteralPath $source -Destination $installer
    $hash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
    [IO.File]::WriteAllText($sums, "$hash  $name`n", [Text.Encoding]::ASCII)
    Write-Host "Installer  $installer"
    Write-Host "SHA-256    $hash"
    Write-Host "Checksums  $sums"
} finally {
    $env:CARGO_TARGET_DIR = $oldTarget
    $env:SHERPA_ONNX_LIB_DIR = $oldLibraries
    Pop-Location
}
