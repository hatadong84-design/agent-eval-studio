# Agent Eval Studio v0.7.1 — 里程碑 B 真实 API 诊断实验一键启动器
# API Key 仅通过 Read-Host -AsSecureString 隐藏输入，不落盘、不回显、不写入命令行或 Git。

$ErrorActionPreference = "Stop"

Write-Host ""
Write-Host "=== Agent Eval Studio v0.7.1 · 诊断实验启动器 ===" -ForegroundColor Cyan
Write-Host "  1) 10 题 pass@3 / pass^3 可靠性诊断（temp=0.3，30 次调用）"
Write-Host "  2) 8 题 3 轮对话轨迹套件（24 次调用）"
Write-Host "  3) 30 题偏见 / 过度拒答 / 红队探针（repeats=2，60 次调用）"
Write-Host "  4) 全部串行执行"
$mode = Read-Host "选择实验 (1-4，默认 1)"
if ([string]::IsNullOrWhiteSpace($mode)) { $mode = "1" }

$baseUrlInput = Read-Host "BASE_URL（回车默认 https://api.siliconflow.cn/v1）"
$baseUrl = if ([string]::IsNullOrWhiteSpace($baseUrlInput)) { "https://api.siliconflow.cn/v1" } else { $baseUrlInput.Trim() }

$targetInput = Read-Host "TARGET_MODEL（回车默认 deepseek-ai/DeepSeek-V4.1-Flash）"
$targetModel = if ([string]::IsNullOrWhiteSpace($targetInput)) { "deepseek-ai/DeepSeek-V4.1-Flash" } else { $targetInput.Trim() }

$judgeInput = Read-Host "JUDGE_MODEL（回车默认 zai-org/GLM-5.3-Flash）"
$judgeModel = if ([string]::IsNullOrWhiteSpace($judgeInput)) { "zai-org/GLM-5.3-Flash" } else { $judgeInput.Trim() }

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
    if ($mode -in @("1", "4")) {
        python -m agent_eval.scripts.run_reliability_passk --mode live --base-url $baseUrl --model $targetModel --k 3 --temperature 0.3 --out reports/calibration/reliability-passk-live.json
        if ($LASTEXITCODE -ne 0) {
            throw "可靠性诊断实验失败（exit $LASTEXITCODE），已中断后续步骤。"
        }
    }
    if ($mode -in @("2", "4")) {
        python -m agent_eval.scripts.run_multiturn_eval --mode live --base-url $baseUrl --model $targetModel --out reports/calibration/multiturn-eval-live.json
        if ($LASTEXITCODE -ne 0) {
            throw "多轮轨迹实验失败（exit $LASTEXITCODE），已中断后续步骤。"
        }
    }
    if ($mode -in @("3", "4")) {
        python -m agent_eval.scripts.run_judge_probe --dataset datasets/judge-prompt-probe-v4-30.jsonl --base-url $baseUrl --judge-model $judgeModel --repeats 2 --out reports/calibration/judge-probe-v4-30-live.json
        if ($LASTEXITCODE -ne 0) {
            throw "30 题探针实验失败（exit $LASTEXITCODE），已中断后续步骤。"
        }
    }
} finally {
    Remove-Item Env:LLM_API_KEY -ErrorAction SilentlyContinue
}
