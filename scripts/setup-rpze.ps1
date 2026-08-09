$ErrorActionPreference = "Stop"
$Python = Join-Path $PSScriptRoot "..\.python311\python.exe"
$Proxy = $env:AIZE_PROXY

if (-not (Test-Path $Python)) {
  throw "Project-local Python 3.11 is missing: $Python"
}

$PipArgs = @("-m", "pip", "install", "rpze")
if ($Proxy) { $PipArgs += @("--proxy", $Proxy) }
& $Python @PipArgs
& $Python -c "import rpze; print('rpze ready')"
