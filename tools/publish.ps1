#Requires -Version 5.1
<#
.SYNOPSIS
    Regenera los datos de vFPC ES y publica la copia que consume el plugin.

.DESCRIPTION
    Se ejecuta dentro de este mismo repositorio (el de datos):

      1. bun tools/build-airports.mjs   (source -> airports)
      2. bun tools/validate-airports.mjs     (aborta si algun aerodromo no valida)
      3. Genera airport/<ICAO> y version desde airports/<ICAO>.json y
         version.json, y deja vfpc_config.json apuntando al worker.
      4. git add + commit + push (salvo -DryRun o -NoPush)

    El worker sirve airports/<ICAO>.json como airport?icao=<ICAO> (array),
    airport/<ICAO> (objeto) y version.json como version. La copia estatica
    airport/<ICAO> + version tambien queda publicada en GitHub Pages.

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
    powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\publish.ps1

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\publish.ps1 -DryRun -SkipGenerate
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

# Al ejecutar el .bat desde el Explorador, el PATH no incluye Git Bash ni el git
# que trae Freebuff: se busca tambien en las instalaciones habituales.
function Resolve-GitPath {
    $cmd = Get-Command git -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }

    $candidates = New-Object System.Collections.Generic.List[string]
    if ($env:ProgramFiles) {
        $candidates.Add((Join-Path $env:ProgramFiles 'Git\cmd\git.exe'))
    }
    if (${env:ProgramFiles(x86)}) {
        $candidates.Add((Join-Path ${env:ProgramFiles(x86)} 'Git\cmd\git.exe'))
    }
    if ($env:LOCALAPPDATA) {
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'Programs\Git\cmd\git.exe'))

        # GitHub Desktop instala git en app-<version>\resources\app\git. Es el que
        # funciona al lanzar el .bat desde el Explorador: el git que trae Freebuff
        # revienta Git Credential Manager en ese entorno (sin PATH de Git).
        $ghd = Join-Path $env:LOCALAPPDATA 'GitHubDesktop'
        if (Test-Path -LiteralPath $ghd) {
            $found = @(Get-ChildItem -LiteralPath $ghd -Directory -Filter 'app-*' -ErrorAction SilentlyContinue |
                Sort-Object Name -Descending |
                ForEach-Object { Join-Path $_.FullName 'resources\app\git\cmd\git.exe' } |
                Where-Object { Test-Path -LiteralPath $_ })
            if ($found.Count -gt 0) { $candidates.AddRange([string[]]$found) }
        }

        # Ultimo recurso: el git empaquetado de Freebuff.
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'Programs\@codebufffreebuff-desktop\resources\git\ucrt64\bin\git.exe'))
    }

    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath $c)) { return $c }
    }
    return $null
}

$git = Resolve-GitPath
if (-not $git) {
    Fail "No encuentro git. Instala Git para Windows (https://git-scm.com/download/win) o anade su carpeta al PATH."
}

# git busca los helpers (git-credential-manager) en su propia carpeta: si el .bat
# se lanza sin PATH de Git, hay que anadirla para que el push pueda autenticarse.
$gitDir = Split-Path -Parent $git
if ($env:PATH -notlike "*$gitDir*") {
    $env:PATH = "$gitDir;$env:PATH"
}

Write-Host "vFPC-ES datos: $repoRoot"
Write-Host "git:          $git"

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
        & $bun (Join-Path 'tools' 'build-airports.mjs')
        if ($LASTEXITCODE -ne 0) { Fail "build-airports.mjs fallo (codigo $LASTEXITCODE)" }

        & $bun (Join-Path 'tools' 'validate-airports.mjs')
        if ($LASTEXITCODE -ne 0) { Fail "validate-airports.mjs fallo (codigo $LASTEXITCODE). No se publica nada." }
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

# ------------------------------------------------ 3. config y estaticos
Write-Step "3/4 Configuracion y ficheros estaticos"

# El plugin tambien puede pedir airport/<ICAO> y version (sin extension).
# Se publican como copia exacta de airports/<ICAO>.json y version.json.
if (Test-Path -LiteralPath $servedAirportDir) {
    Remove-Item -LiteralPath $servedAirportDir -Recurse -Force
}
New-Item -ItemType Directory -Path $servedAirportDir | Out-Null
foreach ($file in $airports) {
    Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $servedAirportDir $file.BaseName) -Force
}
Copy-Item -LiteralPath $versionFile -Destination $servedVersion -Force
New-Item -ItemType File -Path (Join-Path $repoRoot '.nojekyll') -Force | Out-Null

Write-Host ("   {0} ficheros en airports/ y airport/ + version + .nojekyll" -f $airports.Count)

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
Write-Host "     ${DllBaseUrl}airport/LEMD"
Write-Host "   Copia estatica (GitHub Pages):" -ForegroundColor DarkGray
Write-Host "     https://shaeone.github.io/vfpc-es-data/version"
Write-Host "     https://shaeone.github.io/vfpc-es-data/airport/LEMD"

# ------------------------------------------------------------------ 4. git
Write-Step "4/4 Git"

if ($DryRun) {
    Write-Host "   -DryRun: no se hace commit ni push." -ForegroundColor Yellow
    exit 0
}

Push-Location $repoRoot
try {
    & $git add -A
    if ($LASTEXITCODE -ne 0) { Fail "git add fallo" }

    $staged = @(& $git diff --cached --name-only)
    if ($staged.Count -eq 0) {
        Write-Host "   Sin cambios que publicar." -ForegroundColor Yellow
        exit 0
    }

    if (-not $Message) {
        $Message = "Datos vFPC ES: {0} aerodromos ({1})" -f $airports.Count, (Get-Date -Format 'yyyy-MM-dd')
    }

    & $git commit -m $Message
    if ($LASTEXITCODE -ne 0) { Fail "git commit fallo" }

    if ($NoPush) {
        Write-Host "   Commit hecho. -NoPush: no se envia." -ForegroundColor Yellow
        exit 0
    }

    # 'origin HEAD' empuja a la rama del mismo nombre sin depender del upstream
    & $git push origin HEAD
    if ($LASTEXITCODE -ne 0) {
        Write-Host ""
        Write-Host "   El commit esta hecho pero no se ha podido subir." -ForegroundColor Yellow
        Write-Host "   Autenticate una vez en una consola normal:" -ForegroundColor Yellow
        Write-Host "     cd `"$repoRoot`""
        Write-Host "     & `"$git`" push origin HEAD"
        Write-Host "   Se abrira el navegador (Git Credential Manager); despues este" -ForegroundColor Yellow
        Write-Host "   .bat ya podra subir sin preguntar." -ForegroundColor Yellow
        Fail "git push fallo"
    }

    Write-Host ""
    Write-Host "Publicado. El worker sirve los cambios en ~1 minuto." -ForegroundColor Green
}
finally {
    Pop-Location
}
