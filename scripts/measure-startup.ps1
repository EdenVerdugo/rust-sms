<#
.SYNOPSIS
  Mide el arranque y la memoria en reposo de rust-sms.
.DESCRIPTION
  Lanza el ejecutable varias veces y, en cada una, anota:
    - ready (ms): desde que se lanza el proceso hasta que la ventana es usable (editor creado y sesión restaurada).
      Lo marca la propia app en el archivo de SMS_PERF_LOG; este valor incluye crear el proceso y arrancar WebView2.
    - rust (ms): lo mismo pero contado desde que arranca main() en Rust (sin la creación del proceso).
    - memoria tras unos segundos en reposo, sumando el proceso y los procesos de WebView2 que cuelgan de él:
      WS = conjunto de trabajo (incluye páginas compartidas), Priv = memoria privada (commit).
  La sesión guardada se respalda y se deja vacía durante la prueba, para que cada ejecución parta de lo mismo; al final se restaura.
.EXAMPLE
  .\scripts\measure-startup.ps1 -Runs 5
#>
param(
  [string]$Exe = (Join-Path $PSScriptRoot '..\target\release\sms-app.exe'),
  [int]$Runs = 5,
  [int]$SettleSeconds = 4
)
$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path $Exe).Path
if (Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($exe)) -ErrorAction SilentlyContinue) {
  throw 'rust-sms ya está abierto: ciérralo antes de medir (la app es de una sola instancia).'
}

$session = Join-Path $env:APPDATA 'dev.rustsms.app\session.json'
$backup = if (Test-Path $session) { Get-Content $session -Raw } else { $null }
Set-Content $session '{"v":1,"profileId":null,"active":0,"tabs":[]}' -Encoding utf8

function Get-Tree([int]$rootId) {
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
  $ids = [Collections.Generic.HashSet[int]]::new()
  [void]$ids.Add($rootId)
  do {
    $added = $false
    foreach ($p in $all) { if ($ids.Contains([int]$p.ParentProcessId) -and $ids.Add([int]$p.ProcessId)) { $added = $true } }
  } while ($added)
  $ids
}

$rows = @()
try {
  for ($i = 1; $i -le $Runs; $i++) {
    $log = Join-Path $env:TEMP "sms-perf-$([guid]::NewGuid()).log"
    $env:SMS_PERF_LOG = $log
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $p = Start-Process $exe -PassThru
    while (-not (Test-Path $log) -and $sw.Elapsed.TotalSeconds -lt 30) { Start-Sleep -Milliseconds 10 }
    if (-not (Test-Path $log)) { $p | Stop-Process -Force; throw "La app no avisó que estaba lista en 30 s (ejecución $i)." }
    $wall = $sw.ElapsedMilliseconds
    $rust = [int]((Get-Content $log -First 1) -replace 'ready_ms=', '')
    Start-Sleep -Seconds $SettleSeconds
    $procs = Get-Process -Id @(Get-Tree $p.Id) -ErrorAction SilentlyContinue
    $rows += [pscustomobject]@{
      Ejecucion = $i
      ready_ms  = $wall
      rust_ms   = $rust
      Procesos  = @($procs).Count
      WS_MB     = [math]::Round(($procs | Measure-Object WorkingSet64 -Sum).Sum / 1MB)
      Priv_MB   = [math]::Round(($procs | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB)
    }
    [void]$p.CloseMainWindow()
    if (-not $p.WaitForExit(8000)) { $p | Stop-Process -Force }
    Remove-Item $log -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
  }
} finally {
  Remove-Item Env:\SMS_PERF_LOG -ErrorAction SilentlyContinue
  if ($null -ne $backup) { Set-Content $session $backup -Encoding utf8 -NoNewline } else { Remove-Item $session -ErrorAction SilentlyContinue }
}

$rows | Format-Table -AutoSize
function Median($v) { $s = $v | Sort-Object; $n = $s.Count; if ($n % 2) { $s[($n - 1) / 2] } else { ($s[$n / 2 - 1] + $s[$n / 2]) / 2 } }
'{0,-10} ready {1} ms (mín {2}, máx {3}) | rust {4} ms | WS {5} MB | Priv {6} MB' -f 'Mediana:',
  (Median $rows.ready_ms), ($rows.ready_ms | Measure-Object -Minimum).Minimum, ($rows.ready_ms | Measure-Object -Maximum).Maximum,
  (Median $rows.rust_ms), (Median $rows.WS_MB), (Median $rows.Priv_MB)
