@echo off
setlocal
chcp 65001 >nul
echo AIZE is a fully offline portable package.
echo It does not download files, edit the registry, or add startup entries.
if not exist "%~dp0app\runtime\node\node.exe" goto missing
if not exist "%~dp0app\runtime\python\python.exe" goto missing
if not exist "%~dp0app\native\bin\aize_toolkit_bridge.exe" goto missing
if not exist "%~dp0app\config" mkdir "%~dp0app\config"
if not exist "%~dp0app\config\runtime.json" echo {"pvzPath":""}>"%~dp0app\config\runtime.json"
if not exist "%~dp0app\logs" mkdir "%~dp0app\logs"
call "%~dp0app\Start-AIZE.bat"
exit /b 0
:missing
echo The package is incomplete. Extract the entire ZIP and try again.
pause
exit /b 1
