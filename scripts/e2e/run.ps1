# Prueba E2E de humo: lanza sms-app.exe con el puerto de depuración de WebView2, corre smoke.mjs y deja todo como estaba.
# Uso (desde la raíz del repo):  powershell -File scripts\e2e\run.ps1 [-Exe target\release\sms-app.exe] [-Profile Local]
# Requisitos: sms-app.exe cerrado (la app es de instancia única), SQL Server local alcanzable por el perfil «Local» con contraseña guardada.
param(
  [string]$Exe = 'target\release\sms-app.exe',
  [string]$Profile = 'Local'
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$exePath = Join-Path $root $Exe
if (-not (Test-Path $exePath)) { throw "No existe $exePath (compila con: ui\node_modules\.bin\tauri build --no-bundle)" }
if (Get-Process sms-app -ErrorAction SilentlyContinue) { throw 'sms-app.exe está abierto: ciérralo antes (si no, la instancia única reutiliza la ventana y no hay puerto de depuración).' }

$data = Join-Path $env:APPDATA 'dev.rustsms.app'
$bak = Join-Path $env:TEMP ('smsapp-e2e-bak-' + (Get-Random))
$udf = Join-Path $env:TEMP ('smsapp-cdp-' + (Get-Random)) # carpeta nueva por ejecución: una anterior en uso impide abrir el puerto
New-Item -ItemType Directory -Force $bak | Out-Null
foreach ($f in 'profiles.json', 'session.json') { if (Test-Path (Join-Path $data $f)) { Copy-Item (Join-Path $data $f) $bak } }

$code = 1
try {
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9334'
  $env:WEBVIEW2_USER_DATA_FOLDER = $udf
  $env:E2E_PROFILE = $Profile
  Start-Process $exePath | Out-Null
  $ok = $false
  for ($i = 0; $i -lt 40 -and -not $ok; $i++) {
    Start-Sleep -Milliseconds 500
    try { $ok = (Invoke-WebRequest http://127.0.0.1:9334/json -UseBasicParsing -TimeoutSec 2).Content -match '"type":\s*"page"' } catch { }
  }
  if (-not $ok) { throw 'La app no abrió el puerto de depuración 9334.' }
  Start-Sleep -Seconds 2
  Push-Location $PSScriptRoot
  node smoke.mjs
  $code = $LASTEXITCODE
  Pop-Location
}
finally {
  # solo sms-app.exe: otras apps comparten msedgewebview2.exe
  Stop-Process -Name sms-app -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  foreach ($f in 'profiles.json', 'session.json') { if (Test-Path (Join-Path $bak $f)) { Copy-Item (Join-Path $bak $f) $data -Force } }
  Remove-Item $udf, $bak -Recurse -Force -ErrorAction SilentlyContinue
}
exit $code
