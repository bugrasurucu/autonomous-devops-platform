import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';

process.env.STRIPE_PRICE_STARTER = 'price_starter';
process.env.STRIPE_PRICE_PRO = 'price_pro';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { BillingService } = require('./billing.service') as typeof import('./billing.service');

const RETURN = 'https://app.test/dashboard/billing';

function setup({ org = {}, stripe = true, secret = 'whsec_x' }: { org?: Record<string, unknown> | null; stripe?: boolean; secret?: string } = {}) {
    const row = org && { id: 'o1', name: 'Acme', plan: 'free', monthlyTokenBudget: 1, stripeCustomerId: null, stripeSubId: null, ...org };
    const prisma = {
        organization: {
            findUnique: jest.fn(() => Promise.resolve(row)),
            findFirst: jest.fn((_args: any) => Promise.resolve(row)),
            update: jest.fn((_args: any) => Promise.resolve(row)),
        },
    };
    const tenants = { updatePlan: jest.fn(() => Promise.resolve(row)) };
    const config = { get: (k: string) => ({ FRONTEND_URL: 'https://app.test', STRIPE_WEBHOOK_SECRET: secret })[k] };
    const svc = new BillingService(config as any, prisma as any, tenants as any);
    const client = {
        customers: { create: jest.fn(() => Promise.resolve({ id: 'cus_1' })) },
        checkout: { sessions: { create: jest.fn((_args: any) => Promise.resolve({ id: 'cs_1', url: 'https://stripe.test/pay' })) } },
        billingPortal: { sessions: { create: jest.fn((_args: any) => Promise.resolve({ url: 'https://stripe.test/portal' })) } },
        invoices: { list: jest.fn((_args: any): Promise<any> => Promise.resolve({ data: [] })) },
        webhooks: { constructEvent: jest.fn((body: Buffer) => JSON.parse(body.toString())) },
    };
    if (stripe) (svc as any).stripe = client;
    const event = (type: string, object: unknown) => svc.handleWebhook(Buffer.from(JSON.stringify({ type, data: { object } })), 'sig');
    return { svc, prisma, tenants, client, event };
}

describe('BillingService', () => {
    const env = { ...process.env };
    afterEach(() => {
        process.env = { ...env };
    });

    describe('checkout', () => {
        it('creates the customer once and opens a subscription for the plan', async () => {
            const { svc, client, prisma } = setup();
            await expect(svc.createCheckoutSession('o1', 'pro', RETURN)).resolves.toEqual({ url: 'https://stripe.test/pay', sessionId: 'cs_1' });
            expect(prisma.organization.update).toHaveBeenCalledWith({ where: { id: 'o1' }, data: { stripeCustomerId: 'cus_1' } });
            expect(client.checkout.sessions.create).toHaveBeenCalledWith(
                expect.objectContaining({ customer: 'cus_1', line_items: [{ price: 'price_pro', quantity: 1 }], metadata: { orgId: 'o1', plan: 'pro' } }),
            );
        });

        it('sends a subscriber to the portal instead of starting a second subscription', async () => {
            const { svc, client } = setup({ org: { plan: 'starter', stripeCustomerId: 'cus_1', stripeSubId: 'sub_1' } });
            await expect(svc.createCheckoutSession('o1', 'pro', RETURN)).resolves.toEqual({ url: 'https://stripe.test/portal' });
            expect(client.checkout.sessions.create).not.toHaveBeenCalled();
        });

        it.each(['https://evil.test/x', 'https://app.test.evil.test/', 'javascript:alert(1)', 'nonsense'])('never returns to %s', async (url) => {
            const { svc, client } = setup();
            await svc.createCheckoutSession('o1', 'pro', url);
            expect(client.checkout.sessions.create.mock.calls[0][0].success_url).toBe(`${RETURN}?success=true&plan=pro`);
        });

        it.each(['free', 'platinum', 'constructor', undefined])('refuses the plan %s', async (plan) => {
            await expect(setup().svc.createCheckoutSession('o1', plan as any, RETURN)).rejects.toThrow(BadRequestException);
        });

        it('refuses a plan with no price', async () => {
            await expect(setup().svc.createCheckoutSession('o1', 'enterprise', RETURN)).rejects.toThrow(/No price configured/);
        });

        it('without Stripe, switches the plan in development and never in production', async () => {
            delete process.env.ALLOW_SELF_SERVICE_PLAN_CHANGE;
            const { svc, tenants } = setup({ stripe: false });
            await expect(svc.createCheckoutSession('o1', 'pro', RETURN)).resolves.toMatchObject({ upgraded: true });
            expect(tenants.updatePlan).toHaveBeenCalledTimes(1);
            process.env.NODE_ENV = 'production';
            expect(svc.checkoutMode()).toBe('disabled');
            await expect(svc.createCheckoutSession('o1', 'pro', RETURN)).rejects.toThrow(/not configured/);
            expect(tenants.updatePlan).toHaveBeenCalledTimes(1);
        });
    });

    describe('invoices', () => {
        it('reports the amounts Stripe has', async () => {
            const { svc, client } = setup({ org: { stripeCustomerId: 'cus_1' } });
            client.invoices.list.mockResolvedValue({
                data: [{ id: 'in_1', amount_paid: 2900, currency: 'usd', status: null, period_start: 0, period_end: 60 }],
            });
            const { invoices, source } = await svc.getInvoices('o1');
            expect(source).toBe('stripe-live');
            expect(invoices[0]).toMatchObject({ number: 'in_1', amountUsd: 29, currency: 'USD', status: 'unknown' });
        });

        it.each([true, false])('makes none up (Stripe configured: %s)', async (stripe) => {
            await expect(setup({ stripe }).svc.getInvoices('o1')).resolves.toMatchObject({ invoices: [] });
        });
    });

    describe('webhook', () => {
        it('asks Stripe to retry while the secret is missing', async () => {
            const { event, tenants } = setup({ secret: '' });
            await expect(event('checkout.session.completed', { metadata: { orgId: 'o1', plan: 'pro' } })).rejects.toThrow(ServiceUnavailableException);
            expect(tenants.updatePlan).not.toHaveBeenCalled();
        });

        it('applies a paid checkout', async () => {
            const { event, tenants, prisma } = setup();
            await event('checkout.session.completed', { metadata: { orgId: 'o1', plan: 'pro' }, subscription: 'sub_1' });
            expect(tenants.updatePlan).toHaveBeenCalledWith('o1', 'pro');
            expect(prisma.organization.update).toHaveBeenCalledWith({ where: { id: 'o1' }, data: { stripeSubId: 'sub_1' } });
        });

        it('follows a plan change made in the portal, and ignores unknown prices', async () => {
            const { event, tenants } = setup({ org: { plan: 'starter', stripeSubId: 'sub_1' } });
            const sub = (price: string) => ({ id: 'sub_1', items: { data: [{ price: { id: price } }] } });
            await event('customer.subscription.updated', sub('price_other'));
            await event('customer.subscription.updated', sub('price_starter'));
            expect(tenants.updatePlan).not.toHaveBeenCalled();
            await event('customer.subscription.updated', sub('price_pro'));
            expect(tenants.updatePlan).toHaveBeenCalledWith('o1', 'pro');
        });

        it('a cancelled subscription returns to free and can be bought again', async () => {
            const { event, tenants, prisma } = setup({ org: { plan: 'pro', stripeSubId: 'sub_1' } });
            await event('customer.subscription.deleted', { id: 'sub_1' });
            expect(tenants.updatePlan).toHaveBeenCalledWith('o1', 'free');
            expect(prisma.organization.update).toHaveBeenCalledWith({ where: { id: 'o1' }, data: { stripeSubId: null } });
        });
    });
});
