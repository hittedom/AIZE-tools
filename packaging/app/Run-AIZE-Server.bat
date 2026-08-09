@echo off
cd /d "%~dp0"
"%~dp0runtime\node\node.exe" src/cli.js serve 1>>"%~dp0logs\service.out.log" 2>>"%~dp0logs\service.err.log"
