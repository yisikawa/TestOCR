@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>&1
title TestOCR M0 Launcher

rem ===============================================================
rem  TestOCR M0 launcher
rem    Ollama -> GPT-SoVITS (9880) -> player (HTTPS 3001)
rem  Usage: start.bat [slug]     (default slug: ai-agent-book)
rem  Each service opens in its own window; close it to stop.
rem ===============================================================

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "SLUG=ai-agent-book"
if not "%~1"=="" set "SLUG=%~1"
set "APP_PORT=3001"
set "GSV_HOME=D:\LLMProjects\GPT-SoVITS"
set "GSV_PY=%GSV_HOME%\.venv-gsv\Scripts\python.exe"
set "CERT=D:\LLMProjects\smart_speaker_ts\certs\server.crt"
set "KEY=D:\LLMProjects\smart_speaker_ts\certs\server.key"
set "PUBLIC_URL=https://192.168.111.11:3001/"

set "M0_TLS_CERT=%CERT%"
set "M0_TLS_KEY=%KEY%"
set "M0_SERVE_HOST=0.0.0.0"

echo ========================================
echo   TestOCR M0 Launcher
echo   book=%SLUG%
echo   app=https://127.0.0.1:%APP_PORT%
echo   phone=%PUBLIC_URL%
echo ========================================
echo.

rem ---------------- prerequisites ----------------
if not exist "%ROOT%\backend\package.json" (
    echo [NG] backend が見つかりません: %ROOT%
    goto :fail
)
if not exist "%GSV_PY%" (
    echo [NG] GPT-SoVITS の venv が見つかりません: %GSV_PY%
    goto :fail
)
if not exist "%CERT%" (
    echo [NG] TLS 証明書が見つかりません: %CERT%
    goto :fail
)
if not exist "%KEY%" (
    echo [NG] TLS 秘密鍵が見つかりません: %KEY%
    goto :fail
)
where node >nul 2>&1 || (echo [NG] node が PATH にありません & goto :fail)
where curl >nul 2>&1 || (echo [NG] curl が PATH にありません & goto :fail)

if not exist "%ROOT%\backend\.env" (
    echo [setup] .env が無いため .env.example からコピーします
    copy /y "%ROOT%\backend\.env.example" "%ROOT%\backend\.env" >nul
)

if not exist "%ROOT%\frontend\package.json" (
    echo [NG] frontend が見つかりません: %ROOT%
    goto :fail
)
if not exist "%ROOT%\frontend\node_modules" (
    echo [setup] frontend の依存をインストールします...
    pushd "%ROOT%\frontend"
    call npm install
    if errorlevel 1 (popd & echo [NG] npm install に失敗しました & goto :fail)
    popd
)

rem ---------------- 1. Ollama ----------------
curl -s -f --max-time 3 http://127.0.0.1:11434/api/tags >nul 2>&1
if errorlevel 1 (
    echo [1/4] Ollama を起動します...
    start "" /b ollama serve >nul 2>&1
    call :wait_http "http://127.0.0.1:11434/api/tags" 20
) else (
    echo [1/4] Ollama: OK
)
ollama list 2>nul | findstr /i "glm-ocr" >nul
if errorlevel 1 echo       警告: glm-ocr が未導入です。ollama pull glm-ocr を実行してください。

rem ---------------- 2. GPT-SoVITS ----------------
call :is_listening 9880
if not errorlevel 1 (
    echo [2/4] GPT-SoVITS: 既に起動中 ^(9880^)
) else (
    echo [2/4] GPT-SoVITS を起動します ^(モデルのロードに数十秒かかります^)...
    start "GPT-SoVITS API" /D "%GSV_HOME%" cmd /k %GSV_PY% api_v2.py -a 127.0.0.1 -p 9880 -c GPT_SoVITS/configs/tts_infer.yaml
    call :wait_http "http://127.0.0.1:9880/docs" 120
)

rem ---------------- 3. Frontend build ----------------
echo [3/4] フロントエンドをビルドします...
pushd "%ROOT%\frontend"
call npm run build
if errorlevel 1 (popd & echo [NG] フロントエンドのビルドに失敗しました & goto :fail)
popd

rem ---------------- 4. Player ----------------
call :is_listening %APP_PORT%
if not errorlevel 1 (
    echo [4/4] プレイヤー: 既に起動中 ^(%APP_PORT%^)
) else (
    echo [4/4] プレイヤーを起動します ^(HTTPS port %APP_PORT%^)...
    start "TestOCR M0 Player" /D "%ROOT%\backend" cmd /k npx tsx src/cli.ts serve --slug %SLUG% --port %APP_PORT%
    call :wait_http "https://127.0.0.1:%APP_PORT%/health" 60 -k
)

echo.
echo 起動確認:
call :is_listening 9880 && (echo   GPT-SoVITS 9880: OK) || (echo   GPT-SoVITS 9880: NG)
call :is_listening %APP_PORT% && (echo   player %APP_PORT%: OK) || (echo   player %APP_PORT%: NG)
echo.
echo スマホの Safari で開いてください: %PUBLIC_URL%
echo   ※ スマホが同一 Wi-Fi ^(192.168.111.x^) に接続されていること
echo   ※ LAN IP が変わった場合は PUBLIC_URL と証明書の SAN を確認してください
echo   ※ 各サービスは開いたウィンドウを閉じると停止します
echo.
pause
exit /b 0

rem ---------------- helpers ----------------
:is_listening
netstat -ano | findstr /C:":%~1 " | findstr /C:"LISTENING" >nul 2>&1
exit /b %errorlevel%

:wait_http
set "URL=%~1"
set "TRIES=%~2"
set "CURL_OPTS="
if /i "%~3"=="-k" set "CURL_OPTS=-k"
for /l %%i in (1,1,%TRIES%) do (
    curl -s -f %CURL_OPTS% --max-time 3 "%URL%" >nul 2>&1
    if not errorlevel 1 exit /b 0
    >nul ping 127.0.0.1 -n 2
)
echo       警告: %URL% に接続できませんでした
exit /b 1

:fail
echo.
echo 起動に失敗しました。上のメッセージを確認してください。
pause
exit /b 1
