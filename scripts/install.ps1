<#
.SYNOPSIS
  Machine-wide install of scoped-mail-mcp. Run elevated (admin) or as SYSTEM (RMM).

.DESCRIPTION
  1. Finds Node.js 22+ under Program Files (optionally installs the current LTS with
     -InstallNode).
  2. Copies the release into Program Files (admin-only write), THEN verifies the copies
     against SHA256SUMS, and optionally the SHA256SUMS file itself against
     -ExpectedSumsSha256 from your release notes / RMM script. No npm needed.
  3. Writes %ProgramData%\ScopedMailMcp\config.json (admin-only write, users read-only),
     so neither the end user nor an AI app can widen the folder scope.

  Afterwards the user's Claude Desktop is connected with setup-user.ps1 (run as that
  user). Sign-in happens in the browser the first time Claude uses the mailbox, or
  up front with setup-user.ps1.

  Non-interactive and RMM-safe: no prompts, exit code 0 on success and 1 on failure.

.EXAMPLE
  # from inside the extracted release folder:
  .\install.ps1 -TenantId 11111111-... -ClientId 22222222-... `
      -Account jane@client.com -RootFolder "Inbox/AI"

  # several folders: separate them with ; (levels with / or \)
  .\install.ps1 ... -RootFolder "Inbox/AI;Inbox\Invoices;Shared/Support"
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)] [string] $TenantId,
  [Parameter(Mandatory)] [string] $ClientId,
  [Parameter(Mandatory)] [string] $Account,
  # One or more folder paths, separated by ; (RMM tools pass a single string).
  [Parameter(Mandatory)] [Alias('RootFolders')] [string[]] $RootFolder,
  [string] $Source,
  [string] $ExpectedSumsSha256,
  [switch] $NoDrafts,
  [switch] $NoOrganize,
  [switch] $InstallNode,
  [int] $NodeMajor = 26,
  [string] $InstallDir,
  [string] $ConfigDir
)
$ErrorActionPreference = 'Stop'
$env:NODE_OPTIONS = $null    # never let a user-set NODE_OPTIONS reach an elevated node.exe
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is very slow with the progress bar
trap { Write-Output "ERROR: $($_.Exception.Message)"; exit 1 }

# 64-bit Program Files even when an RMM agent runs 32-bit PowerShell.
$programFiles = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
if (-not $InstallDir) { $InstallDir = Join-Path $programFiles 'ScopedMailMcp' }
if (-not $ConfigDir) { $ConfigDir = Join-Path $env:ProgramData 'ScopedMailMcp' }
# Resolved here, not in param(): Windows PowerShell 5.1 doesn't reliably set
# $PSScriptRoot for parameter defaults.
if (-not $Source) { $Source = Split-Path -Parent $MyInvocation.MyCommand.Definition }

function Assert-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  if (-not (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this script elevated (Run as administrator) or as SYSTEM.'
  }
}

function Get-NodeMajor([string] $exe) {
  # Plain --version: Windows PowerShell 5.1 mangles quotes in arguments to native programs.
  $v = (& $exe --version | Out-String).Trim()          # e.g. v26.15.0
  if ($v -notmatch '^v(\d+)\.') { throw "Could not read the Node.js version from $exe (got '$v')." }
  return [int]$Matches[1]
}

function Find-Node {
  # Only node.exe under Program Files (admin-only write) is ever run by this elevated
  # script. A node.exe from a user-writable place (per-user install, nvm, PATH entry)
  # would let a standard user run code as admin.
  $c = Join-Path $programFiles 'nodejs\node.exe'
  if ((Test-Path -LiteralPath $c) -and (Get-NodeMajor $c) -ge 22) { return $c }
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and -not $cmd.Source.StartsWith($programFiles + '\', [StringComparison]::OrdinalIgnoreCase)) {
    Write-Output "Ignoring $($cmd.Source): only Node.js installed under $programFiles is used."
  }
  return $null
}

function New-PrivateTempDir {
  # Random name under the admin's TEMP: a standard user can't pre-create or swap files in it.
  $d = Join-Path $env:TEMP ("smm-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $d | Out-Null
  return $d
}

function Reset-AdminOnlyDir([string] $dir, [string] $usersRights) {
  # A standard user can create folders in ProgramData before we do and would then own
  # it (owners can always change permissions back). Refuse links; take ownership.
  if (Test-Path -LiteralPath $dir) {
    $item = Get-Item -LiteralPath $dir -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "$dir is a link/junction; refusing. Delete it and run again." }
    $owner = (Get-Acl -LiteralPath $dir).GetOwner([Security.Principal.SecurityIdentifier]).Value
    if ($owner -notin 'S-1-5-32-544', 'S-1-5-18') {
      $name = try { ([Security.Principal.SecurityIdentifier]$owner).Translate([Security.Principal.NTAccount]).Value } catch { $owner }
      throw "$dir exists and is owned by $name, not Administrators/SYSTEM. It may have been created by a standard user; delete it and run again."
    }
    Get-ChildItem -LiteralPath $dir -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | ForEach-Object {
      throw "$($_.FullName) is a link/junction; refusing. Delete $dir and run again."
    }
  } else {
    New-Item -ItemType Directory -Path $dir | Out-Null
  }
  & icacls $dir /setowner '*S-1-5-32-544' /T /C /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Taking ownership of $dir failed." }
  # Set the ACL on the folder itself only. (Applying these container ACEs with /T to
  # existing files leaves the files with an empty DACL, locking everyone out.)
  & icacls $dir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' "*S-1-5-32-545:(OI)(CI)$usersRights" /C /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Setting permissions on $dir failed." }
  # Existing contents: drop any explicit ACEs and inherit from the folder.
  if (Get-ChildItem -LiteralPath $dir -Force | Select-Object -First 1) {
    & icacls (Join-Path $dir '*') /reset /T /C /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Resetting permissions inside $dir failed." }
  }
}

function Install-NodeLts([int] $major) {
  $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  $arch = if ($arch -eq 'ARM64') { 'arm64' } else { 'x64' }
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $base = "https://nodejs.org/dist/latest-v$major.x"
  $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt").Content
  $pattern = "^([0-9a-f]{64})\s+(node-v[\d.]+-$arch\.msi)\s*$"
  $line = ($sums -split "`n") | Where-Object { $_ -match $pattern } | Select-Object -First 1
  if (-not $line) { throw "No Node.js $major $arch MSI listed at $base." }
  $null = $line -match $pattern
  $hash, $file = $Matches[1], $Matches[2]
  $tmp = New-PrivateTempDir
  $msi = Join-Path $tmp $file
  Write-Output "Downloading $file ..."
  Invoke-WebRequest -UseBasicParsing -Uri "$base/$file" -OutFile $msi
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $msi).Hash.ToLower() -ne $hash) {
    Remove-Item -LiteralPath $tmp -Recurse -Force
    throw "Checksum mismatch for $file; not installing."
  }
  Write-Output "Installing $file ..."
  $p = Start-Process msiexec.exe -ArgumentList @('/i', "`"$msi`"", '/qn', '/norestart') -Wait -PassThru
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  if ($p.ExitCode -notin 0, 3010) { throw "Node.js installer failed with exit code $($p.ExitCode)." }
}

# ---------- validate ----------
$guid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
if ($TenantId -notmatch $guid) { throw 'TenantId must be a GUID.' }
if ($ClientId -notmatch $guid) { throw 'ClientId must be a GUID.' }
if ($TenantId -eq $ClientId) { throw 'TenantId and ClientId are the same. Copy both from the app registration Overview page: Directory (tenant) ID and Application (client) ID.' }
if ($Account -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$') { throw "Account '$Account' is not an email address." }
# Trailing \ or / dropped: harmless to the server, but "...\" quoted on a command line
# swallows the closing quote.
$roots = [string[]]@($RootFolder | ForEach-Object { $_ -split ';' } | ForEach-Object { $_.Trim().TrimEnd('\', '/').Trim() } |
  Where-Object { $_ } | Select-Object -Unique)
if ($roots.Count -eq 0) { throw 'RootFolder is empty.' }
if ($roots.Count -gt 20) { throw 'RootFolder names more than 20 folders.' }

Assert-Admin

# ---------- Node.js ----------
$nodePath = Find-Node
if (-not $nodePath) {
  if (-not $InstallNode) { throw 'Node.js 22 or newer not found. Install it (winget/choco/MSI) or rerun with -InstallNode.' }
  Install-NodeLts $NodeMajor
  $nodePath = Find-Node
  if (-not $nodePath) { throw 'Node.js was installed but node.exe was not found.' }
}
Write-Output "Node.js: $nodePath (v$(Get-NodeMajor $nodePath))"

# ---------- copy, then verify the copies ----------
# Copy first and verify the files in Program Files, which only admins can write, so a
# file can't be swapped in the user-writable source folder between check and install.
$Source = (Resolve-Path -LiteralPath $Source).Path
if (-not (Test-Path -LiteralPath (Join-Path $Source 'SHA256SUMS'))) {
  throw "SHA256SUMS not found in $Source. Run install.ps1 from the extracted RELEASE zip (scoped-mail-mcp-<version>.zip), not from the source code download."
}
Write-Output "Installing into $InstallDir ..."
if (Test-Path -LiteralPath $InstallDir) {
  if ((Get-Item -LiteralPath $InstallDir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "$InstallDir is a link/junction; refusing." }
}
$staging = "$InstallDir.new"
Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $staging | Out-Null
$files = 'scoped-mail-mcp.mjs', 'setup-user.ps1', 'config.example.json', 'BUNDLED-PACKAGES.txt', 'SHA256SUMS'
foreach ($f in $files) { Copy-Item -LiteralPath (Join-Path $Source $f) -Destination $staging -Force }

$sumsCopy = Join-Path $staging 'SHA256SUMS'
if ($ExpectedSumsSha256) {
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $sumsCopy).Hash.ToLower() -ne $ExpectedSumsSha256.ToLower()) {
    Remove-Item -LiteralPath $staging -Recurse -Force
    throw 'SHA256SUMS does not match -ExpectedSumsSha256. This is not the release you expect.'
  }
}
$sums = @{}
foreach ($line in Get-Content -LiteralPath $sumsCopy) {
  if (-not $line.Trim()) { continue }
  $expected, $rel = $line -split '  ', 2
  $sums[$rel] = $expected
}
foreach ($f in $files | Where-Object { $_ -ne 'SHA256SUMS' }) {
  if (-not $sums.ContainsKey($f)) { Remove-Item -LiteralPath $staging -Recurse -Force; throw "SHA256SUMS has no entry for $f." }
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $staging $f)).Hash.ToLower() -ne $sums[$f]) {
    Remove-Item -LiteralPath $staging -Recurse -Force
    throw "Checksum mismatch for $f (damaged or altered download). Nothing was installed."
  }
}
if (Test-Path -LiteralPath $InstallDir) { Remove-Item -LiteralPath $InstallDir -Recurse -Force }
Move-Item -LiteralPath $staging -Destination $InstallDir
$cli = Join-Path $InstallDir 'scoped-mail-mcp.mjs'
# The bundle itself is not run here: it never executes with admin rights.

# ---------- config ----------
Write-Output "Writing config to $ConfigDir ..."
# Administrators + SYSTEM: full. Users: read only. Well-known SIDs avoid localized group names.
Reset-AdminOnlyDir $ConfigDir 'RX'

$config = [ordered]@{
  tenantId     = $TenantId
  clientId     = $ClientId
  account      = $Account
  rootFolders  = $roots
  capabilities = [ordered]@{ drafts = (-not $NoDrafts); organize = (-not $NoOrganize) }
}
$configPath = Join-Path $ConfigDir 'config.json'
# Write a new file (owned by Administrators, inherits the ACL above) and swap it in,
# rather than writing into whatever file may already be there.
$tmpConfig = Join-Path $ConfigDir ("config." + [guid]::NewGuid().ToString('N') + ".tmp")
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($tmpConfig, ($config | ConvertTo-Json -Depth 5), $utf8NoBom)
if (Test-Path -LiteralPath $configPath) {
  [System.IO.File]::Replace($tmpConfig, $configPath, $null)   # one step: never left without a config
} else {
  [System.IO.File]::Move($tmpConfig, $configPath)
}
# Leftovers from earlier failed runs.
Get-ChildItem -LiteralPath $ConfigDir -Filter 'config.*.tmp' -Force -ErrorAction SilentlyContinue |
  Remove-Item -Force -ErrorAction SilentlyContinue

Write-Output ''
Write-Output 'Machine install complete.'
Write-Output "  Program: $cli"
Write-Output "  Config:  $configPath"
Write-Output "  Account: $Account  Root: $($roots -join '; ')  Drafts: $(-not $NoDrafts)  Organize: $(-not $NoOrganize)"
Write-Output ''
Write-Output "Next, as $Account (not elevated), connect Claude Desktop:"
Write-Output "  powershell -ExecutionPolicy Bypass -File `"$(Join-Path $InstallDir 'setup-user.ps1')`""
exit 0
