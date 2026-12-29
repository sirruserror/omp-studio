# OMP Studio Windows installer (user-local)
# Requires: WebView2 runtime + OMP installed separately.
$ErrorActionPreference = "Stop"
$Repo = if ($env:OMP_STUDIO_REPO) { $env:OMP_STUDIO_REPO } else { "sirruserror/omp-studio" }
$Version = if ($env:OMP_STUDIO_VERSION) { $env:OMP_STUDIO_VERSION } else { "latest" }
$Asset = "omp-studio-windows-x64.zip"
$Url = if ($Version -eq "latest") { "https://github.com/$Repo/releases/latest/download/$Asset" } else { "https://github.com/$Repo/releases/download/$Version/$Asset" }
$Dest = Join-Path $env:LOCALAPPDATA "OMP Studio"
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
$Zip = Join-Path $env:TEMP $Asset
Write-Host "Downloading $Url"
Invoke-WebRequest -Uri $Url -OutFile $Zip
$Tmp = Join-Path $env:TEMP "omp-studio-extract"
if (Test-Path $Tmp) { Remove-Item -Recurse -Force $Tmp }
Expand-Archive -Path $Zip -DestinationPath $Tmp -Force
$ExeSrc = Join-Path $Tmp "omp-studio\omp-studio.exe"
if (-not (Test-Path $ExeSrc)) { $ExeSrc = Get-ChildItem -Path $Tmp -Recurse -Filter "omp-studio.exe" | Select-Object -First 1 -ExpandProperty FullName }
$Exe = Join-Path $Dest "omp-studio.exe"
Copy-Item -Force $ExeSrc $Exe
$Wsh = New-Object -ComObject WScript.Shell
$Shortcut = $Wsh.CreateShortcut((Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\OMP Studio.lnk"))
$Shortcut.TargetPath = $Exe
$Shortcut.IconLocation = $Exe
$Shortcut.Save()
Remove-Item -Force $Zip -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
Write-Host "Installed to $Exe"
