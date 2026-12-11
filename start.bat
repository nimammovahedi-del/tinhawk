@echo off
cd /d "%~dp0"
echo Starting FPV Interceptor at http://localhost:8080
start "" http://localhost:8080
node tools\serve.cjs 8080
pause
