# Agent Eval Studio v0.7.0 — Qwen + blind-v3.0 同裁判单变量消融启动器（仅 36 次 Judge 调用）
# API Key 通过 Read-Host -AsSecureString 隐藏输入，不落盘、不回显、不写入命令行或 Git。

$ErrorActionPreference = "Stop"

Write-Host ""
Write-Host "=== Agent Eval Studio v0.7.0 · Qwen + blind-v3.0 同裁判消融（36 calls） ===" -ForegroundColor Cyan
$baseUrlInput = Read-Host "BASE_URL（回车默认 https://api.siliconflow.cn/v1）"
$baseUrl = if ([string]::IsNullOrWhiteSpace($baseUrlInput)) { "https://api.siliconflow.cn/v1" } else { $baseUrlInput.Trim() }

$sameJudgeInput = Read-Host "同裁判模型（回车默认 Qwen/Qwen2.5-72B-Instruct）"
$sameJudge = if ([string]::IsNullOrWhiteSpace($sameJudgeInput)) { "Qwen/Qwen2.5-72B-Instruct" } else { $sameJudgeInput.Trim() }

$secureKey = Read-Host "请粘贴 API Key（隐藏输入，不落盘、不回显）" -AsSecureString
$bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
try {
    $env:LLM_API_KEY = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
} finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}

if ([string]::IsNullOrWhiteSpace($env:LLM_API_KEY)) {
    Write-Host "未输入 API Key，已取消。" -ForegroundColor Yellow
    exit 1
}

$env:PYTHONUTF8 = "1"
try {
    python -m agent_eval.scripts.run_ablation_2x2 `
        --base-url $baseUrl `
        --same-judge-model $sameJudge `
        --same-judge-only `
        --out docs/calibration-ablation-3x2-qwen-v3.json
    if ($LASTEXITCODE -ne 0) {
        Write-Host "消融运行失败（exit=$LASTEXITCODE）。" -ForegroundColor Red
        exit $LASTEXITCODE
    }
    Write-Host "完成！结果已写入 docs/calibration-ablation-3x2-qwen-v3.json" -ForegroundColor Green
} finally {
    Remove-Item Env:LLM_API_KEY -ErrorAction SilentlyContinue
}
