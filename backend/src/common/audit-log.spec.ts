import { redactBody } from './audit-log.interceptor';

describe('audit log redaction', () => {
    it('hides secret values and keeps the rest', () => {
        const out = redactBody({
            provider: 'anthropic',
            key: 'sk-ant-123',
            currentPassword: 'a',
            newPassword: 'b',
            code: '123456',
            config: { webhookUrl: 'https://hooks.slack.com/x' },
            repo: 'owner/name',
        }) as Record<string, unknown>;
        expect(out).toEqual({
            provider: 'anthropic',
            key: '[redacted]',
            currentPassword: '[redacted]',
            newPassword: '[redacted]',
            code: '[redacted]',
            config: '[redacted]',
            repo: 'owner/name',
        });
    });

    it('cuts long strings and deep objects', () => {
        const out = redactBody({ note: 'x'.repeat(500), a: { b: { c: { d: 1 } } } }) as any;
        expect(out.note.length).toBeLessThanOrEqual(201);
        expect(out.a.b.c).toBe('[object]');
    });
});
