#Requires -Version 5.1
<#
    Servidor de datos local para vFPC adaptado a Espana.

    Sirve exactamente los dos endpoints que el plugin llama:

      GET /version                -> version.json
      GET /airport?icao=<ICAO>[+<ICAO>...]
                                  -> array JSON con los aerodromos pedidos
                                     (vFPC 3 pide varios separados por '+';
                                      vFPC 4 pide uno y acepta array u objeto)
      GET /                       -> indice de aerodromos disponibles (diagnostico)

    Se usa TcpListener en 127.0.0.1 en lugar de HttpListener porque no requiere
    permisos de administrador ni reservas de URL (netsh http add urlacl).

    Uso:
        powershell -NoProfile -ExecutionPolicy Bypass -File .\Serve-VfpcData.ps1
        powershell ... -File .\Serve-VfpcData.ps1 -Port 8765
#>
[CmdletBinding()]
param(
    [int]$Port = 8765,
    [string]$DataDirectory
)

$ErrorActionPreference = 'Stop'

$scriptDir = if ($PSCommandPath) { Split-Path -Parent $PSCommandPath } else { Get-Location }
if (-not $DataDirectory) { $DataDirectory = Join-Path $scriptDir '..' }

$dataRoot = [System.IO.Path]::GetFullPath($DataDirectory)
$airportDir = Join-Path $dataRoot 'airports'
$versionFile = Join-Path $dataRoot 'version.json'

if (-not (Test-Path -LiteralPath $versionFile)) {
    throw "No se encuentra $versionFile"
}
if (-not (Test-Path -LiteralPath $airportDir)) {
    throw "No se encuentra el directorio $airportDir. Ejecuta: bun tools/csv-to-airports.mjs"
}

function Send-Json {
    param(
        [System.IO.Stream]$Stream,
        [int]$Status,
        [string]$Json,
        [string]$Method
    )

    $reason = switch ($Status) {
        200 { 'OK' }
        404 { 'Not Found' }
        405 { 'Method Not Allowed' }
        default { 'Internal Server Error' }
    }

    $body = [System.Text.Encoding]::UTF8.GetBytes($Json)
    $head = "HTTP/1.1 $Status $reason`r`n" +
            "Content-Type: application/json; charset=utf-8`r`n" +
            "Content-Length: $($body.Length)`r`n" +
            "Cache-Control: no-store`r`n" +
            "Connection: close`r`n`r`n"
    $headBytes = [System.Text.Encoding]::ASCII.GetBytes($head)

    $Stream.Write($headBytes, 0, $headBytes.Length)
    if ($Method -ne 'HEAD') {
        $Stream.Write($body, 0, $body.Length)
    }
    $Stream.Flush()
}

function Write-AccessLog {
    param([string]$Method, [string]$Target, [int]$Status)
    Write-Host ("[{0}] {1,-4} {2} -> {3}" -f (Get-Date -Format 'HH:mm:ss'), $Method, $Target, $Status)
}

$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
$listener.Start()
Write-Host "vFPC-ES: escuchando en http://127.0.0.1:$Port/"
Write-Host "vFPC-ES: datos en $dataRoot"
Write-Host "vFPC-ES: Ctrl+C para detener."

try {
    while ($true) {
        $client = $listener.AcceptTcpClient()

        try {
            $client.NoDelay = $true
            $stream = $client.GetStream()
            $stream.ReadTimeout = 5000

            $reader = [System.IO.StreamReader]::new(
                $stream,
                [System.Text.Encoding]::ASCII,
                $false,
                4096,
                $true)

            $requestLine = $reader.ReadLine()
            if ([string]::IsNullOrWhiteSpace($requestLine)) {
                continue
            }

            while ($null -ne ($line = $reader.ReadLine()) -and $line.Length -gt 0) { }

            $parts = $requestLine.Split(' ')
            if ($parts.Count -lt 2) {
                Send-Json -Stream $stream -Status 405 -Json '{"error":"bad request"}' -Method 'GET'
                continue
            }

            $method = $parts[0].ToUpperInvariant()
            $target = $parts[1]

            if ($method -ne 'GET' -and $method -ne 'HEAD') {
                Send-Json -Stream $stream -Status 405 -Json '{"error":"method not allowed"}' -Method $method
                Write-AccessLog -Method $method -Target $target -Status 405
                continue
            }

            $split = $target.Split('?', 2)
            $path = $split[0]
            $query = if ($split.Count -gt 1) { $split[1] } else { '' }

            $status = 404

            if ($path -match '^/version/?$') {
                $json = [System.IO.File]::ReadAllText($versionFile)
                Send-Json -Stream $stream -Status 200 -Json $json -Method $method
                $status = 200
            }
            elseif ($path -match '^/airport/?$') {
                $params = @{}
                foreach ($pair in $query.Split('&')) {
                    $kv = $pair.Split('=', 2)
                    if ($kv.Count -eq 2 -and $kv[0]) {
                        $params[$kv[0]] = [System.Uri]::UnescapeDataString($kv[1])
                    }
                }

                $icaoParam = ''
                if ($params.ContainsKey('icao')) { $icaoParam = $params['icao'].Trim().ToUpperInvariant() }

                # vFPC 3 pide todos los aerodromos activos en una sola llamada:
                # icao=LEMD+LEBL. Se aceptan tambien espacios y comas.
                $requested = @()
                foreach ($code in ($icaoParam -replace '[\s,]', '+' -split '\+')) {
                    $code = $code.Trim()
                    if ($code -and ($requested -notcontains $code)) { $requested += $code }
                }

                $invalid = @($requested | Where-Object { $_ -notmatch '^[A-Z]{4}$' })

                if (-not $requested -or $invalid.Count -gt 0) {
                    Send-Json -Stream $stream -Status 404 -Json '{"error":"missing or invalid icao parameter"}' -Method $method
                }
                else {
                    $docs = @()
                    foreach ($code in $requested) {
                        $file = Join-Path $airportDir "$code.json"
                        if (Test-Path -LiteralPath $file) {
                            $docs += [System.IO.File]::ReadAllText($file)
                        }
                    }

                    if ($docs.Count -eq 0) {
                        $missing = $requested -join '+'
                        Send-Json -Stream $stream -Status 404 -Json "{`"error`":`"no data for $missing`"}" -Method $method
                    }
                    else {
                        # vFPC 3 exige un array en la raiz; vFPC 4 acepta array u objeto.
                        $json = '[' + ($docs -join ',') + ']'
                        Send-Json -Stream $stream -Status 200 -Json $json -Method $method
                        $status = 200
                    }
                }
            }
            elseif ($path -match '^/?$') {
                $available = Get-ChildItem -LiteralPath $airportDir -Filter '*.json' |
                    ForEach-Object { $_.BaseName } |
                    Sort-Object
                $payload = [ordered]@{ service = 'vfpc-es'; airports = @($available) }
                Send-Json -Stream $stream -Status 200 -Json ($payload | ConvertTo-Json -Compress) -Method $method
                $status = 200
            }
            else {
                Send-Json -Stream $stream -Status 404 -Json '{"error":"not found"}' -Method $method
            }

            Write-AccessLog -Method $method -Target $target -Status $status
        }
        catch {
            Write-Warning ("Error atendiendo la conexion: {0}" -f $_.Exception.Message)
            try {
                Send-Json -Stream $stream -Status 500 -Json '{"error":"internal error"}' -Method 'GET'
            }
            catch { }
        }
        finally {
            $client.Close()
        }
    }
}
finally {
    $listener.Stop()
    Write-Host 'vFPC-ES: servidor detenido.'
}
