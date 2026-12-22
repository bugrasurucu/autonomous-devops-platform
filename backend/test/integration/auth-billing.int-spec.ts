import { BadRequestException, ConflictException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../../src/auth/auth.service';
import { BillingService } from '../../src/billing/billing.service';
import { TenantsService } from '../../src/tenants/tenants.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { createPrisma, resetDatabase, uniq } from './helpers';

const WEBHOOK_SECRET = 'whsec_integration_test_secret';

describe('auth + billing against real PostgreSQL', () => {
    let prisma: PrismaService;
    let auth: AuthService;
    let billing: BillingService;
    let tenants: TenantsService;
    const env = { ...process.env };

    beforeAll(async () => {
        process.env.STRIPE_SECRET_KEY = 'sk_test_dummy_key_for_signature_tests';
        process.env.JWT_SECRET = 'integration-test-jwt-secret-0123456789abcdef';
        prisma = await createPrisma();
        await resetDatabase(prisma);
        const jwt = new JwtService({ secret: process.env.JWT_SECRET });
        auth = new AuthService(prisma, jwt, { sendWelcome: jest.fn().mockResolvedValue(undefined) } as any);
        tenants = new TenantsService(prisma);
        const config = {
            get: (k: string, d?: any) => (({ STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET }) as any)[k] ?? d,
        } as unknown as ConfigService;
        billing = new BillingService(config, prisma, tenants);
    });

    afterAll(async () => {
        process.env = { ...env };
        await resetDatabase(prisma);
        await prisma.$disconnect();
    });

    describe('auth', () => {
        const email = `${uniq('user')}@t.test`;

        it('stores a bcrypt hash, never the password, and returns a token without the hash', async () => {
            const res = await auth.register(email, 'correct horse battery', 'Test User');
            expect(res.token).toBeTruthy();
            expect(JSON.stringify(res)).not.toContain('passwordHash');
            const row = await prisma.user.findUnique({ where: { email } });
            expect(row.passwordHash).toMatch(/^\$2[aby]\$/);
            expect(row.passwordHash).not.toContain('correct horse');
        });

        it('rejects duplicate registration and wrong passwords with the same generic message', async () => {
            await expect(auth.register(email, 'whatever123', 'Dup')).rejects.toThrow(ConflictException);
            const wrongPw = await auth.login(email, 'nope-nope-nope').catch((e) => e);
            const noUser = await auth.login('ghost@t.test', 'nope-nope-nope').catch((e) => e);
            expect(wrongPw).toBeInstanceOf(UnauthorizedException);
            expect(wrongPw.message).toBe(noUser.message); // no user enumeration
        });

        it('logs in with the right password', async () => {
            const res = await auth.login(email, 'correct horse battery');
            expect(res.user.email).toBe(email);
        });

        it('refuses password login for OAuth-only accounts (empty hash)', async () => {
            const oauth = `${uniq('oauth')}@t.test`;
            await prisma.user.create({ data: { email: oauth, passwordHash: '', name: 'OAuth' } });
            await expect(auth.login(oauth, '')).rejects.toThrow(UnauthorizedException);
            await expect(auth.login(oauth, 'anything')).rejects.toThrow(UnauthorizedException);
        });

        it('blocks self-service paid upgrades when Stripe is configured, but allows downgrade', async () => {
            const u = await prisma.user.findUnique({ where: { email } });
            await expect(auth.upgradePlan(u.id, 'enterprise')).rejects.toThrow(ForbiddenException);
            expect((await prisma.user.findUnique({ where: { id: u.id } })).plan).toBe('free');
            await expect(auth.upgradePlan(u.id, 'free')).resolves.toBeDefined();
        });

        it('lets only exact ADMIN_EMAILS addresses bypass the paid-plan gate', async () => {
            const admin = `${uniq('admin')}@t.test`;
            const lookalike = `${admin}.evil`;
            const a = await prisma.user.create({ data: { email: admin, passwordHash: 'x', name: 'Admin' } });
            const l = await prisma.user.create({ data: { email: lookalike, passwordHash: 'x', name: 'Lookalike' } });
            process.env.ADMIN_EMAILS = admin.toUpperCase();
            try {
                await expect(auth.upgradePlan(a.id, 'pro')).resolves.toBeDefined();
                await expect(auth.upgradePlan(l.id, 'pro')).rejects.toThrow(ForbiddenException);
            } finally {
                delete process.env.ADMIN_EMAILS;
            }
        });
    });

    describe('Stripe webhook', () => {
        let orgId: string;
        let ownerId: string;
        const stripeKey = process.env.STRIPE_SECRET_KEY;
        const stripe = () => (billing as any).stripe;

        const signed = (payload: object, secret = WEBHOOK_SECRET) => {
            const body = JSON.stringify(payload);
            const signature = stripe().webhooks.generateTestHeaderString({ payload: body, secret });
            return { rawBody: Buffer.from(body), signature };
        };

        beforeAll(async () => {
            const org = await prisma.organization.create({
                data: {
                    name: 'Acme',
                    slug: uniq('acme'),
                    k8sNamespace: uniq('ns'),
                    plan: 'free',
                    members: { create: { role: 'owner', user: { create: { email: `${uniq('payer')}@t.test`, passwordHash: 'x', name: 'Payer' } } } },
                },
                include: { members: true },
            });
            orgId = org.id;
            ownerId = org.members[0].userId;
        });

        it('rejects a forged signature and changes nothing', async () => {
            const { rawBody } = signed({
                id: 'evt_1',
                type: 'checkout.session.completed',
                data: { object: { metadata: { orgId, plan: 'enterprise' }, subscription: 'sub_x' } },
            });
            await expect(billing.handleWebhook(rawBody, 't=1,v1=deadbeef')).rejects.toThrow(BadRequestException);
            expect((await prisma.organization.findUnique({ where: { id: orgId } })).plan).toBe('free');
        });

        it('rejects a payload signed with the wrong secret', async () => {
            const { rawBody, signature } = signed(
                { id: 'evt_2', type: 'checkout.session.completed', data: { object: { metadata: { orgId, plan: 'enterprise' }, subscription: 'sub_x' } } },
                'whsec_attacker',
            );
            await expect(billing.handleWebhook(rawBody, signature)).rejects.toThrow(BadRequestException);
            expect((await prisma.organization.findUnique({ where: { id: orgId } })).plan).toBe('free');
        });

        it('rejects a valid signature over a tampered body', async () => {
            const { signature } = signed({
                id: 'evt_3',
                type: 'checkout.session.completed',
                data: { object: { metadata: { orgId, plan: 'starter' }, subscription: 'sub_x' } },
            });
            const tampered = Buffer.from(
                JSON.stringify({
                    id: 'evt_3',
                    type: 'checkout.session.completed',
                    data: { object: { metadata: { orgId, plan: 'enterprise' }, subscription: 'sub_x' } },
                }),
            );
            await expect(billing.handleWebhook(tampered, signature)).rejects.toThrow(BadRequestException);
            expect((await prisma.organization.findUnique({ where: { id: orgId } })).plan).toBe('free');
        });

        it('applies a correctly signed checkout.session.completed to the org', async () => {
            const { rawBody, signature } = signed({
                id: 'evt_4',
                type: 'checkout.session.completed',
                data: { object: { metadata: { orgId, plan: 'pro' }, subscription: 'sub_pro_1' } },
            });
            await billing.handleWebhook(rawBody, signature);
            const org = await prisma.organization.findUnique({ where: { id: orgId } });
            expect(org.plan).toBe('pro');
            expect(org.stripeSubId).toBe('sub_pro_1');
            // the deployment limit is read from the owner, so it has to move with the organization
            expect(await prisma.user.findUnique({ where: { id: ownerId } })).toMatchObject({ plan: 'pro', deployLimit: 999999 });
            process.env.STRIPE_SECRET_KEY = 'sk_test_x';
            try {
                await expect(auth.upgradePlan(ownerId, 'free')).rejects.toThrow(ForbiddenException);
            } finally {
                if (stripeKey === undefined) delete process.env.STRIPE_SECRET_KEY;
                else process.env.STRIPE_SECRET_KEY = stripeKey;
            }
            expect(org.monthlyTokenBudget).toBeGreaterThan(50_000);
        });

        it('reverts to free on customer.subscription.deleted', async () => {
            const { rawBody, signature } = signed({ id: 'evt_5', type: 'customer.subscription.deleted', data: { object: { id: 'sub_pro_1' } } });
            await billing.handleWebhook(rawBody, signature);
            expect((await prisma.organization.findUnique({ where: { id: orgId } })).plan).toBe('free');
            expect(await prisma.user.findUnique({ where: { id: ownerId } })).toMatchObject({ plan: 'free', deployLimit: 10 });
        });
    });
});
