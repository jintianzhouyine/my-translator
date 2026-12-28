# Use MD speech libraries to match Rust's default dynamic Windows CRT.
# The Node helper supplies bounded downloads, progress, verification and caching.
$ErrorActionPreference = 'Stop'

# Isolate the helper's output from any other variables in a GitHub Actions step.
$githubEnv = $env:GITHUB_ENV
$envFile = [IO.Path]::GetTempFileName()
try {
    $env:GITHUB_ENV = $envFile
    node (Join-Path $PSScriptRoot 'prepare-windows-speech.mjs')
    if ($LASTEXITCODE -ne 0) { throw "Speech library preparation failed with exit code $LASTEXITCODE" }

    $entry = [IO.File]::ReadAllText($envFile).TrimEnd()
    if ($entry -notmatch '^SHERPA_ONNX_LIB_DIR=([^\r\n]+)$' -or
        -not (Test-Path -LiteralPath $Matches[1] -PathType Container)) {
        throw 'Speech library preparation did not return a valid directory.'
    }
    # Export to subsequent CI steps and to the current shell for local development.
    if ($githubEnv) { [IO.File]::AppendAllText($githubEnv, "$entry`n") }
    $env:SHERPA_ONNX_LIB_DIR = $Matches[1]
} finally {
    $env:GITHUB_ENV = $githubEnv
    Remove-Item -LiteralPath $envFile -ErrorAction SilentlyContinue
}
