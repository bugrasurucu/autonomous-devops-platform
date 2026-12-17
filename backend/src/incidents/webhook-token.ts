import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Alertmanager and other senders cannot refresh a login token, so each account gets a webhook
 * address with a signed token in it: `<user id, base64url>.<HMAC-SHA256 of it>`. It does not expire;
 * rotating JWT_SECRET revokes every address at once.
 */
const secret = () => process.env.JWT_SECRET || 'orbitron-local-dev-jwt-secret-only';

const sign = (userId: string) => createHmac('sha256', secret()).update(`incident-webhook:${userId}`).digest('base64url');

export function webhookToken(userId: string): string {
    return `${Buffer.from(userId, 'utf8').toString('base64url')}.${sign(userId)}`;
}

/** The user id the token was issued for, or null when it is malformed or the signature does not match. */
export function userFromWebhookToken(token: string | null | undefined): string | null {
    const parts = String(token ?? '').split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const userId = Buffer.from(parts[0], 'base64url').toString('utf8');
    if (!/^[A-Za-z0-9-]{1,64}$/.test(userId)) return null;
    const given = Buffer.from(parts[1]);
    const expected = Buffer.from(sign(userId));
    return given.length === expected.length && timingSafeEqual(given, expected) ? userId : null;
}
