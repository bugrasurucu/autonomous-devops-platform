import { userFromWebhookToken, webhookToken } from './webhook-token';

describe('incident webhook token', () => {
    const id = '3f1c2b9e-8d7a-4e2b-9c11-0a5b6c7d8e9f';

    it('round-trips the user id', () => {
        expect(userFromWebhookToken(webhookToken(id))).toBe(id);
    });

    it('rejects a token signed for another user', () => {
        const [, sig] = webhookToken(id).split('.');
        const other = Buffer.from('aaaaaaaa-0000-0000-0000-000000000000').toString('base64url');
        expect(userFromWebhookToken(`${other}.${sig}`)).toBeNull();
    });

    it('rejects malformed and tampered tokens', () => {
        expect(userFromWebhookToken('')).toBeNull();
        expect(userFromWebhookToken(undefined)).toBeNull();
        expect(userFromWebhookToken('abc')).toBeNull();
        expect(userFromWebhookToken(`${webhookToken(id)}x`)).toBeNull();
        expect(userFromWebhookToken(`${Buffer.from('../../etc').toString('base64url')}.x`)).toBeNull();
    });

    it('changes when the secret changes', () => {
        const before = webhookToken(id);
        const old = process.env.JWT_SECRET;
        process.env.JWT_SECRET = 'rotated-secret-value-for-the-test';
        try {
            expect(userFromWebhookToken(before)).toBeNull();
        } finally {
            if (old === undefined) delete process.env.JWT_SECRET;
            else process.env.JWT_SECRET = old;
        }
    });
});
