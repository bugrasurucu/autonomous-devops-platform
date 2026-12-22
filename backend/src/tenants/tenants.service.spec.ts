import { csvCell, orgSlugBase, TenantsService } from './tenants.service';

describe('orgSlugBase', () => {
    it.each([
        ['Acme Corp', 'acme-corp'],
        ['Çiğdem Gıda & Co.', 'cigdem-g-da-co'],
        ['日本', 'org'],
        ['a'.repeat(60), 'a'.repeat(40)],
    ])('%s becomes %s', (name, slug) => expect(orgSlugBase(name)).toBe(slug));

    it('cuts at a word, so the slug fits a DNS label', () => {
        const slug = orgSlugBase('international business machines corporation of somewhere');
        expect(slug).toBe('international-business-machines');
        expect(`tenant-${slug}-12345678`.length).toBeLessThanOrEqual(63);
    });
});

describe('csvCell', () => {
    it('quotes separators and quotes, and defuses formulas', () => {
        expect(csvCell(null)).toBe('');
        expect(csvCell('plain')).toBe('plain');
        expect(csvCell('{"a":1,"b":2}')).toBe('"{""a"":1,""b"":2}"');
        expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
        expect(csvCell('@SUM(1)')).toBe("'@SUM(1)");
    });
});

describe('TenantsService', () => {
    function setup(logs: any[] = []) {
        const prisma = {
            organization: { update: jest.fn(({ data }) => Promise.resolve({ id: 'o1', ...data })) },
            user: { updateMany: jest.fn(() => Promise.resolve({ count: 1 })) },
            auditLog: { findMany: jest.fn((_args: any) => Promise.resolve(logs)) },
            $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
        };
        return { svc: new TenantsService(prisma as any), prisma };
    }

    it('moves the organization and its owners to the plan, so both limits change', async () => {
        const { svc, prisma } = setup();
        const org = await svc.updatePlan('o1', 'starter');
        expect(org).toMatchObject({ id: 'o1', plan: 'starter', monthlyTokenBudget: 1_000_000 });
        expect(prisma.user.updateMany).toHaveBeenCalledWith({
            where: { orgMemberships: { some: { orgId: 'o1', role: 'owner' } } },
            data: { plan: 'starter', deployLimit: 50 },
        });
        await svc.updatePlan('o1', 'pro');
        expect(prisma.user.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({ data: { plan: 'pro', deployLimit: 999999 } }));
    });

    it('keeps the audit log page between 1 and 200 entries of the caller', async () => {
        const { svc, prisma } = setup();
        for (const [asked, taken] of [
            [0, 1],
            [50, 50],
            [9999, 200],
        ]) {
            await svc.getAuditLogs('u1', asked);
            expect(prisma.auditLog.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { userId: 'u1' }, take: taken }));
        }
    });

    it('exports one CSV line per entry', async () => {
        const row = { id: 'a1', action: 'POST', resource: '/api/x?a=1,2', ipAddress: null, createdAt: new Date(0), metadata: null };
        const out = await setup([row]).svc.exportAuditLogs('u1', 'csv');
        expect(out.data).toBe('id,action,resource,ipAddress,createdAt,metadata\na1,POST,"/api/x?a=1,2",,1970-01-01T00:00:00.000Z,');
    });
});
