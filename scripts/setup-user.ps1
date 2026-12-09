<#
.SYNOPSIS
  Per-user setup of scoped-mail-mcp. Run as the mailbox user, NOT as SYSTEM.

.DESCRIPTION
  1. Signs the user in to Microsoft 365 in the browser (skip with -SkipLogin; the
     server will then open the sign-in page the first time Claude uses the mailbox).
  2. Checks access and prints the allowed folder tree (skip with -SkipCheck).
  3. Adds the server to Claude Desktop's config, keeping a backup (skip with -SkipClaude).

  -Remove takes the server out of Claude Desktop's config instead.

  For RMM "run as logged-in user": -SkipLogin -SkipCheck (no interaction needed).
  Exit code 0 on success, 1 on failure.
#>
[CmdletBinding()]
param(
  [string] $InstallDir,
  [string] $ConfigPath,
  [string] $ServerName = 'scoped-mail',
  [switch] $SkipClaude,
  [switch] $SkipLogin,
  [switch] $SkipCheck,
  [switch] $Remove
)
$ErrorActionPreference = 'Stop'
trap { Write-Output "ERROR: $($_.Exception.Message)"; exit 1 }

$programFiles = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
if (-not $InstallDir) { $InstallDir = Join-Path $programFiles 'ScopedMailMcp' }
if (-not $ConfigPath) { $ConfigPath = Join-Path $env:ProgramData 'ScopedMailMcp\config.json' }

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if ($id.User.Value -eq 'S-1-5-18') {
  throw 'Running as SYSTEM. This step must run as the logged-in user (in your RMM: "run as logged-in user").'
}
if ((New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Output "Note: running elevated as $($id.Name). Sign-in and the Claude config go to this user's profile."
}

# Claude Desktop keeps its config in different places depending on version:
#   classic installer / older builds:  %APPDATA%\Claude\
#   newer packaged (MSIX) builds:      %LOCALAPPDATA%\Claude-Data\claude_<id>\
#   some MSIX builds (virtualized):    %LOCALAPPDATA%\Packages\Claude_<id>\LocalCache\Roaming\Claude\
# Update every one that exists, and always the classic one.
function Get-ClaudeConfigPaths {
  $paths = @(Join-Path $env:APPDATA 'Claude\claude_desktop_config.json')
  $dataRoot = Join-Path $env:LOCALAPPDATA 'Claude-Data'
  if (Test-Path -LiteralPath $dataRoot) {
    Get-ChildItem -LiteralPath $dataRoot -Directory -Filter 'claude_*' -ErrorAction SilentlyContinue |
      ForEach-Object { $paths += Join-Path $_.FullName 'claude_desktop_config.json' }
  }
  $pkgRoot = Join-Path $env:LOCALAPPDATA 'Packages'
  if (Test-Path -LiteralPath $pkgRoot) {
    Get-ChildItem -LiteralPath $pkgRoot -Directory -Filter 'Claude_*' -ErrorAction SilentlyContinue | ForEach-Object {
      $f = Join-Path $_.FullName 'LocalCache\Roaming\Claude\claude_desktop_config.json'
      if (Test-Path -LiteralPath $f) { $paths += $f }
    }
  }
  return $paths
}

function Read-ClaudeConfig($path) {
  $root = [pscustomobject]@{}
  if (Test-Path -LiteralPath $path) {
    Copy-Item -LiteralPath $path "$path.bak-$(Get-Date -Format yyyyMMddHHmmss)"
    $text = [System.IO.File]::ReadAllText($path)
    if ($text.Trim()) { $root = $text | ConvertFrom-Json }
  }
  return $root
}
function Write-ClaudeConfig($path, $root) {
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($path, ($root | ConvertTo-Json -Depth 20), $utf8NoBom)
}

if ($Remove) {
  foreach ($claudeConfig in Get-ClaudeConfigPaths) {
    if (-not (Test-Path -LiteralPath $claudeConfig)) { continue }
    $text = [System.IO.File]::ReadAllText($claudeConfig)
    if (-not $text.Trim()) { continue }
    $root = $text | ConvertFrom-Json
    if ($root.PSObject.Properties.Name -contains 'mcpServers' -and $root.mcpServers.PSObject.Properties.Name -contains $ServerName) {
      $root = Read-ClaudeConfig $claudeConfig
      $root.mcpServers.PSObject.Properties.Remove($ServerName)
      Write-ClaudeConfig $claudeConfig $root
      Write-Output "Removed '$ServerName' from $claudeConfig"
    }
  }
  Write-Output 'Restart Claude Desktop.'
  exit 0
}

$node = $null
# Prefer the machine-wide Node.js under Program Files (what install.ps1 uses).
$pfNode = Join-Path $programFiles 'nodejs\node.exe'
if (Test-Path -LiteralPath $pfNode) { $node = $pfNode }
else {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { $node = $cmd.Source }
}
if (-not $node) { throw 'Node.js not found. Run install.ps1 (with -InstallNode) first.' }

$cli = Join-Path $InstallDir 'scoped-mail-mcp.mjs'
if (-not (Test-Path -LiteralPath $cli)) { throw "Not installed: $cli not found. Run install.ps1 as administrator first." }
if (-not (Test-Path -LiteralPath $ConfigPath)) { throw "Config not found: $ConfigPath" }

if (-not $SkipLogin) {
  Write-Output 'Opening the browser to sign in ...'
  & $node $cli login --config $ConfigPath
  if ($LASTEXITCODE -ne 0) { throw 'Sign-in failed.' }
}

if (-not $SkipCheck) {
  Write-Output ''
  & $node $cli check --config $ConfigPath
  if ($LASTEXITCODE -ne 0) { throw 'Access check failed (see message above).' }
}

if (-not $SkipClaude) {
  $entry = [pscustomobject]@{
    command = $node
    args    = @($cli, 'serve', '--config', $ConfigPath)
  }
  Write-Output ''
  foreach ($claudeConfig in Get-ClaudeConfigPaths) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $claudeConfig) | Out-Null
    $root = Read-ClaudeConfig $claudeConfig
    if (-not ($root.PSObject.Properties.Name -contains 'mcpServers')) {
      $root | Add-Member -NotePropertyName mcpServers -NotePropertyValue ([pscustomobject]@{})
    }
    if ($root.mcpServers.PSObject.Properties.Name -contains $ServerName) {
      $root.mcpServers.$ServerName = $entry
    } else {
      $root.mcpServers | Add-Member -NotePropertyName $ServerName -NotePropertyValue $entry
    }
    Write-ClaudeConfig $claudeConfig $root
    Write-Output "Added '$ServerName' to $claudeConfig"
  }
  Write-Output 'Fully quit Claude Desktop (system tray > Quit) and start it again.'
}
exit 0
