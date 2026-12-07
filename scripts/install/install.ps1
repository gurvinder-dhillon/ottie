# SPDX-License-Identifier: Apache-2.0
# Ottie installer for Windows (PH1-T43). Read it before you run it: it is short on purpose.
#
#   irm https://raw.githubusercontent.com/gurvinder-dhillon/ottie/main/scripts/install/install.ps1 | iex
#   & ([scriptblock]::Create((irm .../install.ps1))) -WithChromium -DryRun
#
# The same steps as install.sh: check Node.js (22.18 or later; winget only with your consent), install the CLI and
# the web driver into one folder without administrator rights (%LOCALAPPDATA%\Ottie by default), optionally
# Chromium and the Python SDK (into the active virtual environment only), then run `ottie doctor`. Safe to run twice.
# It changes nothing persistent: it prints the line that adds the folder to your PATH. To uninstall: remove the folder.

param(
  [string]$Version = $(if ($env:OTTIE_VERSION) { $env:OTTIE_VERSION } else { "0.1.0-alpha.1" }), # pinned per release
  [switch]$WithChromium,
  [switch]$WithPython,
  [string]$From = "", # Ottie's packages from these .tgz files; their dependencies still come from your registry
  [string]$Prefix = (Join-Path $env:LOCALAPPDATA "Ottie"),
  [switch]$Yes,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$NodeMin = [version]"22.18.0"

function Say([string]$Message) { Write-Host "ottie-install: $Message" }
function Run([string]$File, [string[]]$Arguments) {
  Write-Host "  `$ $File $($Arguments -join ' ')"
  if (-not $DryRun) {
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File exited with $LASTEXITCODE" }
  }
}
function Pep440([string]$V) { $V -replace "-alpha\.", "a" -replace "-beta\.", "b" -replace "-rc\.", "rc" }

function NodeVersion {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { return $null }
  try { return [version](& node -p "process.versions.node") } catch { return $null }
}

function Confirm([string]$Question) {
  if ($Yes) { return $true }
  if ($env:OTTIE_INSTALL_NONINTERACTIVE -eq "1" -or -not [Environment]::UserInteractive) { return $false }
  return (Read-Host "$Question [y/N]") -match "^[yY]$"
}

# 1. Node.js
$current = NodeVersion
if ($current -and $current -ge $NodeMin) {
  Say "Node.js $current found"
} else {
  $found = if ($current) { " (found $current)" } else { "" }
  Say "Ottie needs Node.js $NodeMin or later$found."
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget -and (Confirm "Install it now with: winget install OpenJS.NodeJS.LTS ?")) {
    Run "winget" @("install", "--id", "OpenJS.NodeJS.LTS", "-e", "--source", "winget")
    if (-not $DryRun) { Say "open a new terminal so Node.js is on your PATH, then run this again"; exit 0 }
  } else {
    Say "install it with: winget install OpenJS.NodeJS.LTS, or from https://nodejs.org, then run this again"
    if (-not $DryRun) { exit 1 }
  }
}

# 2. The CLI and the web driver, in their own folder, without administrator rights.
$home_ = Join-Path $Prefix "lib"
if ($From) {
  $packages = @(Get-ChildItem -Path $From -Filter *.tgz | ForEach-Object { $_.FullName })
  if ($packages.Count -eq 0) { Say "no .tgz packages in $From"; exit 1 }
  Say "installing Ottie from $From into $home_"
} else {
  $packages = @("ottie@$Version", "@ottie-ai/provider-playwright@$Version")
  Say "installing Ottie $Version into $home_"
}
if (-not $DryRun) {
  New-Item -ItemType Directory -Force -Path $home_ | Out-Null
  $manifest = Join-Path $home_ "package.json"
  if (-not (Test-Path $manifest)) { '{ "name": "ottie-install", "private": true }' | Set-Content -Path $manifest -Encoding utf8 }
}
Run "npm" (@("install", "--prefix", $home_, "--no-audit", "--no-fund", "--loglevel=error") + $packages)
$bin = Join-Path $home_ "node_modules\.bin"
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (($userPath -split ";") -notcontains $bin) {
  # A persistent change is the user's to make: show the exact command rather than editing PATH behind their back.
  Say "add $bin to your user PATH, for example:"
  Write-Host "  [Environment]::SetEnvironmentVariable('Path', `"`$([Environment]::GetEnvironmentVariable('Path','User'));$bin`", 'User')"
}
$env:Path = "$bin;$env:Path"

# 3. Optional parts.
if ($WithChromium) { Run (Join-Path $bin "playwright.cmd") @("install", "chromium") }
if ($WithPython) {
  $py = Pep440 $Version
  if ($env:VIRTUAL_ENV) { Run "python" @("-m", "pip", "install", "ottie==$py") }
  else { Say "the Python SDK goes into your project's virtual environment: activate it, then run: pip install `"ottie==$py`"" }
}

# 4. Check the machine.
Run (Join-Path $bin "ottie.cmd") @("doctor")
Say "done"
