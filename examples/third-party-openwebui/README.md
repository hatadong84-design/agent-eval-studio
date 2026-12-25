# Track B Live Verification Runbook: Unmodified Open WebUI

> **Important**: *Zero source modification* does **not** mean *zero configuration*.
> You still configure a model API key and mount the Order API tool inside Open WebUI.
> This live Docker verification is **intentionally excluded from CI**.

## Pinned Environment Template

Record exact values before publishing any captured report:

- **Target image**: `ghcr.io/open-webui/open-webui:v0.6.5` *(pin the exact tag you run locally)*
- **Model**: `<record exact model id>`
- **Date**: `<YYYY-MM-DD>`
- **Tool backend**: standalone Order/Refund REST API (`python -m runner.sandbox.server` or your staging API)

## Steps

1. Start Open WebUI locally (no source modifications):
   ```bash
   docker run -d -p 3000:8080 --name aes-openwebui \
     -v open-webui:/app/backend/data \
     ghcr.io/open-webui/open-webui:v0.6.5
   ```
2. In Open WebUI Settings:
   - Configure your LLM provider API key and select a tool-calling capable model.
   - Add the standalone Order/Refund REST API OpenAPI schema as an external Tool.
3. Inspect the running Open WebUI chat UI with Agent Eval Studio:
   ```bash
   agent-eval inspect http://127.0.0.1:3000
   ```
   Verify `inspect-report.json` detects `openai_sse` and captures `.agent-eval/captured-response.raw`.
4. Run read-only doctor + live smoke check:
   ```bash
   agent-eval doctor -c ./agent-eval.yaml --live --sample-target ORD-100
   ```
5. Enable HTTP `state.hooks` pointing at the Order API (`GET /api/orders/{target_id}`, `PUT /api/orders/{target_id}/restore`), then execute:
   ```bash
   agent-eval eval -c ./agent-eval.yaml --allow-write --out-html ./openwebui-report.html --out-json ./openwebui-summary.json
   ```
6. Archive the redacted config and HTML report under this folder (never commit `storage_state.json`, API keys, or unredacted raw fixtures).
