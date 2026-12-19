import { PrismaService } from '../../src/prisma/prisma.service';
import { TenantsService, orgSlugBase } from '../../src/tenants/tenants.service';
import { createPrisma, resetDatabase, uniq } from './helpers';

const DNS_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

describe('organizations made on first use (real PostgreSQL)', () => {
    let prisma: PrismaService;
    let tenants: TenantsService;
    const user = (name: string) => prisma.user.create({ data: { email: `${uniq('org')}@example.test`, passwordHash: 'x', name } });

    beforeAll(async () => {
        prisma = await createPrisma();
        await resetDatabase(prisma);
        tenants = new TenantsService(prisma);
    });

    afterAll(async () => {
        await resetDatabase(prisma);
        await prisma.$disconnect();
    });

    it('makes one organization when a new dashboard asks from many requests at once', async () => {
        const u = await user('Test Person');
        const orgs = await Promise.all(Array.from({ length: 8 }, () => tenants.getOrCreateOrgForUser(u.id)));
        expect(new Set(orgs.map((o) => o.id)).size).toBe(1);
        expect(await prisma.organizationMember.count({ where: { userId: u.id } })).toBe(1);
        // and afterwards it reads the same one
        expect((await tenants.getOrCreateOrgForUser(u.id)).id).toBe(orgs[0].id);
    });

    it('gives people with the same long name their own organization and a valid namespace', async () => {
        const name = 'A very long organisation name that goes on and on and on, Limited';
        const orgs = [];
        for (let i = 0; i < 3; i++) orgs.push(await tenants.getOrCreateOrgForUser((await user(name)).id));
        expect(new Set(orgs.map((o) => o.slug)).size).toBe(3);
        expect(new Set(orgs.map((o) => o.k8sNamespace)).size).toBe(3);
        for (const o of orgs) {
            expect(o.k8sNamespace.length).toBeLessThanOrEqual(63);
            expect(o.k8sNamespace).toMatch(DNS_LABEL);
        }
    });

    it('makes a readable slug from any name', () => {
        expect(orgSlugBase('Buğrahan Şirketi')).toBe('bugrahan-sirketi');
        expect(orgSlugBase('  Acme, Inc. ')).toBe('acme-inc');
        expect(orgSlugBase('東京')).toBe('org');
        expect(orgSlugBase('x'.repeat(100))).toBe('x'.repeat(40));
        expect(orgSlugBase('-'.repeat(100_000) + '!')).toBe('org');
    });
});
