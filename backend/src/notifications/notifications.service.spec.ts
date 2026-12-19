import { BadRequestException, NotFoundException } from '@nestjs/common';
import { NotificationsService } from './notifications.service';

function setup(rows: any[] = []) {
    const prisma = {
        notificationChannel: {
            create: jest.fn(({ data }) => Promise.resolve({ id: 'c1', createdAt: new Date(0), ...data })),
            findMany: jest.fn(() => Promise.resolve(rows)),
            findFirst: jest.fn(({ where }) => Promise.resolve(rows.find((r) => r.id === where.id && r.userId === where.userId) ?? null)),
            update: jest.fn(({ where, data }) => Promise.resolve({ ...rows.find((r) => r.id === where.id), ...data })),
            delete: jest.fn(() => Promise.resolve({})),
        },
    };
    const email = { send: jest.fn((_to: string, _subject: string, _lines: string[]) => Promise.resolve()) };
    return { svc: new NotificationsService(prisma as any, email as any), prisma, email };
}

const row = (over: Record<string, unknown> = {}) => ({
    id: 'c1',
    userId: 'u1',
    name: 'ops',
    type: 'webhook',
    config: JSON.stringify({ webhookUrl: 'https://93.184.216.34/hook/secret-path' }),
    enabledOn: JSON.stringify(['incident.created']),
    enabled: true,
    createdAt: new Date(0),
    ...over,
});

describe('NotificationsService', () => {
    const env = process.env.ALLOW_PRIVATE_URLS;
    afterEach(() => {
        process.env.ALLOW_PRIVATE_URLS = env;
        jest.restoreAllMocks();
    });

    it('rejects unknown types and events', async () => {
        const { svc } = setup();
        await expect(svc.createChannel('u1', { type: 'sms', config: {} })).rejects.toThrow(/Type must be one of/);
        await expect(svc.createChannel('u1', { type: 'email', config: { email: 'a@b.co' }, enabledOn: ['everything'] })).rejects.toThrow(
            /Unknown events: everything/,
        );
    });

    it('checks a Slack address before resolving it', async () => {
        const { svc } = setup();
        await expect(svc.createChannel('u1', { type: 'slack', config: { webhookUrl: 'https://evil.example/hook' } })).rejects.toThrow(/hooks\.slack\.com/);
    });

    it('refuses private, plain-http and missing webhook addresses', async () => {
        const { svc } = setup();
        await expect(svc.createChannel('u1', { type: 'webhook', config: { webhookUrl: 'https://127.0.0.1/x' } })).rejects.toThrow(/private or reserved/);
        await expect(svc.createChannel('u1', { type: 'webhook', config: { webhookUrl: 'https://169.254.169.254/latest' } })).rejects.toThrow(
            /private or reserved/,
        );
        await expect(svc.createChannel('u1', { type: 'webhook', config: { webhookUrl: 'http://93.184.216.34/x' } })).rejects.toThrow(/https/);
        await expect(svc.createChannel('u1', { type: 'webhook', config: {} })).rejects.toThrow(/Enter the webhook address/);
    });

    it('validates PagerDuty keys and email addresses', async () => {
        const { svc } = setup();
        await expect(svc.createChannel('u1', { type: 'pagerduty', config: { routingKey: 'short' } })).rejects.toBeInstanceOf(BadRequestException);
        await expect(svc.createChannel('u1', { type: 'email', config: { email: 'not-an-email' } })).rejects.toThrow(/valid email/);
        await expect(svc.createChannel('u1', { type: 'email', config: { email: 'ops@example..test' } })).rejects.toThrow(/valid email/);
        const started = Date.now();
        await expect(svc.createChannel('u1', { type: 'email', config: { email: 'a@' + 'b'.repeat(240) + '!' } })).rejects.toThrow(/valid email/);
        await expect(svc.createChannel('u1', { type: 'email', config: { email: 'a@' + '.'.repeat(200) } })).rejects.toThrow(/valid email/);
        expect(Date.now() - started).toBeLessThan(500);
    });

    it('stores a valid channel and never returns its secret destination', async () => {
        const { svc, prisma } = setup();
        const out = await svc.createChannel('u1', { name: 'ops', type: 'webhook', config: { webhookUrl: 'https://93.184.216.34/hook/secret-path' } });
        expect(JSON.parse(prisma.notificationChannel.create.mock.calls[0][0].data.config)).toEqual({ webhookUrl: 'https://93.184.216.34/hook/secret-path' });
        expect(out.target).toBe('93.184.216.34/…');
        expect(JSON.stringify(out)).not.toContain('secret-path');
        process.env.ALLOW_PRIVATE_URLS = 'true';
        const pd = await svc.createChannel('u1', { type: 'pagerduty', config: { routingKey: 'a'.repeat(28) + 'WXYZ' } });
        expect(pd.target).toBe('key ending WXYZ');
    });

    it('changes only the name, events and switch, and only on the owner’s channel', async () => {
        const { svc, prisma } = setup([row()]);
        await svc.updateChannel('u1', 'c1', { name: ' on-call ', enabled: false, config: { webhookUrl: 'https://127.0.0.1' } } as any);
        expect(prisma.notificationChannel.update.mock.calls[0][0].data).toEqual({ name: 'on-call', enabled: false });
        await expect(svc.updateChannel('u2', 'c1', { enabled: false })).rejects.toBeInstanceOf(NotFoundException);
        await expect(svc.deleteChannel('u2', 'c1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('sends an event only to enabled channels that subscribed to it, and a failure does not stop the others', async () => {
        const rows = [
            row({ id: 'a', type: 'email', config: JSON.stringify({ email: 'ops@example.test' }), enabledOn: JSON.stringify(['deploy.approval']) }),
            row({ id: 'b', enabledOn: JSON.stringify(['deploy.approval']) }),
            row({ id: 'c', type: 'email', config: JSON.stringify({ email: 'other@example.test' }), enabledOn: JSON.stringify(['incident.created']) }),
        ];
        const { svc, email } = setup(rows);
        const fetchMock = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('down'));
        await svc.onDeployApproval({ userId: 'u1', deployId: 'dep-1', projectName: 'api', monthlyUsd: 12.5 });
        expect(email.send).toHaveBeenCalledTimes(1);
        expect(email.send.mock.calls[0][0]).toBe('ops@example.test');
        expect(email.send.mock.calls[0][1]).toBe('[Orbitron] api waits for approval');
        expect(email.send.mock.calls[0][2]).toEqual([expect.stringContaining('api')]);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
    });

    it('resolves the PagerDuty alert it opened with the same dedup key', async () => {
        const { svc } = setup([
            row({
                type: 'pagerduty',
                config: JSON.stringify({ routingKey: 'k'.repeat(32) }),
                enabledOn: JSON.stringify(['incident.created', 'incident.resolved']),
            }),
        ]);
        const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 202 }));
        await svc.onIncidentCreated({ userId: 'u1', incidentId: 'i9', title: 'api is down', severity: 'high' });
        await svc.onIncidentResolved({ userId: 'u1', incidentId: 'i9', title: 'api is down', severity: 'high' });
        const bodies = fetchMock.mock.calls.map((c) => JSON.parse(c[1]?.body as string));
        expect(bodies.map((b) => [b.event_action, b.dedup_key, b.payload.severity])).toEqual([
            ['trigger', 'orbitron-i9', 'error'],
            ['resolve', 'orbitron-i9', 'error'],
        ]);
    });
});
