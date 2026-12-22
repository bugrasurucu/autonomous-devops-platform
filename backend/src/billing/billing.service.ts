import { PLANS } from '../common/plans';
import { Injectable, Logger, BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { TenantsService } from '../tenants/tenants.service';
import { Plan } from '../generated/prisma/client';

// Stripe price ids come from the environment; a plan without one cannot be bought
const PRICE_IDS: Partial<Record<Plan, string | undefined>> = {
    starter: process.env.STRIPE_PRICE_STARTER || undefined,
    pro: process.env.STRIPE_PRICE_PRO || undefined,
    enterprise: process.env.STRIPE_PRICE_ENTERPRISE || undefined,
};

const PLAN_LIMITS = PLANS;

@Injectable()
export class BillingService {
    private readonly logger = new Logger(BillingService.name);
    private stripe: any = null;

    constructor(
        private config: ConfigService,
        private prisma: PrismaService,
        private tenants: TenantsService,
    ) {
        const stripeKey = this.config.get<string>('STRIPE_SECRET_KEY');
        if (stripeKey) {
            try {
                // Dynamic import to avoid hard dependency crash when not installed
                // Install with: npm install stripe
                // eslint-disable-next-line @typescript-eslint/no-require-imports
                const Stripe = require('stripe');
                this.stripe = new Stripe(stripeKey);
                this.logger.log('Stripe initialized');
            } catch {
                this.logger.warn('stripe package not installed — billing disabled');
            }
        } else {
            this.logger.warn('STRIPE_SECRET_KEY not set — billing disabled');
        }
    }

    getPlans() {
        const checkout = this.checkoutMode();
        return Object.entries(PLAN_LIMITS).map(([plan, limits]) => ({
            plan,
            ...limits,
            priceId: PRICE_IDS[plan as Plan] ?? null,
            checkout,
        }));
    }

    /** stripe: paid plans go through Stripe Checkout; local: plans switch directly (development); disabled: no paid plans. */
    checkoutMode(): 'stripe' | 'local' | 'disabled' {
        if (this.stripe) return 'stripe';
        return this.selfServiceAllowed() ? 'local' : 'disabled';
    }

    private selfServiceAllowed() {
        return (
            process.env.ALLOW_SELF_SERVICE_PLAN_CHANGE === 'true' ||
            (process.env.NODE_ENV !== 'production' && process.env.ALLOW_SELF_SERVICE_PLAN_CHANGE !== 'false')
        );
    }

    /**
     * The organization's invoices from Stripe. Without Stripe there are none, and none are made up.
     */
    async getInvoices(orgId: string) {
        const org = await this.prisma.organization.findUnique({ where: { id: orgId } });
        if (!org) throw new BadRequestException('Organization not found');

        if (this.stripe && org.stripeCustomerId) {
            try {
                const stripeInvoices = await this.stripe.invoices.list({
                    customer: org.stripeCustomerId,
                    limit: 12,
                });
                return {
                    orgId: org.id,
                    orgName: org.name,
                    plan: org.plan,
                    monthlyTokenBudget: org.monthlyTokenBudget,
                    source: 'stripe-live',
                    invoices: stripeInvoices.data.map((inv: any) => ({
                        id: inv.id,
                        number: inv.number || inv.id,
                        amountUsd: (inv.amount_paid || inv.amount_due || 0) / 100,
                        currency: (inv.currency || 'usd').toUpperCase(),
                        status: inv.status || 'unknown',
                        periodStart: new Date((inv.period_start || Date.now() / 1000) * 1000).toISOString(),
                        periodEnd: new Date((inv.period_end || Date.now() / 1000) * 1000).toISOString(),
                        pdfUrl: inv.invoice_pdf || inv.hosted_invoice_url || null,
                    })),
                };
            } catch (err) {
                this.logger.warn(`Failed to fetch Stripe invoices: ${err}`);
            }
        }

        // No payment provider configured: there are no real invoices. Never fabricate "paid" records.
        return {
            orgId: org.id,
            orgName: org.name,
            plan: org.plan,
            monthlyTokenBudget: org.monthlyTokenBudget,
            entitlements: PLAN_LIMITS[org.plan] ?? PLAN_LIMITS.free,
            source: this.stripe ? 'stripe-no-customer' : 'billing-disabled',
            invoices: [],
        };
    }

    /** Prevents open-redirects: return URLs must point at our own frontend origin. */
    private safeReturnUrl(returnUrl: string): string {
        const frontend = this.config.get<string>('FRONTEND_URL') || 'http://localhost:3000';
        const fallback = `${frontend.replace(/\/$/, '')}/dashboard/billing`;
        try {
            const target = new URL(returnUrl);
            const allowed = new URL(frontend);
            return target.origin === allowed.origin ? `${target.origin}${target.pathname}` : fallback;
        } catch {
            return fallback;
        }
    }

    async createCheckoutSession(orgId: string, plan: Plan, returnUrl: string) {
        returnUrl = this.safeReturnUrl(returnUrl);
        if (!Object.hasOwn(PLAN_LIMITS, plan ?? '')) throw new BadRequestException(`Plan must be one of ${Object.keys(PLAN_LIMITS).join(', ')}`);
        if (plan === 'free') throw new BadRequestException('Free plan has no checkout');

        const org = await this.prisma.organization.findUnique({ where: { id: orgId } });
        if (!org) throw new BadRequestException('Organization not found');

        // If Stripe is not configured in local/self-hosted mode, perform direct plan upgrade —
        // but only when explicitly allowed (never silently grant paid plans in production).
        if (!this.stripe) {
            if (!this.selfServiceAllowed()) {
                throw new BadRequestException('Billing is not configured (STRIPE_SECRET_KEY missing). Paid plans are unavailable.');
            }
            await this.tenants.updatePlan(orgId, plan);
            return {
                upgraded: true,
                plan,
                url: `${returnUrl}?success=true&plan=${plan}`,
                sessionId: `local-upgrade-${Date.now()}`,
            };
        }

        // a second checkout would start a second subscription next to the first; the portal changes the one there is
        if (org.stripeSubId && org.stripeCustomerId) return this.createPortalSession(orgId, returnUrl);

        const priceId = PRICE_IDS[plan];
        if (!priceId) throw new BadRequestException(`No price configured for plan: ${plan}`);

        let customerId = org.stripeCustomerId;
        if (!customerId) {
            const customer = await this.stripe.customers.create({ metadata: { orgId } });
            customerId = customer.id;
            await this.prisma.organization.update({
                where: { id: orgId },
                data: { stripeCustomerId: customerId },
            });
        }

        const session = await this.stripe.checkout.sessions.create({
            customer: customerId,
            mode: 'subscription',
            line_items: [{ price: priceId, quantity: 1 }],
            success_url: `${returnUrl}?success=true&plan=${plan}`,
            cancel_url: `${returnUrl}?canceled=true`,
            metadata: { orgId, plan },
        });

        return { url: session.url, sessionId: session.id };
    }

    async createPortalSession(orgId: string, returnUrl: string) {
        returnUrl = this.safeReturnUrl(returnUrl);
        if (!this.stripe) throw new BadRequestException('Stripe not configured');

        const org = await this.prisma.organization.findUnique({ where: { id: orgId } });
        if (!org?.stripeCustomerId) throw new BadRequestException('No billing account found');

        const session = await this.stripe.billingPortal.sessions.create({
            customer: org.stripeCustomerId,
            return_url: returnUrl,
        });

        return { url: session.url };
    }

    async handleWebhook(rawBody: Buffer, signature: string) {
        if (!this.stripe) return;

        const webhookSecret = this.config.get<string>('STRIPE_WEBHOOK_SECRET');
        if (!webhookSecret) {
            // an error answer makes Stripe send the event again, so a payment is not lost while this is being set up
            this.logger.error('A Stripe webhook arrived but STRIPE_WEBHOOK_SECRET is not set; no plan was changed');
            throw new ServiceUnavailableException('Webhook secret is not configured');
        }

        let event: any;
        try {
            event = this.stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
        } catch (err) {
            this.logger.error('Stripe webhook signature verification failed', err);
            throw new BadRequestException('Invalid webhook signature');
        }

        switch (event.type) {
            case 'checkout.session.completed': {
                const session = event.data.object;
                const { orgId, plan } = session.metadata ?? {};
                if (orgId && plan) {
                    await this.tenants.updatePlan(orgId, plan as Plan);
                    await this.prisma.organization.update({
                        where: { id: orgId },
                        data: { stripeSubId: session.subscription },
                    });
                    this.logger.log(`Plan upgraded: org=${orgId} plan=${plan}`);
                }
                break;
            }
            case 'customer.subscription.deleted': {
                const sub = event.data.object;
                const org = await this.prisma.organization.findFirst({
                    where: { stripeSubId: sub.id },
                });
                if (org) {
                    await this.tenants.updatePlan(org.id, 'free');
                    await this.prisma.organization.update({ where: { id: org.id }, data: { stripeSubId: null } });
                    this.logger.log(`Subscription cancelled — reverted to free: org=${org.id}`);
                }
                break;
            }
            case 'invoice.payment_failed': {
                const invoice = event.data.object;
                const org = await this.prisma.organization.findFirst({
                    where: { stripeCustomerId: invoice.customer },
                });
                if (org) {
                    // Send notification to user about payment failure
                    this.logger.warn(`Payment failed for org=${org.id}. Customer=${invoice.customer}`);
                    // Optionally downgrade to free immediately or wait for subscription.deleted
                }
                break;
            }
            case 'customer.subscription.updated': {
                const sub = event.data.object;
                const org = await this.prisma.organization.findFirst({
                    where: { stripeSubId: sub.id },
                });
                if (org) {
                    // Check if plan has changed in Stripe and sync it
                    // E.g., if the user upgraded/downgraded directly from Stripe Portal
                    const priceId = sub.items.data[0]?.price.id;
                    const newPlan = Object.keys(PRICE_IDS).find((key) => PRICE_IDS[key as Plan] === priceId) as Plan;

                    if (newPlan && org.plan !== newPlan) {
                        await this.tenants.updatePlan(org.id, newPlan);
                        this.logger.log(`Subscription updated via portal — synced plan to ${newPlan}: org=${org.id}`);
                    }
                }
                break;
            }
        }
    }
}
