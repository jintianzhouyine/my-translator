# Execute the real NSIS installer on the disposable Windows release runner.
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or $env:TEST_RUNNER -ne 'github-hosted') {
    throw 'This test installs and uninstalls Studio. Use the disposable GitHub Windows host.'
}

$version = (Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json).version
$installer = (Get-Item -LiteralPath "src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\MyTranslator Studio_${version}_x64-setup.exe").FullName
$studio = Join-Path $env:LOCALAPPDATA 'MyTranslator Studio'
$legacy = Join-Path $env:LOCALAPPDATA 'MyTranslator'
$uninstall = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$studioEntry = Join-Path $uninstall 'MyTranslator Studio'
$legacyEntry = Join-Path $uninstall 'MyTranslator'
foreach ($path in @($legacy, $studio, $legacyEntry, $studioEntry)) {
    if (Test-Path -LiteralPath $path) { throw "Expected a clean runner, found $path" }
}

# A minimal previous installation. This test must never invoke its uninstaller.
New-Item -ItemType Directory -Path $legacy | Out-Null
New-Item -Path $legacyEntry -Force | Out-Null
Set-ItemProperty -LiteralPath $legacyEntry -Name DisplayName -Value 'MyTranslator'
Set-ItemProperty -LiteralPath $legacyEntry -Name DisplayVersion -Value '0.10.14'
$oldFiles = @("$legacy\my-translator.exe", "$legacy\uninstall.exe")
foreach ($path in $oldFiles) { [IO.File]::WriteAllText($path, 'legacy') }

function Assert-PreviousInstall {
    foreach ($path in $oldFiles) {
        if ([IO.File]::ReadAllText($path) -ne 'legacy') { throw "Legacy file changed at $path" }
    }
    if ((Get-ItemProperty -LiteralPath $legacyEntry).DisplayVersion -ne '0.10.14') {
        throw 'Legacy uninstall entry changed'
    }
    if (Test-Path -LiteralPath "$legacy\my-translator-studio.exe") { throw 'Overlapping installation' }
}

# NSIS requires an unquoted /D path at the end of the command line.
$blocked = Start-Process -FilePath $installer -ArgumentList "/S /NS /D=$legacy" -Wait -PassThru
if ($blocked.ExitCode -ne 2) { throw "Expected legacy folder to be refused, got $($blocked.ExitCode)" }
Assert-PreviousInstall

$install = Start-Process -FilePath $installer -ArgumentList '/S /NS' -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "Install failed with code $($install.ExitCode)" }
if (-not (Test-Path -LiteralPath "$studio\my-translator-studio.exe")) { throw 'Missing Studio executable' }
if ((Get-ItemProperty -LiteralPath $studioEntry).DisplayVersion -ne $version) { throw 'Wrong uninstall entry' }
Assert-PreviousInstall

$remove = Start-Process -FilePath "$studio\uninstall.exe" -ArgumentList '/S' -Wait -PassThru
if ($remove.ExitCode -ne 0 -or (Test-Path -LiteralPath $studioEntry)) { throw 'Studio uninstall failed' }
Assert-PreviousInstall
