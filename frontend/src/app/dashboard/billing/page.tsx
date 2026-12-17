'use client';

import { useEffect, useState } from 'react';
import { useToast } from '@/components/Toast';
import { ErrorNote, Loading, PageHead, Panel, useData } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { tokens, usd } from '@/lib/format';

interface Plan {
    plan: 'free' | 'starter' | 'pro' | 'enterprise';
    deploysPerMonth: number;
    tokenBudget: number;
    priceUsd: number;
    priceId: string | null;
    checkout: 'stripe' | 'local' | 'disabled';
}

const NOTE: Record<Plan['plan'], string> = {
    free: 'To try it on your own repositories',
    starter: 'For a small team deploying every week',
    pro: 'No deployment limit',
    enterprise: 'Large token budget, terms agreed with you',
};

export default function BillingPage() {
    const { user, loginWithToken, updateUser } = useAuth();
    const toast = useToast();
    const plans = useData(() => api.billing.getPlans() as Promise<Plan[]>);
    const usage = useData(() => api.settings.usage());
    const tokenUsage = useData(() => api.tokenUsage());
    const [busy, setBusy] = useState<string | null>(null);

    // Stripe Checkout returns here with ?success=true
    useEffect(() => {
        const q = new URLSearchParams(window.location.search);
        if (q.get('success') === 'true') toast.success('Plan changed', q.get('plan') ?? undefined);
        if (q.get('canceled') === 'true') toast.info('Checkout canceled');
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const current = usage.data?.plan ?? user?.plan ?? 'free';
    const mode = plans.data?.[0]?.checkout ?? 'disabled';

    const choose = async (p: Plan) => {
        setBusy(p.plan);
        try {
            const returnUrl = `${window.location.origin}/dashboard/billing`;
            if (p.plan === 'free' && mode === 'stripe') {
                // a paid subscription is cancelled in Stripe, which moves the account back through its webhook
                const r = await api.billing.portal(returnUrl);
                if (r?.url) window.location.assign(r.url);
                return;
            }
            if (p.plan === 'free') {
                const r = await api.upgradePlan('free');
                if (r?.token) await loginWithToken(r.token);
                toast.success('Moved to the free plan');
            } else {
                const r = await api.billing.checkout(p.plan, returnUrl);
                if (r?.url && !r.upgraded) {
                    window.location.assign(r.url);
                    return;
                }
                // development mode: the plan changed directly
                updateUser(await api.getMe());
                toast.success('Plan changed', p.plan);
            }
            usage.reload();
            tokenUsage.reload();
        } catch (e: any) {
            toast.error('The plan did not change', e.message);
        } finally {
            setBusy(null);
        }
    };

    if (plans.loading) return <Loading />;
    if (plans.error) return <ErrorNote error={plans.error} retry={plans.reload} />;

    const u = usage.data;
    const t = tokenUsage.data;
    return (
        <>
            <PageHead
                title="Plan and billing"
                lead="Plans limit how many deployments start each month and how many model tokens the agents may use. Cloud resources are not billed here: Orbitron runs nothing in your cloud account."
            />

            {mode === 'disabled' && (
                <div className="notice" style={{ marginBottom: 18 }}>
                    <div>
                        <strong>Paid plans are not available on this server.</strong> Its operator has not configured Stripe.
                    </div>
                </div>
            )}
            {mode === 'local' && (
                <div className="notice" style={{ marginBottom: 18 }}>
                    <div>
                        <strong>Development mode.</strong> Stripe is not configured, so plans switch directly without payment.
                    </div>
                </div>
            )}

            <div className="figures" style={{ marginBottom: 18 }}>
                <div className="figure">
                    <div className="figure-value" style={{ textTransform: 'capitalize' }}>
                        {current}
                    </div>
                    <div className="figure-label">Current plan</div>
                </div>
                {u && (
                    <div className="figure">
                        <div className="figure-value">
                            {u.deploysThisMonth}
                            <span className="muted" style={{ fontSize: 16 }}>
                                {' '}
                                of {u.deployLimit === -1 ? 'unlimited' : u.deployLimit}
                            </span>
                        </div>
                        <div className="figure-label">Deployments this month</div>
                    </div>
                )}
                {t && (
                    <div className="figure">
                        <div className="figure-value">
                            {tokens(t.usedTokens)}
                            <span className="muted" style={{ fontSize: 16 }}> of {tokens(t.monthlyBudgetTokens)}</span>
                        </div>
                        <div className="figure-label">Agent tokens this month, {usd(t.costUsd)}</div>
                    </div>
                )}
            </div>

            <div className="table-wrap panel">
                <table className="table">
                    <thead>
                        <tr>
                            <th>Plan</th>
                            <th className="right">Deployments a month</th>
                            <th className="right">Agent tokens a month</th>
                            <th className="right">Price</th>
                            <th />
                        </tr>
                    </thead>
                    <tbody>
                        {(plans.data ?? []).map((p) => {
                            const isCurrent = p.plan === current;
                            const buyable = p.plan === 'free' || mode === 'local' || (mode === 'stripe' && !!p.priceId);
                            return (
                                <tr key={p.plan} style={isCurrent ? { background: 'var(--bg-tertiary)' } : undefined}>
                                    <td>
                                        <span style={{ fontWeight: 600, textTransform: 'capitalize' }}>{p.plan}</span>
                                        <div className="small muted">{NOTE[p.plan]}</div>
                                    </td>
                                    <td className="right num">{p.deploysPerMonth === -1 ? 'Unlimited' : p.deploysPerMonth}</td>
                                    <td className="right num">{tokens(p.tokenBudget)}</td>
                                    <td className="right num">{p.plan === 'enterprise' ? 'Agreed' : p.priceUsd ? `${usd(p.priceUsd, 0)} a month` : 'Free'}</td>
                                    <td className="right">
                                        {isCurrent ? (
                                            <span className="stamp real">current</span>
                                        ) : buyable ? (
                                            <button className="btn-ghost btn-sm" onClick={() => choose(p)} disabled={!!busy}>
                                                {busy === p.plan ? 'Working' : p.plan === 'free' ? 'Move to free' : mode === 'stripe' ? 'Subscribe' : 'Switch'}
                                            </button>
                                        ) : (
                                            <span className="small muted">not offered</span>
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>

            {mode === 'stripe' && (
                <div style={{ marginTop: 18 }}>
                    <Panel title="Invoices and payment method">
                        <p className="small secondary" style={{ marginBottom: 12 }}>
                            Invoices, receipts and the card on file are managed in Stripe&apos;s customer portal.
                        </p>
                        <button
                            className="btn-ghost"
                            onClick={async () => {
                                try {
                                    const r = await api.billing.portal(`${window.location.origin}/dashboard/billing`);
                                    if (r?.url) window.location.assign(r.url);
                                } catch (e: any) {
                                    toast.error('Could not open the portal', e.message);
                                }
                            }}
                        >
                            Open the billing portal
                        </button>
                    </Panel>
                </div>
            )}
        </>
    );
}
