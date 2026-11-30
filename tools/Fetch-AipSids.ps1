#Requires -Version 5.1
<#
    Descarga las cartas SID publicadas en el AIP de Espana (ENAIRE) para un
    aerodromo, para poder revisar los designadores SID y sus puntos de salida.

    Uso:
        powershell -NoProfile -ExecutionPolicy Bypass -File .\Fetch-AipSids.ps1 -Icao LEMD

    Las cartas se guardan en aip-pdf/<ICAO>/ y no se usan en tiempo de
    ejecucion: la fuente de datos del plugin son los .txt de source/ y los JSON de airports/.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Icao,

    [string]$OutDir
)

$ErrorActionPreference = 'Stop'

$scriptDir = if ($PSCommandPath) { Split-Path -Parent $PSCommandPath } else { Get-Location }
if (-not $OutDir) { $OutDir = Join-Path $scriptDir '..\aip-pdf' }

$Icao = $Icao.Trim().ToUpperInvariant()

if ($Icao -notmatch '^[A-Z]{4}$') {
    throw "Codigo ICAO no valido: $Icao"
}

$target = Join-Path $OutDir $Icao
New-Item -ItemType Directory -Force -Path $target | Out-Null

[Net.ServicePointManager]::SecurityProtocol =
    [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$base = 'https://aip.enaire.es/AIP/'
Write-Host "Descargando el indice del AIP..."
$html = (Invoke-WebRequest -Uri ($base + 'AIP-es.html') -UseBasicParsing -TimeoutSec 60).Content

$links = [regex]::Matches($html, 'href="([^"]*/AD2/[^"]*_SID_[^"]*_en\.pdf)"') |
    ForEach-Object { $_.Groups[1].Value } |
    Where-Object { $_ -match "/$Icao(_|/)" } |
    Sort-Object -Unique

if (-not $links) {
    throw "El AIP no publica cartas SID para $Icao (o el aerodromo usa otra ruta de datos)."
}

foreach ($link in $links) {
    $name = Split-Path $link -Leaf
    $file = Join-Path $target $name
    Invoke-WebRequest -Uri ($base + $link) -OutFile $file -UseBasicParsing -TimeoutSec 120
    Write-Host "  $name"
}

Write-Host ""
Write-Host ("{0} cartas guardadas en {1}" -f $links.Count, $target)
Write-Host "Revisa los designadores SID y anade los puntos de salida en source/$Icao.txt"
