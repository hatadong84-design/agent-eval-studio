# Agent Eval Studio — 24 题双模型 + 三策略裁判校准一键脚本（API Key 隐藏输入，不落盘、不回显）

$ErrorActionPreference = "Stop"

Write-Host ""
Write-Host "=== Agent Eval Studio v0.4.0 · 24 题 Golden 校准实验 ===" -ForegroundColor Cyan
Write-Host "  1) 硅基流动 SiliconFlow (推荐：Qwen2.5-7B vs DeepSeek-V3)"
Write-Host "  2) DeepSeek 官方 API (deepseek-chat)"
Write-Host "  3) 阿里云百炼 DashScope (qwen-turbo vs qwen-plus)"
Write-Host "  4) 自定义 OpenAI-compatible Endpoint"
$choice = Read-Host "选择服务商 (1-4，默认 1)"
if ([string]::IsNullOrWhiteSpace($choice)) { $choice = "1" }

switch ($choice.Trim()) {
    "1" {
        $baseUrl = "https://api.siliconflow.cn/v1"
        $defaultModels = "Qwen/Qwen2.5-7B-Instruct,deepseek-ai/DeepSeek-V3"
        $defaultJudge = "deepseek-ai/DeepSeek-V3"
    }
    "2" {
        $baseUrl = "https://api.deepseek.com/v1"
        $defaultModels = "deepseek-chat"
        $defaultJudge = "deepseek-chat"
    }
    "3" {
        $baseUrl = "https://dashscope.aliyuncs.com/compatible-mode/v1"
        $defaultModels = "qwen-turbo,qwen-plus"
        $defaultJudge = "qwen-plus"
    }
    default {
        $baseUrl = (Read-Host "请输入 BASE_URL").Trim()
        $defaultModels = "gpt-4o-mini"
        $defaultJudge = "gpt-4o-mini"
    }
}

$modelsInput = Read-Host "被测模型（逗号分隔，回车默认: $defaultModels）"
$models = if ([string]::IsNullOrWhiteSpace($modelsInput)) { $defaultModels } else { $modelsInput.Trim() }

$judgeInput = Read-Host "裁判模型 JUDGE_MODEL（回车默认: $defaultJudge）"
$judge = if ([string]::IsNullOrWhiteSpace($judgeInput)) { $defaultJudge } else { $judgeInput.Trim() }

$secureKey = Read-Host "请粘贴 API Key（隐藏输入，绝不保存）" -AsSecureString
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

$env:BASE_URL = $baseUrl
$env:EVAL_MODELS = $models
$env:JUDGE_MODEL = $judge
$env:PYTHONUTF8 = "1"

try {
    python runner/scripts/run_golden_calibration.py
    if ($LASTEXITCODE -eq 0 -and (Test-Path "reports/calibration/calibration-summary.json")) {
        node scripts/render-benchmark-report.mjs
        Write-Host ""
        Write-Host "全部完成！把以下提示发给我即可更新官网与 README：" -ForegroundColor Green
        Write-Host "  '校准跑完了'" -ForegroundColor Cyan
    }
} finally {
    Remove-Item Env:LLM_API_KEY -ErrorAction SilentlyContinue
}
