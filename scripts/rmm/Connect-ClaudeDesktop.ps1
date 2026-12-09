<#
.SYNOPSIS
  RMM: connect the logged-in user's Claude Desktop. Run AS THE LOGGED-IN USER
  (Syncro: "Run as: Logged in User"; Tactical RMM: "Run As User").

  Adds the server to Claude Desktop's config (every location the installed
  Claude version uses; backup kept). No
  sign-in is needed here: the first time Claude uses the mailbox, the Microsoft sign-in
  page opens in the user's browser.

  Settings:
    Remove   true = take the server out of Claude Desktop instead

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

$setup = Join-Path $programFiles 'ScopedMailMcp\setup-user.ps1'
if (-not (Test-Path -LiteralPath $setup)) { throw "Not installed: $setup not found. Run Deploy-ScopedMailMcp.ps1 first." }
$psArgs = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $setup)
if (Test-True (Get-Setting Remove)) { $psArgs += '-Remove' } else { $psArgs += @('-SkipLogin', '-SkipCheck') }
& (Get-PowerShell64) @psArgs
if ($LASTEXITCODE -ne 0) { throw "setup-user.ps1 failed (exit code $LASTEXITCODE)." }
exit 0
