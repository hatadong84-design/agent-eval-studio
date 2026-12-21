/* eslint-disable */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const customTimestamptz = customType<{
  data: Date;
  driverData: string;
  config: { precision?: number };
}>({
  dataType(config) {
    const precision =
      typeof config?.precision !== 'undefined' ? ` (${config.precision})` : '';
    return `timestamptz${precision}`;
  },
  toDriver(value: Date | string | number) {
    if (value == null) return value as any;
    if (typeof value === 'number') return new Date(value).toISOString();
    if (typeof value === 'string') return value;
    if (value instanceof Date) return value.toISOString();
    throw new Error('Invalid timestamp value');
  },
  fromDriver(value: string | Date): Date {
    if (value instanceof Date) return value;
    return new Date(value);
  },
});

export type FileAttachment = {
  bucket_id: string;
  file_path: string;
};

/** 标准开源 PostgreSQL 用户标识列（替代原平台 user_profile 复合类型） */
export const userProfile = (name: string) => varchar(name, { length: 128 });
export const fileAttachment = (name: string) =>
  jsonb(name).$type<FileAttachment>();
export const userProfileArray = (name: string) =>
  jsonb(name).$type<string[]>();

export const testGoldenEval = pgTable("test_golden_eval", {
  id: uuid("id").primaryKey().defaultRandom(),
  evalRunId: uuid("eval_run_id").notNull(),
  goldenItemId: uuid("golden_item_id").notNull(),
  engine: varchar("engine", { length: 8 }).notNull(),
  verdict: varchar("verdict", { length: 32 }).notNull(),
  confidence: varchar("confidence", { length: 16 }).notNull(),
  reason: text("reason").notNull(),
  quote: text("quote").notNull(),
  /**
   * @type { failed?: boolean; error?: string; answerSummary?: string; missing?: string; reviewKind?: string; agreement?: string }
   */
  detail: jsonb("detail").notNull().default('{}'),
  latencyMs: integer("latency_ms").notNull().default(0),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  uniqueIndex("uq_test_golden_eval_engine").on(table.evalRunId, table.goldenItemId, table.engine),
  index("idx_test_golden_eval_run_engine").on(table.evalRunId, table.engine),
  index("idx_test_golden_eval_item").on(table.goldenItemId),
  foreignKey({
    columns: [table.evalRunId],
    foreignColumns: [testGoldenEvalRun.id],
    name: "test_golden_eval_eval_run_id_fkey",
  }).onDelete("cascade"),
  foreignKey({
    columns: [table.goldenItemId],
    foreignColumns: [testGoldenItem.id],
    name: "test_golden_eval_golden_item_id_fkey",
  }).onDelete("cascade"),
]);

export const testGoldenEvalRun = pgTable("test_golden_eval_run", {
  id: uuid("id").primaryKey().defaultRandom(),
  promptVersion: varchar("prompt_version", { length: 16 }).notNull(),
  promptSha256: varchar("prompt_sha256", { length: 64 }).notNull(),
  promptText: text("prompt_text").notNull(),
  scope: varchar("scope", { length: 8 }).notNull(),
  /**
   * @type string[]
   */
  itemIds: jsonb("item_ids"),
  engines: varchar("engines", { length: 8 }).notNull(),
  status: varchar("status", { length: 16 }).notNull().default('running'),
  /**
   * @type { reviewed: number; total: number; matrix3: object; boundary: object; ruleCoverage: object; binary: object }
   */
  metrics: jsonb("metrics"),
  note: text("note").notNull(),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  index("idx_test_golden_eval_run_status").on(table.status, table.createdAt),
]);

export const testGoldenItem = pgTable("test_golden_item", {
  id: uuid("id").primaryKey().defaultRandom(),
  seq: integer("seq").notNull().unique(),
  runId: uuid("run_id").notNull(),
  module: varchar("module", { length: 32 }).notNull(),
  stratum: varchar("stratum", { length: 16 }).notNull(),
  split: varchar("split", { length: 8 }).notNull(),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  autoReason: text("auto_reason").notNull(),
  /**
   * @type string[]
   */
  shots: jsonb("shots").notNull().default('[]'),
  /**
   * @type string[]
   */
  artifactIds: jsonb("artifact_ids").notNull().default('[]'),
  evidenceStatus: varchar("evidence_status", { length: 16 }).notNull().default('missing'),
  autoVerdict: varchar("auto_verdict", { length: 32 }).notNull(),
  autoRule: varchar("auto_rule", { length: 128 }).notNull(),
  autoRuleVersion: varchar("auto_rule_version", { length: 32 }).notNull(),
  aiVerdictSnapshot: varchar("ai_verdict_snapshot", { length: 32 }),
  truthVerdict: varchar("truth_verdict", { length: 32 }),
  truthCode: varchar("truth_code", { length: 32 }),
  truthReason: text("truth_reason"),
  /**
   * @type { verdict: string; code: string; reason: string; by: string; at: string }
   */
  labelA: jsonb("label_a"),
  /**
   * @type { verdict: string; code: string; reason: string; by: string; at: string }
   */
  labelB: jsonb("label_b"),
  labelMode: varchar("label_mode", { length: 8 }).notNull().default('dual'),
  status: varchar("status", { length: 16 }).notNull().default('pending'),
  adjudicatedBy: text("adjudicated_by"),
  adjudicatedAt: customTimestamptz("adjudicated_at", { precision: 3 }),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  uniqueIndex("test_golden_item_seq_key").on(table.seq),
  index("idx_test_golden_item_split_status").on(table.split, table.status),
  index("idx_test_golden_item_stratum").on(table.stratum),
  index("idx_test_golden_item_run").on(table.runId),
  foreignKey({
    columns: [table.runId],
    foreignColumns: [testRun.id],
    name: "test_golden_item_run_id_fkey",
  }).onDelete("restrict"),
]);

export const testGoldenEvidence = pgTable("test_golden_evidence", {
  runId: uuid("run_id").primaryKey(),
  status: varchar("status", { length: 16 }).notNull().default('missing'),
  /**
   * @type { artifactId: string; storage: string; readable: boolean }[]
   */
  detail: jsonb("detail").notNull().default('[]'),
  checkedAt: customTimestamptz("checked_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  index("idx_test_golden_evidence_status").on(table.status),
  foreignKey({
    columns: [table.runId],
    foreignColumns: [testRun.id],
    name: "test_golden_evidence_run_id_fkey",
  }).onDelete("cascade"),
]);

export const testCaseGroup = pgTable("test_case_group", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 64 }).notNull().unique(),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  uniqueIndex("uq_test_case_group_name").on(table.name),
]);

export const testCaseAiGeneration = pgTable("test_case_ai_generation", {
  id: uuid("id").primaryKey().defaultRandom(),
  status: varchar("status", { length: 32 }).notNull().default('queued'),
  requestedCount: integer("requested_count").notNull().default(5),
  /**
   * @type { total: number; capabilities: { name: string; count: number }[]; categories: { name: string; count: number }[]; accessModes: { name: string; count: number }[]; riskLevels: { name: string; count: number }[]; evidenceModes: { name: string; count: number }[]; instrTypes: { name: string; count: number }[]; undercoveredCapabilities: string[] }
   */
  coverage: jsonb("coverage").notNull().default('{}'),
  /**
   * @type { id: string; content: string; capability: string; category: string; riskLevel: string; evidenceMode: string; accessMode: string; instrType: string; note: string; duplicate: boolean; duplicateOf: number | null }[]
   */
  candidates: jsonb("candidates").notNull().default('[]'),
  error: text("error").notNull(),
  confirmedCount: integer("confirmed_count").notNull().default(0),
  confirmedAt: customTimestamptz("confirmed_at", { precision: 3 }),
  cancelReason: varchar("cancel_reason", { length: 32 }).notNull(),
  prompt: text("prompt").notNull(),
  /**
   * @type string[]
   */
  targetCapabilities: jsonb("target_capabilities").notNull().default('[]'),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  index("idx_test_case_ai_generation_status").on(table.status, table.createdAt),
  // Complex index: CREATE INDEX idx_test_case_ai_generation_creator ON test_case_ai_generation USING btree (((_created_by).user_id), _created_at DESC),
]);

export const testRunInsight = pgTable("test_run_insight", {
  id: uuid("id").primaryKey().defaultRandom(),
  runId: uuid("run_id").notNull().unique(),
  seq: integer("seq").notNull(),
  category: varchar("category", { length: 32 }).notNull().default('unknown'),
  summary: text("summary").notNull(),
  suggestion: text("suggestion").notNull(),
  confidence: varchar("confidence", { length: 16 }).notNull().default('low'),
  model: varchar("model", { length: 128 }).notNull(),
  latencyMs: integer("latency_ms").notNull().default(0),
  operator: text("operator"),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  uniqueIndex("uq_test_run_insight_run").on(table.runId),
]);

export const testExecutorHeartbeat = pgTable("test_executor_heartbeat", {
  key: varchar("key", { length: 32 }).primaryKey(),
  mode: varchar("mode", { length: 16 }).notNull().default('inline'),
  bootId: varchar("boot_id", { length: 64 }).notNull(),
  kernelPresent: boolean("kernel_present").notNull().default(false),
  lastCheckKernelVerified: boolean("last_check_kernel_verified").notNull().default(false),
  activeBatchId: uuid("active_batch_id"),
  lastSeenAt: customTimestamptz("last_seen_at", { precision: 3 }),
  lastCheckAt: customTimestamptz("last_check_at", { precision: 3 }),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  lastError: text("last_error"),
  autoResume: boolean("auto_resume").notNull().default(true),
  pythonVersion: varchar("python_version", { length: 64 }),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
});

export const testAiReviewLog = pgTable("test_ai_review_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  runId: uuid("run_id").notNull(),
  seq: integer("seq").notNull(),
  verdict: varchar("verdict", { length: 32 }).notNull(),
  confidence: varchar("confidence", { length: 16 }).notNull(),
  reason: text("reason").notNull(),
  quote: text("quote").notNull(),
  model: varchar("model", { length: 128 }).notNull(),
  operator: text("operator"),
  latencyMs: integer("latency_ms").notNull().default(0),
  /**
   * @type { answerSummary?: string; coreFacts?: string; missing: string; reviewKind: string; agreement: string }
   */
  detail: jsonb("detail").notNull().default('{}'),
  applied: boolean("applied").notNull().default(false),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  index("idx_test_ai_review_log_run").on(table.runId, table.createdAt),
  foreignKey({
    columns: [table.runId],
    foreignColumns: [testRun.id],
    name: "test_ai_review_log_run_id_fkey",
  }).onDelete("cascade"),
]);

export const testSiteProfile = pgTable("test_site_profile", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 128 }).notNull(),
  baseUrl: varchar("base_url", { length: 2048 }).notNull(),
  loginUser: varchar("login_user", { length: 128 }).notNull(),
  enabled: boolean("enabled").notNull().unique().default(false),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  uniqueIndex("uq_test_site_profile_enabled").on(table.enabled),
]);

export const testPlan = pgTable("test_plan", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 200 }).notNull(),
  siteKey: varchar("site_key", { length: 64 }).notNull().default('default'),
  status: varchar("status", { length: 32 }).notNull().default('queued'),
  scope: varchar("scope", { length: 32 }).notNull().default('custom'),
  /**
   * @type number[]
   */
  caseSeqs: jsonb("case_seqs").notNull().default('[]'),
  segmentSize: integer("segment_size").notNull().default(5),
  rounds: integer("rounds").notNull().default(1),
  total: integer("total").notNull().default(0),
  completedCount: integer("completed_count").notNull().default(0),
  failedCount: integer("failed_count").notNull().default(0),
  currentSegmentIndex: integer("current_segment_index").notNull().default(0),
  currentBatchId: uuid("current_batch_id"),
  maxAutoResume: integer("max_auto_resume").notNull().default(2),
  safety: varchar("safety", { length: 32 }).notNull().default('readonly'),
  aConfirmed: boolean("a_confirmed").notNull().default(false),
  stopRequested: boolean("stop_requested").notNull().default(false),
  error: text("error").notNull(),
  startedAt: customTimestamptz("started_at", { precision: 3 }),
  finishedAt: customTimestamptz("finished_at", { precision: 3 }),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  index("idx_test_plan_status").on(table.status),
]);

export const testBaseline = pgTable("test_baseline", {
  id: uuid("id").primaryKey().defaultRandom(),
  label: varchar("label", { length: 200 }).notNull(),
  source: varchar("source", { length: 32 }).notNull().default('local'),
  batchId: varchar("batch_id", { length: 128 }).notNull(),
  seq: integer("seq").notNull().default(0),
  payload: jsonb("payload").notNull().default('{}'),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  index("idx_test_baseline_created").on(table.createdAt),
]);

export const testSyncRun = pgTable("test_sync_run", {
  id: uuid("id").primaryKey().defaultRandom(),
  source: varchar("source", { length: 200 }).notNull(),
  status: varchar("status", { length: 32 }).notNull().default('completed'),
  total: integer("total").notNull().default(0),
  added: integer("added").notNull().default(0),
  changed: integer("changed").notNull().default(0),
  removed: integer("removed").notNull().default(0),
  unchanged: integer("unchanged").notNull().default(0),
  fingerprintHead: varchar("fingerprint_head", { length: 64 }).notNull(),
  error: text("error").notNull(),
  startedAt: customTimestamptz("started_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  finishedAt: customTimestamptz("finished_at", { precision: 3 }),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  index("idx_test_sync_run_started").on(table.startedAt),
]);

export const testReport = pgTable("test_report", {
  id: uuid("id").primaryKey().defaultRandom(),
  batchId: uuid("batch_id").notNull(),
  kind: varchar("kind", { length: 16 }).notNull().default('light'),
  format: varchar("format", { length: 16 }).notNull().default('html'),
  fileName: varchar("file_name", { length: 200 }).notNull(),
  storage: varchar("storage", { length: 32 }).notNull().default('inline'),
  locator: text("locator").notNull(),
  content: text("content").notNull(),
  sizeBytes: integer("size_bytes").notNull().default(0),
  sha256: varchar("sha256", { length: 64 }).notNull(),
  archivedAt: customTimestamptz("archived_at", { precision: 3 }),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  index("idx_test_report_batch").on(table.batchId, table.createdAt),
  foreignKey({
    columns: [table.batchId],
    foreignColumns: [testBatch.id],
    name: "test_report_batch_id_fkey",
  }).onDelete("cascade"),
]);

export const testReadback = pgTable("test_readback", {
  id: uuid("id").primaryKey().defaultRandom(),
  batchId: uuid("batch_id").notNull(),
  seq: integer("seq").notNull(),
  phase: varchar("phase", { length: 16 }).notNull().default('after'),
  target: text("target").notNull(),
  consistency: varchar("consistency", { length: 32 }).notNull().default('unknown'),
  reason: text("reason").notNull(),
  answer: text("answer").notNull(),
  shots: jsonb("shots").notNull().default('[]'),
  source: varchar("source", { length: 32 }).notNull().default('worker'),
  capturedAt: customTimestamptz("captured_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  /**
   * @type { sn?: string; name?: string; online?: boolean; lit?: boolean; switchOn?: boolean; bright?: number; gridVol?: number; gridPower?: number; lampVol?: number; lampCur?: number; devTemp?: number; state?: number; controlMode?: number; schedule?: Record<string, unknown>; capturedAt?: string; source?: string }
   */
  telemetry: jsonb("telemetry").notNull().default('{}'),
  /**
   * @type { status?: "match" | "mismatch" | "unavailable"; source?: string; expected?: Record<string, unknown>; actual?: Record<string, unknown>; items?: Array<Record<string, unknown>>; reason?: string; capturedAt?: string }
   */
  factCheck: jsonb("fact_check").notNull().default('{}'),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  uniqueIndex("uq_test_readback_batch_seq_phase").on(table.batchId, table.seq, table.phase),
  index("idx_test_readback_batch").on(table.batchId, table.seq),
  foreignKey({
    columns: [table.batchId],
    foreignColumns: [testBatch.id],
    name: "test_readback_batch_id_fkey",
  }).onDelete("cascade"),
]);

export const testWorker = pgTable("test_worker", {
  workerId: varchar("worker_id", { length: 64 }).primaryKey(),
  name: varchar("name", { length: 128 }).notNull(),
  status: varchar("status", { length: 32 }).notNull().default('offline'),
  version: varchar("version", { length: 64 }).notNull(),
  currentBatchId: uuid("current_batch_id"),
  lastHeartbeatAt: customTimestamptz("last_heartbeat_at", { precision: 3 }),
  /**
   * @type { host?: string; python?: string; note?: string }
   */
  metadata: jsonb("metadata").notNull().default('{}'),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
});

export const testSiteLock = pgTable("test_site_lock", {
  siteKey: varchar("site_key", { length: 64 }).primaryKey(),
  batchId: uuid("batch_id"),
  ownerBootId: varchar("owner_boot_id", { length: 64 }).notNull(),
  acquiredAt: customTimestamptz("acquired_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  heartbeatAt: customTimestamptz("heartbeat_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  expiresAt: customTimestamptz("expires_at", { precision: 3 }).notNull(),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  index("idx_test_site_lock_expires").on(table.expiresAt),
]);

export const testArtifact = pgTable("test_artifact", {
  id: uuid("id").primaryKey().defaultRandom(),
  runId: uuid("run_id").notNull(),
  kind: varchar("kind", { length: 32 }).notNull().default('screenshot'),
  storage: varchar("storage", { length: 32 }).notNull().default('platform_file'),
  locator: text("locator").notNull(),
  sizeBytes: integer("size_bytes").notNull().default(0),
  sha256: varchar("sha256", { length: 64 }).notNull(),
  bootId: varchar("boot_id", { length: 64 }).notNull(),
  label: varchar("label", { length: 128 }).notNull(),
  archivedAt: customTimestamptz("archived_at", { precision: 3 }),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  index("idx_test_artifact_run").on(table.runId),
  foreignKey({
    columns: [table.runId],
    foreignColumns: [testRun.id],
    name: "test_artifact_run_id_fkey",
  }).onDelete("cascade"),
]);

export const testJudgment = pgTable("test_judgment", {
  runId: uuid("run_id").primaryKey(),
  seq: integer("seq").notNull(),
  autoVerdict: varchar("auto_verdict", { length: 32 }).notNull(),
  autoLayer: varchar("auto_layer", { length: 32 }).notNull(),
  autoRule: varchar("auto_rule", { length: 128 }).notNull(),
  autoReason: text("auto_reason").notNull(),
  judgedAt: customTimestamptz("judged_at", { precision: 3 }),
  manualVerdict: varchar("manual_verdict", { length: 32 }),
  manualReason: text("manual_reason"),
  manualBy: userProfile("manual_by"),
  manualAt: customTimestamptz("manual_at", { precision: 3 }),
  aiVerdict: varchar("ai_verdict", { length: 32 }),
  aiReason: text("ai_reason"),
  aiConfidence: varchar("ai_confidence", { length: 16 }),
  aiQuote: text("ai_quote"),
  aiModel: varchar("ai_model", { length: 128 }),
  aiReviewedAt: customTimestamptz("ai_reviewed_at", { precision: 3 }),
  /**
   * @type { answerSummary?: string; coreFacts?: string; missing: string; reviewKind: string; agreement: string }
   */
  aiDetail: jsonb("ai_detail").notNull().default('{}'),
  autoRuleVersion: varchar("auto_rule_version", { length: 32 }).notNull(),
  finalVerdict: varchar("final_verdict", { length: 32 }).notNull().default('not_judged'),
  finalSource: varchar("final_source", { length: 16 }).notNull().default('rule'),
  finalReason: text("final_reason").notNull(),
  /**
   * @type { status?: "match" | "mismatch" | "unavailable"; source?: string; expected?: Record<string, unknown>; actual?: Record<string, unknown>; items?: Array<Record<string, unknown>>; reason?: string; capturedAt?: string }
   */
  factCheck: jsonb("fact_check").notNull().default('{}'),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  index("idx_test_judgment_seq").on(table.seq),
  index("idx_test_judgment_manual").on(table.manualVerdict),
  index("idx_test_judgment_final").on(table.finalVerdict),
  foreignKey({
    columns: [table.runId],
    foreignColumns: [testRun.id],
    name: "test_judgment_run_id_fkey",
  }).onDelete("cascade"),
]);

export const testRun = pgTable("test_run", {
  id: uuid("id").primaryKey().defaultRandom(),
  batchId: uuid("batch_id").notNull(),
  seq: integer("seq").notNull(),
  status: varchar("status", { length: 32 }).notNull().default('queued'),
  answer: text("answer").notNull(),
  answerMs: integer("answer_ms").notNull().default(0),
  durationMs: integer("duration_ms").notNull().default(0),
  turns: integer("turns").notNull().default(1),
  riskLevel: varchar("risk_level", { length: 8 }).notNull().default('Q'),
  evidenceMode: varchar("evidence_mode", { length: 32 }).notNull().default('none'),
  /**
   * @type string[]
   */
  shots: jsonb("shots").notNull().default('[]'),
  /**
   * @type { loginReused?: boolean; contextSwitch?: boolean; switchPoints?: number[]; compressionRatio?: number }
   */
  metrics: jsonb("metrics").notNull().default('{}'),
  error: text("error").notNull(),
  env: varchar("env", { length: 16 }).notNull().default('preview'),
  startedAt: customTimestamptz("started_at", { precision: 3 }),
  finishedAt: customTimestamptz("finished_at", { precision: 3 }),
  prevSeq: integer("prev_seq"),
  stateBeforeSha: varchar("state_before_sha", { length: 64 }).notNull(),
  stateAfterSha: varchar("state_after_sha", { length: 64 }).notNull(),
  stateChanged: boolean("state_changed"),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  uniqueIndex("uq_test_run_batch_seq").on(table.batchId, table.seq),
  index("idx_test_run_batch").on(table.batchId, table.seq),
  index("idx_test_run_seq").on(table.seq, table.startedAt),
  foreignKey({
    columns: [table.batchId],
    foreignColumns: [testBatch.id],
    name: "test_run_batch_id_fkey",
  }).onDelete("cascade"),
  foreignKey({
    columns: [table.seq],
    foreignColumns: [testCase.seq],
    name: "test_run_seq_fkey",
  }),
]);

export const testBatch = pgTable("test_batch", {
  id: uuid("id").primaryKey().defaultRandom(),
  siteKey: varchar("site_key", { length: 64 }).notNull().default('default'),
  scope: varchar("scope", { length: 32 }).notNull().default('readonly'),
  status: varchar("status", { length: 32 }).notNull().default('queued'),
  /**
   * @type number[]
   */
  caseSeqs: jsonb("case_seqs").notNull().default('[]'),
  total: integer("total").notNull().default(0),
  completedCount: integer("completed_count").notNull().default(0),
  failedCount: integer("failed_count").notNull().default(0),
  currentSeq: integer("current_seq"),
  stopRequested: boolean("stop_requested").notNull().default(false),
  env: varchar("env", { length: 16 }).notNull().default('preview'),
  bootId: varchar("boot_id", { length: 64 }).notNull(),
  /**
   * @type { currentSeq?: number; completed?: number; failed?: number; message?: string; percent?: number }
   */
  progress: jsonb("progress").notNull().default('{}'),
  error: text("error"),
  startedAt: customTimestamptz("started_at", { precision: 3 }),
  finishedAt: customTimestamptz("finished_at", { precision: 3 }),
  heartbeatAt: customTimestamptz("heartbeat_at", { precision: 3 }),
  workerId: varchar("worker_id", { length: 64 }),
  leaseExpiresAt: customTimestamptz("lease_expires_at", { precision: 3 }),
  attempt: integer("attempt").notNull().default(0),
  resumeFromSeq: integer("resume_from_seq"),
  safety: varchar("safety", { length: 32 }).notNull().default('readonly'),
  aConfirmed: boolean("a_confirmed").notNull().default(false),
  aConfirmedBy: userProfile("a_confirmed_by"),
  aConfirmedAt: customTimestamptz("a_confirmed_at", { precision: 3 }),
  planId: uuid("plan_id"),
  planSegmentIndex: integer("plan_segment_index"),
  reasonCode: varchar("reason_code", { length: 32 }).notNull(),
  autoResumeCount: integer("auto_resume_count").notNull().default(0),
  origin: varchar("origin", { length: 32 }).notNull(),
  aiSummary: text("ai_summary"),
  aiSummaryAt: customTimestamptz("ai_summary_at", { precision: 6 }),
  groupId: uuid("group_id"),
  /**
   * @type { reviewed?: number; pass?: number; fail?: number; unsupported?: number; agreementRate?: number }
   */
  aiSummaryFingerprint: jsonb("ai_summary_fingerprint").notNull().default('{}'),
  runType: varchar("run_type", { length: 16 }).notNull().default('official'),
  archivedAt: customTimestamptz("archived_at", { precision: 3 }),
  archivedBytes: bigint("archived_bytes", { mode: 'number' }).notNull().default(0),
  /**
   * @type { total?: number; completed?: number; failed?: number; pass?: number; fail?: number; review?: number; unsupported?: number; notApplicable?: number; decided?: number; passRate?: number; capturedAt?: string }
   */
  statsSnapshot: jsonb("stats_snapshot").notNull().default('{}'),
  /**
   * @type { sn?: string; capturedAt?: string; online?: boolean; lit?: boolean; switchOn?: boolean; bright?: number; gridVol?: number; gridPower?: number; lampVol?: number; lampCur?: number }
   */
  writeBaseline: jsonb("write_baseline").notNull().default('{}'),
  restoreStatus: varchar("restore_status", { length: 32 }).notNull(),
  restoreCheckedAt: customTimestamptz("restore_checked_at", { precision: 3 }),
  /**
   * @type { targetModel?: string; targetReasoningEffort?: string; actualModelLabel?: string; actualModelId?: string; actualReasoningEffort?: string; switchError?: string }
   */
  modelMeta: jsonb("model_meta"),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  index("idx_test_batch_started").on(table.startedAt),
  index("idx_test_batch_status").on(table.status),
  index("idx_test_batch_worker").on(table.workerId),
  index("idx_test_batch_lease").on(table.leaseExpiresAt),
  uniqueIndex("uq_test_batch_plan_seg").on(table.planId, table.planSegmentIndex),
  index("idx_test_batch_group_created").on(table.groupId, table.createdAt),
  index("idx_test_batch_run_type_created").on(table.runType, table.createdAt),
  index("idx_test_batch_archive_sweep").on(table.runType, table.archivedAt, table.createdAt),
  foreignKey({
    columns: [table.groupId],
    foreignColumns: [testCaseGroup.id],
    name: "test_batch_group_id_fkey",
  }).onDelete("set null"),
]);

export const testCase = pgTable("test_case", {
  seq: integer("seq").primaryKey(),
  content: text("content").notNull(),
  capability: varchar("capability", { length: 128 }).notNull(),
  instrType: varchar("instr_type", { length: 64 }).notNull(),
  category: varchar("category", { length: 128 }).notNull(),
  riskLevel: varchar("risk_level", { length: 8 }).notNull().default('Q'),
  evidenceMode: varchar("evidence_mode", { length: 32 }).notNull().default('none'),
  status: varchar("status", { length: 32 }).notNull().default('pending'),
  source: varchar("source", { length: 32 }).notNull().default('import'),
  fingerprint: varchar("fingerprint", { length: 64 }).notNull(),
  active: boolean("active").notNull().default(true),
  prevFingerprint: varchar("prev_fingerprint", { length: 64 }).notNull(),
  note: text("note").notNull(),
  historyResult: text("history_result").notNull(),
  attachment: text("attachment").notNull(),
  firstSeen: customTimestamptz("first_seen", { precision: 3 }),
  lastSeen: customTimestamptz("last_seen", { precision: 3 }),
  accessMode: varchar("access_mode", { length: 16 }).notNull().default('write'),
  accessModeReason: text("access_mode_reason").notNull(),
  qualityLevel: varchar("quality_level", { length: 16 }),
  qualityIssue: text("quality_issue"),
  qualitySuggestion: text("quality_suggestion"),
  qualityCheckedAt: customTimestamptz("quality_checked_at", { precision: 6 }),
  module: varchar("module", { length: 64 }).notNull().default('unclassified'),
  moduleSource: varchar("module_source", { length: 16 }).notNull().default('default'),
  moduleReason: text("module_reason").notNull(),
  groupId: uuid("group_id"),
  /**
   * @type { action?: "dim_single"; sn?: string; brightness?: number; restoreToInitial?: boolean; settleSec?: number; requireSwitchOn?: boolean }
   */
  writeSpec: jsonb("write_spec").notNull().default('{}'),
  /**
   * @type { kind?: "device_switch_brightness" | "device_grid_power" | "site_counts"; sn?: string; groupId?: number; stationId?: number; voltageToleranceV?: number; powerToleranceRatio?: number }
   */
  factSpec: jsonb("fact_spec").notNull().default('{}'),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  index("idx_test_case_status").on(table.status),
  index("idx_test_case_risk").on(table.riskLevel),
  index("idx_test_case_module").on(table.module),
  index("idx_test_case_group").on(table.groupId),
  foreignKey({
    columns: [table.groupId],
    foreignColumns: [testCaseGroup.id],
    name: "test_case_group_id_fkey",
  }).onDelete("set null"),
]);

export const appBoot = pgTable("app_boot", {
  id: uuid("id").primaryKey().defaultRandom(),
  bootId: varchar("boot_id", { length: 64 }).notNull().unique(),
  startedAt: customTimestamptz("started_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  pid: integer("pid").notNull(),
  nodeEnv: varchar("node_env", { length: 32 }).notNull(),
  cwd: text("cwd").notNull(),
  chromePath: text("chrome_path"),
  chromeVersion: varchar("chrome_version", { length: 128 }),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default('local-admin'),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default('local-admin'),
}, (table) => [
  uniqueIndex("uq_app_boot_boot_id").on(table.bootId),
]);

// table aliases
export const appBootTable = appBoot;
export const testAiReviewLogTable = testAiReviewLog;
export const testArtifactTable = testArtifact;
export const testBaselineTable = testBaseline;
export const testBatchTable = testBatch;
export const testCaseTable = testCase;
export const testCaseAiGenerationTable = testCaseAiGeneration;
export const testCaseGroupTable = testCaseGroup;
export const testExecutorHeartbeatTable = testExecutorHeartbeat;
export const testGoldenEvalTable = testGoldenEval;
export const testGoldenEvalRunTable = testGoldenEvalRun;
export const testGoldenEvidenceTable = testGoldenEvidence;
export const testGoldenItemTable = testGoldenItem;
export const testJudgmentTable = testJudgment;
export const testPlanTable = testPlan;
export const testReadbackTable = testReadback;
export const testReportTable = testReport;
export const testRunTable = testRun;
export const testRunInsightTable = testRunInsight;
export const testSiteLockTable = testSiteLock;
export const testSiteProfileTable = testSiteProfile;
export const testSyncRunTable = testSyncRun;
export const testWorkerTable = testWorker;
