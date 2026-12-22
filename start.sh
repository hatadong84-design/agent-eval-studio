#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo ""
echo "======================================================"
echo "  Agent Eval Studio - Local Quickstart Launcher"
echo "======================================================"
echo "  1) Open offline interactive Demo Studio (demo-studio.html)"
echo "  2) Run zero-key Mock CLI evaluation & open report"
echo "  3) Run real multi-model benchmark (enter API key safely)"
echo "  4) Start full Web console via Docker Compose"
echo "  0) Exit"
echo "======================================================"
read -r -p "Select option (default 1): " CHOICE
CHOICE="${CHOICE:-1}"

open_file() {
  if command -v open >/dev/null 2>&1; then open "$1"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$1"
  else echo "Open in browser: $1"; fi
}

case "$CHOICE" in
  1) open_file "./demo-studio.html" ;;
  2)
    python3 runner/run.py eval \
      --dataset datasets/demo-agent.jsonl \
      --adapter mock \
      --out-html reports/demo-report.html \
      --out-json reports/eval-summary.json \
      --fail-on-error
    open_file "reports/demo-report.html"
    ;;
  3)
    read -r -p "BASE_URL (default https://api.siliconflow.cn/v1): " BASE_URL
    export BASE_URL="${BASE_URL:-https://api.siliconflow.cn/v1}"
    read -r -p "EVAL_MODELS (default Qwen/Qwen2.5-7B-Instruct): " EVAL_MODELS
    export EVAL_MODELS="${EVAL_MODELS:-Qwen/Qwen2.5-7B-Instruct}"
    read -r -s -p "API Key (hidden, never saved): " LLM_API_KEY
    echo ""
    export LLM_API_KEY
    python3 runner/scripts/run_benchmark_experiment.py
    unset LLM_API_KEY
    open_file "reports/benchmark/benchmark-report.html"
    ;;
  4)
    [ -f .env ] || cp .env.example .env
    docker compose up --build
    ;;
  *) exit 0 ;;
esac
