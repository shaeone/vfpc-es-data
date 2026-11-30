@echo off
chcp 65001 >nul
setlocal EnableExtensions
pushd "%~dp0.."
title vFPC ES - datos

rem ------------------------------------------------------------------ Bun
set "BUN="
where bun >nul 2>nul && set "BUN=bun"
if not defined BUN if defined FREEBUFF_BUN if exist "%FREEBUFF_BUN%" set "BUN=%FREEBUFF_BUN%"
if not defined BUN if exist "%USERPROFILE%\.bun\bin\bun.exe" set "BUN=%USERPROFILE%\.bun\bin\bun.exe"

rem --------------------------------------------------------------- arranque
set "ACTION=%~1"
if not "%ACTION%"=="" goto dispatch
set "INTERACTIVE=1"
goto menu

:dispatch
set "INTERACTIVE=0"
if /i "%ACTION%"=="generate" goto generate
if /i "%ACTION%"=="validate" goto validate
if /i "%ACTION%"=="publish"  goto publish
if /i "%ACTION%"=="all"      goto all
if /i "%ACTION%"=="source"   goto source
if /i "%ACTION%"=="serve"    goto serve
echo Uso: vfpc-es.bat [generate^|validate^|publish^|all^|source^|serve]
if "%INTERACTIVE%"=="0" goto fail

:menu
cls
echo ==========================================
echo    vFPC ES - datos de aerodromos
echo ==========================================
echo.
echo    Repositorio: %CD%
echo.
echo    1. Generar los JSON desde los .txt
echo    2. Validar los JSON
echo    3. Generar + validar + publicar
echo    4. Abrir la carpeta de fuentes (.txt)
echo    5. Arrancar el servidor local de pruebas
echo    0. Salir
echo.
set "ACTION="
set /p "ACTION=Opcion: "
if "%ACTION%"=="0" goto end
if "%ACTION%"=="" goto end
if "%ACTION%"=="1" goto generate
if "%ACTION%"=="2" goto validate
if "%ACTION%"=="3" goto all
if "%ACTION%"=="4" goto source
if "%ACTION%"=="5" goto serve
echo Opcion no valida.
timeout /t 1 >nul
goto menu

rem ------------------------------------------------------------- acciones
:generate
call :need_bun || goto fail
echo.
echo == Generando los JSON desde los .txt
"%BUN%" "tools\csv-to-airports.mjs"
if errorlevel 1 goto fail
echo.
echo Hecho: airports\
goto done

:validate
call :need_bun || goto fail
echo.
echo == Validando los JSON
"%BUN%" "tools\validate-data.mjs"
if errorlevel 1 goto fail
goto done

:publish
echo.
echo == Publicando (version, airport\ y config)
powershell -NoProfile -ExecutionPolicy Bypass -File "tools\Publish-DataRepo.ps1" -SkipGenerate
if errorlevel 1 goto fail
goto done

:all
call :need_bun || goto fail
echo.
echo == Generando y validando
"%BUN%" "tools\csv-to-airports.mjs"
if errorlevel 1 goto fail
"%BUN%" "tools\validate-data.mjs"
if errorlevel 1 goto fail
echo.
echo == Publicando
powershell -NoProfile -ExecutionPolicy Bypass -File "tools\Publish-DataRepo.ps1" -SkipGenerate
if errorlevel 1 goto fail
goto done

:source
start "" "source"
goto done

:serve
echo.
echo == Servidor local en http://127.0.0.1:8765/  (Ctrl+C para parar)
powershell -NoProfile -ExecutionPolicy Bypass -File "server\Serve-VfpcData.ps1"
goto done

rem ---------------------------------------------------------------- final
:done
if "%INTERACTIVE%"=="1" (
    echo.
    pause
    goto menu
)
goto end

:fail
echo.
echo ERROR: la operacion no ha terminado bien.
if "%INTERACTIVE%"=="1" (
    pause
    goto menu
)
popd
exit /b 1

:end
popd
endlocal
exit /b 0

rem ------------------------------------------------------------ auxiliares
:need_bun
if defined BUN exit /b 0
echo.
echo No encuentro Bun, que es quien convierte los .txt en JSON.
echo.
echo   Opcion 1: instala Bun desde https://bun.sh
echo   Opcion 2: si ya lo tienes, anade su carpeta al PATH o define FREEBUFF_BUN.
echo.
echo Tambien puedes publicar sin regenerar: vfpc-es.bat publish
exit /b 1
