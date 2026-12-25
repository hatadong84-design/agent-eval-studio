# Agent Eval Studio v0.6.0 — 36 题双轨盲评跨家族校准 + 10 题探针 + 2x2 消融启动器
# 隐私安全：API Key 通过 Read-Host -AsSecureString 隐藏输入，仅存于当前进程内存，
# 不写入命令行、日志文件、partial JSON、stdout 或 Git。
# 发布安全：先输出 candidate JSON -> 通过 verify-calibration-gate.mjs 强门禁（maxParseErrors=0）-> 原子 rename 至 docs/calibration-summary.json。

$ErrorActionPreference = "Stop"

Write-Host ""
Write-Host "=== Agent Eval Studio v0.7.0 · 36 题双轨跨家族盲评校准（blind-v3.0） ===" -ForegroundColor Cyan
Write-Host "  1) 硅基流动 SiliconFlow (推荐：被测 DeepSeek-V4.1-Flash · 裁判 zai-org/GLM-5.3-Flash)"
Write-Host "  2) 阿里云百炼 DashScope (被测 qwen-plus · 请手动填写不同家族裁判)"
Write-Host "  3) 自定义 OpenAI-compatible Endpoint (请显式提供跨家族模型)"
$choice = Read-Host "选择服务商 (1-3，默认 1)"
if ([string]::IsNullOrWhiteSpace($choice)) { $choice = "1" }

switch ($choice.Trim()) {
    "1" {
        $baseUrl = "https://api.siliconflow.cn/v1"
        $defaultModels = "deepseek-ai/DeepSeek-V4.1-Flash"
        $defaultTargetFamily = "deepseek"
        $defaultJudge = "zai-org/GLM-5.3-Flash"
        $defaultJudgeFamily = "zhipu"
    }
    "2" {
        $baseUrl = "https://dashscope.aliyuncs.com/compatible-mode/v1"
        $defaultModels = "qwen-plus"
        $defaultTargetFamily = "qwen"
        $defaultJudge = ""
        $defaultJudgeFamily = ""
    }
    default {
        $baseUrl = (Read-Host "请输入 BASE_URL").Trim()
        $defaultModels = ""
        $defaultTargetFamily = ""
        $defaultJudge = ""
        $defaultJudgeFamily = ""
    }
}

$modelsInput = Read-Host "被测模型（逗号分隔，回车默认: $defaultModels）"
$models = if ([string]::IsNullOrWhiteSpace($modelsInput)) { $defaultModels } else { $modelsInput.Trim() }

$tfInput = Read-Host "被测模型家族 target-family（显式填写，回车默认: $defaultTargetFamily）"
$targetFamily = if ([string]::IsNullOrWhiteSpace($tfInput)) { $defaultTargetFamily } else { $tfInput.Trim().ToLower() }

$judgeInput = Read-Host "跨家族裁判模型 JUDGE_MODEL（回车默认: $defaultJudge）"
$judge = if ([string]::IsNullOrWhiteSpace($judgeInput)) { $defaultJudge } else { $judgeInput.Trim() }

$jfInput = Read-Host "裁判模型家族 judge-family（必须与被测不同，回车默认: $defaultJudgeFamily）"
$judgeFamily = if ([string]::IsNullOrWhiteSpace($jfInput)) { $defaultJudgeFamily } else { $jfInput.Trim().ToLower() }

if ([string]::IsNullOrWhiteSpace($models) -or [string]::IsNullOrWhiteSpace($judge) -or [string]::IsNullOrWhiteSpace($targetFamily) -or [string]::IsNullOrWhiteSpace($judgeFamily)) {
    Write-Host "ERROR: 被测模型、裁判模型及双方显式家族均为必填项。" -ForegroundColor Red
    exit 1
}

if ($targetFamily -eq $judgeFamily) {
    Write-Host "ERROR: 禁止同家族裁判 ($targetFamily == $judgeFamily)。请更换不同家族的 JUDGE_MODEL。" -ForegroundColor Red
    exit 1
}

$resumeChoice = Read-Host "是否从 calibration-partial.json 断点续跑？(y/N)"
$resumeFlag = @()
if ($resumeChoice -match "^[yY]") { $resumeFlag = @("--resume") }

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
    python -m agent_eval.scripts.run_golden_calibration `
        --dataset datasets/agent-eval-calibration-36.jsonl `
        --base-url $baseUrl `
        --models $models `
        --judge-model $judge `
        --target-family $targetFamily `
        --judge-family $judgeFamily `
        @resumeFlag
    if ($LASTEXITCODE -ne 0) {
        Write-Host "校准运行失败（exit=$LASTEXITCODE），docs/ 未被修改。" -ForegroundColor Red
        exit $LASTEXITCODE
    }

    Write-Host ""
    Write-Host "正在执行发布强门禁 verify-calibration-gate.mjs..." -ForegroundColor Cyan
    node scripts/verify-calibration-gate.mjs
    if ($LASTEXITCODE -ne 0) {
        Write-Host "发布强门禁未通过，docs/ 未被修改。" -ForegroundColor Red
        exit $LASTEXITCODE
    }

    Write-Host ""
    Write-Host "正在执行 10 题独立盲测探针 run_judge_probe.py（out-of-sample 检查）..." -ForegroundColor Cyan
    python -m agent_eval.scripts.run_judge_probe `
        --base-url $baseUrl `
        --judge-model $judge
    if ($LASTEXITCODE -ne 0) {
        Write-Host "WARN: 10 题探针运行失败（exit=$LASTEXITCODE）。" -ForegroundColor Yellow
    }

    Write-Host ""
    Write-Host "正在执行 2x2 离线消融 run_ablation_2x2.py（复用 v0.5.1 旧答案）..." -ForegroundColor Cyan
    python -m agent_eval.scripts.run_ablation_2x2 `
        --base-url $baseUrl `
        --judge-model $judge `
        --live-candidate docs/calibration-summary.json
    if ($LASTEXITCODE -ne 0) {
        Write-Host "WARN: 2x2 消融运行失败（exit=$LASTEXITCODE）。" -ForegroundColor Yellow
    }

    node scripts/render-benchmark-report.mjs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    python scripts/build-demo-studio.py
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host ""
    Write-Host "全部完成且已通过强门禁原子发布到 docs/calibration-summary.json！" -ForegroundColor Green
    Write-Host "请把 'v0.6.0 盲评校准跑完了' 发给我，我将逐题审计、做旧数字残留扫描并完成发布。" -ForegroundColor Cyan
} finally {
    Remove-Item Env:LLM_API_KEY -ErrorAction SilentlyContinue
}
