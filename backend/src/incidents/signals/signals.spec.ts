// The watcher only needs IncidentsService.create; keep the module graph out of this unit test.
jest.mock('../incidents.service', () => ({ IncidentsService: class {} }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));

import { buildRules, isBreach, SignalTracker } from './signal-rules';
import { queryInstant } from './prometheus.client';
import { SignalWatcherService } from './signal-watcher.service';

const cpuRule = () => buildRules({ SIGNAL_CPU_PCT: '50', SIGNAL_CONSECUTIVE: '3' }).find((r) => r.id === 'cpu');

describe('signal rules', () => {
    it('builds rules from env with sane fallbacks', () => {
        const rules = buildRules({ SIGNAL_CPU_PCT: 'abc', PROMETHEUS_JOB: 'my-api' });
        const cpu = rules.find((r) => r.id === 'cpu');
        expect(cpu.threshold).toBe(85);
        expect(cpu.query).toContain('job="my-api"');
        expect(rules.map((r) => r.id)).toEqual(['target-down', 'cpu', 'memory', 'event-loop']);
    });

    it('titles carry the keywords the SAAV runbook matcher uses', () => {
        const t = Object.fromEntries(buildRules({}).map((r) => [r.id, r.title.toLowerCase()]));
        expect(t.cpu).toContain('cpu');
        expect(t.memory).toContain('memory');
        expect(t['event-loop']).toContain('timeout');
    });

    it('detects breaches and ignores NaN', () => {
        expect(isBreach(60, { comparator: '>', threshold: 50 })).toBe(true);
        expect(isBreach(50, { comparator: '>', threshold: 50 })).toBe(false);
        expect(isBreach(0, { comparator: '==', threshold: 0 })).toBe(true);
        expect(isBreach(NaN, { comparator: '>', threshold: 1 })).toBe(false);
    });
});

describe('SignalTracker', () => {
    it('requires consecutive breaches, fires once, then suppresses inside cooldown', () => {
        const t = new SignalTracker(1000);
        const r = cpuRule();
        expect(t.observe(r, 80, 0)).toBe('pending');
        expect(t.observe(r, 80, 1)).toBe('pending');
        expect(t.observe(r, 80, 2)).toBe('fire');
        expect(t.observe(r, 90, 3)).toBe('suppressed');
    });

    it('a recovery resets the streak', () => {
        const t = new SignalTracker(1000);
        const r = cpuRule();
        t.observe(r, 80, 0);
        t.observe(r, 80, 1);
        expect(t.observe(r, 10, 2)).toBe('ok');
        expect(t.observe(r, 80, 3)).toBe('pending');
    });

    it('re-fires after cooldown if still breaching, and reports recovery', () => {
        const t = new SignalTracker(1000);
        const r = cpuRule();
        [0, 1, 2].forEach((i) => t.observe(r, 80, i));
        expect(t.observe(r, 80, 5000)).toBe('fire');
        expect(t.observe(r, 1, 5001)).toBe('recovered');
    });

    it('missing data is neither a breach nor a recovery', () => {
        const t = new SignalTracker(1000);
        const r = cpuRule();
        expect(t.observe(r, null, 0)).toBe('ok');
        [1, 2, 3].forEach((i) => t.observe(r, 80, i));
        expect(t.observe(r, null, 4)).toBe('suppressed');
    });
});

describe('queryInstant', () => {
    const ok = (body: any, status = 200) => (async () => ({ ok: status === 200, json: async () => body })) as any;

    it('parses an instant vector value', async () => {
        const v = await queryInstant('http://p:9090', 'up', 1000, ok({ status: 'success', data: { result: [{ value: [1, '0.75'] }] } }));
        expect(v).toBe(0.75);
    });
    it('returns null for empty results, errors, and network failures', async () => {
        expect(await queryInstant('http://p', 'x', 1000, ok({ status: 'success', data: { result: [] } }))).toBeNull();
        expect(await queryInstant('http://p', 'x', 1000, ok({ status: 'error' }))).toBeNull();
        expect(await queryInstant('http://p', 'x', 1000, ok({}, 500))).toBeNull();
        expect(
            await queryInstant('http://p', 'x', 1000, async () => {
                throw new Error('down');
            }),
        ).toBeNull();
    });
    it('sends the PromQL as an encoded query param to /api/v1/query', async () => {
        let seen = '';
        await queryInstant('http://p:9090', 'rate(a[1m]) * 100', 1000, (async (u: URL) => {
            seen = String(u);
            return { ok: true, json: async () => ({}) };
        }) as any);
        expect(seen).toContain('/api/v1/query?query=rate%28a%5B1m%5D%29');
    });
});

describe('SignalWatcherService.tick', () => {
    const env = { ...process.env };
    afterEach(() => {
        process.env = { ...env };
    });

    const vectorFetch = (value: string) =>
        (async () => ({ ok: true, json: async () => ({ status: 'success', data: { result: [{ value: [1, value] }] } }) })) as any;

    it('opens exactly one incident for a sustained breach, owned by the ADMIN_EMAILS user', async () => {
        process.env.ADMIN_EMAILS = 'Op@Example.com';
        process.env.SIGNAL_CONSECUTIVE = '2';
        const create = jest.fn(async () => ({}));
        const findFirst = jest.fn(async () => ({ id: 'op-1' }));
        const w = new SignalWatcherService({ create } as any, { user: { findFirst } } as any);
        for (let i = 0; i < 4; i++) await w.tick(vectorFetch('0')); // up==0 breaches target-down
        expect(create).toHaveBeenCalledTimes(1);
        expect(create.mock.calls[0]).toEqual(['op-1', expect.objectContaining({ severity: 'critical', source: 'prometheus' })]);
        expect(findFirst).toHaveBeenCalledWith({ where: { email: { in: ['op@example.com'] } }, select: { id: true } });
    });

    it('does not create incidents when no ADMIN_EMAILS owner exists', async () => {
        delete process.env.ADMIN_EMAILS;
        process.env.SIGNAL_CONSECUTIVE = '1';
        const create = jest.fn();
        const w = new SignalWatcherService({ create } as any, { user: { findFirst: jest.fn() } } as any);
        for (let i = 0; i < 3; i++) await w.tick(vectorFetch('0'));
        expect(create).not.toHaveBeenCalled();
    });

    it('stays quiet when Prometheus is unreachable', async () => {
        process.env.ADMIN_EMAILS = 'op@example.com';
        const create = jest.fn();
        const w = new SignalWatcherService({ create } as any, { user: { findFirst: async () => ({ id: 'x' }) } } as any);
        for (let i = 0; i < 5; i++)
            await w.tick(async () => {
                throw new Error('down');
            });
        expect(create).not.toHaveBeenCalled();
    });
});
