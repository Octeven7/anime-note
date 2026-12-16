@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0"
call start.cmd --check
if errorlevel 1 goto failed
for /f "usebackq delims=" %%N in (".local\node-path.txt") do set "DEMO_NODE=%%N"
"%DEMO_NODE%" scripts/multi.mjs "%~1"
if errorlevel 1 goto failed
exit /b 0
:failed
if /i not "%~1"=="--check" pause
exit /b 1
