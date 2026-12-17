'use client';

import { useEffect, useState, useCallback } from 'react';
import { Icon } from '@/components/Icon';
import { api } from '@/lib/api';

const SEVERITY_COLORS: Record<string, string> = {
    critical: '#e06c5e',
    high: '#d98b4a',
    medium: '#d9a441',
    low: '#68b88a',
};

const SEVERITY_BG: Record<string, string> = {
    critical: 'rgba(224, 108, 94,0.08)',
    high: 'rgba(251,146,60,0.08)',
    medium: 'rgba(217, 164, 65,0.08)',
    low: 'rgba(104, 184, 138,0.08)',
};

const STATUS_COLORS: Record<string, string> = {
    active: '#e06c5e',
    investigating: '#d9a441',
    resolved: '#68b88a',
};

const HEAL_STEPS = [
    { icon: <Icon name="search" />, label: 'Sense', desc: 'Detect anomaly' },
    { icon: <Icon name="brain" />, label: 'Analyze', desc: 'Root cause analysis' },
    { icon: <Icon name="zap" />, label: 'Act', desc: 'Apply remediation' },
    { icon: <Icon name="ok" />, label: 'Verify', desc: 'Confirm resolution' },
];

export default function SelfHealingPage() {
    const [incidents, setIncidents] = useState<any[]>([]);
    const [stats, setStats] = useState({ active: 0, resolved: 0, total: 0 });
    const [simulating, setSimulating] = useState(false);
    const [resolving, setResolving] = useState<string | null>(null);
    const [healStep, setHealStep] = useState(0); // 0-3 animated step
    const [showCreate, setShowCreate] = useState(false);
    const [createForm, setCreateForm] = useState({ title: '', description: '', severity: 'medium' });
    const [creating, setCreating] = useState(false);
    const [runbooks, setRunbooks] = useState<any[]>([]);
    const [showRunbooks, setShowRunbooks] = useState(false);
    const [saavTimeline, setSaavTimeline] = useState<any>(null);
    const [webhookLoading, setWebhookLoading] = useState<string | null>(null);
    const [otelTraces, setOtelTraces] = useState<any>(null);
    const [showTraces, setShowTraces] = useState(false);

    const handleLoadTraces = async () => {
        setShowTraces(v => !v);
        if (!otelTraces) {
            try {
                const res = await api.cost.getTraces();
                setOtelTraces(res);
            } catch { /* ignore */ }
        }
    };

    const loadAll = useCallback(async () => {
        try {
            const [data, s] = await Promise.all([
                api.getIncidents(30).catch(() => null),
                api.getIncidentStats().catch(() => null),
            ]);
            if (Array.isArray(data)) {
                setIncidents(data);
                setStats(s || {
                    active: data.filter((i: any) => i.status === 'active').length,
                    resolved: data.filter((i: any) => i.status === 'resolved').length,
                    total: data.length,
                });
            }
        } catch { }
    }, []);

    useEffect(() => {
        api.getIncidentRunbooks()
            .then((res: any) => {
                if (Array.isArray(res?.runbooks)) setRunbooks(res.runbooks);
                else if (Array.isArray(res)) setRunbooks(res);
            })
            .catch(() => {});
    }, []);

    const handleInspectTimeline = async (incidentId: string) => {
        try {
            const tl = await api.getIncidentSaavTimeline(incidentId);
            setSaavTimeline(tl);
        } catch (e: any) {
            alert(e.message);
        }
    };

    const handleTriggerCloudWebhook = async (provider: 'aws' | 'gcp' | 'azure' | 'alertmanager') => {
        setWebhookLoading(provider);
        try {
            const samplePayloads: Record<string, any> = {
                aws: { AlarmName: 'Orbitron-ECS-HighCPUUtilization', NewStateReason: 'Threshold Crossed: CPUUtilization > 88.4% for 2 datapoints', Severity: 'high' },
                gcp: { incident: { policy_name: 'Cloud Run Latency & Memory Pressure', summary: 'Memory utilization exceeded 91% on cloud-run-revision-004', severity: 'high' } },
                azure: { data: { essentials: { alertRule: 'ContainerApps-HTTP-5xx-Spike', description: 'HTTP 5xx error rate reached 6.8% over 5m window', severity: 'Sev1' } } },
                alertmanager: { alerts: [{ labels: { alertname: 'PostgresConnectionPoolExhausted', severity: 'critical' }, annotations: { summary: 'PgBouncer active connections > 95% of max_connections' } }] },
            };
            await api.triggerCloudAlarmWebhook(provider, samplePayloads[provider]);
            await loadAll();
        } catch (e: any) {
            alert(e.message);
        } finally {
            setWebhookLoading(null);
        }
    };

    useEffect(() => {
        loadAll();
        const interval = setInterval(loadAll, 2500);
        return () => clearInterval(interval);
    }, [loadAll]);

    // Animate SAAV cycle when there are active incidents
    useEffect(() => {
        const hasActive = incidents.some(i => i.status === 'active');
        if (!hasActive) { setHealStep(0); return; }
        const t = setInterval(() => setHealStep(s => (s + 1) % 4), 1800);
        return () => clearInterval(t);
    }, [incidents]);

    const handleSimulate = async () => {
        setSimulating(true);
        try {
            await api.simulateIncident();
            await loadAll();
        } catch (e: any) { alert(e.message); }
        finally { setSimulating(false); }
    };

    const handleAutoHeal = async (id: string) => {
        setResolving(id);
        try {
            await api.autoHealIncident(id);
            await loadAll();
        } catch (e: any) { alert(e.message); }
        finally { setResolving(null); }
    };

    const handleResolve = async (id: string) => {
        setResolving(id);
        try {
            await api.resolveIncident(id, 'Manually resolved by operator');
            await loadAll();
        } catch (e: any) { alert(e.message); }
        finally { setResolving(null); }
    };

    const handleCreate = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!createForm.title.trim()) return;
        setCreating(true);
        try {
            await api.createIncident(createForm.title, createForm.description, createForm.severity);
            setCreateForm({ title: '', description: '', severity: 'medium' });
            setShowCreate(false);
            await loadAll();
        } catch (e: any) { alert(e.message); }
        finally { setCreating(false); }
    };

    const activeIncidents = incidents.filter(i => i.status === 'active');
    const otherIncidents = incidents.filter(i => i.status !== 'active');

    return (
        <div>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 24 }}>
                <div>
                    <h1 style={{ fontSize: 22, fontWeight: 700 }}>
                        <span className="gradient-text">Self-Healing Engine</span>
                    </h1>
                    <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginTop: 4 }}>
                        Autonomous incident detection and remediation — Sense → Analyze → Act → Verify
                    </p>
                </div>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <a
                        href="/dashboard/agents?agent=sre-agent"
                        style={{
                            padding: '8px 14px', borderRadius: 8, fontSize: 12, fontWeight: 700, textDecoration: 'none',
                            background: 'rgba(224, 108, 94,0.14)', border: '1px solid rgba(224, 108, 94,0.35)', color: '#e06c5e',
                        }}
                    >
                        <Icon name="shield" /> SRE Agent Console ↗
                    </a>
                    <button
                        onClick={() => api.triggerAgent('sre-agent', 'Proactive SAAV SLO health probe & anomaly scan across production fleet').catch(() => {})}
                        style={{
                            padding: '8px 14px', borderRadius: 8, fontSize: 12, cursor: 'pointer', fontWeight: 700,
                            background: 'rgba(212, 162, 74,0.14)', border: '1px solid rgba(212, 162, 74,0.35)', color: '#8fa3b8',
                        }}
                    >
                        <Icon name="agent" /> Run SRE Diagnostic
                    </button>
                    <button
                        onClick={handleLoadTraces}
                        style={{
                            padding: '8px 14px', borderRadius: 8, fontSize: 12, cursor: 'pointer', fontWeight: 700,
                            background: 'rgba(104, 184, 138,0.14)', border: '1px solid rgba(104, 184, 138,0.35)', color: '#68b88a',
                        }}
                    >
                        <Icon name="radar" /> OpenTelemetry OTLP Traces
                    </button>
                    <button
                        onClick={() => setShowRunbooks(v => !v)}
                        style={{
                            padding: '8px 14px', borderRadius: 8, fontSize: 12, cursor: 'pointer', fontWeight: 700,
                            background: 'rgba(217, 164, 65,0.14)', border: '1px solid rgba(217, 164, 65,0.35)', color: '#d9a441',
                        }}
                    >
                        <Icon name="doc" /> YAML Runbooks ({runbooks.length || 4})
                    </button>
                    <button
                        onClick={() => setShowCreate(true)}
                        style={{
                            padding: '8px 16px', borderRadius: 8, fontSize: 13, cursor: 'pointer', fontWeight: 600,
                            background: 'rgba(212, 162, 74,0.12)', border: '1px solid rgba(212, 162, 74,0.3)', color: '#d4a24a',
                        }}
                    >
                        + Create Incident
                    </button>
                    <button
                        onClick={handleSimulate}
                        disabled={simulating}
                        className="btn-primary"
                        style={{ fontSize: 13 }}
                    >
                        {simulating ? 'Simulating...' : 'Simulate Incident'}
                    </button>
                </div>
            </div>

            {/* Cloud Alarm Webhook Ingest Bar */}
            <div className="glass-card" style={{ padding: '14px 18px', marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                <div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: '#8fa3b8' }}><Icon name="bell" /> Multi-Cloud Alarm Webhook Receiver (`/api/incidents/webhook/:provider`)</div>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                        Ingest live cloud telemetry alerts from AWS CloudWatch, GCP Monitoring, Azure Monitor, or Prometheus Alertmanager to trigger SAAV remediation:
                    </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {[
                        { id: 'aws', label: 'AWS CloudWatch' },
                        { id: 'gcp', label: 'GCP Monitoring' },
                        { id: 'azure', label: 'Azure Monitor' },
                        { id: 'alertmanager', label: 'Alertmanager' },
                    ].map((p: any) => (
                        <button
                            key={p.id}
                            onClick={() => handleTriggerCloudWebhook(p.id)}
                            disabled={webhookLoading === p.id}
                            style={{
                                padding: '6px 12px', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer',
                                background: 'rgba(143, 163, 184,0.12)', border: '1px solid rgba(143, 163, 184,0.3)', color: '#8fa3b8',
                            }}
                        >
                            {webhookLoading === p.id ? 'Sending...' : p.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* OpenTelemetry W3C OTLP Distributed Traces (Faz 4 — E1) */}
            {showTraces && (
                <div className="glass-card" style={{ padding: 18, marginBottom: 18, border: '1px solid rgba(104, 184, 138,0.3)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                        <div>
                            <h3 style={{ fontSize: 14, fontWeight: 700, color: '#68b88a' }}>
                                <Icon name="radar" /> OpenTelemetry W3C TraceContext Spans (`GET /api/cost/traces` — {otelTraces?.totalSpans || 0} spans)
                            </h3>
                            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                                Distributed OTLP spans across multi-cloud deployments, autonomous ReAct agent tool calls, and SAAV incidents
                            </div>
                        </div>
                        <button onClick={() => setShowTraces(false)} style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 12 }}>✕ Close</button>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                            <thead>
                                <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)', color: 'var(--text-secondary)', textAlign: 'left' }}>
                                    <th style={{ padding: '6px 10px' }}>W3C TRACE ID</th>
                                    <th style={{ padding: '6px 10px' }}>SPAN ID</th>
                                    <th style={{ padding: '6px 10px' }}>OPERATION NAME</th>
                                    <th style={{ padding: '6px 10px' }}>DURATION</th>
                                    <th style={{ padding: '6px 10px' }}>STATUS</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(otelTraces?.resourceSpans?.[0]?.scopeSpans?.[0]?.spans || []).slice(0, 12).map((sp: any) => (
                                    <tr key={sp.spanId} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                                        <td style={{ padding: '6px 10px', fontFamily: 'JetBrains Mono, monospace', color: '#d4a24a' }}>{sp.traceId?.slice(0, 16)}…</td>
                                        <td style={{ padding: '6px 10px', fontFamily: 'JetBrains Mono, monospace', color: '#8fa3b8' }}>{sp.spanId}</td>
                                        <td style={{ padding: '6px 10px', fontWeight: 700, color: '#ece9e2' }}>{sp.name}</td>
                                        <td style={{ padding: '6px 10px', fontFamily: 'JetBrains Mono, monospace', color: '#d9a441' }}>{sp.durationMs}ms</td>
                                        <td style={{ padding: '6px 10px' }}>
                                            <span style={{
                                                padding: '2px 7px', borderRadius: 6, fontSize: 10, fontWeight: 700,
                                                background: sp.status === 'STATUS_CODE_OK' ? 'rgba(104, 184, 138,0.15)' : 'rgba(224, 108, 94,0.15)',
                                                color: sp.status === 'STATUS_CODE_OK' ? '#68b88a' : '#e06c5e',
                                            }}>
                                                {sp.status === 'STATUS_CODE_OK' ? 'OK' : 'ERROR'}
                                            </span>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* Declarative YAML Remediation Runbooks */}
            {showRunbooks && runbooks.length > 0 && (
                <div className="glass-card" style={{ padding: 18, marginBottom: 18, border: '1px solid rgba(217, 164, 65,0.3)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                        <h3 style={{ fontSize: 14, fontWeight: 700, color: '#d9a441' }}>
                            <Icon name="doc" /> Declarative YAML Remediation Runbooks (SAAV Policy Engine)
                        </h3>
                        <button onClick={() => setShowRunbooks(false)} style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 12 }}>✕ Close</button>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 }}>
                        {runbooks.map((rb: any) => (
                            <div key={rb.id} style={{ padding: 12, borderRadius: 10, background: 'rgba(15,23,42,0.65)', border: '1px solid rgba(255,255,255,0.06)' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                                    <span style={{ fontSize: 13, fontWeight: 700, color: '#d9a441' }}>{rb.name}</span>
                                    <code style={{ fontSize: 10, color: '#68b88a' }}>tool: {rb.tool || rb.remediationTool}</code>
                                </div>
                                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 8 }}>
                                    Trigger: <code>{rb.triggerCondition}</code>
                                </div>
                                {(rb.yamlSpec || rb.yaml) && (
                                    <pre style={{
                                        margin: 0, padding: 8, borderRadius: 6, background: '#0d0f11',
                                        color: '#a2a9b1', fontSize: 10, fontFamily: 'JetBrains Mono, monospace', overflowX: 'auto',
                                    }}>{rb.yamlSpec || rb.yaml}</pre>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* 4-Stage SAAV Timeline Inspector Modal */}
            {saavTimeline && (
                <div className="glass-card" style={{ padding: 18, marginBottom: 18, border: '1px solid rgba(104, 184, 138,0.35)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                        <div>
                            <h3 style={{ fontSize: 14, fontWeight: 700, color: '#68b88a' }}>
                                <Icon name="search" /> 4-Stage SAAV Timeline — {saavTimeline.title}
                            </h3>
                            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                                <span>Matched Runbook: <code style={{ color: '#d9a441' }}>{saavTimeline.matchedRunbook?.id || saavTimeline.matchedRunbookId}</code></span>
                                <span>Status: <strong>{saavTimeline.status}</strong></span>
                                {saavTimeline.executionId && (
                                    <span>SRE Exec: <code style={{ color: '#d4a24a' }}>{saavTimeline.executionId.slice(0, 10)}</code></span>
                                )}
                                <a href="/dashboard/agents?agent=sre-agent" style={{ color: '#8fa3b8', textDecoration: 'none', fontWeight: 600 }}>
                                    Open SRE Agent ↗
                                </a>
                            </div>
                        </div>
                        <button onClick={() => setSaavTimeline(null)} style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 12 }}>✕ Close</button>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 }}>
                        {(Array.isArray(saavTimeline.stages) ? saavTimeline.stages : []).map((st: any) => (
                            <div key={st.stage} style={{
                                padding: 12, borderRadius: 8, background: 'rgba(15,23,42,0.65)',
                                border: `1px solid ${st.status === 'completed' ? 'rgba(104, 184, 138,0.28)' : 'rgba(212, 162, 74,0.28)'}`,
                            }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 700, marginBottom: 6 }}>
                                    <span style={{ color: '#d4a24a' }}>{st.stage}</span>
                                    <span style={{ color: st.status === 'completed' ? '#68b88a' : '#d9a441', fontSize: 10 }}>{st.status.toUpperCase()}</span>
                                </div>
                                <div style={{ fontSize: 11, color: '#ece9e2', marginBottom: 6, lineHeight: 1.5 }}>{st.summary}</div>
                                <div style={{ fontSize: 10, color: '#a2a9b1', fontFamily: 'JetBrains Mono, monospace' }}>
                                    <Icon name="wrench" /> {st.toolUsed}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* SAAV Cycle */}
            <div className="glass-card" style={{ padding: 24, marginBottom: 20 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
                    <h3 style={{ fontSize: 14, fontWeight: 600 }}>SAAV Heal Cycle</h3>
                    <span style={{
                        fontSize: 11, padding: '3px 10px', borderRadius: 6, fontWeight: 600,
                        background: stats.active > 0 ? 'rgba(224, 108, 94,0.1)' : 'rgba(104, 184, 138,0.1)',
                        color: stats.active > 0 ? '#e06c5e' : '#68b88a',
                    }}>
                        {stats.active > 0 ? `${stats.active} active incident${stats.active > 1 ? 's' : ''}` : '✓ All Systems Normal'}
                    </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
                    {HEAL_STEPS.map((step, i) => {
                        const isActive = stats.active > 0 && healStep === i;
                        const isPast = stats.active > 0 && healStep > i;
                        return (
                            <div key={step.label} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                                <div style={{
                                    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6,
                                }}>
                                    <div style={{
                                        width: 72, height: 72, borderRadius: '50%',
                                        background: isActive ? 'rgba(212, 162, 74,0.2)' : isPast ? 'rgba(104, 184, 138,0.1)' : 'rgba(30,41,59,0.6)',
                                        border: `2px solid ${isActive ? '#d4a24a' : isPast ? '#68b88a' : 'rgba(212, 162, 74,0.2)'}`,
                                        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                                        transition: 'all 0.4s ease',
                                        boxShadow: isActive ? '0 0 20px rgba(212, 162, 74,0.3)' : 'none',
                                        animation: isActive ? 'pulse-ring 1.5s ease infinite' : undefined,
                                    }}>
                                        <span style={{ fontSize: 22 }}>{step.icon}</span>
                                    </div>
                                    <div style={{ textAlign: 'center' }}>
                                        <div style={{ fontSize: 12, fontWeight: 700, color: isActive ? '#d4a24a' : isPast ? '#68b88a' : 'var(--text-secondary)' }}>
                                            {step.label}
                                        </div>
                                        <div style={{ fontSize: 10, color: 'var(--text-secondary)' }}>{step.desc}</div>
                                    </div>
                                </div>
                                {i < HEAL_STEPS.length - 1 && (
                                    <div style={{
                                        width: 48, height: 2, marginBottom: 28,
                                        background: isPast
                                            ? '#68b88a60'
                                            : isActive
                                                ? '#d4a24a40'
                                                : 'rgba(212, 162, 74,0.15)',
                                        transition: 'all 0.4s ease',
                                    }} />
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* Stats */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 14, marginBottom: 20 }}>
                {[
                    { label: 'Active Incidents', value: stats.active, color: '#e06c5e', icon: <Icon name="fail" /> },
                    { label: 'Resolved', value: stats.resolved, color: '#68b88a', icon: <Icon name="ok" /> },
                    { label: 'Total', value: stats.total, color: '#d4a24a', icon: <Icon name="chart" /> },
                ].map(s => (
                    <div key={s.label} className="glass-card" style={{ padding: '18px 20px', display: 'flex', alignItems: 'center', gap: 14 }}>
                        <span style={{ fontSize: 28 }}>{s.icon}</span>
                        <div>
                            <div style={{ fontSize: 26, fontWeight: 700, color: s.color }}>{s.value}</div>
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>{s.label}</div>
                        </div>
                    </div>
                ))}
            </div>

            {/* Active Incidents */}
            {activeIncidents.length > 0 && (
                <div className="glass-card" style={{ padding: 20, marginBottom: 16, border: '1px solid rgba(224, 108, 94,0.2)' }}>
                    <h3 style={{ fontSize: 14, fontWeight: 600, marginBottom: 14, color: '#e06c5e' }}>
                        <Icon name="fail" /> Active Incidents ({activeIncidents.length})
                    </h3>
                    {activeIncidents.map(incident => (
                        <div key={incident.id} style={{
                            padding: '14px 16px', borderRadius: 10, marginBottom: 10,
                            background: SEVERITY_BG[incident.severity] || SEVERITY_BG.medium,
                            border: `1px solid ${SEVERITY_COLORS[incident.severity] || '#d9a441'}30`,
                        }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                                <div style={{ flex: 1 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                                        <span style={{
                                            fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 4,
                                            background: (SEVERITY_COLORS[incident.severity] || '#d9a441') + '20',
                                            color: SEVERITY_COLORS[incident.severity] || '#d9a441',
                                            textTransform: 'uppercase', letterSpacing: '0.05em',
                                        }}>
                                            {incident.severity || 'medium'}
                                        </span>
                                        <span style={{ fontSize: 14, fontWeight: 600 }}>{incident.title}</span>
                                    </div>
                                    {incident.description && (
                                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                                            {incident.description}
                                        </div>
                                    )}
                                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 6, display: 'flex', alignItems: 'center', gap: 10 }}>
                                        <span><Icon name="clock" /> {new Date(incident.createdAt).toLocaleString()}</span>
                                        <span style={{ color: '#d4a24a', fontWeight: 600 }}>
                                            <Icon name="agent" /> SRE Agent executing SAAV Step: {HEAL_STEPS[healStep]?.label} ({HEAL_STEPS[healStep]?.desc})...
                                        </span>
                                    </div>
                                </div>
                                <div style={{ display: 'flex', gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
                                    <button
                                        onClick={() => handleInspectTimeline(incident.id)}
                                        style={{
                                            padding: '7px 12px', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                                            background: 'rgba(143, 163, 184,0.12)', border: '1px solid rgba(143, 163, 184,0.3)',
                                            color: '#8fa3b8', whiteSpace: 'nowrap',
                                        }}
                                    >
                                        <Icon name="search" /> SAAV Timeline
                                    </button>
                                    <button
                                        onClick={() => handleAutoHeal(incident.id)}
                                        disabled={resolving === incident.id}
                                        style={{
                                            padding: '7px 14px', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                                            background: 'rgba(212, 162, 74,0.15)', border: '1px solid rgba(212, 162, 74,0.35)',
                                            color: '#d4a24a', whiteSpace: 'nowrap',
                                        }}
                                    >
                                        {resolving === incident.id ? 'Healing...' : 'Auto-Heal Now'}
                                    </button>
                                    <button
                                        onClick={() => handleResolve(incident.id)}
                                        disabled={resolving === incident.id}
                                        style={{
                                            padding: '7px 14px', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                                            background: 'rgba(104, 184, 138,0.1)', border: '1px solid rgba(104, 184, 138,0.3)',
                                            color: '#68b88a', whiteSpace: 'nowrap',
                                        }}
                                    >
                                        ✓ Resolve
                                    </button>
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Incident History */}
            <div className="glass-card" style={{ padding: 20 }}>
                <h3 style={{ fontSize: 14, fontWeight: 600, marginBottom: 14 }}>
                    <Icon name="doc" /> Incident History
                </h3>
                {incidents.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--text-secondary)', fontSize: 13 }}>
                        <div style={{ fontSize: 36, marginBottom: 12 }}></div>
                        No incidents recorded. Your system is healthy!
                        <br />
                        <span style={{ fontSize: 12 }}>Click "Simulate Incident" to test the self-healing flow.</span>
                    </div>
                ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
                        {otherIncidents.concat(activeIncidents.length > 0 ? [] : activeIncidents).map(incident => (
                            <div key={incident.id} style={{
                                display: 'flex', alignItems: 'flex-start', gap: 12,
                                padding: '12px 0', borderBottom: '1px solid var(--border-color)',
                            }}>
                                <div style={{
                                    width: 9, height: 9, borderRadius: '50%', marginTop: 5, flexShrink: 0,
                                    background: STATUS_COLORS[incident.status] || '#a2a9b1',
                                    boxShadow: incident.status === 'active' ? `0 0 8px ${STATUS_COLORS.active}80` : 'none',
                                }} />
                                <div style={{ flex: 1 }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                                        <div>
                                            <span style={{
                                                fontSize: 10, fontWeight: 600, padding: '1px 6px', borderRadius: 4, marginRight: 7,
                                                background: (SEVERITY_COLORS[incident.severity] || '#d9a441') + '15',
                                                color: SEVERITY_COLORS[incident.severity] || '#d9a441',
                                            }}>
                                                {incident.severity || 'medium'}
                                            </span>
                                            <span style={{ fontSize: 13, fontWeight: 500 }}>{incident.title}</span>
                                        </div>
                                        <span style={{
                                            fontSize: 11, padding: '2px 8px', borderRadius: 5, fontWeight: 500, flexShrink: 0,
                                            background: (STATUS_COLORS[incident.status] || '#a2a9b1') + '15',
                                            color: STATUS_COLORS[incident.status] || '#a2a9b1',
                                        }}>
                                            {incident.status}
                                        </span>
                                        <button
                                            onClick={() => handleInspectTimeline(incident.id)}
                                            style={{
                                                padding: '3px 9px', borderRadius: 6, fontSize: 10, fontWeight: 700, cursor: 'pointer',
                                                background: 'rgba(143, 163, 184,0.12)', border: '1px solid rgba(143, 163, 184,0.3)', color: '#8fa3b8',
                                            }}
                                        >
                                            <Icon name="search" /> SAAV Timeline
                                        </button>
                                    </div>
                                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>
                                        {new Date(incident.createdAt).toLocaleString()}
                                        {incident.resolution && <span style={{ color: '#68b88a', marginLeft: 10 }}>→ {incident.resolution}</span>}
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* Create Incident Modal */}
            {showCreate && (
                <div style={{
                    position: 'fixed', inset: 0, zIndex: 100,
                    background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                }} onClick={e => e.target === e.currentTarget && setShowCreate(false)}>
                    <div className="glass-card" style={{ padding: 28, width: 460, maxWidth: '90vw' }}>
                        <h3 style={{ fontSize: 17, fontWeight: 700, marginBottom: 20 }}><Icon name="siren" /> Create Incident</h3>
                        <form onSubmit={handleCreate} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                            <div>
                                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 5 }}>Title *</label>
                                <input
                                    className="input-field"
                                    placeholder="e.g. CPU spike on api-service"
                                    value={createForm.title}
                                    onChange={e => setCreateForm({ ...createForm, title: e.target.value })}
                                    required
                                />
                            </div>
                            <div>
                                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 5 }}>Description</label>
                                <textarea
                                    className="input-field"
                                    placeholder="What happened? Impact? Steps to reproduce?"
                                    value={createForm.description}
                                    onChange={e => setCreateForm({ ...createForm, description: e.target.value })}
                                    rows={3}
                                    style={{ resize: 'vertical' }}
                                />
                            </div>
                            <div>
                                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 5 }}>Severity</label>
                                <select
                                    className="input-field"
                                    value={createForm.severity}
                                    onChange={e => setCreateForm({ ...createForm, severity: e.target.value })}
                                >
                                    <option value="critical"><Icon name="fail" /> Critical</option>
                                    <option value="high"><Icon name="warning" /> High</option>
                                    <option value="medium"><Icon name="warning" /> Medium</option>
                                    <option value="low"><Icon name="ok" /> Low</option>
                                </select>
                            </div>
                            <div style={{ display: 'flex', gap: 10 }}>
                                <button type="submit" className="btn-primary" disabled={creating} style={{ flex: 1, justifyContent: 'center' }}>
                                    {creating ? 'Creating...' : 'Create Incident'}
                                </button>
                                <button type="button" onClick={() => setShowCreate(false)} style={{
                                    padding: '10px 16px', borderRadius: 8, background: 'none',
                                    border: '1px solid var(--border-color)', color: 'var(--text-secondary)', cursor: 'pointer',
                                }}>Cancel</button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            <style>{`
                @keyframes pulse-ring {
                    0%, 100% { box-shadow: 0 0 0 0 rgba(212, 162, 74,0.3); }
                    50% { box-shadow: 0 0 0 8px rgba(212, 162, 74,0); }
                }
            `}</style>
        </div>
    );
}
