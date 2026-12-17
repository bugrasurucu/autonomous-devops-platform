'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@/components/Icon';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { useToast } from '@/components/Toast';

interface Plan {
    plan: string;
    deploymentsPerMonth: number;
    tokenBudget: number;
    priceUsd: number;
    priceId: string | null;
}

const PLAN_META: Record<string, {
    label: string; color: string; emoji: React.ReactNode;
    gradient: string; tagline: string; popular?: boolean;
    features: string[];
}> = {
    free: {
        label: 'Free', color: '#6e7680', emoji: <Icon name="rocket" />, gradient: 'rgba(110, 118, 128,0.12)',
        tagline: 'To try Orbitron',
        features: ['3 deployments a month', '50,000 agent tokens a month'],
    },
    starter: {
        label: 'Starter', color: '#d4a24a', emoji: <Icon name="zap" />, gradient: 'rgba(212, 162, 74,0.12)',
        tagline: 'For a small team',
        features: ['20 deployments a month', '200,000 agent tokens a month'],
    },
    pro: {
        label: 'Pro', color: '#68b88a', emoji: <Icon name="star" />, gradient: 'rgba(104, 184, 138,0.12)',
        tagline: 'No deployment cap', popular: false,
        features: ['Unlimited deployments', '500,000 agent tokens a month'],
    },
    enterprise: {
        label: 'Enterprise', color: '#d9a441', emoji: <Icon name="globe" />, gradient: 'rgba(217, 164, 65,0.08)',
        tagline: 'Higher token budget, custom terms',
        features: ['Unlimited deployments', '5,000,000 agent tokens a month', 'Terms agreed with us'],
    },
};

const PLAN_ORDER = ['free', 'starter', 'pro', 'enterprise'];

const COMPARISON_ROWS = [
    ['Deployments a month', '3', '20', 'Unlimited', 'Unlimited'],
    ['Agent token budget', '50,000', '200,000', '500,000', '5,000,000'],
];

export default function BillingPage() {
    const { user } = useAuth();
    const { success, error: toastError } = useToast();
    const [plans, setPlans] = useState<Plan[]>([]);
    const [currentPlan, setCurrentPlan] = useState<string>('free');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [checkoutLoading, setCheckoutLoading] = useState<string | null>(null);
    const [billingInterval, setBillingInterval] = useState<'monthly' | 'annual'>('monthly');
    const [usage, setUsage] = useState<any>(null);
    const [invoices, setInvoices] = useState<any[]>([]);

    useEffect(() => {
        Promise.all([
            api.billing.getPlans(),
            api.tenant.getMe(),
            api.cost.getUsage().catch(() => null),
            api.billing.getInvoices().catch(() => null),
        ]).then(([plansData, orgData, usageData, invoicesData]: [any, any, any, any]) => {
            setPlans(plansData ?? []);
            setCurrentPlan(orgData?.plan ?? 'free');
            setUsage(usageData);
            if (invoicesData?.invoices) setInvoices(invoicesData.invoices);
        }).catch((e: any) => {
            setError(e?.message ?? 'Failed to load billing data');
        }).finally(() => setLoading(false));
    }, []);

    async function handleUpgrade(planKey: string) {
        setCheckoutLoading(planKey);
        try {
            const res: any = await api.billing.checkout(planKey, window.location.origin + '/dashboard/billing');
            if (res?.upgraded) {
                success('Plan Updated!', `You're now on the ${PLAN_META[planKey]?.label} plan.`);
                setCurrentPlan(planKey);
            } else if (res?.url) {
                window.location.href = res.url;
            } else {
                success('Plan Updated!', `You're now on the ${PLAN_META[planKey]?.label} plan.`);
                setCurrentPlan(planKey);
            }
        } catch (err: any) {
            toastError('Upgrade Failed', err?.message ?? 'Failed to start checkout');
        } finally {
            setCheckoutLoading(null);
        }
    }

    async function handlePortal() {
        try {
            const res: any = await api.billing.portal(window.location.origin + '/dashboard/billing');
            if (res?.url) window.location.href = res.url;
        } catch {
            toastError('Error', 'Failed to open billing portal');
        }
    }

    const getPrice = (plan: Plan) => {
        if (plan.plan === 'enterprise') return { display: 'Custom', period: '' };
        if (plan.priceUsd === 0) return { display: '$0', period: '/mo' };
        const monthly = plan.priceUsd;
        const annual = Math.round(monthly * 10); // 2 months free
        return billingInterval === 'annual'
            ? { display: `$${annual}`, period: '/yr', save: `Save $${monthly * 2}` }
            : { display: `$${monthly}`, period: '/mo' };
    };

    if (loading) return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text-secondary)', fontSize: 13, padding: 40 }}>
            <div className="orbit-loader" /> Loading billing...
        </div>
    );

    const currentMeta = PLAN_META[currentPlan] ?? PLAN_META.free;
    const deploysUsed = usage?.usage?.deploys?.used ?? usage?.deploysThisMonth ?? 0;
    const currentPlanData = plans.find(p => p.plan === currentPlan);
    const deployLimit = currentPlanData?.deploymentsPerMonth ?? 3;
    const deployPct = deployLimit === -1 ? 0 : Math.min(100, (deploysUsed / deployLimit) * 100);
    const tokenBudget = currentPlanData?.tokenBudget ?? 50000;

    return (
        <div>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 24 }}>
                <div>
                    <h1 style={{ fontSize: 22, fontWeight: 700, marginBottom: 4 }}>
                        <span className="gradient-text">Billing</span> & Plans
                    </h1>
                    <p style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                        Manage your subscription, usage, and payment details
                    </p>
                </div>
                {currentPlan !== 'free' && (
                    <button onClick={handlePortal} className="btn-primary" style={{ fontSize: 12 }}>
                        <Icon name="link" /> Billing Portal
                    </button>
                )}
            </div>

            {error && (
                <div className="glass-card" style={{ padding: '12px 16px', marginBottom: 20, color: '#e06c5e', fontSize: 13, border: '1px solid rgba(224, 108, 94,0.25)' }}>
                    <Icon name="fail" /> {error} — plan data may not be fully available.
                </div>
            )}

            {/* Current plan banner */}
            <div style={{
                padding: '20px 24px', borderRadius: 14, marginBottom: 24,
                background: `${currentMeta.color}06`,
                border: `1px solid ${currentMeta.color}30`,
                display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap',
            }}>
                <div style={{ fontSize: 36 }}>{currentMeta.emoji}</div>
                <div style={{ flex: 1, minWidth: 200 }}>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 3, letterSpacing: '0.05em' }}>CURRENT PLAN</div>
                    <div style={{ fontSize: 20, fontWeight: 800, color: currentMeta.color }}>{currentMeta.label}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>{currentMeta.tagline}</div>
                </div>
                {/* Usage bars */}
                <div style={{ flex: 2, minWidth: 280, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-secondary)', marginBottom: 4 }}>
                            <span>Deployments this month</span>
                            <span style={{ color: deployPct > 80 ? '#e06c5e' : 'var(--text-secondary)' }}>
                                {deploysUsed} / {deployLimit === -1 ? '∞' : deployLimit}
                            </span>
                        </div>
                        <div style={{ height: 6, borderRadius: 3, background: 'rgba(30,41,59,0.8)' }}>
                            <div style={{
                                height: '100%', borderRadius: 3, transition: 'width 0.5s',
                                background: deployPct > 80 ? '#e06c5e' : currentMeta.color,
                                width: deployLimit === -1 ? '10%' : `${deployPct}%`,
                            }} />
                        </div>
                    </div>
                    <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-secondary)', marginBottom: 4 }}>
                            <span>Token budget</span>
                            <span>{tokenBudget.toLocaleString()} / mo</span>
                        </div>
                        <div style={{ height: 6, borderRadius: 3, background: 'rgba(30,41,59,0.8)' }}>
                            <div style={{ height: '100%', borderRadius: 3, background: currentMeta.color, width: '8%' }} />
                        </div>
                    </div>
                </div>
            </div>

            {/* Plan cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 14, marginBottom: 32 }}>
                {PLAN_ORDER.map(planKey => {
                    const planData = plans.find(p => p.plan === planKey);
                    const meta = PLAN_META[planKey];
                    if (!meta) return null;
                    const isCurrentPlan = planKey === currentPlan;
                    const isUpgrade = PLAN_ORDER.indexOf(planKey) > PLAN_ORDER.indexOf(currentPlan);
                    const pricing = planData ? getPrice(planData) : { display: '—', period: '' };

                    return (
                        <div key={planKey} style={{
                            padding: '24px 20px', borderRadius: 16, position: 'relative',
                            background: meta.popular
                                ? `${meta.gradient}`
                                : meta.gradient,
                            border: `1.5px solid ${isCurrentPlan ? meta.color : meta.popular ? meta.color + '40' : 'var(--border-color)'}`,
                            boxShadow: isCurrentPlan
                                ? `0 0 24px ${meta.color}20`
                                : meta.popular ? `0 0 32px ${meta.color}15` : 'none',
                            transition: 'transform 0.2s, box-shadow 0.2s',
                        }}>
                            {/* Badge */}
                            {isCurrentPlan && (
                                <div style={{
                                    position: 'absolute', top: -12, left: '50%', transform: 'translateX(-50%)',
                                    background: meta.color, color: '#121417', fontSize: 9, fontWeight: 800,
                                    padding: '3px 12px', borderRadius: 20, whiteSpace: 'nowrap', letterSpacing: '0.05em',
                                }}>✓ ACTIVE PLAN</div>
                            )}
                            {meta.popular && !isCurrentPlan && (
                                <div style={{
                                    position: 'absolute', top: -12, left: '50%', transform: 'translateX(-50%)',
                                    background: `#d4a24a`,
                                    color: '#121417', fontSize: 9, fontWeight: 800,
                                    padding: '3px 12px', borderRadius: 20, whiteSpace: 'nowrap', letterSpacing: '0.05em',
                                }}><Icon name="star" /> MOST POPULAR</div>
                            )}

                            <div style={{ fontSize: 28, marginBottom: 8 }}>{meta.emoji}</div>
                            <div style={{ fontSize: 14, fontWeight: 700, color: meta.color, marginBottom: 4 }}>{meta.label}</div>
                            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 16, lineHeight: 1.3 }}>{meta.tagline}</div>

                            <div style={{ marginBottom: 20 }}>
                                <span style={{ fontSize: 32, fontWeight: 900, color: '#ece9e2', letterSpacing: '-1px' }}>{pricing.display}</span>
                                <span style={{ fontSize: 12, color: 'var(--text-secondary)', marginLeft: 3 }}>{pricing.period}</span>
                                {'save' in pricing && pricing.save && (
                                    <div style={{ fontSize: 10, color: meta.color, fontWeight: 600, marginTop: 2 }}>{pricing.save}</div>
                                )}
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: 7, marginBottom: 20 }}>
                                {meta.features.map(f => (
                                    <div key={f} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 11 }}>
                                        <span style={{ color: meta.color, fontWeight: 700, flexShrink: 0, marginTop: 1 }}>✓</span>
                                        <span style={{ color: 'var(--text-secondary)', lineHeight: 1.4 }}>{f}</span>
                                    </div>
                                ))}
                            </div>

                            {isCurrentPlan ? (
                                <div style={{
                                    padding: '9px 0', borderRadius: 8, textAlign: 'center',
                                    background: `${meta.color}15`, border: `1px solid ${meta.color}30`,
                                    fontSize: 12, fontWeight: 700, color: meta.color,
                                }}>Current Plan</div>
                            ) : planKey === 'enterprise' ? (
                                <a href="mailto:sales@orbitron.dev" style={{
                                    display: 'block', textAlign: 'center', padding: '9px 0',
                                    border: `1px solid ${meta.color}`, borderRadius: 8,
                                    color: meta.color, fontSize: 12, fontWeight: 700, textDecoration: 'none',
                                }}>Contact Sales →</a>
                            ) : isUpgrade ? (
                                <button
                                    onClick={() => handleUpgrade(planKey)}
                                    disabled={checkoutLoading === planKey}
                                    style={{
                                        width: '100%', padding: '10px 0',
                                        background: meta.popular
                                            ? `${meta.color}`
                                            : `${meta.color}20`,
                                        border: `1px solid ${meta.color}60`,
                                        borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                                        color: meta.popular ? '#121417' : meta.color,
                                        opacity: checkoutLoading === planKey ? 0.7 : 1,
                                        transition: 'all 0.2s',
                                    }}
                                >
                                    {checkoutLoading === planKey ? 'Redirecting...' : `Upgrade to ${meta.label} →`}
                                </button>
                            ) : (
                                <div style={{
                                    padding: '9px 0', borderRadius: 8, textAlign: 'center',
                                    background: 'rgba(30,41,59,0.4)', border: '1px solid var(--border-color)',
                                    fontSize: 12, color: 'var(--text-secondary)',
                                }}>Downgrade</div>
                            )}
                        </div>
                    );
                })}
            </div>

            {/* Feature comparison table */}
            <div className="glass-card" style={{ overflow: 'hidden', marginBottom: 20 }}>
                <div style={{
                    padding: '14px 20px', borderBottom: '1px solid var(--border-color)',
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                }}>
                    <span style={{ fontSize: 14, fontWeight: 700 }}><Icon name="chart" /> Plan Comparison</span>
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>All features compared</span>
                </div>
                <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, minWidth: 600 }}>
                        <thead>
                            <tr style={{ borderBottom: '1px solid var(--border-color)' }}>
                                <th style={{ padding: '10px 20px', textAlign: 'left', color: 'var(--text-secondary)', fontWeight: 500, width: '30%' }}>Feature</th>
                                {PLAN_ORDER.map(p => {
                                    const meta = PLAN_META[p];
                                    return (
                                        <th key={p} style={{
                                            padding: '10px 16px', textAlign: 'center',
                                            color: meta.color, fontWeight: 700,
                                            background: p === currentPlan ? `${meta.color}08` : 'transparent',
                                        }}>
                                            {meta.emoji} {meta.label}
                                            {p === currentPlan && <div style={{ fontSize: 9, fontWeight: 400, opacity: 0.7 }}>← current</div>}
                                        </th>
                                    );
                                })}
                            </tr>
                        </thead>
                        <tbody>
                            {COMPARISON_ROWS.map(([feature, ...values]) => (
                                <tr key={feature} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                                    <td style={{ padding: '10px 20px', color: 'var(--text-secondary)' }}>{feature}</td>
                                    {values.map((v, i) => {
                                        const planKey = PLAN_ORDER[i];
                                        const meta = PLAN_META[planKey];
                                        const isCurrent = planKey === currentPlan;
                                        const isCheck = v === '✓' || v.startsWith('✓');
                                        const isCross = v === '✕';
                                        return (
                                            <td key={i} style={{
                                                padding: '10px 16px', textAlign: 'center',
                                                color: isCross ? '#3b424a' : isCheck ? '#68b88a' : isCurrent ? meta.color : 'var(--text-primary)',
                                                fontWeight: isCheck ? 700 : 400,
                                                background: isCurrent ? `${meta.color}05` : 'transparent',
                                            }}>{v}</td>
                                        );
                                    })}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Invoice History (Faz 7 — H4) */}
            <div className="glass-card" style={{ overflow: 'hidden', marginBottom: 20 }}>
                <div style={{
                    padding: '14px 20px', borderBottom: '1px solid var(--border-color)',
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                }}>
                    <span style={{ fontSize: 14, fontWeight: 700 }}>🧾 Invoice History & Billing Ledger</span>
                    <span style={{ fontSize: 11, color: '#68b88a', fontFamily: 'JetBrains Mono, monospace' }}>
                        ✓ DB-Synced Plan Entitlements ({currentMeta.label})
                    </span>
                </div>
                <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                        <thead>
                            <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 11 }}>
                                <th style={{ padding: '10px 20px', textAlign: 'left' }}>INVOICE #</th>
                                <th style={{ padding: '10px 16px', textAlign: 'left' }}>DESCRIPTION</th>
                                <th style={{ padding: '10px 16px', textAlign: 'left' }}>BILLING PERIOD</th>
                                <th style={{ padding: '10px 16px', textAlign: 'right' }}>AMOUNT</th>
                                <th style={{ padding: '10px 20px', textAlign: 'right' }}>STATUS</th>
                            </tr>
                        </thead>
                        <tbody>
                            {invoices.length === 0 ? (
                                <tr>
                                    <td colSpan={5} style={{ padding: '16px 20px', color: 'var(--text-secondary)', fontSize: 12, textAlign: 'center' }}>
                                        No Stripe invoices recorded yet — running on local/self-hosted plan ledger ({currentMeta.label}).
                                    </td>
                                </tr>
                            ) : (
                                invoices.map((inv: any) => (
                                    <tr key={inv.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                                        <td style={{ padding: '10px 20px', fontFamily: 'JetBrains Mono, monospace', fontWeight: 700, color: '#d4a24a' }}>
                                            {inv.number}
                                        </td>
                                        <td style={{ padding: '10px 16px', color: 'var(--text-primary)' }}>
                                            {inv.description || `Orbitron ${currentMeta.label} Subscription`}
                                        </td>
                                        <td style={{ padding: '10px 16px', color: 'var(--text-secondary)', fontSize: 11 }}>
                                            {inv.periodStart ? new Date(inv.periodStart).toLocaleDateString() : '—'} → {inv.periodEnd ? new Date(inv.periodEnd).toLocaleDateString() : '—'}
                                        </td>
                                        <td style={{ padding: '10px 16px', textAlign: 'right', fontFamily: 'JetBrains Mono, monospace', fontWeight: 700 }}>
                                            ${Number(inv.amountUsd || 0).toFixed(2)} {inv.currency || 'USD'}
                                        </td>
                                        <td style={{ padding: '10px 20px', textAlign: 'right' }}>
                                            <span style={{
                                                fontSize: 10, padding: '2px 8px', borderRadius: 6, fontWeight: 700,
                                                background: 'rgba(104, 184, 138,0.12)', color: '#68b88a', border: '1px solid rgba(104, 184, 138,0.3)',
                                                textTransform: 'uppercase',
                                            }}>
                                                {inv.status || 'PAID'}
                                            </span>
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* FAQ / Info bar */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
                {[
                    { icon: '💳', title: 'Secure Payments', desc: 'Stripe-powered checkout. No card stored on our servers.' },
                    { icon: <Icon name="refresh" />, title: 'Cancel Anytime', desc: 'Downgrade or cancel your plan with zero friction.' },
                    { icon: '', title: 'Questions?', desc: 'Email sales@orbitron.dev for enterprise quotes.' },
                ].map(item => (
                    <div key={item.title} className="glass-card" style={{ padding: '16px 18px', display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                        <span style={{ fontSize: 22, flexShrink: 0 }}>{item.icon}</span>
                        <div>
                            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>{item.title}</div>
                            <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.5 }}>{item.desc}</div>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
