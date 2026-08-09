@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
if not exist "logs\aize.pid" exit /b 0
set /p AIZE_PID=<"logs\aize.pid"
taskkill /PID %AIZE_PID% /T /F >nul 2>nul
del /q "logs\aize.pid" >nul 2>nul
echo AIZE 已停止。
