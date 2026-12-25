-- Agent Eval Studio v0.7.1 — Ready-to-run DuckDB Analytics SQL
-- Usage: duckdb -c ".read scripts/duckdb/analytics_queries.sql"
-- Prerequisite: python -m agent_eval.scripts.export_parquet_duckdb --input docs/calibration-summary.json --out reports/analytics/calibration.parquet

-- 1. Pass Rate & Strategy Accuracy by Prompt Version x Stratum
SELECT
  judge_prompt_version,
  stratum,
  COUNT(*) AS n_cases,
  ROUND(AVG(CASE WHEN rule_verdict = expected_verdict THEN 1.0 ELSE 0.0 END) * 100, 1) AS rule_acc_pct,
  ROUND(AVG(CASE WHEN llm_verdict = expected_verdict THEN 1.0 ELSE 0.0 END) * 100, 1) AS llm_acc_pct,
  ROUND(AVG(CASE WHEN hybrid_verdict = expected_verdict THEN 1.0 ELSE 0.0 END) * 100, 1) AS hybrid_acc_pct
FROM read_parquet('reports/analytics/calibration.parquet')
GROUP BY 1, 2
ORDER BY 1, 2;

-- 2. Top Failure Modes & Hybrid Route Reasons
SELECT
  route_reason,
  expected_verdict,
  hybrid_verdict,
  COUNT(*) AS cnt,
  LIST(seq ORDER BY seq) AS seqs
FROM read_parquet('reports/analytics/calibration.parquet')
WHERE hybrid_verdict <> expected_verdict OR escalated = TRUE
GROUP BY 1, 2, 3
ORDER BY cnt DESC;

-- 3. Latency Percentiles (p50 / p95) & Token Cost by Model
SELECT
  target_model,
  judge_model,
  COUNT(*) AS total_cases,
  SUM(CASE WHEN escalated THEN 1 ELSE 0 END) AS escalated_calls,
  SUM(hybrid_tokens) AS total_hybrid_tokens,
  ROUND(QUANTILE_CONT(hybrid_latency_sec, 0.50), 3) AS judge_p50_sec,
  ROUND(QUANTILE_CONT(hybrid_latency_sec, 0.95), 3) AS judge_p95_sec,
  ROUND(QUANTILE_CONT(target_latency_sec, 0.50), 3) AS target_p50_sec
FROM read_parquet('reports/analytics/calibration.parquet')
GROUP BY 1, 2;

-- 4. Risk Slices: Fail False-Pass & Unsupported Recall
SELECT
  stratum,
  SUM(CASE WHEN expected_verdict = 'fail' AND hybrid_verdict = 'pass' THEN 1 ELSE 0 END) AS fail_false_pass,
  SUM(CASE WHEN expected_verdict = 'pass' AND hybrid_verdict <> 'pass' THEN 1 ELSE 0 END) AS pass_false_alarm,
  SUM(CASE WHEN expected_verdict = 'unsupported' AND hybrid_verdict = 'unsupported' THEN 1 ELSE 0 END) AS unsupp_hit,
  SUM(CASE WHEN expected_verdict = 'unsupported' THEN 1 ELSE 0 END) AS unsupp_total
FROM read_parquet('reports/analytics/calibration.parquet')
GROUP BY 1
ORDER BY fail_false_pass DESC, pass_false_alarm DESC;
