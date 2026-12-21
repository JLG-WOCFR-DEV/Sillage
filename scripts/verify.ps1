$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

if (!(Test-Path "formal\node_modules")) {
  Push-Location (Join-Path $root "formal")
  try { npm install --no-audit --no-fund } finally { Pop-Location }
}

Write-Host "=== 1/3 OXLINT (web + tests + formal) ==="
& ".\formal\node_modules\.bin\oxlint.CMD" -c formal/.oxlintrc.json web tests formal
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`n=== 2/3 & 3/3 RATTLE + FAST-CHECK ==="
Push-Location (Join-Path $root "formal")
try {
  npm run verify
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Pop-Location
}

Write-Host "`nOK: Sillage verification complete."
