# Local hidden-key launcher for NextChat v2.16.1 black-box Web UI capture (S2-4)
# Runs strictly outside CI against 127.0.0.1:3000; API key stays in server process memory only.
$ErrorActionPreference = "Stop"

$ncDir = "C:\workspace\.third-party-lab\NextChat-v2.16.1"
if (!(Test-Path $ncDir)) {
  throw "NextChat v2.16.1 directory not found: $ncDir"
}

$baseUrl = Read-Host "BASE_URL（回车默认 https://api.siliconflow.cn）"
if ([string]::IsNullOrWhiteSpace($baseUrl)) { $baseUrl = "https://api.siliconflow.cn" }
$model = Read-Host "DEFAULT_MODEL（回车默认 deepseek-ai/DeepSeek-V4.1-Flash）"
if ([string]::IsNullOrWhiteSpace($model)) { $model = "deepseek-ai/DeepSeek-V4.1-Flash" }
$secureKey = Read-Host "请粘贴 OPENAI_API_KEY（隐藏输入，仅注入本地 NextChat 进程内存，不落盘、不回显）" -AsSecureString
$bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
try {
  $env:OPENAI_API_KEY = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
} finally {
  [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}
$env:BASE_URL = $baseUrl
$env:DEFAULT_MODEL = $model
$env:CUSTOM_MODELS = "-all,+$model"
$env:HIDE_USER_API_KEY = "true"
$env:PYTHONUTF8 = "1"

$proc = $null
try {
  Write-Host "正在启动本地 NextChat v2.16.1 (http://127.0.0.1:3000)..."
  $proc = Start-Process -FilePath "cmd.exe" -ArgumentList "/c", "npx --yes yarn@1.22.19 start -p 3000 -H 127.0.0.1" -WorkingDirectory $ncDir -PassThru -WindowStyle Hidden
  $ready = $false
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 1
    try {
      $r = Invoke-WebRequest -Uri "http://127.0.0.1:3000/" -TimeoutSec 2 -UseBasicParsing
      if ($r.StatusCode -eq 200) { $ready = $true; break }
    } catch {}
  }
  if (-not $ready) { throw "NextChat 未能在 30s 内监听 127.0.0.1:3000" }

  Write-Host "NextChat 就绪，开始执行 Playwright 10 题只读采证（默认写入 reports/，不覆盖冻结的 docs/ 证据）..."
  python -m agent_eval.scripts.capture_nextchat_web `
    --base-url "http://127.0.0.1:3000" `
    --dataset "datasets/web-third-party-smoke-10.jsonl" `
    --target-model-label $model `
    --out "reports/web-third-party-nextchat.json"
  if ($LASTEXITCODE -ne 0) { throw "capture_nextchat_web.py 退出码: $LASTEXITCODE" }
  Write-Host "采证完成！结果已写入 reports/web-third-party-nextchat.json"
} finally {
  Remove-Item Env:OPENAI_API_KEY -ErrorAction SilentlyContinue
  if ($proc -and -not $proc.HasExited) {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  }
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -like "*NextChat-v2.16.1*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
