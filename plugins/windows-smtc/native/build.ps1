param(
    [string]$OutExe = (Join-Path (Split-Path $PSScriptRoot -Parent) "bin\ypm-smtc-bridge.exe")
)

$ErrorActionPreference = "Stop"

$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (-not (Test-Path $vswhere)) { throw "vswhere.exe not found" }
$vsPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vsPath) { throw "Visual Studio C++ Build Tools not found" }

$msvcRoot = Get-ChildItem (Join-Path $vsPath "VC\Tools\MSVC") -Directory | Sort-Object Name -Descending | Select-Object -First 1
if (-not $msvcRoot) { throw "MSVC toolset directory not found" }
$clExe = Join-Path $msvcRoot.FullName "bin\Hostx64\x64\cl.exe"
$linkDir = Join-Path $msvcRoot.FullName "bin\Hostx64\x64"
$msvcInc = Join-Path $msvcRoot.FullName "include"
$msvcLib = Join-Path $msvcRoot.FullName "lib\x64"

$kitsRoot = "${env:ProgramFiles(x86)}\Windows Kits\10"
$sdkVer = (Get-ChildItem (Join-Path $kitsRoot "Include") -Directory | Sort-Object Name -Descending | Select-Object -First 1).Name
if (-not $sdkVer) { throw "Windows 10/11 SDK not found" }

$env:INCLUDE = @(
    $msvcInc,
    "$kitsRoot\Include\$sdkVer\ucrt",
    "$kitsRoot\Include\$sdkVer\shared",
    "$kitsRoot\Include\$sdkVer\um",
    "$kitsRoot\Include\$sdkVer\winrt",
    "$kitsRoot\Include\$sdkVer\cppwinrt"
) -join ";"

$env:LIB = @(
    $msvcLib,
    "$kitsRoot\Lib\$sdkVer\ucrt\x64",
    "$kitsRoot\Lib\$sdkVer\um\x64"
) -join ";"

$env:PATH = "$linkDir;$env:PATH"

$outDir = Split-Path $OutExe -Parent
New-Item -ItemType Directory -Path $outDir -Force | Out-Null
$src = Join-Path $PSScriptRoot "smtc_bridge.cpp"
$obj = Join-Path $env:TEMP "ypm_smtc_bridge_$PID.obj"

try {
    & $clExe /nologo /std:c++17 /EHsc /MT /O2 /W4 /WX /wd4100 /utf-8 /DUNICODE /D_UNICODE /D_SILENCE_EXPERIMENTAL_COROUTINE_DEPRECATION_WARNINGS $src "/Fo$obj" "/Fe$OutExe" /link windowsapp.lib user32.lib shell32.lib ole32.lib shcore.lib shlwapi.lib advapi32.lib /SUBSYSTEM:CONSOLE
    if ($LASTEXITCODE -ne 0) { throw "cl.exe failed with exit code $LASTEXITCODE" }
} finally {
    Remove-Item $obj -Force -ErrorAction SilentlyContinue
}
Write-Host "Built $OutExe (MSVC $($msvcRoot.Name), SDK $sdkVer)"
