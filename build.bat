@echo off
cd /d "%~dp0"
python -m PyInstaller --noconfirm --clean --onefile --windowed --name Notlarim ^
  --icon static\notlarim.ico --add-data "static;static" Notlarim.pyw
if errorlevel 1 exit /b 1
echo Hazir: dist\Notlarim.exe
