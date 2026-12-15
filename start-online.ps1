# Запуск ВкусДоставки в интернете с этого компьютера:
# сервер + бесплатный туннель Cloudflare с адресом вида https://xxx.trycloudflare.com
#
#   powershell -ExecutionPolicy Bypass -File start-online.ps1
#
# Остановить — Ctrl+C. Адрес туннеля новый при каждом запуске.

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = "C:\Program Files\nodejs\node.exe" }
$cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $cloudflared) { $cloudflared = "C:\Program Files (x86)\cloudflared\cloudflared.exe" }

foreach ($exe in @($node, $cloudflared)) {
  if (-not (Test-Path $exe)) { Write-Host "Не найдена программа: $exe" -ForegroundColor Red; exit 1 }
}

$server = Start-Process -FilePath $node -ArgumentList "server.js" -PassThru -NoNewWindow
Start-Sleep -Seconds 1
if ($server.HasExited) { Write-Host "Сервер не запустился. Возможно, порт 3000 уже занят." -ForegroundColor Red; exit 1 }

Write-Host ""
Write-Host "Открываю туннель... Публичный адрес появится ниже в рамке (https://....trycloudflare.com)." -ForegroundColor Cyan
Write-Host "Панель ресторана: тот же адрес + /admin.html" -ForegroundColor Cyan
Write-Host "Новый адрес начинает открываться примерно через минуту — если сразу пишет «не найден», подождите." -ForegroundColor Cyan
Write-Host ""

try {
  & $cloudflared tunnel --no-autoupdate --url http://localhost:3000
} finally {
  if (-not $server.HasExited) { Stop-Process -Id $server.Id -Confirm:$false }
  Write-Host "Сервер и туннель остановлены."
}
