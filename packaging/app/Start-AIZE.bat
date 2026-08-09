@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
if not exist "runtime\node\node.exe" (
  echo Missing bundled Node.js. Please extract the complete archive.
  pause
  exit /b 1
)
if not exist "runtime\python\python.exe" (
  echo Missing bundled Python 3.11. Please extract the complete archive.
  pause
  exit /b 1
)
if not exist logs mkdir logs
if exist "logs\aize.pid" (
  for /f "usebackq delims=" %%P in ("logs\aize.pid") do (
    tasklist /FI "PID eq %%P" 2>nul | findstr /R /C:" %%P " >nul
    if not errorlevel 1 (
      start "" "http://127.0.0.1:1437"
      exit /b 0
    )
  )
)
set "PORT=1437"
set "IZE_ADAPTER=toolkit"
set "IZE_TOOLKIT_COMMAND=%~dp0native\bin\aize_toolkit_bridge.exe"
set "IZE_BATCH_COMMAND=%~dp0runtime\python\python.exe"
set "IZE_BATCH_ARGS=["native/rpze_bridge.py"]"
set "IZE_MAINTENANCE_COMMAND=%~dp0native\bin\aize_toolkit_bridge.exe"
set "AIZE_DATABASE_FILE=%~dp0data\aize.db"
set "AIZE_CONFIG_FILE=%~dp0config\runtime.json"
set "AIZE_PID_FILE=%~dp0logs\aize.pid"
del /q "logs\service.err.log" "logs\service.out.log" >nul 2>nul
start "AIZE Server" /min "%~dp0Run-AIZE-Server.bat"
for /l %%I in (1,1,20) do (
  netstat -ano -p tcp | findstr /R /C:"127.0.0.1:1437 .*LISTENING" >nul && goto ready
  timeout /t 1 /nobreak >nul
)
echo AIZE failed to start. Check logs\service.err.log
if exist "logs\service.err.log" type "logs\service.err.log"
pause
exit /b 1
:ready
start "" "http://127.0.0.1:1437"
