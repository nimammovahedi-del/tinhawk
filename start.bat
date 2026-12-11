@echo off
cd /d "%~dp0"
echo Starting Tinhawk at http://localhost:8080
node tools\serve.cjs 8080 --open
pause
