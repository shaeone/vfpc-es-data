#Requires -Version 5.1
<#
.SYNOPSIS
    Regenera los datos de vFPC ES y publica la copia que consume el plugin.

.DESCRIPTION
    Se ejecuta dentro de este mismo repositorio (el de datos):

      1. bun tools/csv-to-airports.mjs   (source -> airports)
      2. bun tools/validate-data.mjs     (aborta si algun aerodromo no valida)
      3. Reconstruye lo que se sirve: version, airport/<ICAO> y .nojekyll,
         y deja vfpc_config.json apuntando al worker
      4. git add + commit + push (salvo -DryRun o -NoPush)

    Los ficheros servidos van SIN extension porque el plugin concatena
    base_url + airport_endpoint + ICAO y base_url + version_endpoint.

.PARAMETER DllBaseUrl
    URL que se escribe en vfpc_config.json, o sea la que usa el DLL.
    Por defecto, el worker desplegado en Freebuff Sites.

.PARAMETER SkipGenerate
    No ejecuta los generadores: publica lo que ya hay en airports/.

.PARAMETER NoPush
    Hace el commit pero no el push.

.PARAMETER DryRun
    Reconstruye los ficheros servidos pero no toca git.

.PARAMETER Message
    Mensaje de commit. Por defecto: "Datos vFPC ES: N aerodromos (fecha)".

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\Publish-DataRepo.ps1

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\Publish-DataRepo.ps1 -DryRun -SkipGenerate
#>
[CmdletBinding()]
param(
    [string]$DllBaseUrl,
    [switch]$SkipGenerate,
    [switch]$NoPush,
    [switch]$DryRun,
    [string]$Message
)

$ErrorActionPreference = 'Stop'

# El DLL 3.7.2.0 ignora airport_endpoint/version_endpoint y pide siempre
# {base_url}airport?icao=XXXX, que un host estatico no puede resolver: base_url
# apunta al worker de worker/ (desplegado en Freebuff Sites).
$defaultDllBaseUrl = 'https://vfpc-es-data-g2tc57-preview.freebuff.site/'

$scriptDir    = if ($PSCommandPath) { Split-Path -Parent $PSCommandPath } else { (Get-Location).Path }
$repoRoot     = Split-Path -Parent $scriptDir
$sourceDir    = Join-Path $repoRoot 'source'
$airportsDir  = Join-Path $repoRoot 'airports'
$versionFile  = Join-Path $repoRoot 'version.json'
$configFile   = Join-Path $repoRoot 'vfpc_config.json'
$servedVersion = Join-Path $repoRoot 'version'
$servedAirportDir = Join-Path $repoRoot 'airport'

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Fail {
    param([string]$Text)
    Write-Host "ERROR: $Text" -ForegroundColor Red
    exit 1
}

function Write-Step {
    param([string]$Text)
    Write-Host ""
    Write-Host "== $Text" -ForegroundColor Cyan
}

Write-Host "vFPC-ES datos: $repoRoot"

# ---------------------------------------------------------------- 1. generar
if (-not $SkipGenerate) {
    Write-Step "1/4 Regenerando JSON desde source/"

    $bun = $null
    $cmd = Get-Command bun -ErrorAction SilentlyContinue
    if ($cmd) { $bun = $cmd.Source }
    elseif ($env:FREEBUFF_BUN -and (Test-Path $env:FREEBUFF_BUN)) { $bun = $env:FREEBUFF_BUN }

    if (-not $bun) {
        Fail "No encuentro 'bun'. Instalalo (https://bun.sh) o usa -SkipGenerate para publicar los JSON actuales."
    }

    Push-Location $repoRoot
    try {
        & $bun (Join-Path 'tools' 'csv-to-airports.mjs')
        if ($LASTEXITCODE -ne 0) { Fail "csv-to-airports.mjs fallo (codigo $LASTEXITCODE)" }

        & $bun (Join-Path 'tools' 'validate-data.mjs')
        if ($LASTEXITCODE -ne 0) { Fail "validate-data.mjs fallo (codigo $LASTEXITCODE). No se publica nada." }
    }
    finally {
        Pop-Location
    }
}
else {
    Write-Step "1/4 Generacion omitida (-SkipGenerate)"
}

# ------------------------------------------------------------- 2. comprobar
Write-Step "2/4 Comprobando datos"

if (-not (Test-Path -LiteralPath $versionFile)) { Fail "No existe $versionFile" }
if (-not (Test-Path -LiteralPath $airportsDir)) { Fail "No existe $airportsDir" }

$airports = @(Get-ChildItem -LiteralPath $airportsDir -Filter '*.json' | Sort-Object Name)
if ($airports.Count -eq 0) { Fail "No hay JSON en $airportsDir" }

foreach ($file in $airports) {
    if ($file.BaseName -notmatch '^[A-Z]{4}$') {
        Fail "Nombre de aerodromo no valido: $($file.Name) (se espera ICAO de 4 letras en mayusculas)"
    }
    $null = Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json
}

# version.json repite la misma clave con dos capitalizaciones (VFPC_Version /
# vfpc_version) y ConvertFrom-Json falla por claves duplicadas: se comprueba a mano.
$versionRaw = Get-Content -LiteralPath $versionFile -Raw
if ($versionRaw -notmatch '"vfpc_version"\s*:\s*"') {
    Fail "version.json no anuncia vfpc_version: el plugin se desactivaria"
}
if ($versionRaw -notmatch '"min_version"\s*:\s*"') {
    Fail "version.json no anuncia min_version: el plugin se desactivaria"
}

if (-not (Test-Path -LiteralPath $sourceDir)) {
    Write-Host "   aviso: no existe source/; se publican solo los JSON" -ForegroundColor Yellow
}

Write-Host ("   {0} aerodromos y version.json correctos" -f $airports.Count)

# ------------------------------------------------------- 3. ficheros servidos
Write-Step "3/4 Reconstruyendo los ficheros servidos"

# carpeta airport/ limpia, para que no queden ICAO borrados de una publicacion anterior
if (Test-Path -LiteralPath $servedAirportDir) {
    Remove-Item -LiteralPath $servedAirportDir -Recurse -Force
}
$null = New-Item -ItemType Directory -Path $servedAirportDir

# el plugin pide "<base_url>version" y "<base_url>airport/<ICAO>", sin extension
Copy-Item -LiteralPath $versionFile -Destination $servedVersion -Force

foreach ($file in $airports) {
    Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $servedAirportDir $file.BaseName) -Force
}

# sin Jekyll, para que sirva los ficheros sin extension tal cual
[System.IO.File]::WriteAllText((Join-Path $repoRoot '.nojekyll'), '', $utf8NoBom)

Write-Host ("   version + airport/ ({0} ficheros) + .nojekyll" -f $airports.Count)

# ------------------------------------------------------- config del plugin
if (-not $DllBaseUrl) { $DllBaseUrl = $defaultDllBaseUrl }
if (-not $DllBaseUrl.EndsWith('/')) { $DllBaseUrl = $DllBaseUrl + '/' }

if (Test-Path -LiteralPath $configFile) {
    $cfg = Get-Content -LiteralPath $configFile -Raw | ConvertFrom-Json
    $cfg.curl.base_url         = $DllBaseUrl
    $cfg.curl.airport_endpoint = 'airport/'
    $cfg.curl.version_endpoint = 'version'
    $json = $cfg | ConvertTo-Json -Depth 10
    [System.IO.File]::WriteAllText($configFile, $json, $utf8NoBom)
    Write-Host "   config junto al DLL: vfpc_config.json ($DllBaseUrl)"
}
else {
    Write-Host "   aviso: no encuentro vfpc_config.json; no actualizo la config" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "   Lo que pide el DLL (worker):" -ForegroundColor DarkGray
Write-Host "     ${DllBaseUrl}version"
Write-Host "     ${DllBaseUrl}airport?icao=LEMD"

# ------------------------------------------------------------------ 4. git
Write-Step "4/4 Git"

if ($DryRun) {
    Write-Host "   -DryRun: no se hace commit ni push." -ForegroundColor Yellow
    exit 0
}

Push-Location $repoRoot
try {
    & git add -A
    if ($LASTEXITCODE -ne 0) { Fail "git add fallo" }

    $staged = @(& git diff --cached --name-only)
    if ($staged.Count -eq 0) {
        Write-Host "   Sin cambios que publicar." -ForegroundColor Yellow
        exit 0
    }

    if (-not $Message) {
        $Message = "Datos vFPC ES: {0} aerodromos ({1})" -f $airports.Count, (Get-Date -Format 'yyyy-MM-dd')
    }

    & git commit -m $Message
    if ($LASTEXITCODE -ne 0) { Fail "git commit fallo" }

    if ($NoPush) {
        Write-Host "   Commit hecho. -NoPush: no se envia." -ForegroundColor Yellow
        exit 0
    }

    # 'origin HEAD' empuja a la rama del mismo nombre sin depender del upstream
    & git push origin HEAD
    if ($LASTEXITCODE -ne 0) { Fail "git push fallo (revisa remoto/credenciales)" }

    Write-Host ""
    Write-Host "Publicado. El worker sirve los cambios en ~1 minuto." -ForegroundColor Green
}
finally {
    Pop-Location
}
