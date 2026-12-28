# OMP Studio Windows installer (user-local)
# Requires: Rust toolchain + WebView2 runtime + OMP installed separately.
$ErrorActionPreference = "Stop"
$Repo = if ($env:OMP_STUDIO_REPO) { $env:OMP_STUDIO_REPO } else { "sirruserror/omp-studio" }
$Version = if ($env:OMP_STUDIO_VERSION) { $env:OMP_STUDIO_VERSION } else { "latest" }
$Asset = "omp-studio-windows-x64.exe"
$Url = if ($Version -eq "latest") { "https://github.com/$Repo/releases/latest/download/$Asset" } else { "https://github.com/$Repo/releases/download/$Version/$Asset" }
$Dest = Join-Path $env:LOCALAPPDATA "OMP Studio"
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
$Exe = Join-Path $Dest "omp-studio.exe"
Write-Host "Downloading $Url"
Invoke-WebRequest -Uri $Url -OutFile $Exe
$Wsh = New-Object -ComObject WScript.Shell
$Shortcut = $Wsh.CreateShortcut((Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\OMP Studio.lnk"))
$Shortcut.TargetPath = $Exe
$Shortcut.IconLocation = $Exe
$Shortcut.Save()
Write-Host "Installed to $Exe"
