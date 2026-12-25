# Agent Eval Studio — 一键真模型横评脚本（安全输入 API Key，不回显、不落盘、不进 Git）

$ErrorActionPreference = "Stop"

Write-Host ""
Write-Host "=== Agent Eval Studio 真模型多模型横评 ===" -ForegroundColor Cyan
Write-Host "请选择你的模型服务商："
Write-Host "  1) 硅基流动 SiliconFlow (推荐，低成本，含 Qwen / DeepSeek 等)"
Write-Host "  2) DeepSeek 官方 API"
Write-Host "  3) 阿里云百炼 DashScope (Qwen)"
Write-Host "  4) OpenAI 官方 API"
Write-Host "  5) 自定义 OpenAI-compatible Endpoint"
$choice = Read-Host "输入序号 (1-5，默认 1)"
if ([string]::IsNullOrWhiteSpace($choice)) { $choice = "1" }

switch ($choice.Trim()) {
    "1" {
        $baseUrl = "https://api.siliconflow.cn/v1"
        $defaultModels = "Qwen/Qwen2.5-7B-Instruct,deepseek-ai/DeepSeek-V3"
    }
    "2" {
        $baseUrl = "https://api.deepseek.com/v1"
        $defaultModels = "deepseek-chat"
    }
    "3" {
        $baseUrl = "https://dashscope.aliyuncs.com/compatible-mode/v1"
        $defaultModels = "qwen-turbo,qwen-plus"
    }
    "4" {
        $baseUrl = "https://api.openai.com/v1"
        $defaultModels = "gpt-4o-mini"
    }
    default {
        $baseUrl = (Read-Host "请输入 BASE_URL (例如 https://api.example.com/v1)").Trim()
        $defaultModels = "gpt-4o-mini"
    }
}

$modelsInput = Read-Host "请输入要横评的模型列表，逗号分隔 (直接回车使用默认: $defaultModels)"
$models = if ([string]::IsNullOrWhiteSpace($modelsInput)) { $defaultModels } else { $modelsInput.Trim() }

$secureKey = Read-Host "请粘贴你的 API Key (输入已隐藏，不会保存或回显)" -AsSecureString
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
$env:EVAL_OUT_DIR = "reports/benchmark"
$env:PYTHONUTF8 = "1"

try {
    python -m agent_eval.scripts.run_benchmark_experiment
    $reportPath = Resolve-Path "reports/benchmark/benchmark-report.html" -ErrorAction SilentlyContinue
    if ($reportPath) {
        Write-Host ""
        Write-Host "横评完成！报告已生成：$reportPath" -ForegroundColor Green
        Start-Process $reportPath.Path
    }
} finally {
    # 立即清理当前会话中的 API Key 环境变量
    Remove-Item Env:LLM_API_KEY -ErrorAction SilentlyContinue
}
