-- Real pipeline: stored analysis, bundle, stage records, cost report and release; approval gate; incident links.
ALTER TYPE "DeployStatus" ADD VALUE IF NOT EXISTS 'awaiting_approval';
ALTER TYPE "CloudProvider" ADD VALUE IF NOT EXISTS 'kubernetes';

ALTER TABLE "deployments" DROP COLUMN IF EXISTS "stages";
ALTER TABLE "deployments"
  ADD COLUMN "commit" TEXT,
  ADD COLUMN "analysis" JSONB,
  ADD COLUMN "bundle" JSONB,
  ADD COLUMN "pipeline" JSONB,
  ADD COLUMN "cost_report" JSONB,
  ADD COLUMN "release" JSONB,
  ADD COLUMN "approved_by" TEXT,
  ADD COLUMN "approved_at" TIMESTAMP(3),
  ADD COLUMN "error" TEXT;

ALTER TABLE "agent_configs" ALTER COLUMN "model" SET DEFAULT '';
UPDATE "agent_configs" SET "model" = '' WHERE "model" = 'gpt-4o-mini';

ALTER TABLE "incidents"
  ADD COLUMN "deploy_id" TEXT,
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN "actions" JSONB;

-- these tables only ever held generated numbers
DROP TABLE IF EXISTS "system_metrics";
DROP TABLE IF EXISTS "scaling_events";

-- an agent review is ~1-2k tokens and a task run up to ~20k; 50k a month was too small to use
ALTER TABLE "organizations" ALTER COLUMN "monthly_token_budget" SET DEFAULT 250000;
UPDATE "organizations" SET "monthly_token_budget" = 250000 WHERE "monthly_token_budget" = 50000;
