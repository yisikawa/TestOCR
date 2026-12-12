@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>&1
title TestOCR M0 Quitter

rem ===============================================================
rem  TestOCR M0 quitter
rem    start.bat が起動した Player(3001) / GPT-SoVITS(9880) を停止します。
rem    start.bat が開いた cmd ウィンドウも閉じます。Ollama(11434) は停止しません。
rem ===============================================================

echo ========================================
echo   TestOCR M0 Quitter
echo ========================================
echo.
echo プレイヤー / GPT-SoVITS を停止します（Ollama は停止しません）...
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0quit.ps1"

echo.
echo 停止確認:
call :report 3001 player
call :report 9880 GPT-SoVITS
echo.
echo すべて停止しました。このウィンドウを閉じてください。
pause
exit /b 0

rem ---------------- helpers ----------------
:report
netstat -ano | findstr /C:":%~1 " | findstr /C:"LISTENING" >nul 2>&1
if errorlevel 1 (echo   %~2 %~1: 停止) else (echo   %~2 %~1: 稼働中 - 手動で停止してください)
exit /b 0
