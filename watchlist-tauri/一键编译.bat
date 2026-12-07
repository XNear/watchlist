@echo off
chcp 65001 >nul
cd /d "%~dp0"
set PYCMD=
where python >nul 2>nul
if "%ERRORLEVEL%"=="0" (set PYCMD=python) else (set PYCMD=py -3)
%PYCMD% "%~dp0tools\build.py"
set RC=%ERRORLEVEL%
echo.
if "%RC%"=="0" (echo [OK] Build finished.) else (echo [FAILED] Desktop exe was left unchanged.)
echo.
pause
exit /b %RC%
