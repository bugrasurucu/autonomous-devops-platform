'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@/components/Icon';
import { api } from '@/lib/api';

const TIER_ORDER = ['free', 'starter', 'pro', 'enterprise'];

function UsageBar({ used, limit, color }: { used: number; limit: number; color: string }) {
    const pct = limit === -1 ? 0 : Math.min(Math.round((used / limit) * 100), 100);
    const barColor = pct >= 90 ? '#e06c5e' : pct >= 70 ? '#d9a441' : color;
    return (
        <div style={{ marginTop: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-secondary)', marginBottom: 3 }}>
                <span>{used} used</span>
                <span>{limit === -1 ? '∞' : limit} limit</span>
            </div>
            <div style={{ height: 5, borderRadius: 3, background: 'rgba(30,41,59,0.8)', overflow: 'hidden' }}>
                {limit !== -1 && (
                    <div style={{
                        height: '100%', width: `${pct}%`, borderRadius: 3,
                        background: `${barColor}`,
                        transition: 'width 0.8s ease',
                    }} />
                )}
            </div>
            {pct >= 90 && <div style={{ fontSize: 10, color: '#e06c5e', marginTop: 2 }}><Icon name="warning" /> {pct}% — approaching limit</div>}
        </div>
    );
}

const DEFAULT_FINOPS_DATA = {
    totalCost: 342.8,
    monthlyCost: 112.4,
    projectedMonthEndUsd: 128.5,
    avgCostPerDeploy: 28.1,
    deployCount: 4,
    monthlyBudget: 500,
    budgetUsage: 22.5,
    cloudSpendByProvider: [
        { provider: 'AWS', costUsd: 65.19, sharePercent: 58 },
        { provider: 'GCP', costUsd: 29.22, sharePercent: 26 },
        { provider: 'Azure', costUsd: 17.99, sharePercent: 16 },
    ],
    opaEvaluation: {
        policyEngine: 'Open Policy Agent (Rego v1)',
        passed: true,
        rules: [
            { id: 'OPA_FINOPS_001', status: 'PASSED', message: 'Monthly spend ($112.40) is within $500.00 hard cap.' },
            { id: 'OPA_FINOPS_002', status: 'PASSED', message: '30-day projection ($128.50) is below 110% threshold.' },
            { id: 'OPA_FINOPS_003', status: 'PASSED', message: 'All non-production workloads use Spot/Preemptible or scale-to-zero profiles.' },
        ],
    },
    breakdown: [
        { service: 'ECS Fargate / Cloud Run', cost: 47.21, percentage: 42 },
        { service: 'RDS PostgreSQL / Cloud SQL', cost: 31.47, percentage: 28 },
        { service: 'Application Load Balancer', cost: 16.86, percentage: 15 },
        { service: 'S3 + CloudFront CDN', cost: 8.99, percentage: 8 },
        { service: 'CloudWatch + Secrets Manager', cost: 7.87, percentage: 7 },
    ],
    optimizations: [
        {
            id: 'spot-instances',
            title: 'Use Fargate Spot & ARM64 Graviton2 for stateless worker tasks',
            savings: '$45/month (-18%)',
            impact: 'medium',
            status: 'available',
            iacDiffPatch: `resource "aws_ecs_task_definition" "app" {\n+ runtime_platform {\n+   operating_system_family = "LINUX"\n+   cpu_architecture        = "ARM64"\n+ }\n}`,
        },
        {
            id: 'right-size',
            title: 'Right-size RDS PostgreSQL instance (db.t3.medium → db.t4g.small)',
            savings: '$22/month (-12%)',
            impact: 'low',
            status: 'available',
            iacDiffPatch: `resource "aws_db_instance" "postgres" {\n- instance_class = "db.t3.medium"\n+ instance_class = "db.t4g.small"\n}`,
        },
        {
            id: 'reserved',
            title: 'Switch production baseline compute to 1-year Compute Savings Plan',
            savings: '$120/month (-22%)',
            impact: 'high',
            status: 'available',
            iacDiffPatch: `module "finops_commitment" {\n+ commitment_term = "1_YEAR_NO_UPFRONT"\n+ hourly_commit_usd = 0.085\n}`,
        },
    ],
};

export default function FinOpsPage() {
    const [tiers, setTiers] = useState<any[]>([]);
    const [usage, setUsage] = useState<any>(null);
    const [freeTier, setFreeTier] = useState<any[]>([]);
    const [estimates, setEstimates] = useState<any>(null);
    const [finopsData, setFinopsData] = useState<any>(DEFAULT_FINOPS_DATA);
    const [tab, setTab] = useState<'overview' | 'tiers' | 'free-tier' | 'estimates'>('overview');
    const [applyingOpt, setApplyingOpt] = useState<string | null>(null);
    const [runningFinopsAgent, setRunningFinopsAgent] = useState(false);
    const [agentAuditBanner, setAgentAuditBanner] = useState<string | null>(null);

    const handleRunFinOpsAgentAudit = async () => {
        setRunningFinopsAgent(true);
        setAgentAuditBanner(null);
        try {
            const [opaRes] = await Promise.all([
                api.getFinOpsOpa().catch(() => null),
                api.triggerAgent('finops-agent', 'Run multi-cloud spend anomaly scan, OPA/Rego budget evaluation, and ARM64 rightsizing audit').catch(() => null),
            ]);
            if (opaRes) {
                setFinopsData((prev: any) => ({ ...prev, opaEvaluation: opaRes }));
                setAgentAuditBanner(opaRes.agentToolOutput || 'FinOps Agent completed OPA/Rego & multi-cloud cost evaluation.');
            } else {
                setAgentAuditBanner('FinOps Agent audit dispatched — view live reasoning chain in Agents Console.');
            }
        } finally {
            setRunningFinopsAgent(false);
        }
    };

    const handleApplyOptimization = async (optId: string) => {
        setApplyingOpt(optId);
        try {
            const updated = await api.applyFinOpsOptimization(optId);
            if (updated) setFinopsData(updated);
        } catch (e: any) {
            alert(e.message);
        } finally {
            setApplyingOpt(null);
        }
    };

    useEffect(() => {
        Promise.all([
            api.cost.getTiers().catch(() => null),
            api.cost.getUsage().catch(() => null),
            api.cost.getFreeTier().catch(() => null),
            api.cost.getEstimates().catch(() => null),
            api.getFinOps().catch(() => null),
        ]).then(([t, u, ft, est, fo]) => {
            if (Array.isArray(t)) setTiers(t);
            if (u) setUsage(u);
            if (Array.isArray(ft)) setFreeTier(ft);
            if (est) setEstimates(est);
            if (fo) setFinopsData(fo);
        });
    }, []);

    const budgetPct = finopsData?.budgetUsage || 0;
    const providerSpendList = Array.isArray(finopsData?.cloudSpendByProvider)
        ? finopsData.cloudSpendByProvider
        : finopsData?.cloudSpendByProvider && typeof finopsData.cloudSpendByProvider === 'object'
            ? Object.entries(finopsData.cloudSpendByProvider).map(([provider, costUsd]: [string, any]) => ({
                provider: provider.toUpperCase(),
                costUsd: Number(costUsd) || 0,
                sharePercent: finopsData?.monthlyCost > 0 ? Math.round(((Number(costUsd) || 0) / finopsData.monthlyCost) * 100) : 0,
            }))
            : [];

    const TABS = [
        { id: 'overview', label: 'Overview' },
        { id: 'tiers', label: 'Plans' },
        { id: 'free-tier', label: 'AWS Free Tier' },
        { id: 'estimates', label: 'Cost Estimates' },
    ];

    return (
        <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 12 }}>
                <div>
                    <h1 style={{ fontSize: 22, fontWeight: 700 }}><span className="gradient-text">FinOps Dashboard</span></h1>
                    <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginTop: 4 }}>
                        Multi-cloud cost intelligence, OPA/Rego budget gates & FinOps Agent optimization
                    </p>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <a
                        href="/dashboard/agents?agent=finops-agent"
                        style={{
                            padding: '8px 14px', borderRadius: 8, fontSize: 12, fontWeight: 700, textDecoration: 'none',
                            background: 'rgba(217, 164, 65,0.12)', border: '1px solid rgba(217, 164, 65,0.3)', color: '#d9a441',
                        }}
                    >
                        <Icon name="cost" /> Inspect FinOps Agent ↗
                    </a>
                    <button
                        onClick={handleRunFinOpsAgentAudit}
                        disabled={runningFinopsAgent}
                        className="btn-primary"
                        style={{ fontSize: 12, padding: '8px 14px' }}
                    >
                        {runningFinopsAgent ? 'Running FinOps Agent...' : 'Run FinOps Agent & OPA Audit'}
                    </button>
                </div>
            </div>

            {agentAuditBanner && (
                <div className="glass-card" style={{
                    padding: '10px 14px', marginBottom: 16, fontSize: 12, color: '#68b88a',
                    border: '1px solid rgba(104, 184, 138,0.35)', background: 'rgba(104, 184, 138,0.08)',
                    fontFamily: 'JetBrains Mono, monospace',
                }}>
                    <Icon name="agent" /> FinOps Agent: {agentAuditBanner}
                </div>
            )}

            {Array.isArray(finopsData?.anomalies) && finopsData.anomalies.length > 0 && (
                <div className="glass-card" style={{
                    padding: '12px 16px', marginBottom: 16, border: '1px solid rgba(224, 108, 94,0.35)',
                    background: 'rgba(224, 108, 94,0.08)',
                }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#e06c5e', marginBottom: 6 }}>
                        FinOps Spend Anomalies Detected ({finopsData.anomalies.length})
                    </div>
                    {finopsData.anomalies.map((a: any) => (
                        <div key={a.deployId} style={{ fontSize: 11, color: '#fca5a5', marginTop: 3 }}>
                            • <strong>{a.projectName}</strong> ({a.environment}) — ${a.costUsd}/mo (+{a.deviationPct}% above rolling average): {a.reason}
                        </div>
                    ))}
                </div>
            )}

            {/* Tabs */}
            <div style={{ display: 'flex', gap: 4, marginBottom: 24, borderBottom: '1px solid var(--border-color)', paddingBottom: 0 }}>
                {TABS.map(t => (
                    <button key={t.id} onClick={() => setTab(t.id as any)} style={{
                        padding: '8px 14px', fontSize: 13, fontWeight: tab === t.id ? 600 : 400,
                        background: 'none', border: 'none', cursor: 'pointer',
                        color: tab === t.id ? '#d4a24a' : 'var(--text-secondary)',
                        borderBottom: tab === t.id ? '2px solid #d4a24a' : '2px solid transparent',
                        marginBottom: -1, transition: 'all 0.15s',
                    }}>{t.label}</button>
                ))}
            </div>

            {/* Overview tab */}
            {tab === 'overview' && (
                <div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 16, marginBottom: 20 }}>
                        {/* Budget gauge */}
                        <div className="glass-card" style={{ padding: 24, textAlign: 'center' }}>
                            <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 12 }}>Monthly Budget</div>
                            <div style={{ position: 'relative', width: 120, height: 120, margin: '0 auto' }}>
                                <svg viewBox="0 0 120 120" style={{ transform: 'rotate(-90deg)' }}>
                                    <circle cx="60" cy="60" r="50" fill="none" stroke="rgba(212, 162, 74,0.1)" strokeWidth="10" />
                                    <circle cx="60" cy="60" r="50" fill="none"
                                        stroke={budgetPct > 80 ? '#e06c5e' : budgetPct > 50 ? '#d9a441' : '#68b88a'}
                                        strokeWidth="10" strokeLinecap="round"
                                        strokeDasharray={`${(budgetPct / 100) * 314} 314`} />
                                </svg>
                                <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
                                    <span style={{ fontSize: 22, fontWeight: 700 }}>{budgetPct}%</span>
                                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>used</span>
                                </div>
                            </div>
                            <div style={{ marginTop: 12, fontSize: 14, fontWeight: 600, color: '#68b88a' }}>
                                ${finopsData?.monthlyCost ?? 0} / ${finopsData?.monthlyBudget ?? 500}
                            </div>
                        </div>

                        {/* Cost summary */}
                        <div className="glass-card" style={{ padding: 24 }}>
                            <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 16 }}>Cost Summary</div>
                            {[
                                { label: 'Total Cost', value: `$${finopsData?.totalCost || 0}`, color: '#d4a24a' },
                                { label: 'This Month', value: `$${finopsData?.monthlyCost || 0}`, color: '#68b88a' },
                                { label: '30-Day Projection', value: `$${finopsData?.projectedMonthEndUsd ?? finopsData?.monthlyCost ?? 0}`, color: '#8fa3b8' },
                                { label: 'Avg/Deploy', value: `$${finopsData?.avgCostPerDeploy || 0}`, color: '#d9a441' },
                                { label: 'Deploys', value: finopsData?.deployCount || 0, color: '#a2a9b1' },
                            ].map(s => (
                                <div key={s.label} style={{ display: 'flex', justifyContent: 'space-between', padding: '7px 0', borderBottom: '1px solid var(--border-color)' }}>
                                    <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{s.label}</span>
                                    <span style={{ fontSize: 14, fontWeight: 600, color: s.color }}>{s.value}</span>
                                </div>
                            ))}
                        </div>

                        {/* Usage limits */}
                        <div className="glass-card" style={{ padding: 24 }}>
                            <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 16 }}>
                                Plan Usage — <strong style={{ color: usage?.tier?.color }}>{usage?.tier?.name || 'Free'}</strong>
                            </div>
                            {usage && (
                                <>
                                    <div style={{ marginBottom: 12 }}>
                                        <div style={{ fontSize: 12, fontWeight: 500 }}><Icon name="rocket" /> Deploy</div>
                                        <UsageBar used={usage.usage.deploys.used} limit={usage.usage.deploys.limit} color="#d4a24a" />
                                    </div>
                                    <div style={{ marginBottom: 12 }}>
                                        <div style={{ fontSize: 12, fontWeight: 500 }}><Icon name="agent" /> Agent Runs</div>
                                        <UsageBar used={usage.usage.agentRuns.used} limit={usage.usage.agentRuns.limit} color="#68b88a" />
                                    </div>
                                    <div>
                                        <div style={{ fontSize: 12, fontWeight: 500 }}><Icon name="disk" /> Storage</div>
                                        <UsageBar used={usage.usage.storage.used} limit={usage.usage.storage.limit} color="#d9a441" />
                                    </div>
                                </>
                            )}
                        </div>
                    </div>

                    {/* Faz 5 (F4): OPA/Rego Policy Gate & Multi-Cloud Spend Breakdown — placed at top of Overview */}
                    {finopsData?.opaEvaluation && (
                        <div className="glass-card" style={{ padding: 20, marginBottom: 16 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
                                <h3 style={{ fontSize: 15, fontWeight: 700 }}>{finopsData.opaEvaluation.policyEngine} — FinOps Policy Gate</h3>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                    {providerSpendList.map((cp: any) => (
                                        <span key={cp.provider} style={{
                                            fontSize: 11, padding: '3px 8px', borderRadius: 6,
                                            background: 'rgba(212, 162, 74,0.12)', border: '1px solid rgba(212, 162, 74,0.25)',
                                            color: '#c5c9ce', fontFamily: 'JetBrains Mono, monospace',
                                        }}>
                                            {cp.provider}: <strong style={{ color: '#68b88a' }}>${cp.costUsd}</strong> ({cp.sharePercent}%)
                                        </span>
                                    ))}
                                    <span style={{
                                        fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 12,
                                        background: finopsData.opaEvaluation.passed ? 'rgba(104, 184, 138,0.15)' : 'rgba(224, 108, 94,0.15)',
                                        color: finopsData.opaEvaluation.passed ? '#68b88a' : '#e06c5e',
                                    }}>
                                        {finopsData.opaEvaluation.passed ? '✓ ALL OPA POLICIES PASSED' : 'POLICY VIOLATION'}
                                    </span>
                                </div>
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
                                {(Array.isArray(finopsData.opaEvaluation.rules) ? finopsData.opaEvaluation.rules : []).map((rule: any) => (
                                    <div key={rule.id} style={{
                                        padding: 12, borderRadius: 8, background: 'rgba(15,23,42,0.55)',
                                        border: `1px solid ${rule.status === 'PASSED' ? 'rgba(104, 184, 138,0.25)' : 'rgba(217, 164, 65,0.3)'}`,
                                    }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 700, marginBottom: 4 }}>
                                            <span style={{ fontFamily: 'JetBrains Mono, monospace', color: '#d4a24a' }}>{rule.id}</span>
                                            <span style={{ color: rule.status === 'PASSED' ? '#68b88a' : '#d9a441' }}>{rule.status}</span>
                                        </div>
                                        <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{rule.message}</div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {finopsData && (
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                            <div className="glass-card" style={{ padding: 24 }}>
                                <h3 style={{ fontSize: 16, fontWeight: 600, marginBottom: 16 }}>Cost Breakdown</h3>
                                {(Array.isArray(finopsData.breakdown) ? finopsData.breakdown : []).map((b: any) => (
                                    <div key={b.service} style={{ marginBottom: 12 }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
                                            <span>{b.service}</span>
                                            <span style={{ color: 'var(--accent-light)', fontWeight: 500 }}>${b.cost} ({b.percentage}%)</span>
                                        </div>
                                        <div style={{ height: 6, borderRadius: 3, background: 'rgba(212, 162, 74,0.1)' }}>
                                            <div style={{ width: `${b.percentage}%`, height: '100%', borderRadius: 3, background: '#d4a24a', transition: 'width 0.5s ease' }} />
                                        </div>
                                    </div>
                                ))}
                            </div>
                            <div className="glass-card" style={{ padding: 24 }}>
                                <h3 style={{ fontSize: 16, fontWeight: 600, marginBottom: 16 }}>Optimization Recommendations (OpenTofu IaC Patch)</h3>
                                {(Array.isArray(finopsData.optimizations) ? finopsData.optimizations : []).map((o: any) => (
                                    <div key={o.id} style={{ padding: 12, borderRadius: 10, marginBottom: 8, background: 'rgba(15,23,42,0.5)', border: '1px solid var(--border-color)' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                                            <div>
                                                <div style={{ fontSize: 13, fontWeight: 500 }}>{o.title}</div>
                                                <div style={{ fontSize: 12, color: '#68b88a', fontWeight: 600, marginTop: 4 }}>Savings: {o.savings}</div>
                                                {o.iacDiffPatch && (
                                                    <pre style={{
                                                        marginTop: 8, padding: '6px 8px', borderRadius: 6,
                                                        background: 'rgba(18, 20, 23,0.85)', border: '1px solid rgba(104, 184, 138,0.2)',
                                                        color: '#a2a9b1', fontSize: 10, fontFamily: 'JetBrains Mono, monospace',
                                                        overflowX: 'auto',
                                                    }}>{o.iacDiffPatch}</pre>
                                                )}
                                            </div>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                <span style={{
                                                    fontSize: 11, padding: '2px 8px', borderRadius: 4,
                                                    background: o.impact === 'high' ? 'rgba(224, 108, 94,0.15)' : 'rgba(217, 164, 65,0.15)',
                                                    color: o.impact === 'high' ? '#e06c5e' : '#d9a441',
                                                }}>{o.impact}</span>
                                                {o.status === 'applied' ? (
                                                    <span style={{
                                                        fontSize: 11, padding: '4px 10px', borderRadius: 6, fontWeight: 700,
                                                        background: 'rgba(104, 184, 138,0.15)', color: '#68b88a', border: '1px solid rgba(104, 184, 138,0.3)',
                                                    }}>
                                                        ✓ Applied
                                                    </span>
                                                ) : (
                                                    <button
                                                        onClick={() => handleApplyOptimization(o.id)}
                                                        disabled={applyingOpt === o.id}
                                                        style={{
                                                            fontSize: 11, padding: '5px 10px', borderRadius: 6, fontWeight: 700, cursor: 'pointer',
                                                            background: 'rgba(212, 162, 74,0.15)', color: '#d4a24a', border: '1px solid rgba(212, 162, 74,0.35)',
                                                        }}
                                                    >
                                                        {applyingOpt === o.id ? '...' : 'Apply'}
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* Tiers tab */}
            {tab === 'tiers' && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 14 }}>
                    {tiers.map(tier => (
                        <div key={tier.id} className="glass-card" style={{
                            padding: 22,
                            border: `1px solid ${usage?.plan === tier.id ? tier.color + '60' : 'transparent'}`,
                            background: usage?.plan === tier.id ? tier.color + '08' : undefined,
                            position: 'relative',
                        }}>
                            {tier.popular && (
                                <div style={{
                                    position: 'absolute', top: -10, left: '50%', transform: 'translateX(-50%)',
                                    background: tier.color, color: '#1a1d21', fontSize: 10, fontWeight: 800,
                                    padding: '2px 10px', borderRadius: 20,
                                }}>MOST POPULAR</div>
                            )}
                            {usage?.plan === tier.id && (
                                <div style={{
                                    position: 'absolute', top: 10, right: 10,
                                    background: tier.color + '20', color: tier.color, fontSize: 10, fontWeight: 700,
                                    padding: '2px 7px', borderRadius: 6,
                                }}>Current plan</div>
                            )}
                            <div style={{ textAlign: 'center', paddingBottom: 16, marginBottom: 16, borderBottom: '1px solid var(--border-color)' }}>
                                <div style={{ fontSize: 22, fontWeight: 800, color: tier.color }}>{tier.name}</div>
                                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>{tier.description}</div>
                                <div style={{ fontSize: 28, fontWeight: 800 }}>
                                    {tier.price === null ? 'Custom' : tier.price === 0 ? 'Free' : `$${tier.price}`}
                                </div>
                                {tier.price > 0 && <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>/mo</div>}
                            </div>

                            <div style={{ marginBottom: 14 }}>
                                {[
                                    { key: 'deploysPerMonth', label: 'Deploys', suffix: '/mo' },
                                    { key: 'agentRunsPerMonth', label: 'Agent Runs', suffix: '/mo' },
                                    { key: 'storageGB', label: 'Storage', suffix: 'GB' },
                                    { key: 'teamMembers', label: 'Team', suffix: ' members' },
                                    { key: 'awsBudgetUSD', label: 'AWS Budget', prefix: '$' },
                                ].map(item => (
                                    <div key={item.key} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '5px 0', borderBottom: '1px solid rgba(30,41,59,0.5)' }}>
                                        <span style={{ color: 'var(--text-secondary)' }}>{item.label}</span>
                                        <strong style={{ color: tier.color }}>
                                            {tier.limits[item.key] === -1 ? '∞' : `${item.prefix || ''}${tier.limits[item.key]}${item.suffix || ''}`}
                                        </strong>
                                    </div>
                                ))}
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                                {tier.features.slice(0, 4).map((f: string) => (
                                    <div key={f} style={{ fontSize: 11, color: '#a2a9b1', display: 'flex', gap: 5 }}>
                                        <span style={{ color: '#68b88a' }}>✓</span> {f}
                                    </div>
                                ))}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Free tier tab */}
            {tab === 'free-tier' && (
                <div>
                    <div style={{ padding: '14px 18px', borderRadius: 12, marginBottom: 20, background: 'rgba(104, 184, 138,0.08)', border: '1px solid rgba(104, 184, 138,0.2)' }}>
                        <div style={{ fontSize: 14, fontWeight: 600, color: '#68b88a', marginBottom: 6 }}> Start free with AWS Free Tier</div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Test your infrastructure at zero cost with services that are free for the first 12 months or indefinitely.</div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 }}>
                        {freeTier.map((item: any) => (
                            <div key={item.service} className="glass-card" style={{ padding: '14px 18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                <div>
                                    <div style={{ fontSize: 13, fontWeight: 600 }}>{item.service}</div>
                                    <div style={{ fontSize: 12, color: '#68b88a', marginTop: 2 }}>{item.limit}</div>
                                </div>
                                <span style={{
                                    fontSize: 11, padding: '3px 9px', borderRadius: 20, fontWeight: 600,
                                    background: item.note.includes('12 ay') ? 'rgba(217, 164, 65,0.1)' : 'rgba(104, 184, 138,0.1)',
                                    color: item.note.includes('12 ay') ? '#d9a441' : '#68b88a',
                                    border: `1px solid ${item.note.includes('12 ay') ? 'rgba(217, 164, 65,0.2)' : 'rgba(104, 184, 138,0.2)'}`,
                                }}>{item.note}</span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Estimates tab */}
            {tab === 'estimates' && estimates && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 16 }}>
                    {Object.entries(estimates).map(([key, est]: any) => (
                        <div key={key} className="glass-card" style={{ padding: 22 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
                                <h3 style={{ fontSize: 15, fontWeight: 600 }}>{est.label}</h3>
                                <span style={{ fontSize: 20, fontWeight: 800, color: '#d4a24a' }}>${est.total}<span style={{ fontSize: 12, fontWeight: 400, color: 'var(--text-secondary)' }}>/mo</span></span>
                            </div>
                            {[
                                { label: 'ECS Fargate', value: est.ecs },
                                { label: 'RDS', value: est.rds },
                                { label: 'Load Balancer', value: est.alb },
                                { label: 'Misc (S3, CW)', value: est.misc },
                            ].map(item => (
                                <div key={item.label} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '6px 0', borderBottom: '1px solid rgba(30,41,59,0.5)' }}>
                                    <span style={{ color: 'var(--text-secondary)' }}>{item.label}</span>
                                    <strong>${item.value}/mo</strong>
                                </div>
                            ))}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
