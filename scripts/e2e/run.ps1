# Pruebas E2E: lanza sms-app.exe con el puerto de depuración de WebView2, corre un script de este directorio y deja todo como estaba.
# Uso (desde la raíz del repo):
#   powershell -File scripts\e2e\run.ps1                       # smoke.mjs: conexión, F5, linter, formateador, F2/Alt+F12/Shift+F12, temas
#   powershell -File scripts\e2e\run.ps1 -Script readonly.mjs  # solo lectura y confirmación del linter en producción (marca el perfil así mientras dura)
#   powershell -File scripts\e2e\run.ps1 -Script snippets.mjs  # atajos de snippets (siembra snippets.json y lo restaura al terminar)
#   powershell -File scripts\e2e\run.ps1 -Script lintconfig.mjs  # configuración del linter: nivel por regla, reglas desactivadas, restablecer
# Parámetros: -Exe (por defecto target\release\sms-app.exe), -Profile (por defecto Local).
# Requisitos: sms-app.exe cerrado (la app es de instancia única), SQL Server local alcanzable por el perfil «Local» con contraseña guardada.
param(
  [string]$Exe = 'target\release\sms-app.exe',
  [string]$Profile = 'Local',
  [string]$Script = 'smoke.mjs'
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$exePath = Join-Path $root $Exe
if (-not (Test-Path $exePath)) { throw "No existe $exePath (compila con: ui\node_modules\.bin\tauri build --no-bundle)" }
if (-not (Test-Path (Join-Path $PSScriptRoot $Script))) { throw "No existe el script $Script en scripts\e2e" }
if (Get-Process sms-app -ErrorAction SilentlyContinue) { throw 'sms-app.exe está abierto: ciérralo antes (si no, la instancia única reutiliza la ventana y no hay puerto de depuración).' }

$data = Join-Path $env:APPDATA 'dev.rustsms.app'
$bak = Join-Path $env:TEMP ('smsapp-e2e-bak-' + (Get-Random))
$udf = Join-Path $env:TEMP ('smsapp-cdp-' + (Get-Random)) # carpeta nueva por ejecución: una anterior en uso impide abrir el puerto
New-Item -ItemType Directory -Force $bak | Out-Null
foreach ($f in 'profiles.json', 'session.json', 'snippets.json', 'assistant_history.json', 'copyjob.json') { if (Test-Path (Join-Path $data $f)) { Copy-Item (Join-Path $data $f) $bak } }
# UTF-8 sin BOM: el BOM de Set-Content -Encoding UTF8 (PowerShell 5.1) hace que la app no lea el JSON
function Write-Utf8($path, $text) { [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding $false)) }

$code = 1
try {
  if ($Script -eq 'readonly.mjs') {
    # el perfil se marca solo lectura y producción durante la prueba; profiles.json se restaura al final
    $store = Get-Content (Join-Path $data 'profiles.json') -Raw | ConvertFrom-Json
    $p = $store.profiles | Where-Object { $_.name -eq $Profile }
    if (-not $p) { throw "No hay una conexión llamada «$Profile»." }
    if ($p.prod) { throw "«$Profile» ya es de producción: esta prueba solo corre en local." }
    $p | Add-Member -NotePropertyName read_only -NotePropertyValue $true -Force
    $p | Add-Member -NotePropertyName prod -NotePropertyValue $true -Force
    Write-Utf8 (Join-Path $data 'profiles.json') ($store | ConvertTo-Json -Depth 10)
  }
  if ($Script -eq 'assistant-data.mjs') {
    # la conexión local permite filas al asistente mientras dura la prueba (profiles.json se restaura al final)
    $store = Get-Content (Join-Path $data 'profiles.json') -Raw | ConvertFrom-Json
    $p = $store.profiles | Where-Object { $_.name -eq $Profile }
    if (-not $p) { throw "No hay una conexión llamada «$Profile»." }
    if ($p.prod) { throw "«$Profile» ya es de producción: esta prueba solo corre en local." }
    $p | Add-Member -NotePropertyName assistant -NotePropertyValue 'data' -Force
    Write-Utf8 (Join-Path $data 'profiles.json') ($store | ConvertTo-Json -Depth 10)
  }
  if ($Script -eq 'snippets.mjs') {
    # snippets de prueba: Alt+8 inserta, Alt+9 inserta y ejecuta, Alt+7 ejecuta llenando el primer marcador con la selección
    $seed = [ordered]@{ v = 1; vars = @{}; snippets = @(
      [ordered]@{ id = 'e2e-8'; name = 'E2E inserta'; prefix = 'e2e8'; sql = 'SELECT 8 AS inserta_snippet'; key = 'Alt+8' },
      [ordered]@{ id = 'e2e-9'; name = 'E2E ejecuta'; prefix = 'e2e9'; sql = 'SELECT 42 AS respuesta_snippet'; key = 'Alt+9'; run = $true },
      [ordered]@{ id = 'e2e-7'; name = 'E2E seleccion'; prefix = 'e2e7'; sql = 'SELECT $1 AS desde_seleccion'; key = 'Alt+7'; run = $true }) }
    Write-Utf8 (Join-Path $data 'snippets.json') ($seed | ConvertTo-Json -Depth 6)
  }
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9334'
  $env:WEBVIEW2_USER_DATA_FOLDER = $udf
  $env:E2E_PROFILE = $Profile
  $env:E2E_EXE = $exePath
  Start-Process $exePath | Out-Null
  $ok = $false
  for ($i = 0; $i -lt 40 -and -not $ok; $i++) {
    Start-Sleep -Milliseconds 500
    try { $ok = (Invoke-WebRequest http://127.0.0.1:9334/json -UseBasicParsing -TimeoutSec 2).Content -match '"type":\s*"page"' } catch { }
  }
  if (-not $ok) { throw 'La app no abrió el puerto de depuración 9334.' }
  Start-Sleep -Seconds 2
  Push-Location $PSScriptRoot
  node $Script
  $code = $LASTEXITCODE
  Pop-Location
}
finally {
  # solo sms-app.exe: otras apps comparten msedgewebview2.exe
  Stop-Process -Name sms-app -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  foreach ($f in 'profiles.json', 'session.json', 'snippets.json', 'assistant_history.json', 'copyjob.json') {
    if (Test-Path (Join-Path $bak $f)) { Copy-Item (Join-Path $bak $f) $data -Force }
    elseif ($f -eq 'snippets.json' -and $Script -eq 'snippets.mjs') { Remove-Item (Join-Path $data $f) -Force -ErrorAction SilentlyContinue } # no existía antes: se quita el de prueba
    elseif ($f -eq 'copyjob.json' -and $Script -like 'copy*') { Remove-Item (Join-Path $data $f) -Force -ErrorAction SilentlyContinue } # la prueba crea su trabajo pendiente: no debe quedar
    elseif ($f -eq 'assistant_history.json' -and $Script -like 'assistant*') { Remove-Item (Join-Path $data $f) -Force -ErrorAction SilentlyContinue }
  }
  Remove-Item $udf, $bak -Recurse -Force -ErrorAction SilentlyContinue
}
exit $code
