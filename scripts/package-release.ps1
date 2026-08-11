param([string]$ReleaseName = "AIZE-Internal-20260809")

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$BuildRoot = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot "build"))
$ReleaseRoot = [System.IO.Path]::GetFullPath((Join-Path $BuildRoot $ReleaseName))
if (-not $ReleaseRoot.StartsWith($BuildRoot, [System.StringComparison]::OrdinalIgnoreCase)) { throw "Invalid release target: $ReleaseRoot" }
if (Test-Path -LiteralPath $ReleaseRoot) { Remove-Item -LiteralPath $ReleaseRoot -Recurse -Force }

$AppRoot = Join-Path $ReleaseRoot "app"
New-Item -ItemType Directory -Force -Path $AppRoot | Out-Null

foreach ($directory in @("src", "public")) { Copy-Item -LiteralPath (Join-Path $RepoRoot $directory) -Destination (Join-Path $AppRoot $directory) -Recurse -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $AppRoot "native\bin"), (Join-Path $AppRoot "data"), (Join-Path $AppRoot "config"), (Join-Path $AppRoot "runtime\node"), (Join-Path $AppRoot "runtime\python") | Out-Null
Copy-Item -LiteralPath (Join-Path $RepoRoot "native\rpze_bridge.py") -Destination (Join-Path $AppRoot "native\rpze_bridge.py")
Copy-Item -LiteralPath (Join-Path $RepoRoot "native\bin\aize_toolkit_bridge.exe") -Destination (Join-Path $AppRoot "native\bin\aize_toolkit_bridge.exe")
Copy-Item -LiteralPath (Join-Path $RepoRoot "native\bin\aize_ize_calculator.exe") -Destination (Join-Path $AppRoot "native\bin\aize_ize_calculator.exe")
$databaseDestination = Join-Path $AppRoot "data\aize.db"
Push-Location $RepoRoot
try {
  & node "src\cli.js" export-db $databaseDestination --include-runs
  if ($LASTEXITCODE -ne 0) { throw "Database export failed with exit code $LASTEXITCODE" }
} finally {
  Pop-Location
}
Copy-Item -LiteralPath (Join-Path $RepoRoot "package.json") -Destination (Join-Path $AppRoot "package.json")
[System.IO.File]::WriteAllText((Join-Path $AppRoot "config\runtime.json"), "{`n  `"pvzPath`": `"`"`n}`n", [System.Text.UTF8Encoding]::new($false))

Copy-Item -LiteralPath "C:\Program Files\nodejs\node.exe" -Destination (Join-Path $AppRoot "runtime\node\node.exe")
$PythonSource = Join-Path $RepoRoot ".python311"
foreach ($file in @("python.exe", "pythonw.exe", "python3.dll", "python311.dll", "vcruntime140.dll", "vcruntime140_1.dll", "LICENSE.txt")) { Copy-Item -LiteralPath (Join-Path $PythonSource $file) -Destination (Join-Path $AppRoot "runtime\python\$file") }
Copy-Item -LiteralPath (Join-Path $PythonSource "DLLs") -Destination (Join-Path $AppRoot "runtime\python\DLLs") -Recurse -Force
Copy-Item -LiteralPath (Join-Path $PythonSource "Lib") -Destination (Join-Path $AppRoot "runtime\python\Lib") -Recurse -Force
Get-ChildItem -LiteralPath (Join-Path $AppRoot "runtime\python") -Recurse -Directory -Filter "__pycache__" | Remove-Item -Recurse -Force
Get-ChildItem -LiteralPath (Join-Path $AppRoot "runtime\python") -Recurse -File -Filter "*.pyc" | Remove-Item -Force
Get-ChildItem -LiteralPath (Join-Path $AppRoot "runtime\python") -Recurse -File -Filter "*.pyo" | Remove-Item -Force

Copy-Item -LiteralPath (Join-Path $RepoRoot "packaging\app\Start-AIZE.bat") -Destination (Join-Path $AppRoot "Start-AIZE.bat")
Copy-Item -LiteralPath (Join-Path $RepoRoot "packaging\app\Stop-AIZE.bat") -Destination (Join-Path $AppRoot "Stop-AIZE.bat")
Copy-Item -LiteralPath (Join-Path $RepoRoot "packaging\app\Run-AIZE-Server.bat") -Destination (Join-Path $AppRoot "Run-AIZE-Server.bat")
Copy-Item -LiteralPath (Join-Path $RepoRoot "packaging\Install-AIZE.bat") -Destination (Join-Path $ReleaseRoot "Install-AIZE.bat")
Copy-Item -LiteralPath (Join-Path $RepoRoot "packaging\README.md") -Destination (Join-Path $ReleaseRoot "README.md")
$PublicDocs = @("api.md", "design.md", "timing-config.md", "toolkit-native-backend.md")
$ReleaseDocs = Join-Path $ReleaseRoot "docs"
New-Item -ItemType Directory -Force -Path $ReleaseDocs | Out-Null
foreach ($document in $PublicDocs) {
  Copy-Item -LiteralPath (Join-Path $RepoRoot "docs\$document") -Destination (Join-Path $ReleaseDocs $document)
}
$manualPdf = Get-ChildItem -LiteralPath $BuildRoot -File -Filter "AIVZ-v0.0.1-*.pdf" | Select-Object -First 1
if (-not $manualPdf) { throw "Missing AIVZ v0.0.1 user manual PDF in $BuildRoot" }
Copy-Item -LiteralPath $manualPdf.FullName -Destination (Join-Path $ReleaseRoot $manualPdf.Name)

$hashFiles = Get-ChildItem -LiteralPath $ReleaseRoot -Recurse -File | Sort-Object FullName
$hashLines = foreach ($file in $hashFiles) {
  $relative = $file.FullName.Substring($ReleaseRoot.Length + 1).Replace("\", "/")
  "{0}  {1}" -f (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant(), $relative
}
[System.IO.File]::WriteAllLines((Join-Path $ReleaseRoot "SHA256SUMS.txt"), $hashLines, [System.Text.UTF8Encoding]::new($false))

$zipPath = "$ReleaseRoot.zip"
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
Compress-Archive -LiteralPath $ReleaseRoot -DestinationPath $zipPath -CompressionLevel Optimal
$zipHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
[System.IO.File]::WriteAllText("$zipPath.sha256", "$zipHash  $([System.IO.Path]::GetFileName($zipPath))`n", [System.Text.UTF8Encoding]::new($false))
Write-Host "Release: $ReleaseRoot"
Write-Host "Archive: $zipPath"
