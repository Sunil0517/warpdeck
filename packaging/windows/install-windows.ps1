param(
  [string]$RelayUrl = "ws://127.0.0.1:8787/ws",
  [string]$DeviceName = $env:COMPUTERNAME,
  [string]$UnattendedPass = ""
)

$RepoRoot = (Resolve-Path "$PSScriptRoot\..\..").Path
$AgentEntry = Join-Path $RepoRoot "packages\agent\dist\cli.js"

if (-not (Test-Path $AgentEntry)) {
  Write-Error "Build first with: npm run build"
  exit 1
}

$EnvFile = "$env:APPDATA\WarpDeck\warpdeck.env"
New-Item -ItemType Directory -Force -Path (Split-Path $EnvFile) | Out-Null
@(
  "WARPDECK_RELAY_URL=$RelayUrl"
  "WARPDECK_DEVICE_NAME=$DeviceName"
  if ($UnattendedPass) { "WARPDECK_UNATTENDED_PASS=$UnattendedPass" }
) | Set-Content $EnvFile

$Action = New-ScheduledTaskAction -Execute "node.exe" -Argument "`"$AgentEntry`" --relay `"$RelayUrl`" --name `"$DeviceName`""
$Trigger = New-ScheduledTaskTrigger -AtLogOn
$Settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName "WarpDeckAgent" -Action $Action -Trigger $Trigger -Settings $Settings -Force
Write-Host "WarpDeckAgent scheduled task registered! Start it with: Start-ScheduledTask -TaskName WarpDeckAgent"
