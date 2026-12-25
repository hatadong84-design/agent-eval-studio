## Summary

- What changed and why?

## Verification Evidence

- [ ] `python -m pytest runner/tests -q` passed (paste fresh output/count)
- [ ] `npm test` passed (paste fresh output/count)
- [ ] `npm run type:check` passed
- [ ] `npm run check:hygiene` passed (`0 findings`)
- [ ] `node scripts/verify-claims.mjs` passed
- [ ] All published calibration / diagnostic / web gates (`verify-calibration-gate.mjs --dry-run`) passed

## Integrity & Safety Checklist

- [ ] No frozen published artifacts (`docs/calibration-summary.json`, `datasets/agent-eval-calibration-36.jsonl`, `docs/web-third-party-nextchat-v080.json`, historical `CHANGELOG.md` entries) were altered without an explicit new run
- [ ] No API keys, cookies, `storage_state` secrets, internal URLs, or local host paths (e.g., `C:\Users\...`) were committed
- [ ] Existing release tags were not moved or rewritten
