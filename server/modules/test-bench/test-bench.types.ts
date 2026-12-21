export interface LocalCaseRow {
  seq: number;
  content: string;
  capability: string;
  instr_type: string;
  category: string;
  history_result?: string;
  note?: string;
  attachment?: string;
  write_spec?: string;
  fact_spec?: string;
  prev_fingerprint?: string;
  first_seen?: string;
  last_seen?: string;
  risk_level: string;
  evidence_mode: string;
  status: string;
  source: string;
  fingerprint: string;
  active: number;
}

export interface OverlayCaseRow {
  seq: number;
  content: string;
  capability: string;
  instr_type: string;
  category: string;
  history_result: string;
  note: string;
  attachment: string;
  write_spec: string;
  fact_spec: string;
  fingerprint: string;
  prev_fingerprint: string;
  risk_level: string;
  evidence_mode: string;
  first_seen: string;
  last_seen: string;
  source: string;
}

export interface LocalRunRow {
  id: number;
  batch_id: string;
  seq: number;
  prev_seq?: number | null;
  status: string;
  answer: string;
  answer_sec: number;
  turns: number;
  risk_level: string;
  evidence_mode: string;
  shots: string[];
  error: string;
  started_at: string;
  finished_at: string;
  login_reused?: number;
  context_switch?: number;
  state_changed?: number | null;
  state_before_sha?: string;
  state_after_sha?: string;
  metrics?: Record<string, unknown>;
}

export interface LocalJudgmentRow {
  run_id: number;
  seq: number;
  auto_verdict: string;
  auto_layer: string;
  auto_rule: string;
  auto_reason: string;
  judged_at: string;
}

export interface LocalBatchRow {
  id: string;
  status: string;
  created_at: string;
  finished_at: string;
  meta_json?: string;
}

export interface LocalReadbackRow {
  seq: number;
  phase: string;
  target: string;
  consistency: string;
  reason: string;
  answer: string;
  shots: string[];
  source: string;
  captured_at: string;
  telemetry?: Record<string, unknown>;
  fact_check?: Record<string, unknown>;
}

export interface LocalBatchDump {
  batch: LocalBatchRow;
  cases: LocalCaseRow[];
  runs: LocalRunRow[];
  judgments: LocalJudgmentRow[];
  readbacks?: LocalReadbackRow[];
}

export interface LocalCasesDump {
  cases: LocalCaseRow[];
}

export interface PythonBatchProcess {
  child: import('node:child_process').ChildProcess;
  logPath: string;
  progressPath: string;
}

export interface BatchResultCounts {
  completed: number;
  failed: number;
}
