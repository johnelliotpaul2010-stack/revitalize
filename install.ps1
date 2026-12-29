# Omega AI installer for Windows. Run in PowerShell:
#   irm https://johnelliotpaul2010-stack.github.io/revitalize/install.ps1 | iex
$ErrorActionPreference = "Stop"
$Repo = "https://github.com/johnelliotpaul2010-stack/revitalize.git"
$Home2 = Join-Path $env:USERPROFILE ".omega"
$App = Join-Path $Home2 "app"
$Bin = Join-Path $Home2 "bin"
function Say($m) { Write-Host "  $m" }

if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Say "Omega needs Git. Install it from https://git-scm.com/download/win, then run this again."; return }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Say "Omega needs Node.js 24 or newer. Install it from https://nodejs.org, then run this again."; return }
$major = [int]((node -p "process.versions.node.split('.')[0]").Trim())
if ($major -lt 23) { Say "Omega needs Node.js 24 or newer (you have $major). Update at https://nodejs.org."; return }

New-Item -ItemType Directory -Force -Path $Home2, $Bin | Out-Null
if (Test-Path (Join-Path $App ".git")) { Say "Updating Omega..."; git -C $App pull -q --ff-only }
else { Say "Downloading Omega..."; git clone -q --depth 1 $Repo $App }
Say "Installing..."
Push-Location $App; npm install --silent --no-audit --no-fund | Out-Null; Pop-Location

Set-Content -Path (Join-Path $Bin "omega.cmd") -Encoding ASCII -Value "@echo off`r`nnode --use-system-ca `"$App\bin\omega.js`" %*"
$path = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not ($path -split ";" | Where-Object { $_ -eq $Bin })) {
  [Environment]::SetEnvironmentVariable("Path", (($path, $Bin) -join ";").Trim(";"), "User")
  $env:Path = "$env:Path;$Bin"
}
New-Item -ItemType Directory -Force -Path (Join-Path $env:USERPROFILE "Omega Projects") | Out-Null

Write-Host ""
Say "Omega is installed."
Say "Open a new terminal and type:  omega"
Say "It opens in your browser. Free AI key: https://build.nvidia.com, then: omega keys add nvidia"
