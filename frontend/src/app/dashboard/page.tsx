'use client';

import { useEffect, useState, useCallback } from 'react';
import { Icon } from '@/components/Icon';
import { api } from '@/lib/api';
import { useToast } from '@/components/Toast';
import dynamic from 'next/dynamic';
import Link from 'next/link';

const MetricsWidget = dynamic(() => import('@/components/dashboard/MetricsWidget'), { ssr: false });
const TerminalLogger = dynamic(() => import('@/components/dashboard/TerminalLogger'), { ssr: false });

const PRIORITY_COLORS: Record<string, string> = {
    critical: '#e06c5e', high: '#d98b4a', medium: '#d9a441', low: '#68b88a',
};
const PRIORITY_BG: Record<string, string> = {
    critical: 'rgba(224, 108, 94,0.08)', high: 'rgba(251,146,60,0.08)',
    medium: 'rgba(217, 164, 65,0.08)', low: 'rgba(104, 184, 138,0.08)',
};

function MetricBar({ label, value, unit = '%', color, warning = 80, critical = 90 }: any) {
    const pct = Math.min(Math.round(value), 100);
    const barColor = pct >= critical ? '#e06c5e' : pct >= warning ? '#d9a441' : color || '#68b88a';
    return (
        <div style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 5 }}>
                <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
                <span style={{ fontWeight: 600, color: barColor }}>{pct}{unit}</span>
            </div>
            <div style={{ height: 6, borderRadius: 3, background: 'rgba(30,41,59,0.8)', overflow: 'hidden' }}>
                <div style={{
                    height: '100%', width: `${pct}%`, borderRadius: 3,
                    background: `${barColor}`,
                    transition: 'width 1s ease',
                    boxShadow: pct >= critical ? `0 0 8px ${barColor}60` : undefined,
                }} />
            </div>
        </div>
    );
}

export default function DashboardPage() {
    const { success, error: toastError } = useToast();
    const [stats, setStats] = useState<any>(null);
    const [suggestions, setSuggestions] = useState<any[]>([]);
    const [metrics, setMetrics] = useState<any>(null);
    const [usage, setUsage] = useState<any>(null);
    const [deployments, setDeployments] = useState<any[]>([]);
    const [activities, setActivities] = useState<any[]>([]);
    const [showDeploy, setShowDeploy] = useState(false);
    const [scaling, setScaling] = useState<string | null>(null);
    const [deployForm, setDeployForm] = useState({
        projectName: '',
        region: 'us-east-1',
        environment: 'production',
        budget: 100,
        sourceType: 'github' as 'github' | 'upload',
        sourceValue: '',
        file: null as File | null
    });
    const [deploying, setDeploying] = useState(false);

    const loadAll = useCallback(async () => {
        try {
            const [s, d, sug, m, u] = await Promise.all([
                api.getStats().catch(() => null),
                api.getDeployments(5).catch(() => null),
                api.cost.getSuggestions().catch(() => null),
                api.cost.getMetrics().catch(() => null),
                api.cost.getUsage().catch(() => null),
            ]);
            if (s) setStats(s);
            if (Array.isArray(d)) setDeployments(d);
            if (Array.isArray(sug)) setSuggestions(sug);
            if (m) setMetrics(m);
            if (u) setUsage(u);
        } catch { }
    }, []);

    useEffect(() => {
        loadAll();
        const interval = setInterval(loadAll, 15000);
        return () => clearInterval(interval);
    }, [loadAll]);

    const handleScale = async (action: string) => {
        setScaling(action);
        try {
            await api.cost.scale(action);
            await loadAll();
        } catch (e: any) { alert(e.message); }
        finally { setScaling(null); }
    };

    const handleDeploy = async () => {
        if (!deployForm.projectName.trim()) return;
        if (deployForm.sourceType === 'github' && !deployForm.sourceValue.trim()) {
            toastError('Deploy Failed', 'Please provide a GitHub repository URL');
            return;
        }
        if (deployForm.sourceType === 'upload' && !deployForm.file) {
            toastError('Deploy Failed', 'Please select a file to upload');
            return;
        }

        setDeploying(true);
        try {
            // For file uploads, we'd normally use FormData, but since we're simulating backend handling
            // we'll pass the file name to the standard payload.
            const payload = {
                ...deployForm,
                sourceValue: deployForm.sourceType === 'upload' ? deployForm.file?.name : deployForm.sourceValue
            };
            const res = await api.deploy(payload) as any;
            setShowDeploy(false);
            setDeployForm({ projectName: '', region: 'us-east-1', environment: 'production', budget: 100, sourceType: 'github', sourceValue: '', file: null });
            await loadAll();
            success('Deployment Started!', `${deployForm.projectName} is being deployed from ${deployForm.sourceType}`);
        } catch (e: any) {
            toastError('Deploy Failed', e.message);
        }
        finally { setDeploying(false); }
    };

    const criticalSuggestions = suggestions.filter(s => s.priority === 'critical' || s.priority === 'high');
    const otherSuggestions = suggestions.filter(s => s.priority !== 'critical' && s.priority !== 'high');

    return (
        <div>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
                <div>
                    <h1 style={{ fontSize: 22, fontWeight: 700 }}><span className="gradient-text">Orbitron</span> <span style={{ color: 'var(--text-secondary)', fontWeight: 400 }}>Command</span></h1>
                    <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginTop: 4 }}>
                        {usage && <span>Plan: <strong style={{ color: usage.tier?.color }}>{usage.tier?.name}</strong> · </span>}
                        Real-time DevOps overview
                    </p>
                </div>
                <button className="btn-primary" onClick={() => setShowDeploy(true)}>
                    ▶ Deploy
                </button>
            </div>

            {/* Tier Banner */}
            {usage && (
                <div style={{
                    padding: '12px 18px', borderRadius: 12, marginBottom: 20,
                    background: `${usage.tier?.color}12`,
                    border: `1px solid ${usage.tier?.color}30`,
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12,
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        <span style={{ fontSize: 18 }}>
                            {usage.plan === 'free' ? '' : usage.plan === 'starter' ? <Icon name="rocket" /> : usage.plan === 'pro' ? <Icon name="zap" /> : ''}
                        </span>
                        <div>
                            <div style={{ fontSize: 13, fontWeight: 600, color: usage.tier?.color }}>
                                {usage.tier?.name} Plan
                                {usage.plan === 'free' && <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--text-secondary)', fontWeight: 400 }}>· Free</span>}
                                {usage.tier?.price > 0 && <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--text-secondary)', fontWeight: 400 }}>· ${usage.tier.price}/mo</span>}
                            </div>
                            <div style={{ display: 'flex', gap: 16, marginTop: 3 }}>
                                <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                                    Deploy: <strong style={{ color: usage.usage.deploys.pct >= 80 ? '#e06c5e' : '#a2a9b1' }}>
                                        {usage.usage.deploys.used}/{usage.usage.deploys.limit === -1 ? '∞' : usage.usage.deploys.limit}
                                    </strong>
                                </span>
                                <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                                    Agents: <strong style={{ color: usage.usage.agentRuns.pct >= 80 ? '#e06c5e' : '#a2a9b1' }}>
                                        {usage.usage.agentRuns.used}/{usage.usage.agentRuns.limit === -1 ? '∞' : usage.usage.agentRuns.limit}
                                    </strong>
                                </span>
                                <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                                    Estimated: <strong style={{ color: '#68b88a' }}>${usage.estimatedCost}/mo</strong>
                                </span>
                            </div>
                        </div>
                    </div>
                    {usage.plan === 'free' && (
                        <a href="/dashboard/billing" style={{
                            fontSize: 12, padding: '6px 12px', borderRadius: 8, fontWeight: 600,
                            background: 'rgba(212, 162, 74,0.15)', border: '1px solid rgba(212, 162, 74,0.3)',
                            color: '#d4a24a', textDecoration: 'none',
                        }}>Compare Plans →</a>
                    )}
                </div>
            )}

            {/* Critical Suggestions */}
            {criticalSuggestions.length > 0 && (
                <div style={{ marginBottom: 16 }}>
                    {criticalSuggestions.map(sug => (
                        <div key={sug.id} style={{
                            padding: '14px 18px', borderRadius: 12, marginBottom: 10,
                            background: PRIORITY_BG[sug.priority],
                            border: `1px solid ${PRIORITY_COLORS[sug.priority]}30`,
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                        }}>
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                                <span style={{ fontSize: 18, flexShrink: 0 }}>{sug.icon}</span>
                                <div>
                                    <div style={{ fontSize: 13, fontWeight: 600, color: PRIORITY_COLORS[sug.priority] }}>
                                        {sug.title}
                                    </div>
                                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                                        {sug.description}
                                    </div>
                                </div>
                            </div>
                            {sug.actionType?.startsWith('scale') && (
                                <button
                                    onClick={() => handleScale(sug.actionType)}
                                    disabled={!!scaling}
                                    style={{
                                        padding: '7px 14px', borderRadius: 8, fontSize: 12, fontWeight: 700,
                                        background: PRIORITY_COLORS[sug.priority] + '20',
                                        border: `1px solid ${PRIORITY_COLORS[sug.priority]}50`,
                                        color: PRIORITY_COLORS[sug.priority], cursor: 'pointer', whiteSpace: 'nowrap',
                                    }}
                                >
                                    {scaling === sug.actionType ? 'Applying...' : sug.action}
                                </button>
                            )}
                        </div>
                    ))}
                </div>
            )}

            {/* Stat cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 14, marginBottom: 18 }}>
                {[
                    { label: 'Total Deployments', value: stats?.totalDeployments ?? '—', icon: <Icon name="rocket" />, color: '#d4a24a' },
                    { label: 'Active Agents', value: stats ? `${stats.activeAgents || stats.totalAgents || 5}` : '5', icon: <Icon name="agent" />, color: '#68b88a' },
                    { label: 'Success Rate', value: stats?.successRate == null ? '—' : `${stats.successRate}%`, icon: <Icon name="ok" />, color: '#68b88a' },
                    { label: 'Est. Monthly Cost', value: usage ? `$${usage.estimatedCost}` : '—', icon: <Icon name="cost" />, color: '#d9a441' },
                ].map(card => (
                    <div key={card.label} className="glass-card" style={{ padding: '16px 18px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                            <span style={{ fontSize: 20 }}>{card.icon}</span>
                        </div>
                        <div style={{ fontSize: 24, fontWeight: 700, color: card.color }}>{card.value}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{card.label}</div>
                    </div>
                ))}
            </div>

            {/* Observability UI */}
            <MetricsWidget />
            <TerminalLogger />

            {/* Metrics + Suggestions */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
                {/* System metrics */}
                <div className="glass-card" style={{ padding: 20 }}>
                    <h3 style={{ fontSize: 14, fontWeight: 600, marginBottom: 16 }}><Icon name="chart" /> System Metrics</h3>
                    {metrics ? (
                        <>
                            <MetricBar label="CPU Usage" value={metrics.cpuPercent} color="#d4a24a" />
                            <MetricBar label="Memory Usage" value={metrics.memPercent} color="#68b88a" />
                            <MetricBar label="Error Rate" value={metrics.errorRate} unit="%" color="#68b88a" warning={3} critical={8} />
                            <div style={{ display: 'flex', gap: 16, marginTop: 12, fontSize: 12, color: 'var(--text-secondary)' }}>
                                <span><Icon name="zap" /> {Math.round(metrics.reqPerSec)} req/s</span>
                                <span><Icon name="link" /> {metrics.activeConns} conns</span>
                            </div>
                        </>
                    ) : (
                        <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>No metrics available</div>
                    )}
                </div>

                {/* Usage limits */}
                <div className="glass-card" style={{ padding: 20 }}>
                    <h3 style={{ fontSize: 14, fontWeight: 600, marginBottom: 16 }}><Icon name="chart" /> Usage Limits</h3>
                    {usage ? (
                        <>
                            <MetricBar
                                label={`Deploy (${usage.usage.deploys.used}/${usage.usage.deploys.limit === -1 ? '∞' : usage.usage.deploys.limit})`}
                                value={usage.usage.deploys.pct}
                                color="#d4a24a"
                            />
                            <MetricBar
                                label={`Agent Runs (${usage.usage.agentRuns.used}/${usage.usage.agentRuns.limit === -1 ? '∞' : usage.usage.agentRuns.limit})`}
                                value={usage.usage.agentRuns.pct}
                                color="#68b88a"
                            />
                            <MetricBar
                                label={`Storage (${usage.usage.storage.used} GB / ${usage.usage.storage.limit === -1 ? '∞' : usage.usage.storage.limit} GB)`}
                                value={usage.usage.storage.pct}
                                color="#d9a441"
                            />
                            {usage.plan === 'free' && (
                                <div style={{
                                    marginTop: 14, padding: '8px 12px', borderRadius: 8, fontSize: 12,
                                    background: 'rgba(104, 184, 138,0.08)', border: '1px solid rgba(104, 184, 138,0.2)',
                                    color: '#68b88a',
                                }}>
                                     Start free with AWS Free Tier → <a href="/dashboard/finops" style={{ color: '#68b88a', fontWeight: 600 }}>Details</a>
                                </div>
                            )}
                        </>
                    ) : (
                        <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Loading...</div>
                    )}
                </div>
            </div>

            {/* Other suggestions + Recent deployments */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                {/* Suggestions */}
                <div className="glass-card" style={{ padding: 20 }}>
                    <h3 style={{ fontSize: 14, fontWeight: 600, marginBottom: 14 }}><Icon name="idea" /> Recommendations</h3>
                    {otherSuggestions.length === 0 && criticalSuggestions.length === 0 ? (
                        <div style={{ color: '#68b88a', fontSize: 13 }}><Icon name="ok" /> All metrics are within normal range!</div>
                    ) : otherSuggestions.length === 0 ? (
                        <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Critical suggestions are shown above.</div>
                    ) : (
                        otherSuggestions.map(sug => (
                            <div key={sug.id} style={{
                                padding: '10px 12px', borderRadius: 8, marginBottom: 8,
                                background: 'rgba(15,23,42,0.4)', border: '1px solid var(--border-color)',
                            }}>
                                <div style={{ fontSize: 12, fontWeight: 500, marginBottom: 3 }}>
                                    {sug.icon} {sug.title}
                                </div>
                                <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{sug.description}</div>
                            </div>
                        ))
                    )}
                </div>

                {/* Recent deployments */}
                <div className="glass-card" style={{ padding: 20 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                        <h3 style={{ fontSize: 14, fontWeight: 600 }}><Icon name="rocket" /> Recent Deployments</h3>
                        <Link href="/dashboard/deployments" style={{ fontSize: 11, color: '#d4a24a', textDecoration: 'none', fontWeight: 600 }}>
                            View All →
                        </Link>
                    </div>
                    {deployments.length === 0 ? (
                        <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>No deployments yet</div>
                    ) : deployments.map((d: any) => (
                        <div key={d.id} style={{
                            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                            padding: '10px 0', borderBottom: '1px solid rgba(30,41,59,0.5)', gap: 8, flexWrap: 'wrap',
                        }}>
                            <div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    <div style={{ fontSize: 12, fontWeight: 600 }}>{d.projectName}</div>
                                    <Link 
                                        href={`/dashboard/preview/${d.id}`}
                                        style={{
                                            fontSize: 10, color: '#68b88a', textDecoration: 'none',
                                            background: 'rgba(104, 184, 138,0.1)', padding: '2px 7px', borderRadius: 4,
                                            fontWeight: 700, border: '1px solid rgba(104, 184, 138,0.25)'
                                        }}
                                    >
                                        <Icon name="globe" /> Live Preview
                                    </Link>
                                    <Link 
                                        href={`/dashboard/preview/${d.id}?tab=artifacts`}
                                        style={{
                                            fontSize: 10, color: '#d9a441', textDecoration: 'none',
                                            background: 'rgba(217, 164, 65,0.12)', padding: '2px 7px', borderRadius: 4,
                                            fontWeight: 700, border: '1px solid rgba(217, 164, 65,0.3)'
                                        }}
                                    >
                                        <Icon name="package" /> IaC & Plan Diff
                                    </Link>
                                </div>
                                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>{d.deployId} · {d.region}</div>
                            </div>
                            <span style={{
                                fontSize: 11, padding: '2px 8px', borderRadius: 6, fontWeight: 600,
                                background: d.status === 'success' ? 'rgba(104, 184, 138,0.1)' : d.status === 'running' ? 'rgba(212, 162, 74,0.1)' : 'rgba(224, 108, 94,0.1)',
                                color: d.status === 'success' ? '#68b88a' : d.status === 'running' ? '#d4a24a' : '#e06c5e',
                            }}>{d.status}</span>
                        </div>
                    ))}
                </div>
            </div>

            {/* Deploy Modal */}
            {showDeploy && (
                <div style={{
                    position: 'fixed', inset: 0, zIndex: 100,
                    background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                }} onClick={e => e.target === e.currentTarget && setShowDeploy(false)}>
                    <div className="glass-card" style={{ padding: 28, width: 440, maxWidth: '90vw' }}>
                        <h3 style={{ fontSize: 17, fontWeight: 700, marginBottom: 20 }}><Icon name="rocket" /> New Deployment</h3>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                            <div>
                                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 5 }}>Project Name</label>
                                <input className="input-field" placeholder="my-app" value={deployForm.projectName} onChange={e => setDeployForm({ ...deployForm, projectName: e.target.value })} />
                            </div>

                            {/* Source Selection */}
                            <div style={{ background: 'rgba(30,41,59,0.5)', borderRadius: 10, padding: 4, display: 'flex', gap: 4 }}>
                                <button
                                    onClick={() => setDeployForm({ ...deployForm, sourceType: 'github' })}
                                    style={{
                                        flex: 1, padding: '6px 0', border: 'none', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                                        background: deployForm.sourceType === 'github' ? 'rgba(212, 162, 74,0.2)' : 'transparent',
                                        color: deployForm.sourceType === 'github' ? '#d4a24a' : 'var(--text-secondary)',
                                    }}
                                ><Icon name="package" /> GitHub Repo</button>
                                <button
                                    onClick={() => setDeployForm({ ...deployForm, sourceType: 'upload' })}
                                    style={{
                                        flex: 1, padding: '6px 0', border: 'none', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                                        background: deployForm.sourceType === 'upload' ? 'rgba(212, 162, 74,0.2)' : 'transparent',
                                        color: deployForm.sourceType === 'upload' ? '#d4a24a' : 'var(--text-secondary)',
                                    }}
                                ><Icon name="folder" /> Upload Code</button>
                            </div>

                            {deployForm.sourceType === 'github' ? (
                                <div>
                                    <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 5 }}>Repository URL</label>
                                    <input className="input-field" placeholder="https://github.com/user/repo" value={deployForm.sourceValue} onChange={e => setDeployForm({ ...deployForm, sourceValue: e.target.value })} />
                                </div>
                            ) : (
                                <div>
                                    <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 5 }}>Upload Project (ZIP)</label>
                                    <div
                                        style={{
                                            border: '2px dashed var(--border-color)', borderRadius: 12, padding: '24px 16px',
                                            textAlign: 'center', background: 'rgba(255,255,255,0.02)',
                                            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, cursor: 'pointer',
                                        }}
                                        onClick={() => document.getElementById('file-upload')?.click()}
                                        onDragOver={e => e.preventDefault()}
                                        onDrop={e => {
                                            e.preventDefault();
                                            if (e.dataTransfer.files?.[0]) {
                                                setDeployForm({ ...deployForm, file: e.dataTransfer.files[0] });
                                            }
                                        }}
                                    >
                                        <span style={{ fontSize: 24 }}></span>
                                        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                                            {deployForm.file ? (
                                                <span style={{ color: '#68b88a', fontWeight: 600 }}>{deployForm.file.name}</span>
                                            ) : (
                                                <>Drag & Drop or <span style={{ color: '#d4a24a' }}>Click to Browse</span></>
                                            )}
                                        </div>
                                        <input
                                            id="file-upload"
                                            type="file"
                                            accept=".zip,.tar.gz"
                                            style={{ display: 'none' }}
                                            onChange={e => {
                                                if (e.target.files?.[0]) setDeployForm({ ...deployForm, file: e.target.files[0] });
                                            }}
                                        />
                                    </div>
                                </div>
                            )}

                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                                <div>
                                    <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 5 }}>Cloud Provider & Region</label>
                                    <select className="input-field" value={deployForm.region} onChange={e => setDeployForm({ ...deployForm, region: e.target.value })}>
                                        <optgroup label="Amazon Web Services (AWS)">
                                            <option value="aws:us-east-1">AWS — US East (N. Virginia)</option>
                                            <option value="aws:eu-west-1">AWS — EU West (Ireland)</option>
                                            <option value="aws:ap-southeast-1">AWS — Asia Pacific (Singapore)</option>
                                            <option value="us-east-1">AWS — Default (us-east-1)</option>
                                        </optgroup>
                                        <optgroup label="Google Cloud Platform (GCP)">
                                            <option value="gcp:us-central1">GCP — Iowa (us-central1)</option>
                                            <option value="gcp:europe-west1">GCP — Belgium (europe-west1)</option>
                                        </optgroup>
                                        <optgroup label="Microsoft Azure">
                                            <option value="azure:eastus">Azure — East US (eastus)</option>
                                            <option value="azure:westeurope">Azure — West Europe (westeurope)</option>
                                        </optgroup>
                                        <optgroup label="Kubernetes (Cloud-Agnostic)">
                                            <option value="k8s:cluster-default">Kubernetes — Production Cluster</option>
                                        </optgroup>
                                    </select>
                                </div>
                                <div>
                                    <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 5 }}>Environment</label>
                                    <select className="input-field" value={deployForm.environment} onChange={e => setDeployForm({ ...deployForm, environment: e.target.value })}>
                                        <option value="production">Production</option>
                                        <option value="staging">Staging</option>
                                        <option value="development">Development</option>
                                    </select>
                                </div>
                            </div>
                            <div>
                                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 5 }}>Budget ($)</label>
                                <input className="input-field" type="number" value={deployForm.budget} onChange={e => setDeployForm({ ...deployForm, budget: Number(e.target.value) })} />
                            </div>
                            <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
                                <button className="btn-primary" onClick={handleDeploy} disabled={deploying || !deployForm.projectName} style={{ flex: 1, justifyContent: 'center' }}>
                                    {deploying ? 'Deploying...' : 'Deploy Project'}
                                </button>
                                <button onClick={() => setShowDeploy(false)} style={{
                                    padding: '10px 16px', borderRadius: 8, background: 'none', border: '1px solid var(--border-color)', color: 'var(--text-secondary)', cursor: 'pointer',
                                }}>Cancel</button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
