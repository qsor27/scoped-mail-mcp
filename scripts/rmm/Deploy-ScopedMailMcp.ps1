<#
.SYNOPSIS
  RMM deploy (Syncro / Tactical RMM). Run as SYSTEM.

  Downloads (or takes) the release zip, checks it against the SHA-256 you pin in the
  RMM script, and runs the release's install.ps1.

  Settings:
    ZipUrl      HTTPS URL of scoped-mail-mcp-<version>.zip   (or ZipPath)
    ZipPath     Local path to the zip (e.g. a Syncro script file)
    ZipSha256   SHA-256 of the zip from the release notes     (required)
    TenantId, ClientId, Account, RootFolder                   (required)
                RootFolder: one folder, or several separated by ; e.g. Inbox/AI;Inbox/Invoices
    NoDrafts, NoOrganize, InstallNode                         (optional, true/false)

  Exit code 0 on success, 1 on failure.
#>
# ---- settings: Syncro script variables, Tactical RMM script arguments (-Name value),
# ---- or environment variables SMM_<Name>. No param() block on purpose: Syncro inserts
# ---- its variables at the top of the script, which a param() block can't follow.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
trap { Write-Output "ERROR: $($_.Exception.Message)"; exit 1 }
Write-Output "Running as: $([Security.Principal.WindowsIdentity]::GetCurrent().Name)"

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

$zipSha = (Get-Setting ZipSha256 -Required).Trim().ToLower()
if ($zipSha -notmatch '^[0-9a-f]{64}$') { throw 'ZipSha256 must be a 64-character hex SHA-256.' }
$zipUrl = Get-Setting ZipUrl
$zipPath = Get-Setting ZipPath
if (-not $zipUrl -and -not $zipPath) { throw 'Set ZipUrl or ZipPath.' }
$values = [ordered]@{
  TenantId   = Get-Setting TenantId -Required
  ClientId   = Get-Setting ClientId -Required
  Account    = Get-Setting Account -Required
  RootFolder = Get-Setting RootFolder -Required
}
foreach ($k in $values.Keys) {
  if ($values[$k] -match '["`]') { throw "$k must not contain quote characters." }
}
# A trailing \ would escape the closing quote Windows PowerShell adds around a value
# with spaces when it starts install.ps1. Drop trailing separators from each folder.
$values.RootFolder = (($values.RootFolder -split ';') | ForEach-Object { $_.Trim().TrimEnd('\', '/').Trim() } |
  Where-Object { $_ }) -join ';'
if (-not $values.RootFolder) { throw 'RootFolder is empty.' }

$work = Join-Path $env:TEMP ("smm-deploy-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
try {
  $zip = Join-Path $work 'release.zip'
  if ($zipPath) {
    Copy-Item -LiteralPath $zipPath -Destination $zip
  } else {
    if (-not $zipUrl.StartsWith('https://')) { throw 'ZipUrl must be https://.' }
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Write-Output "Downloading $zipUrl ..."
    Invoke-WebRequest -UseBasicParsing -Uri $zipUrl -OutFile $zip
  }
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLower()
  if ($actual -ne $zipSha) { throw "Zip SHA-256 is $actual, expected $zipSha. Not installing." }
  Write-Output 'Zip checksum OK.'

  Expand-Archive -LiteralPath $zip -DestinationPath $work -Force
  $installer = Get-ChildItem -LiteralPath $work -Filter install.ps1 -Recurse | Select-Object -First 1
  if (-not $installer) { throw 'install.ps1 not found in the zip.' }

  $psArgs = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $installer.FullName)
  foreach ($k in $values.Keys) { $psArgs += "-$k"; $psArgs += $values[$k] }
  foreach ($s in 'NoDrafts', 'NoOrganize', 'InstallNode') { if (Test-True (Get-Setting $s)) { $psArgs += "-$s" } }

  & (Get-PowerShell64) @psArgs
  if ($LASTEXITCODE -ne 0) { throw "install.ps1 failed (exit code $LASTEXITCODE)." }
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Output 'Deploy complete. Next: run Connect-ClaudeDesktop.ps1 as the logged-in user.'
exit 0
