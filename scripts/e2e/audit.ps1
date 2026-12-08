# Audita el linter con el catálogo real de una conexión: abre cada .sql en una pestaña de esa conexión y lista los subrayados.
# No ejecuta nada. La conexión se marca como SOLO LECTURA mientras dura la prueba (se restaura profiles.json al terminar).
# Uso:  powershell -File scripts\e2e\audit.ps1 -Profile Difarmer-Web -Database DifarmerWeb -Sql a.sql,b.sql [-AllowProd]
# Con perfiles de producción hay que pasar -AllowProd a propósito. Requiere sms-app.exe cerrado.
param(
  [Parameter(Mandatory)] [string]$Profile,
  [Parameter(Mandatory)] [string]$Database,
  [Parameter(Mandatory)] [string[]]$Sql,
  [string]$Exe = 'target\release\sms-app.exe',
  [switch]$AllowProd
)
$ErrorActionPreference = 'Stop'
$Sql = @($Sql | ForEach-Object { $_ -split ',' } | Where-Object { $_ }) # con «powershell -File» una lista con comas llega como un solo texto
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$exePath = Join-Path $root $Exe
if (-not (Test-Path $exePath)) { throw "No existe $exePath" }
if (Get-Process sms-app -ErrorAction SilentlyContinue) { throw 'sms-app.exe está abierto: ciérralo antes.' }

$data = Join-Path $env:APPDATA 'dev.rustsms.app'
# UTF-8 sin BOM: el BOM de Set-Content -Encoding UTF8 (PowerShell 5.1) hace que la app no lea el JSON
function Write-Utf8($path, $text) { [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding $false)) }
$store = Get-Content (Join-Path $data 'profiles.json') -Raw | ConvertFrom-Json
$p = $store.profiles | Where-Object { $_.name -eq $Profile }
if (-not $p) { throw "No hay una conexión llamada «$Profile»." }
if ($p.prod -and -not $AllowProd) { throw "«$Profile» es de producción: pasa -AllowProd si de verdad quieres leer su catálogo (solo SELECT sobre sys.*)." }

$bak = Join-Path $env:TEMP ('smsapp-audit-bak-' + (Get-Random))
$udf = Join-Path $env:TEMP ('smsapp-cdp-' + (Get-Random))
New-Item -ItemType Directory -Force $bak | Out-Null
foreach ($f in 'profiles.json', 'session.json') { if (Test-Path (Join-Path $data $f)) { Copy-Item (Join-Path $data $f) $bak } }

$code = 1
try {
  # solo lectura durante la prueba
  $p | Add-Member -NotePropertyName read_only -NotePropertyValue $true -Force
  Write-Utf8 (Join-Path $data 'profiles.json') ($store | ConvertTo-Json -Depth 10)
  # sesión con una pestaña por archivo, en la conexión y la base indicadas
  $tabs = @(); $i = 0
  foreach ($f in $Sql) {
    $i++
    $tabs += [ordered]@{ title = [IO.Path]::GetFileNameWithoutExtension($f); lang = 'sql'; text = [IO.File]::ReadAllText((Resolve-Path $f)); path = $null; encoding = 'utf-8'; dirty = $true; stamp = $null; db = $Database; view = $null }
  }
  Write-Utf8 (Join-Path $data 'session.json') ([ordered]@{ v = 1; profileId = $p.id; active = 0; tabs = $tabs } | ConvertTo-Json -Depth 10)

  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9334'
  $env:WEBVIEW2_USER_DATA_FOLDER = $udf
  $env:E2E_PROFILE = $Profile
  Start-Process $exePath | Out-Null
  $ok = $false
  for ($k = 0; $k -lt 40 -and -not $ok; $k++) {
    Start-Sleep -Milliseconds 500
    try { $ok = (Invoke-WebRequest http://127.0.0.1:9334/json -UseBasicParsing -TimeoutSec 2).Content -match '"type":\s*"page"' } catch { }
  }
  if (-not $ok) { throw 'La app no abrió el puerto de depuración 9334.' }
  Start-Sleep -Seconds 2
  Push-Location $PSScriptRoot
  node audit.mjs
  $code = $LASTEXITCODE
  Pop-Location
}
finally {
  Stop-Process -Name sms-app -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  foreach ($f in 'profiles.json', 'session.json') { if (Test-Path (Join-Path $bak $f)) { Copy-Item (Join-Path $bak $f) $data -Force } }
  Remove-Item $udf, $bak -Recurse -Force -ErrorAction SilentlyContinue
}
exit $code
