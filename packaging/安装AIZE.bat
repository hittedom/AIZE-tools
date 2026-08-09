@echo off
chcp 65001 >nul
echo AIZE 为完全离线免安装版，不会下载文件、写注册表或设置开机自启。
echo 正在检查内置运行环境……
if not exist "%~dp0app\runtime\node\node.exe" goto missing
if not exist "%~dp0app\runtime\python\python.exe" goto missing
if not exist "%~dp0app\native\bin\aize_toolkit_bridge.exe" goto missing
if not exist "%~dp0app\config" mkdir "%~dp0app\config"
if not exist "%~dp0app\config\runtime.json" echo {"pvzPath":""}>"%~dp0app\config\runtime.json"
if not exist "%~dp0app\logs" mkdir "%~dp0app\logs"
echo.
echo 环境检查完成，正在启动 AIZE。
call "%~dp0app\启动AIZE.bat"
exit /b 0
:missing
echo 安装包文件不完整，请重新完整解压压缩包。
pause
exit /b 1
