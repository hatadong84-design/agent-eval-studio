@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo.
echo ======================================================
echo   Agent Eval Studio - 本地一键体验启动器
echo ======================================================
echo   1) 零安装打开本地交互体验台 (demo-studio.html)
echo   2) 运行零 Key Mock CLI 评测并生成离线报告
echo   3) 填入自己的 API Key 运行真实多模型横评
echo   4) Docker Compose 一键启动完整 Web 控制台
echo   0) 退出
echo ======================================================
set /p CHOICE="请输入选项 (默认 1): "
if "%CHOICE%"=="" set CHOICE=1

if "%CHOICE%"=="1" (
    start "" "%~dp0demo-studio.html"
    exit /b 0
)
if "%CHOICE%"=="2" (
    python -c "import yaml" >nul 2>&1
    if errorlevel 1 (
        echo.
        echo [提示] 未检测到 PyYAML（mock CLI 最小依赖）。
        set /p INSTALL_YAML="是否立即安装 runner\requirements-mock.txt? (Y/n): "
        if /I "%INSTALL_YAML%"=="N" (
            echo 已取消安装，可手动运行: pip install -r runner\requirements-mock.txt
            pause
            exit /b 1
        )
        python -m pip install -r runner\requirements-mock.txt
        if errorlevel 1 (
            echo [错误] 依赖安装失败，请检查 Python / pip 环境。
            pause
            exit /b 1
        )
    )
    python runner\run.py eval --dataset datasets\demo-agent.jsonl --adapter mock --out-html reports\demo-report.html --out-json reports\eval-summary.json --fail-on-error
    if exist reports\demo-report.html start "" reports\demo-report.html
    pause
    exit /b 0
)
if "%CHOICE%"=="3" (
    powershell -ExecutionPolicy Bypass -File "%~dp0scripts\run-golden-calibration.ps1"
    pause
    exit /b 0
)
if "%CHOICE%"=="4" (
    if not exist .env copy .env.example .env >nul
    docker compose up --build
    pause
    exit /b 0
)
exit /b 0
