#requires -version 5.1
<#
.SYNOPSIS
    Устанавливает плагин dsh-1c-explorer в профиль DSH на Windows.

.DESCRIPTION
    Windows-вариант установки: не требует Node/npm на машине — в настольной сборке DSH
    уже есть свой node (resources\app\assets\dsh-node.exe) и свой pnpm
    (resources\app\assets\bin\pnpm.cmd). Скрипт берёт собранный lib\client.js из этого
    каталога, поэтому пересборка тоже не нужна.

    Каталог приложения ищется автоматически (%LOCALAPPDATA%\Programs\...,
    %PROGRAMFILES%\DeepSeek Harness\...). Переопределяется переменной DSH_APP_DIR.

.PARAMETER Uninstall
    Удалить плагин из профиля вместо установки.

.PARAMETER Profile
    Имя профиля DSH (по умолчанию web).

.PARAMETER Target
    Что устанавливать: путь к плагину (по умолчанию — этот каталог) или GitHub-спека,
    например github:owner/dsh-1c-explorer.

.PARAMETER DryRun
    Только показать найденные пути и команду, ничего не выполнять.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -Uninstall
#>
param(
    [switch]$Uninstall,
    [string]$Profile = 'web',
    [string]$Target,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $scriptDir
$packageName = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).name
$action = if ($Uninstall) { 'remove' } else { 'add' }
if ($Uninstall) { $target = $packageName } elseif ($Target) { $target = $Target } else { $target = $root }

# --- locate the DSH deployment -------------------------------------------------
$candidates = @()
if ($env:DSH_APP_DIR) {
    $candidates += $env:DSH_APP_DIR
} else {
    foreach ($base in @((Join-Path $env:LOCALAPPDATA 'Programs'), $env:LOCALAPPDATA, $env:PROGRAMFILES)) {
        if (-not $base) { continue }
        $candidates += (Join-Path $base 'deepseek-harness-desktop\resources\app')
        $candidates += (Join-Path $base 'DeepSeek Harness\resources\app')
        $candidates += (Join-Path $base 'dsh-desktop\resources\app')
    }
}

$appDir = $null
$entry = $null
foreach ($candidate in $candidates) {
    $probe = Join-Path $candidate 'node_modules\@deepseek-ai\dsh\lib\bin.js'
    if (Test-Path $probe) {
        $appDir = $candidate
        $entry = $probe
        break
    }
}
if (-not $appDir) {
    Write-Host 'Не найдена установка DSH. Проверенные каталоги:' -ForegroundColor Red
    $candidates | ForEach-Object { Write-Host "  $_" }
    Write-Host 'Задайте явно: $env:DSH_APP_DIR = "C:\путь\к\resources\app"' -ForegroundColor Yellow
    exit 1
}

$nodeExe = Join-Path $appDir 'assets\dsh-node.exe'
$pnpmCjs = Join-Path $appDir 'node_modules\pnpm\bin\pnpm.cjs'
$toolBin = Join-Path $appDir 'assets\bin'

foreach ($pair in @(@('dsh-node.exe', $nodeExe), @('bundled pnpm', $pnpmCjs), @('assets\bin', $toolBin))) {
    if (-not (Test-Path $pair[1])) {
        Write-Host "Не найдено: $($pair[0]) -> $($pair[1])" -ForegroundColor Red
        Write-Host 'Обновите настольное приложение DSH.' -ForegroundColor Yellow
        exit 1
    }
}

Write-Host "Приложение: $appDir"
Write-Host "node:       $nodeExe"
Write-Host "профиль:    $Profile"
Write-Host "действие:   $action $target"

if ($DryRun) {
    Write-Host ''
    Write-Host "Команда: `"$nodeExe`" `"$entry`" plugin --profile $Profile $action `"$target`""
    Write-Host '--DryRun: ничего не выполнено'
    exit 0
}

# --- run the CLI with the same environment the desktop app builds ---------------
# (собранный lib\client.js уже в каталоге плагина; для GitHub-спеки сборка не нужна)
$env:Path = "$toolBin;$env:Path"
$env:DSH_DESKTOP_NODE_EXECUTABLE = $nodeExe
$env:DSH_DESKTOP_PNPM_CLI = $pnpmCjs

& $nodeExe $entry plugin --profile $Profile $action $target
$code = $LASTEXITCODE
if ($code -ne 0) {
    Write-Host "Команда завершилась с кодом $code" -ForegroundColor Red
    exit $code
}

# --- report the actual profile state ------------------------------------------
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$profileDir = Join-Path $dshHome "profiles\$Profile"
$manifest = Join-Path $profileDir 'package.json'
if (Test-Path $manifest) {
    $declared = (Get-Content $manifest -Raw | ConvertFrom-Json).dependencies.$packageName
    $installedDir = Join-Path $profileDir "node_modules\$packageName"
    Write-Host ''
    Write-Host "Профиль: $profileDir"
    $declaredText = if ($declared) { $declared } else { 'нет' }
    Write-Host "  зависимость: $declaredText"
    Write-Host "  каталог пакета: $(if (Test-Path $installedDir) { 'на месте' } else { 'отсутствует' })"
    if ($Uninstall -and -not $declared) {
        Write-Host 'Удалено. Перезапустите приложение DSH.'
    } elseif (-not $Uninstall -and -not $declared) {
        Write-Host 'Установка не дала ожидаемого результата — проверьте профиль вручную.' -ForegroundColor Red
        exit 1
    }
}

if (-not $Uninstall) {
    Write-Host ''
    Write-Host 'Готово. Полностью закройте и снова откройте приложение DeepSeek Harness,' -ForegroundColor Green
    Write-Host 'после чего в шапке сессии появится вкладка «1C».' -ForegroundColor Green
}
