-- Earlier versions stored request bodies in audit_logs.metadata with API keys, passwords, 2FA codes and
-- notification settings in clear text. Keep the action and time; drop the body of every such row.
UPDATE "audit_logs"
SET "metadata" = '{"body":"[removed]"}'
WHERE "metadata" ~* '"(key|currentPassword|newPassword|code|totpCode|config|routingKey|webhookUrl)"\s*:';
