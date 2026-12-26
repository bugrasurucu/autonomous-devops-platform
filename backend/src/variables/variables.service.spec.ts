import { BadRequestException, ConflictException } from '@nestjs/common';
import { VariablesService } from './variables.service';

const URL = 'postgres://app:p%40ssw0rd-9@db.internal:5432/app';

/** The two tables the service touches, in memory. */
function setup(key = 'k'.repeat(32)) {
    const rows = new Map<string, { name: string; value: string; updatedAt: Date }>();
    const deployment: { variablesChangedAt: Date | null } = { variablesChangedAt: null };
    const prisma: any = {
        deploymentVariable: {
            findMany: jest.fn(async ({ select }: any) =>
                [...rows.values()].sort((a, b) => (a.name < b.name ? -1 : 1)).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => select[k]))),
            ),
            upsert: jest.fn(async ({ create }: any) => rows.set(create.name, { name: create.name, value: create.value, updatedAt: new Date() })),
            deleteMany: jest.fn(async ({ where }: any) => ({ count: rows.delete(where.name) ? 1 : 0 })),
        },
        deployment: {
            findUniqueOrThrow: jest.fn(async () => ({ ...deployment, variables: [...rows.values()] })),
            update: jest.fn(async ({ data }: any) => Object.assign(deployment, data)),
        },
        $transaction: jest.fn(async (work: any) => (typeof work === 'function' ? work(prisma) : Promise.all(work))),
    };
    const service = (k = key) => new VariablesService(prisma, { get: (_name: string, fallback: string) => k || fallback } as any);
    return { svc: service(), service, rows, prisma, deployment };
}

describe('VariablesService', () => {
    it('stores values encrypted and lists only their names', async () => {
        const { svc, rows, deployment } = setup();
        await svc.save('d-1', [
            { name: 'DATABASE_URL', value: URL },
            { name: 'EMPTY', value: '' },
        ]);
        expect(rows.get('DATABASE_URL')?.value).toMatch(/^v2:/);
        expect(JSON.stringify([...rows.values()])).not.toContain('p%40ssw0rd');
        const listed = await svc.list('d-1');
        expect(listed).toEqual([
            { name: 'DATABASE_URL', updatedAt: expect.any(Date) },
            { name: 'EMPTY', updatedAt: expect.any(Date) },
        ]);
        expect(await svc.of('d-1')).toEqual({ values: { DATABASE_URL: URL, EMPTY: '' }, changedAt: deployment.variablesChangedAt?.toISOString() });
    });

    it('a new value replaces the old one; a removed variable is gone, and both count as a change', async () => {
        const { svc, deployment } = setup();
        await svc.save('d-1', [{ name: 'MODE', value: 'one' }]);
        await svc.save('d-1', [{ name: 'MODE', value: 'two' }]);
        expect((await svc.of('d-1')).values).toEqual({ MODE: 'two' });
        deployment.variablesChangedAt = null;
        await expect(svc.remove('d-1', 'OTHER')).resolves.toBe(false);
        expect(deployment.variablesChangedAt).toBeNull();
        await expect(svc.remove('d-1', 'MODE')).resolves.toBe(true);
        expect(deployment.variablesChangedAt).toBeInstanceOf(Date);
        expect((await svc.of('d-1')).values).toEqual({});
    });

    it.each([
        [undefined, /Give the variables/],
        [[], /Give the variables/],
        [{ A: 'secret-text' }, /Give the variables/],
        [['secret-text'], /Variable 1 needs a name and a value/],
        [
            [
                { name: 'A', value: 'x' },
                { name: 'secret-text', value: 'x' },
            ],
            /Variable 2: a name/,
        ],
        [[{ name: '9A', value: 'secret-text' }], /Variable 1: a name/],
        [[{ name: 'A', value: 12 }], /Variable 1 needs a name and a value/],
        [[{ name: 'PORT', value: '80' }], /PORT is set by Orbitron/],
        [[{ name: 'PATH', value: '/x' }], /PATH is set by the image/],
        [[{ name: 'KEY', value: 'secret-text\nline two' }], /KEY has a line break/],
        [[{ name: 'KEY', value: 'x'.repeat(16 * 1024 + 1) }], /KEY is larger than 16 KB/],
        [
            [
                { name: 'A', value: 'x' },
                { name: 'A', value: 'y' },
            ],
            /A is given twice/,
        ],
    ])('refuses %j without repeating a value', async (input, message) => {
        const { svc, rows } = setup();
        const error = await svc.save('d-1', input).catch((e) => e);
        expect(error).toBeInstanceOf(BadRequestException);
        expect(error.message).toMatch(message);
        expect(error.message).not.toContain('secret-text');
        expect(rows.size).toBe(0);
    });

    it('limits the number and the size of what a deployment keeps, counting what is replaced once', async () => {
        const { svc } = setup();
        const many = (n: number, size: number, from = 0) => Array.from({ length: n }, (_, i) => ({ name: `V${from + i}`, value: 'x'.repeat(size) }));
        await svc.save('d-1', many(99, 1));
        await expect(svc.save('d-1', many(2, 1, 99))).rejects.toThrow(/at most 100/);
        await svc.save('d-1', many(99, 1));
        await svc.save('d-1', many(1, 1, 99));

        const big = setup().svc;
        await big.save('d-1', many(4, 15 * 1024));
        await expect(big.save('d-1', many(1, 15 * 1024, 4))).rejects.toThrow(/64 KB/);
        await big.save('d-1', many(4, 15 * 1024));
    });

    it('says what to do when the values were stored with another ENCRYPTION_KEY, and lets them be saved again', async () => {
        const { svc, service } = setup();
        await svc.save('d-1', [{ name: 'TOKEN', value: 'secret-text' }]);
        const other = service('another-key');
        const error = await other.of('d-1').catch((e) => e);
        expect(error).toBeInstanceOf(ConflictException);
        expect(error.message).toMatch(/TOKEN .*ENCRYPTION_KEY.*save/);
        await other.save('d-1', [{ name: 'TOKEN', value: 'again' }]);
        expect((await other.of('d-1')).values).toEqual({ TOKEN: 'again' });
    });

    it('hides the values, and the password inside an address, in text that leaves the deployment', async () => {
        const { svc } = setup();
        await svc.save('d-1', [
            { name: 'DATABASE_URL', value: URL },
            { name: 'API_KEY', value: 'abcdef123456' },
            { name: 'DEBUG', value: 'true' },
        ]);
        const text = `connecting to ${URL}\nkey=abcdef123456 debug=true\npassword "p@ssw0rd-9" refused (p%40ssw0rd-9)`;
        expect(await svc.hide('d-1', text)).toBe('connecting to [DATABASE_URL]\nkey=[API_KEY] debug=true\npassword "[DATABASE_URL]" refused ([DATABASE_URL])');
        expect(await setup().svc.hide('d-1', text)).toBe(text);
        // a Kubernetes Secret holds them in base64, and an error of the cluster can repeat it
        expect(await svc.hide('d-1', `{"API_KEY":"${Buffer.from('abcdef123456').toString('base64')}"}`)).toBe('{"API_KEY":"[API_KEY]"}');
    });
});
