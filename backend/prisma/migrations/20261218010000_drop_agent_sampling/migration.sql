-- Agent runs set their own output limits and reasoning effort per task; these per-agent settings were never read.
ALTER TABLE "agent_configs" DROP COLUMN "temperature",
DROP COLUMN "max_tokens";
