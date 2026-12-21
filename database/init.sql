-- =============================================================================
-- Agent Eval Studio — Standard PostgreSQL Initialization Schema
-- 100% aligned with server/database/schema.ts (23 core tables, zero proprietary types)
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS "app_boot" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"boot_id" varchar(64) NOT NULL,
	"started_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"pid" integer NOT NULL,
	"node_env" varchar(32) NOT NULL,
	"cwd" text NOT NULL,
	"chrome_path" text,
	"chrome_version" varchar(128),
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin',
	CONSTRAINT "app_boot_boot_id_unique" UNIQUE("boot_id")
);

CREATE TABLE IF NOT EXISTS "test_ai_review_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"verdict" varchar(32) NOT NULL,
	"confidence" varchar(16) NOT NULL,
	"reason" text NOT NULL,
	"quote" text NOT NULL,
	"model" varchar(128) NOT NULL,
	"operator" text,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"detail" jsonb DEFAULT '{}' NOT NULL,
	"applied" boolean DEFAULT false NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_artifact" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" varchar(32) DEFAULT 'screenshot' NOT NULL,
	"storage" varchar(32) DEFAULT 'platform_file' NOT NULL,
	"locator" text NOT NULL,
	"size_bytes" integer DEFAULT 0 NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"boot_id" varchar(64) NOT NULL,
	"label" varchar(128) NOT NULL,
	"archived_at" timestamptz (3),
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_baseline" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"label" varchar(200) NOT NULL,
	"source" varchar(32) DEFAULT 'local' NOT NULL,
	"batch_id" varchar(128) NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL,
	"payload" jsonb DEFAULT '{}' NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_batch" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_key" varchar(64) DEFAULT 'default' NOT NULL,
	"scope" varchar(32) DEFAULT 'readonly' NOT NULL,
	"status" varchar(32) DEFAULT 'queued' NOT NULL,
	"case_seqs" jsonb DEFAULT '[]' NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"completed_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"current_seq" integer,
	"stop_requested" boolean DEFAULT false NOT NULL,
	"env" varchar(16) DEFAULT 'preview' NOT NULL,
	"boot_id" varchar(64) NOT NULL,
	"progress" jsonb DEFAULT '{}' NOT NULL,
	"error" text,
	"started_at" timestamptz (3),
	"finished_at" timestamptz (3),
	"heartbeat_at" timestamptz (3),
	"worker_id" varchar(64),
	"lease_expires_at" timestamptz (3),
	"attempt" integer DEFAULT 0 NOT NULL,
	"resume_from_seq" integer,
	"safety" varchar(32) DEFAULT 'readonly' NOT NULL,
	"a_confirmed" boolean DEFAULT false NOT NULL,
	"a_confirmed_by" varchar(128),
	"a_confirmed_at" timestamptz (3),
	"plan_id" uuid,
	"plan_segment_index" integer,
	"reason_code" varchar(32) NOT NULL,
	"auto_resume_count" integer DEFAULT 0 NOT NULL,
	"origin" varchar(32) NOT NULL,
	"ai_summary" text,
	"ai_summary_at" timestamptz (6),
	"group_id" uuid,
	"ai_summary_fingerprint" jsonb DEFAULT '{}' NOT NULL,
	"run_type" varchar(16) DEFAULT 'official' NOT NULL,
	"archived_at" timestamptz (3),
	"archived_bytes" bigint DEFAULT 0 NOT NULL,
	"stats_snapshot" jsonb DEFAULT '{}' NOT NULL,
	"write_baseline" jsonb DEFAULT '{}' NOT NULL,
	"restore_status" varchar(32) NOT NULL,
	"restore_checked_at" timestamptz (3),
	"model_meta" jsonb,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_case" (
	"seq" integer PRIMARY KEY NOT NULL,
	"content" text NOT NULL,
	"capability" varchar(128) NOT NULL,
	"instr_type" varchar(64) NOT NULL,
	"category" varchar(128) NOT NULL,
	"risk_level" varchar(8) DEFAULT 'Q' NOT NULL,
	"evidence_mode" varchar(32) DEFAULT 'none' NOT NULL,
	"status" varchar(32) DEFAULT 'pending' NOT NULL,
	"source" varchar(32) DEFAULT 'import' NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"prev_fingerprint" varchar(64) NOT NULL,
	"note" text NOT NULL,
	"history_result" text NOT NULL,
	"attachment" text NOT NULL,
	"first_seen" timestamptz (3),
	"last_seen" timestamptz (3),
	"access_mode" varchar(16) DEFAULT 'write' NOT NULL,
	"access_mode_reason" text NOT NULL,
	"quality_level" varchar(16),
	"quality_issue" text,
	"quality_suggestion" text,
	"quality_checked_at" timestamptz (6),
	"module" varchar(64) DEFAULT 'unclassified' NOT NULL,
	"module_source" varchar(16) DEFAULT 'default' NOT NULL,
	"module_reason" text NOT NULL,
	"group_id" uuid,
	"write_spec" jsonb DEFAULT '{}' NOT NULL,
	"fact_spec" jsonb DEFAULT '{}' NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_case_ai_generation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(32) DEFAULT 'queued' NOT NULL,
	"requested_count" integer DEFAULT 5 NOT NULL,
	"coverage" jsonb DEFAULT '{}' NOT NULL,
	"candidates" jsonb DEFAULT '[]' NOT NULL,
	"error" text NOT NULL,
	"confirmed_count" integer DEFAULT 0 NOT NULL,
	"confirmed_at" timestamptz (3),
	"cancel_reason" varchar(32) NOT NULL,
	"prompt" text NOT NULL,
	"target_capabilities" jsonb DEFAULT '[]' NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_case_group" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(64) NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin',
	CONSTRAINT "test_case_group_name_unique" UNIQUE("name")
);

CREATE TABLE IF NOT EXISTS "test_executor_heartbeat" (
	"key" varchar(32) PRIMARY KEY NOT NULL,
	"mode" varchar(16) DEFAULT 'inline' NOT NULL,
	"boot_id" varchar(64) NOT NULL,
	"kernel_present" boolean DEFAULT false NOT NULL,
	"last_check_kernel_verified" boolean DEFAULT false NOT NULL,
	"active_batch_id" uuid,
	"last_seen_at" timestamptz (3),
	"last_check_at" timestamptz (3),
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"auto_resume" boolean DEFAULT true NOT NULL,
	"python_version" varchar(64),
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_golden_eval" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"eval_run_id" uuid NOT NULL,
	"golden_item_id" uuid NOT NULL,
	"engine" varchar(8) NOT NULL,
	"verdict" varchar(32) NOT NULL,
	"confidence" varchar(16) NOT NULL,
	"reason" text NOT NULL,
	"quote" text NOT NULL,
	"detail" jsonb DEFAULT '{}' NOT NULL,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_golden_eval_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"prompt_version" varchar(16) NOT NULL,
	"prompt_sha256" varchar(64) NOT NULL,
	"prompt_text" text NOT NULL,
	"scope" varchar(8) NOT NULL,
	"item_ids" jsonb,
	"engines" varchar(8) NOT NULL,
	"status" varchar(16) DEFAULT 'running' NOT NULL,
	"metrics" jsonb,
	"note" text NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_golden_evidence" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"status" varchar(16) DEFAULT 'missing' NOT NULL,
	"detail" jsonb DEFAULT '[]' NOT NULL,
	"checked_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_golden_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" integer NOT NULL,
	"run_id" uuid NOT NULL,
	"module" varchar(32) NOT NULL,
	"stratum" varchar(16) NOT NULL,
	"split" varchar(8) NOT NULL,
	"question" text NOT NULL,
	"answer" text NOT NULL,
	"auto_reason" text NOT NULL,
	"shots" jsonb DEFAULT '[]' NOT NULL,
	"artifact_ids" jsonb DEFAULT '[]' NOT NULL,
	"evidence_status" varchar(16) DEFAULT 'missing' NOT NULL,
	"auto_verdict" varchar(32) NOT NULL,
	"auto_rule" varchar(128) NOT NULL,
	"auto_rule_version" varchar(32) NOT NULL,
	"ai_verdict_snapshot" varchar(32),
	"truth_verdict" varchar(32),
	"truth_code" varchar(32),
	"truth_reason" text,
	"label_a" jsonb,
	"label_b" jsonb,
	"label_mode" varchar(8) DEFAULT 'dual' NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"adjudicated_by" text,
	"adjudicated_at" timestamptz (3),
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin',
	CONSTRAINT "test_golden_item_seq_unique" UNIQUE("seq")
);

CREATE TABLE IF NOT EXISTS "test_judgment" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"seq" integer NOT NULL,
	"auto_verdict" varchar(32) NOT NULL,
	"auto_layer" varchar(32) NOT NULL,
	"auto_rule" varchar(128) NOT NULL,
	"auto_reason" text NOT NULL,
	"judged_at" timestamptz (3),
	"manual_verdict" varchar(32),
	"manual_reason" text,
	"manual_by" varchar(128),
	"manual_at" timestamptz (3),
	"ai_verdict" varchar(32),
	"ai_reason" text,
	"ai_confidence" varchar(16),
	"ai_quote" text,
	"ai_model" varchar(128),
	"ai_reviewed_at" timestamptz (3),
	"ai_detail" jsonb DEFAULT '{}' NOT NULL,
	"auto_rule_version" varchar(32) NOT NULL,
	"final_verdict" varchar(32) DEFAULT 'not_judged' NOT NULL,
	"final_source" varchar(16) DEFAULT 'rule' NOT NULL,
	"final_reason" text NOT NULL,
	"fact_check" jsonb DEFAULT '{}' NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_plan" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(200) NOT NULL,
	"site_key" varchar(64) DEFAULT 'default' NOT NULL,
	"status" varchar(32) DEFAULT 'queued' NOT NULL,
	"scope" varchar(32) DEFAULT 'custom' NOT NULL,
	"case_seqs" jsonb DEFAULT '[]' NOT NULL,
	"segment_size" integer DEFAULT 5 NOT NULL,
	"rounds" integer DEFAULT 1 NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"completed_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"current_segment_index" integer DEFAULT 0 NOT NULL,
	"current_batch_id" uuid,
	"max_auto_resume" integer DEFAULT 2 NOT NULL,
	"safety" varchar(32) DEFAULT 'readonly' NOT NULL,
	"a_confirmed" boolean DEFAULT false NOT NULL,
	"stop_requested" boolean DEFAULT false NOT NULL,
	"error" text NOT NULL,
	"started_at" timestamptz (3),
	"finished_at" timestamptz (3),
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_readback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"phase" varchar(16) DEFAULT 'after' NOT NULL,
	"target" text NOT NULL,
	"consistency" varchar(32) DEFAULT 'unknown' NOT NULL,
	"reason" text NOT NULL,
	"answer" text NOT NULL,
	"shots" jsonb DEFAULT '[]' NOT NULL,
	"source" varchar(32) DEFAULT 'worker' NOT NULL,
	"captured_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"telemetry" jsonb DEFAULT '{}' NOT NULL,
	"fact_check" jsonb DEFAULT '{}' NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_report" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"kind" varchar(16) DEFAULT 'light' NOT NULL,
	"format" varchar(16) DEFAULT 'html' NOT NULL,
	"file_name" varchar(200) NOT NULL,
	"storage" varchar(32) DEFAULT 'inline' NOT NULL,
	"locator" text NOT NULL,
	"content" text NOT NULL,
	"size_bytes" integer DEFAULT 0 NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"archived_at" timestamptz (3),
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"status" varchar(32) DEFAULT 'queued' NOT NULL,
	"answer" text NOT NULL,
	"answer_ms" integer DEFAULT 0 NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"turns" integer DEFAULT 1 NOT NULL,
	"risk_level" varchar(8) DEFAULT 'Q' NOT NULL,
	"evidence_mode" varchar(32) DEFAULT 'none' NOT NULL,
	"shots" jsonb DEFAULT '[]' NOT NULL,
	"metrics" jsonb DEFAULT '{}' NOT NULL,
	"error" text NOT NULL,
	"env" varchar(16) DEFAULT 'preview' NOT NULL,
	"started_at" timestamptz (3),
	"finished_at" timestamptz (3),
	"prev_seq" integer,
	"state_before_sha" varchar(64) NOT NULL,
	"state_after_sha" varchar(64) NOT NULL,
	"state_changed" boolean,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_run_insight" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"category" varchar(32) DEFAULT 'unknown' NOT NULL,
	"summary" text NOT NULL,
	"suggestion" text NOT NULL,
	"confidence" varchar(16) DEFAULT 'low' NOT NULL,
	"model" varchar(128) NOT NULL,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"operator" text,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin',
	CONSTRAINT "test_run_insight_run_id_unique" UNIQUE("run_id")
);

CREATE TABLE IF NOT EXISTS "test_site_lock" (
	"site_key" varchar(64) PRIMARY KEY NOT NULL,
	"batch_id" uuid,
	"owner_boot_id" varchar(64) NOT NULL,
	"acquired_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"heartbeat_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"expires_at" timestamptz (3) NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_site_profile" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(128) NOT NULL,
	"base_url" varchar(2048) NOT NULL,
	"login_user" varchar(128) NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin',
	CONSTRAINT "test_site_profile_enabled_unique" UNIQUE("enabled")
);

CREATE TABLE IF NOT EXISTS "test_sync_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" varchar(200) NOT NULL,
	"status" varchar(32) DEFAULT 'completed' NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"added" integer DEFAULT 0 NOT NULL,
	"changed" integer DEFAULT 0 NOT NULL,
	"removed" integer DEFAULT 0 NOT NULL,
	"unchanged" integer DEFAULT 0 NOT NULL,
	"fingerprint_head" varchar(64) NOT NULL,
	"error" text NOT NULL,
	"started_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"finished_at" timestamptz (3),
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

CREATE TABLE IF NOT EXISTS "test_worker" (
	"worker_id" varchar(64) PRIMARY KEY NOT NULL,
	"name" varchar(128) NOT NULL,
	"status" varchar(32) DEFAULT 'offline' NOT NULL,
	"version" varchar(64) NOT NULL,
	"current_batch_id" uuid,
	"last_heartbeat_at" timestamptz (3),
	"metadata" jsonb DEFAULT '{}' NOT NULL,
	"_created_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_created_by" varchar(128) DEFAULT 'local-admin',
	"_updated_at" timestamptz (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"_updated_by" varchar(128) DEFAULT 'local-admin'
);

ALTER TABLE "test_ai_review_log" ADD CONSTRAINT "test_ai_review_log_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "public"."test_run"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "test_artifact" ADD CONSTRAINT "test_artifact_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "public"."test_run"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "test_batch" ADD CONSTRAINT "test_batch_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "public"."test_case_group"("id") ON DELETE set null ON UPDATE no action;

ALTER TABLE "test_case" ADD CONSTRAINT "test_case_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "public"."test_case_group"("id") ON DELETE set null ON UPDATE no action;

ALTER TABLE "test_golden_eval" ADD CONSTRAINT "test_golden_eval_eval_run_id_fkey" FOREIGN KEY ("eval_run_id") REFERENCES "public"."test_golden_eval_run"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "test_golden_eval" ADD CONSTRAINT "test_golden_eval_golden_item_id_fkey" FOREIGN KEY ("golden_item_id") REFERENCES "public"."test_golden_item"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "test_golden_evidence" ADD CONSTRAINT "test_golden_evidence_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "public"."test_run"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "test_golden_item" ADD CONSTRAINT "test_golden_item_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "public"."test_run"("id") ON DELETE restrict ON UPDATE no action;

ALTER TABLE "test_judgment" ADD CONSTRAINT "test_judgment_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "public"."test_run"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "test_readback" ADD CONSTRAINT "test_readback_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "public"."test_batch"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "test_report" ADD CONSTRAINT "test_report_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "public"."test_batch"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "test_run" ADD CONSTRAINT "test_run_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "public"."test_batch"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "test_run" ADD CONSTRAINT "test_run_seq_fkey" FOREIGN KEY ("seq") REFERENCES "public"."test_case"("seq") ON DELETE no action ON UPDATE no action;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_app_boot_boot_id" ON "app_boot" USING btree ("boot_id");

CREATE INDEX IF NOT EXISTS "idx_test_ai_review_log_run" ON "test_ai_review_log" USING btree ("run_id","_created_at");

CREATE INDEX IF NOT EXISTS "idx_test_artifact_run" ON "test_artifact" USING btree ("run_id");

CREATE INDEX IF NOT EXISTS "idx_test_baseline_created" ON "test_baseline" USING btree ("_created_at");

CREATE INDEX IF NOT EXISTS "idx_test_batch_started" ON "test_batch" USING btree ("started_at");

CREATE INDEX IF NOT EXISTS "idx_test_batch_status" ON "test_batch" USING btree ("status");

CREATE INDEX IF NOT EXISTS "idx_test_batch_worker" ON "test_batch" USING btree ("worker_id");

CREATE INDEX IF NOT EXISTS "idx_test_batch_lease" ON "test_batch" USING btree ("lease_expires_at");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_test_batch_plan_seg" ON "test_batch" USING btree ("plan_id","plan_segment_index");

CREATE INDEX IF NOT EXISTS "idx_test_batch_group_created" ON "test_batch" USING btree ("group_id","_created_at");

CREATE INDEX IF NOT EXISTS "idx_test_batch_run_type_created" ON "test_batch" USING btree ("run_type","_created_at");

CREATE INDEX IF NOT EXISTS "idx_test_batch_archive_sweep" ON "test_batch" USING btree ("run_type","archived_at","_created_at");

CREATE INDEX IF NOT EXISTS "idx_test_case_status" ON "test_case" USING btree ("status");

CREATE INDEX IF NOT EXISTS "idx_test_case_risk" ON "test_case" USING btree ("risk_level");

CREATE INDEX IF NOT EXISTS "idx_test_case_module" ON "test_case" USING btree ("module");

CREATE INDEX IF NOT EXISTS "idx_test_case_group" ON "test_case" USING btree ("group_id");

CREATE INDEX IF NOT EXISTS "idx_test_case_ai_generation_status" ON "test_case_ai_generation" USING btree ("status","_created_at");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_test_case_group_name" ON "test_case_group" USING btree ("name");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_test_golden_eval_engine" ON "test_golden_eval" USING btree ("eval_run_id","golden_item_id","engine");

CREATE INDEX IF NOT EXISTS "idx_test_golden_eval_run_engine" ON "test_golden_eval" USING btree ("eval_run_id","engine");

CREATE INDEX IF NOT EXISTS "idx_test_golden_eval_item" ON "test_golden_eval" USING btree ("golden_item_id");

CREATE INDEX IF NOT EXISTS "idx_test_golden_eval_run_status" ON "test_golden_eval_run" USING btree ("status","_created_at");

CREATE INDEX IF NOT EXISTS "idx_test_golden_evidence_status" ON "test_golden_evidence" USING btree ("status");

CREATE UNIQUE INDEX IF NOT EXISTS "test_golden_item_seq_key" ON "test_golden_item" USING btree ("seq");

CREATE INDEX IF NOT EXISTS "idx_test_golden_item_split_status" ON "test_golden_item" USING btree ("split","status");

CREATE INDEX IF NOT EXISTS "idx_test_golden_item_stratum" ON "test_golden_item" USING btree ("stratum");

CREATE INDEX IF NOT EXISTS "idx_test_golden_item_run" ON "test_golden_item" USING btree ("run_id");

CREATE INDEX IF NOT EXISTS "idx_test_judgment_seq" ON "test_judgment" USING btree ("seq");

CREATE INDEX IF NOT EXISTS "idx_test_judgment_manual" ON "test_judgment" USING btree ("manual_verdict");

CREATE INDEX IF NOT EXISTS "idx_test_judgment_final" ON "test_judgment" USING btree ("final_verdict");

CREATE INDEX IF NOT EXISTS "idx_test_plan_status" ON "test_plan" USING btree ("status");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_test_readback_batch_seq_phase" ON "test_readback" USING btree ("batch_id","seq","phase");

CREATE INDEX IF NOT EXISTS "idx_test_readback_batch" ON "test_readback" USING btree ("batch_id","seq");

CREATE INDEX IF NOT EXISTS "idx_test_report_batch" ON "test_report" USING btree ("batch_id","_created_at");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_test_run_batch_seq" ON "test_run" USING btree ("batch_id","seq");

CREATE INDEX IF NOT EXISTS "idx_test_run_batch" ON "test_run" USING btree ("batch_id","seq");

CREATE INDEX IF NOT EXISTS "idx_test_run_seq" ON "test_run" USING btree ("seq","started_at");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_test_run_insight_run" ON "test_run_insight" USING btree ("run_id");

CREATE INDEX IF NOT EXISTS "idx_test_site_lock_expires" ON "test_site_lock" USING btree ("expires_at");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_test_site_profile_enabled" ON "test_site_profile" USING btree ("enabled");

CREATE INDEX IF NOT EXISTS "idx_test_sync_run_started" ON "test_sync_run" USING btree ("started_at");
