-- Non-destructive migration adding AI Council multi-agent debate & consensus tables

CREATE TABLE IF NOT EXISTS "ai_council_sessions" (
    "id" TEXT NOT NULL,
    "inspection_id" TEXT,
    "owner_id_hash" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'COUNCIL',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "provider_summary" JSONB,
    "config_snapshot" JSONB NOT NULL,
    "input_payload" JSONB NOT NULL,
    "final_decision" JSONB,
    "consensus_metrics" JSONB,
    "comparison_metrics" JSONB,
    "total_tokens" INTEGER NOT NULL DEFAULT 0,
    "total_api_calls" INTEGER NOT NULL DEFAULT 0,
    "estimated_cost_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "duration_ms" INTEGER,
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ai_council_sessions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ai_council_rounds" (
    "id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "round_number" INTEGER NOT NULL,
    "round_name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "summary" JSONB,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    CONSTRAINT "ai_council_rounds_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ai_council_agent_responses" (
    "id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "round_number" INTEGER NOT NULL,
    "agent_id" TEXT NOT NULL,
    "agent_name" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "provider_used" TEXT NOT NULL,
    "model_used" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "proposed_decision" TEXT,
    "confidence_estimate" DOUBLE PRECISION,
    "structured_payload" JSONB NOT NULL,
    "tokens_used" INTEGER NOT NULL DEFAULT 0,
    "execution_time_ms" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ai_council_agent_responses_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ai_council_findings" (
    "id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "finding_code" TEXT NOT NULL,
    "author_agent_id" TEXT NOT NULL,
    "round_introduced" INTEGER NOT NULL,
    "round_last_updated" INTEGER NOT NULL,
    "category" TEXT NOT NULL,
    "claim" TEXT NOT NULL,
    "rule_code" TEXT,
    "evidence" JSONB,
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "consensus_score" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "challenges" JSONB,
    "revisions" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ai_council_findings_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ai_council_sessions_owner_id_hash_idx" ON "ai_council_sessions"("owner_id_hash");
CREATE INDEX IF NOT EXISTS "ai_council_sessions_inspection_id_idx" ON "ai_council_sessions"("inspection_id");
CREATE UNIQUE INDEX IF NOT EXISTS "ai_council_rounds_session_id_round_number_key" ON "ai_council_rounds"("session_id", "round_number");
CREATE INDEX IF NOT EXISTS "ai_council_agent_responses_session_id_round_number_idx" ON "ai_council_agent_responses"("session_id", "round_number");
CREATE UNIQUE INDEX IF NOT EXISTS "ai_council_findings_session_id_finding_code_key" ON "ai_council_findings"("session_id", "finding_code");

ALTER TABLE "ai_council_rounds"
  DROP CONSTRAINT IF EXISTS "ai_council_rounds_session_id_fkey",
  ADD CONSTRAINT "ai_council_rounds_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "ai_council_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_council_agent_responses"
  DROP CONSTRAINT IF EXISTS "ai_council_agent_responses_session_id_fkey",
  ADD CONSTRAINT "ai_council_agent_responses_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "ai_council_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_council_findings"
  DROP CONSTRAINT IF EXISTS "ai_council_findings_session_id_fkey",
  ADD CONSTRAINT "ai_council_findings_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "ai_council_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
