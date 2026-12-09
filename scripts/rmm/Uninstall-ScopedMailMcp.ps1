<#
.SYNOPSIS
  RMM uninstall. Run as SYSTEM.

  Removes the program and machine config, takes the server out of every local
  profile's Claude Desktop config, and deletes each profile's sign-in token and audit
  log (keep them with KeepUserData=true).

  Settings:
    KeepUserData   true = keep %LOCALAPPDATA%\ScopedMailMcp in each profile

  Exit code 0 on success, 1 on failure.
#>
# ---- settings: Syncro script variables, Tactical RMM script arguments (-Name value),
# ---- or environment variables SMM_<Name>. No param() block on purpose: Syncro inserts
# ---- its variables at the top of the script, which a param() block can't follow.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
trap { Write-Output "ERROR: $($_.Exception.Message)"; exit 1 }

$smmArgs = @{}
for ($i = 0; $i -lt $args.Count; $i++) {
  $a = [string]$args[$i]
  if ($a -match '^-([A-Za-z]\w*)$') {
    $next = if ($i + 1 -lt $args.Count) { [string]$args[$i + 1] } else { $null }
    if ($null -ne $next -and -not $next.StartsWith('-')) { $smmArgs[$Matches[1]] = $next; $i++ }
    else { $smmArgs[$Matches[1]] = 'true' }
  }
}
function Get-Setting([string] $Name, [switch] $Required) {
  if ($smmArgs.ContainsKey($Name)) { return $smmArgs[$Name] }
  $v = Get-Variable -Name $Name -Scope Script -ValueOnly -ErrorAction SilentlyContinue
  if ($null -ne $v -and "$v" -ne '') { return [string]$v }
  $e = [Environment]::GetEnvironmentVariable("SMM_$Name")
  if ($e) { return $e }
  if ($Required) { throw "Missing setting '$Name' (script argument -$Name, Syncro variable `$$Name, or environment variable SMM_$Name)." }
  return $null
}
function Test-True($v) { return [bool]($v -and "$v" -match '^(1|true|yes|y|on)$') }
function Get-PowerShell64 {
  # RMM agents may run 32-bit PowerShell; child scripts must run 64-bit.
  if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) {
    return Join-Path $env:WINDIR 'sysnative\WindowsPowerShell\v1.0\powershell.exe'
  }
  return Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
}
$programFiles = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
# ---- end settings ----

$serverName = 'scoped-mail'
$keep = Test-True (Get-Setting KeepUserData)
$profiles = Get-CimInstance Win32_UserProfile | Where-Object { -not $_.Special -and $_.LocalPath }
foreach ($p in $profiles) {
  $configs = @(Join-Path $p.LocalPath 'AppData\Roaming\Claude\claude_desktop_config.json')
  $configs += @(Get-ChildItem -Path (Join-Path $p.LocalPath 'AppData\Local\Claude-Data\claude_*\claude_desktop_config.json') -Force -ErrorAction SilentlyContinue | ForEach-Object FullName)
  $configs += @(Get-ChildItem -Path (Join-Path $p.LocalPath 'AppData\Local\Packages\Claude_*\LocalCache\Roaming\Claude\claude_desktop_config.json') -Force -ErrorAction SilentlyContinue | ForEach-Object FullName)
  foreach ($claudeConfig in $configs) {
    if (-not (Test-Path -LiteralPath $claudeConfig)) { continue }
    $text = [IO.File]::ReadAllText($claudeConfig)
    if (-not $text.Trim()) { continue }
    $root = $text | ConvertFrom-Json
    if ($root.PSObject.Properties.Name -contains 'mcpServers' -and $root.mcpServers.PSObject.Properties.Name -contains $serverName) {
      Copy-Item -LiteralPath $claudeConfig "$claudeConfig.bak-$(Get-Date -Format yyyyMMddHHmmss)"
      $root.mcpServers.PSObject.Properties.Remove($serverName)
      [IO.File]::WriteAllText($claudeConfig, ($root | ConvertTo-Json -Depth 20), (New-Object Text.UTF8Encoding($false)))
      Write-Output "Removed from Claude Desktop: $claudeConfig"
    }
  }
  $data = Join-Path $p.LocalPath 'AppData\Local\ScopedMailMcp'
  if (-not $keep -and (Test-Path -LiteralPath $data)) {
    Remove-Item -LiteralPath $data -Recurse -Force
    Write-Output "Removed sign-in and audit log: $data"
  }
}
foreach ($d in (Join-Path $programFiles 'ScopedMailMcp'), (Join-Path $env:ProgramData 'ScopedMailMcp')) {
  if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Recurse -Force; Write-Output "Removed $d" }
}
Write-Output 'Uninstall complete. Users should restart Claude Desktop.'
exit 0
