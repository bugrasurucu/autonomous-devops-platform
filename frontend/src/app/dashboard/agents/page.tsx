'use client';

import { useEffect, useState, useRef } from 'react';
import { Icon, Glyph } from '@/components/Icon';
import { api } from '@/lib/api';

const STEP_ICONS: Record<string, React.ReactNode> = { reason: <Icon name="brain" />, act: <Icon name="wrench" />, observe: <Icon name="eye" /> };
const STEP_COLORS: Record<string, string> = { reason: '#d4a24a', act: '#d9a441', observe: '#68b88a' };
const STEP_LABELS: Record<string, string> = { reason: 'REASON', act: 'ACT', observe: 'OBSERVE' };

// Backend returns `capabilities` array; UI expects tool objects with `.name`
function getTools(agent: any): { name: string }[] {
    if (Array.isArray(agent.tools) && agent.tools.length > 0) {
        return agent.tools.map((t: any) => (typeof t === 'string' ? { name: t } : t));
    }
    if (Array.isArray(agent.capabilities)) {
        return agent.capabilities.map((c: string) => ({ name: c }));
    }
    return [];
}

export default function AgentsPage() {
    const [agents, setAgents] = useState<any[]>([]);
    const [selected, setSelected] = useState<any>(null);
    const [executions, setExecutions] = useState<any[]>([]);
    const [activeExec, setActiveExec] = useState<any>(null);
    const [liveSteps, setLiveSteps] = useState<any[]>([]);
    const [liveToolCalls, setLiveToolCalls] = useState<any[]>([]);
    const [customTask, setCustomTask] = useState('');
    const [deployments, setDeployments] = useState<any[]>([]);
    const [targetDeploymentId, setTargetDeploymentId] = useState('');
    const [triggering, setTriggering] = useState(false);
    const [toolCatalog, setToolCatalog] = useState<any[]>([]);
    const [benchmarkData, setBenchmarkData] = useState<any>(null);
    const [runningBenchmark, setRunningBenchmark] = useState(false);
    const [showToolsModal, setShowToolsModal] = useState(false);
    const [showByoaModal, setShowByoaModal] = useState(false);
    const [runtimeProfile, setRuntimeProfile] = useState<any>(null);
    const [byoaName, setByoaName] = useState('Security Compliance Auditor');
    const [byoaRole, setByoaRole] = useState('SOC2 & HIPAA Compliance');
    const [byoaDesc, setByoaDesc] = useState('Audits multi-cloud OpenTofu plans and K8s manifests against SOC2 Type II & HIPAA controls in an isolated namespace.');
    const [byoaCapabilities, setByoaCapabilities] = useState('soc2-audit, hipaa-gate, opa-policy, sbom-verify');
    const [byoaMcpServers, setByoaMcpServers] = useState('byoa-compliance-mcp, opa-rego-mcp');
    const [byoaPrompt, setByoaPrompt] = useState('');
    const [byoaModel, setByoaModel] = useState('gemini-2.5-flash');
    const [registeringByoa, setRegisteringByoa] = useState(false);
    const [selectedToolName, setSelectedToolName] = useState('repo.read_file');
    const [toolEnvironment, setToolEnvironment] = useState('production');
    const [toolApprovedByHuman, setToolApprovedByHuman] = useState(false);
    const [invokingTool, setInvokingTool] = useState(false);
    const [toolRunResult, setToolRunResult] = useState<any>(null);

    const handleRegisterByoa = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!byoaName.trim() || !byoaRole.trim()) return;
        setRegisteringByoa(true);
        try {
            const caps = byoaCapabilities.split(',').map((s) => s.trim()).filter(Boolean);
            const mcps = byoaMcpServers.split(',').map((s) => s.trim()).filter(Boolean);
            const res: any = await api.registerCustomAgent({
                name: byoaName.trim(),
                role: byoaRole.trim(),
                description: byoaDesc.trim(),
                emoji: '🧩',
                color: '#8fa3b8',
                capabilities: caps.length ? caps : ['custom-runbook', 'repo-audit'],
                mcpServers: mcps.length ? mcps : ['byoa-mcp-server'],
                customPrompt: byoaPrompt.trim() || undefined,
                model: byoaModel || 'gemini-2.5-flash',
            });
            if (res?.agent) {
                const updated = await api.getAgents();
                setAgents(updated);
                setSelected(res.agent);
                setShowByoaModal(false);
            }
        } catch {
            // ignore
        } finally {
            setRegisteringByoa(false);
        }
    };

    const handleDeleteByoa = async (e: React.MouseEvent, agentId: string) => {
        e.stopPropagation();
        try {
            await api.deleteCustomAgent(agentId);
            const updated = await api.getAgents();
            setAgents(updated);
            if (selected?.id === agentId) {
                setSelected(updated[0] || null);
            }
        } catch {
            // ignore
        }
    };

    const handleInvokeTool = async () => {
        if (!selected || !selectedToolName) return;
        setInvokingTool(true);
        setToolRunResult(null);
        try {
            const targetDep = deployments.find((d) => d.deployId === targetDeploymentId || d.id === targetDeploymentId);
            const res = await api.invokeAgentTool(selected.id, selectedToolName, {
                provider: targetDep?.provider || 'aws',
                region: targetDep?.region || 'us-east-1',
                projectName: targetDep?.projectName || 'orbitron-service',
                environment: toolEnvironment,
                budget: targetDep?.budget || 120,
                approvedByHuman: toolApprovedByHuman,
            });
            setToolRunResult(res);
            const [execs, updatedAgents] = await Promise.all([
                api.getAgentExecutions(selected.id, 8),
                api.getAgents(),
            ]);
            setExecutions(execs);
            setAgents(updatedAgents);
        } catch (err: any) {
            setToolRunResult({ error: err?.message || 'Tool invocation failed' });
        } finally {
            setInvokingTool(false);
        }
    };

    const handleRunBenchmark = async () => {
        setRunningBenchmark(true);
        try {
            const res = await api.runAgentBenchmark();
            setBenchmarkData(res);
        } catch {
            // fallback ignored
        } finally {
            setRunningBenchmark(false);
        }
    };

    useEffect(() => {
        api.getAgentTools()
            .then((res: any) => {
                if (Array.isArray(res?.tools)) setToolCatalog(res.tools);
                else if (Array.isArray(res)) setToolCatalog(res);
            })
            .catch(() => {});
        api.getAgentRuntimeProfile()
            .then((profile: any) => setRuntimeProfile(profile))
            .catch(() => {});
        api.getDeployments(15)
            .then((deps: any) => {
                if (Array.isArray(deps)) setDeployments(deps);
            })
            .catch(() => {});
    }, []);

    // Use a ref for selected so the polling interval doesn't depend on it
    const selectedRef = useRef<any>(null);
    selectedRef.current = selected;

    // Load agents on mount; poll every 4 s — never re-creates due to stale closure
    useEffect(() => {
        let cancelled = false;

        const load = async () => {
            try {
                const data = await api.getAgents();
                if (cancelled || !Array.isArray(data)) return;
                setAgents(data);
                // Sync the selected agent state or honor `?agent=<id>` deep-link
                const cur = selectedRef.current;
                if (cur) {
                    const updated = data.find((a: any) => a.id === cur.id);
                    if (updated) setSelected(updated);
                } else if (data.length > 0) {
                    const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
                    const requestedAgentId = params?.get('agent');
                    const requestedDeployId = params?.get('deploymentId');
                    if (requestedDeployId) setTargetDeploymentId(requestedDeployId);
                    const initial = (requestedAgentId && data.find((a: any) => a.id === requestedAgentId)) || data[0];
                    setSelected(initial);
                    api.getAgentExecutions(initial.id, 8).then(setExecutions).catch(() => {});
                }
            } catch { /* ignore */ }
        };

        load();
        const interval = setInterval(load, 4000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, []); // ← empty deps: runs once, no infinite loop

    const selectAgent = async (agent: any) => {
        setSelected(agent);
        setActiveExec(null);
        setLiveSteps([]);
        setLiveToolCalls([]);
        setToolRunResult(null);
        try {
            const execs = await api.getAgentExecutions(agent.id, 8);
            setExecutions(execs);
        } catch { setExecutions([]); }
    };

    const triggerAgent = async () => {
        const cur = selectedRef.current;
        if (!cur) return;
        setTriggering(true);
        setLiveSteps([]);
        setLiveToolCalls([]);
        setActiveExec(null);
        try {
            await api.triggerAgent(cur.id, customTask || undefined, targetDeploymentId || undefined);
            setCustomTask('');

            // Poll for real execution steps from the backend
            let attempts = 0;
            const maxAttempts = 15; // ~30 seconds max
            const pollInterval = 1500;

            const poll = async () => {
                attempts++;
                try {
                    const execs = await api.getAgentExecutions(cur.id, 1);
                    if (execs.length > 0) {
                        const latest = execs[0];
                        // Try to get detailed steps & tool calls from the execution
                        const detail = await api.getAgentExecutionSteps(cur.id, latest.id);
                        if (detail && Array.isArray(detail.steps) && detail.steps.length > 0) {
                            setLiveSteps(detail.steps.map((s: any, i: number) => ({
                                ...s,
                                id: `live-${i}`,
                                timestamp: s.timestamp || new Date().toISOString(),
                            })));
                        }
                        if (detail && Array.isArray(detail.toolCalls)) {
                            setLiveToolCalls(detail.toolCalls);
                        }
                        if (latest.status === 'completed' || latest.status === 'failed') {
                            if (detail && (!detail.steps || detail.steps.length === 0)) {
                                setLiveSteps([{
                                    id: 'summary',
                                    type: latest.status === 'completed' ? 'observe' : 'reason',
                                    content: latest.result || `Agent ${latest.status}.`,
                                    timestamp: latest.completedAt || new Date().toISOString(),
                                }]);
                            }
                            setExecutions(await api.getAgentExecutions(cur.id, 8));
                            setTriggering(false);
                            return;
                        }
                    }
                } catch { /* backend may be catching up */ }

                if (attempts < maxAttempts) {
                    setTimeout(poll, pollInterval);
                } else {
                    setLiveSteps(prev => prev.length > 0 ? prev : [{
                        id: 'timeout',
                        type: 'observe',
                        content: 'Agent is still processing. Check back shortly.',
                        timestamp: new Date().toISOString(),
                    }]);
                    try { setExecutions(await api.getAgentExecutions(cur.id, 8)); } catch {}
                    setTriggering(false);
                }
            };

            setTimeout(poll, 1000);
        } catch (e: any) {
            alert(e.message);
            setTriggering(false);
        }
    };

    const viewExecution = async (exec: any) => {
        const cur = selectedRef.current;
        setActiveExec(exec);
        setLiveSteps([]);
        setLiveToolCalls([]);
        try {
            const detail = await api.getAgentExecutionSteps(cur?.id, exec.id);
            if (detail?.steps) setLiveSteps(detail.steps);
            if (Array.isArray(detail?.toolCalls)) setLiveToolCalls(detail.toolCalls);
        } catch { /* ignore */ }
    };

    return (
        <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, flexWrap: 'wrap', gap: 12 }}>
                <div>
                    <h1 style={{ fontSize: 22, fontWeight: 700 }}><span className="gradient-text">Agent Management</span></h1>
                    <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginTop: 4 }}>
                        ReAct-driven autonomous agents with deterministic MCP tool-calling & guardrail policies
                    </p>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                        onClick={() => setShowByoaModal(v => !v)}
                        style={{
                            padding: '8px 14px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                            background: 'rgba(192,132,252,0.15)', border: '1px solid rgba(192,132,252,0.35)', color: '#8fa3b8',
                        }}
                    >
                        <Icon name="puzzle" /> BYOA & Air-Gapped Runtime
                    </button>
                    <button
                        onClick={() => setShowToolsModal(v => !v)}
                        style={{
                            padding: '8px 14px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                            background: 'rgba(217, 164, 65,0.14)', border: '1px solid rgba(217, 164, 65,0.35)', color: '#d9a441',
                        }}
                    >
                        Tool Guardrails ({toolCatalog.length || 8})
                    </button>
                    <button
                        onClick={handleRunBenchmark}
                        disabled={runningBenchmark}
                        style={{
                            padding: '8px 14px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                            background: 'rgba(104, 184, 138,0.15)', border: '1px solid rgba(104, 184, 138,0.35)', color: '#68b88a',
                        }}
                    >
                        {runningBenchmark ? 'Running 10-Stack Benchmark...' : 'Run 10-Stack Benchmark Suite'}
                    </button>
                </div>
            </div>

            {/* BYOA & Air-Gapped Runtime Modal (Faz 11 — Z1 & Z2) */}
            {showByoaModal && (
                <div className="glass-card" style={{ padding: 18, marginBottom: 18, border: '1px solid rgba(192,132,252,0.35)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                        <h3 style={{ fontSize: 14, fontWeight: 700, color: '#8fa3b8' }}>
                            <Icon name="puzzle" /> Bring Your Own Agent (BYOA) & Air-Gapped / On-Prem Runtime Profile
                        </h3>
                        <button onClick={() => setShowByoaModal(false)} style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 12 }}>✕ Close</button>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                        <form onSubmit={handleRegisterByoa} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <div style={{ fontSize: 12, fontWeight: 700, color: '#ece9e2' }}>Register Custom Agent in Isolated Namespace</div>
                            <input
                                value={byoaName}
                                onChange={e => setByoaName(e.target.value)}
                                placeholder="Agent Name"
                                style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(15,23,42,0.8)', border: '1px solid var(--border-color)', color: '#fff', fontSize: 12 }}
                            />
                            <input
                                value={byoaRole}
                                onChange={e => setByoaRole(e.target.value)}
                                placeholder="Role / Specialty"
                                style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(15,23,42,0.8)', border: '1px solid var(--border-color)', color: '#fff', fontSize: 12 }}
                            />
                            <textarea
                                value={byoaDesc}
                                onChange={e => setByoaDesc(e.target.value)}
                                rows={2}
                                placeholder="Agent Description"
                                style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(15,23,42,0.8)', border: '1px solid var(--border-color)', color: '#fff', fontSize: 12 }}
                            />
                            <input
                                value={byoaCapabilities}
                                onChange={e => setByoaCapabilities(e.target.value)}
                                placeholder="Capabilities (comma-separated, e.g. soc2-audit, opa-policy)"
                                style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(15,23,42,0.8)', border: '1px solid var(--border-color)', color: '#fff', fontSize: 12 }}
                            />
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                                <input
                                    value={byoaMcpServers}
                                    onChange={e => setByoaMcpServers(e.target.value)}
                                    placeholder="MCP Servers (comma-separated)"
                                    style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(15,23,42,0.8)', border: '1px solid var(--border-color)', color: '#fff', fontSize: 12 }}
                                />
                                <input
                                    value={byoaModel}
                                    onChange={e => setByoaModel(e.target.value)}
                                    placeholder="LLM Model (e.g. gemini-2.5-flash)"
                                    style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(15,23,42,0.8)', border: '1px solid var(--border-color)', color: '#fff', fontSize: 12 }}
                                />
                            </div>
                            <input
                                value={byoaPrompt}
                                onChange={e => setByoaPrompt(e.target.value)}
                                placeholder="Custom System Instructions (optional)"
                                style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(15,23,42,0.8)', border: '1px solid var(--border-color)', color: '#fff', fontSize: 12 }}
                            />
                            <button
                                type="submit"
                                disabled={registeringByoa}
                                style={{
                                    padding: '8px 14px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                                    background: '#d4a24a', color: '#1a1d21', border: 'none',
                                }}
                            >
                                {registeringByoa ? 'Provisioning Namespace...' : '➕ Deploy Custom BYOA Agent'}
                            </button>
                        </form>
                        <div style={{ padding: 12, borderRadius: 10, background: 'rgba(15,23,42,0.65)', border: '1px solid rgba(255,255,255,0.06)', fontSize: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                            <div style={{ fontSize: 12, fontWeight: 700, color: '#8fa3b8' }}><Icon name="lock" /> Air-Gapped / On-Premises Configuration (Z2)</div>
                            <div><strong>Mode:</strong> <code style={{ color: '#68b88a' }}>{runtimeProfile?.mode || 'hybrid-cloud-control-plane'}</code></div>
                            <div><strong>Local LLM (Ollama):</strong> <code style={{ color: '#c5c9ce' }}>{runtimeProfile?.llmProviders?.ollamaLocal || 'http://localhost:11434'}</code></div>
                            <div><strong>Private Harbor Registry:</strong> <code style={{ color: '#c5c9ce' }}>{runtimeProfile?.registries?.harborOnPrem || 'harbor.internal.corp/orbitron'}</code></div>
                            <div><strong>OpenTofu Provider Mirror:</strong> <code style={{ color: '#c5c9ce' }}>{runtimeProfile?.registries?.openTofuProviderMirror || 'https://mirror.internal.corp/opentofu'}</code></div>
                            <div><strong>Namespace Isolation:</strong> <code style={{ color: '#d9a441' }}>{runtimeProfile?.kagentRuntime?.namespaceIsolation || 'tenant-<orgId> NetworkPolicy enforced'}</code></div>
                        </div>
                    </div>
                </div>
            )}

            {/* Deterministic Tool Guardrail Catalog */}
            {showToolsModal && toolCatalog.length > 0 && (
                <div className="glass-card" style={{ padding: 18, marginBottom: 18, border: '1px solid rgba(217, 164, 65,0.3)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                        <h3 style={{ fontSize: 14, fontWeight: 700, color: '#d9a441' }}>
                            Deterministic Agent Tool Catalog & Production Guardrail Policy
                        </h3>
                        <button onClick={() => setShowToolsModal(false)} style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 12 }}>✕ Close</button>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: 10 }}>
                        {toolCatalog.map((tool: any) => {
                            const toolName = tool.name || tool.id || 'unknown';
                            return (
                                <div key={toolName} style={{
                                    padding: 12, borderRadius: 8, background: 'rgba(15,23,42,0.6)',
                                    border: `1px solid ${tool.requiresApprovalInProd ? 'rgba(224, 108, 94,0.3)' : 'rgba(104, 184, 138,0.2)'}`,
                                }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                                        <code style={{ fontSize: 12, fontWeight: 700, color: '#d4a24a' }}>{toolName}</code>
                                        <span style={{
                                            fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 4,
                                            background: tool.requiresApprovalInProd ? 'rgba(224, 108, 94,0.15)' : 'rgba(104, 184, 138,0.15)',
                                            color: tool.requiresApprovalInProd ? '#e06c5e' : '#68b88a',
                                        }}>
                                            {tool.requiresApprovalInProd ? 'HITL Approval' : '✓ Auto-Allowed'}
                                        </span>
                                    </div>
                                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 6 }}>{tool.description}</div>
                                    <div style={{ fontSize: 10, color: '#a2a9b1' }}>
                                        Allowed Agents: <strong>{(tool.allowedAgents || []).join(', ')}</strong>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* 10-Stack Multi-Cloud Benchmark Results */}
            {benchmarkData && (
                <div className="glass-card" style={{ padding: 18, marginBottom: 18, border: '1px solid rgba(104, 184, 138,0.3)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
                        <div>
                            <h3 style={{ fontSize: 14, fontWeight: 700, color: '#68b88a' }}>
                                 10-Stack Multi-Cloud Evaluation Benchmark — {benchmarkData.passedCount ?? benchmarkData.passed ?? 0}/{benchmarkData.totalArchetypes ?? benchmarkData.totalStacks ?? 10} Passed ({benchmarkData.passRatePercent ?? benchmarkData.passRatePct ?? 100}%)
                            </h3>
                            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                                End-to-end verification across Repo Analysis → OpenTofu Plan Diff → Checkov Security Gate → Infracost Multi-Cloud Gate
                            </div>
                        </div>
                        <button onClick={() => setBenchmarkData(null)} style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 12 }}>✕ Hide</button>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, textAlign: 'left' }}>
                            <thead>
                                <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)', color: 'var(--text-secondary)' }}>
                                    <th style={{ padding: '8px 10px' }}>Stack Archetype</th>
                                    <th style={{ padding: '8px 10px' }}>Cloud Provider</th>
                                    <th style={{ padding: '8px 10px' }}>OpenTofu Resources</th>
                                    <th style={{ padding: '8px 10px' }}>Security Score</th>
                                    <th style={{ padding: '8px 10px' }}>Est. Cost</th>
                                    <th style={{ padding: '8px 10px' }}>Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(Array.isArray(benchmarkData.results) ? benchmarkData.results : []).map((r: any) => (
                                    <tr key={r.id || r.stack} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                                        <td style={{ padding: '8px 10px', fontWeight: 600 }}>
                                            <div>{r.name || r.stack}</div>
                                            {r.framework && <div style={{ fontSize: 10, color: '#a2a9b1' }}>{r.stack} · {r.framework}</div>}
                                        </td>
                                        <td style={{ padding: '8px 10px', fontFamily: 'JetBrains Mono, monospace', color: '#d4a24a' }}>{r.provider?.toUpperCase()}</td>
                                        <td style={{ padding: '8px 10px', fontFamily: 'JetBrains Mono, monospace', color: '#68b88a' }}>+{r.resourcesPlanned ?? r.planResourcesAdded ?? 0} resources</td>
                                        <td style={{ padding: '8px 10px' }}>{r.securityScore}%</td>
                                        <td style={{ padding: '8px 10px', color: '#d9a441', fontWeight: 600 }}>${r.estimatedMonthlyUsd}/mo</td>
                                        <td style={{ padding: '8px 10px' }}>
                                            <span style={{
                                                padding: '2px 8px', borderRadius: 10, fontSize: 10, fontWeight: 700,
                                                background: r.passed ? 'rgba(104, 184, 138,0.15)' : 'rgba(224, 108, 94,0.15)',
                                                color: r.passed ? '#68b88a' : '#e06c5e',
                                            }}>
                                                {r.passed ? '✓ PASS' : '✕ FAIL'}
                                            </span>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '300px 1fr', gap: 16, minHeight: '70vh' }}>
                {/* Left: Agent list */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {agents.map(agent => (
                        <div key={agent.id}
                            onClick={() => selectAgent(agent)}
                            className="glass-card"
                            style={{
                                padding: '14px 16px', cursor: 'pointer',
                                border: `1px solid ${selected?.id === agent.id ? agent.color + '60' : 'transparent'}`,
                                background: selected?.id === agent.id ? agent.color + '10' : undefined,
                                transition: 'all 0.15s',
                            }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <div style={{
                                    width: 38, height: 38, borderRadius: 10,
                                    background: agent.color + '20', border: `1.5px solid ${agent.color}40`,
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    fontSize: 18,
                                }}><Glyph value={agent.emoji} fallback={agent.letter} /></div>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ fontSize: 13, fontWeight: 600, color: selected?.id === agent.id ? agent.color : '#ece9e2' }}>
                                        {agent.name}
                                    </div>
                                    <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{agent.role}</div>
                                </div>
                                <div style={{
                                    width: 8, height: 8, borderRadius: '50%',
                                    background: agent.status === 'working' ? '#d4a24a' : agent.status === 'error' ? '#e06c5e' : '#3b424a',
                                    boxShadow: agent.status === 'working' ? `0 0 6px #d4a24a` : undefined,
                                    animation: agent.status === 'working' ? 'pulse 1.5s infinite' : undefined,
                                }} />
                            </div>
                            <div style={{ display: 'flex', gap: 8, marginTop: 8, fontSize: 11, color: 'var(--text-secondary)', alignItems: 'center' }}>
                                <span><Icon name="wrench" /> {getTools(agent).length} tools</span>
                                <span><Icon name="chart" /> {agent.stats?.totalRuns || 0} runs</span>
                                {agent.stats?.totalRuns ? <span style={{ color: '#68b88a' }}>✓ {agent.stats.successRate}%</span> : <span style={{ color: 'var(--text-muted)' }}>no runs yet</span>}
                                {agent.id?.startsWith('custom-') && (
                                    <button
                                        onClick={(e) => handleDeleteByoa(e, agent.id)}
                                        title="Remove custom BYOA agent"
                                        style={{
                                            marginLeft: 'auto', background: 'rgba(224, 108, 94,0.12)',
                                            border: '1px solid rgba(224, 108, 94,0.3)', color: '#e06c5e',
                                            borderRadius: 5, padding: '1px 6px', fontSize: 10, cursor: 'pointer',
                                        }}
                                    >
                                        
                                    </button>
                                )}
                            </div>
                        </div>
                    ))}
                </div>

                {/* Right: Agent detail + ReAct chain */}
                {!selected ? (
                    <div className="glass-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12 }}>
                        <span style={{ fontSize: 40 }}><Icon name="agent" /></span>
                        <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>Select an agent to view details and reasoning chain</p>
                    </div>
                ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                        {/* Agent header */}
                        <div className="glass-card" style={{ padding: 20 }}>
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14, marginBottom: 14 }}>
                                <div style={{
                                    width: 52, height: 52, borderRadius: 14,
                                    background: selected.color + '20', border: `2px solid ${selected.color}40`,
                                    display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 26,
                                }}><Glyph value={selected.emoji} /></div>
                                <div style={{ flex: 1 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                        <h2 style={{ fontSize: 17, fontWeight: 700, color: selected.color }}>{selected.name}</h2>
                                        <span style={{
                                            fontSize: 11, padding: '2px 9px', borderRadius: 6, fontWeight: 600,
                                            background: selected.status === 'working' ? 'rgba(212, 162, 74,0.2)' : 'rgba(30,41,59,0.5)',
                                            color: selected.status === 'working' ? '#d4a24a' : 'var(--text-secondary)',
                                        }}>{selected.status}</span>
                                    </div>
                                    <p style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                                        {selected.description}
                                    </p>
                                </div>
                            </div>

                            {/* MCP servers */}
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                                {selected.mcpServers?.map((s: string) => (
                                    <span key={s} style={{
                                        fontSize: 10, padding: '2px 7px', borderRadius: 5,
                                        background: 'rgba(212, 162, 74,0.1)', border: '1px solid rgba(212, 162, 74,0.2)',
                                        color: '#d4a24a', fontFamily: 'monospace',
                                    }}>{s}</span>
                                ))}
                            </div>

                            {/* Tool registry */}
                            <div style={{ marginBottom: 14 }}>
                                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 6, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Tool Registry</div>
                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                    {getTools(selected).map((t) => (
                                        <span key={t.name} style={{
                                            fontSize: 11, padding: '3px 9px', borderRadius: 6,
                                            background: 'rgba(217, 164, 65,0.08)', border: '1px solid rgba(217, 164, 65,0.2)',
                                            color: '#d9a441',
                                        }}><Icon name="wrench" /> {t.name}</span>
                                    ))}
                                </div>
                            </div>

                            {/* Trigger against optional deployment */}
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
                                {deployments.length > 0 && (
                                    <select
                                        className="input-field"
                                        style={{ minWidth: 190, fontSize: 12 }}
                                        value={targetDeploymentId}
                                        onChange={e => setTargetDeploymentId(e.target.value)}
                                    >
                                        <option value=""><Icon name="globe" /> Fleet-wide (no target deploy)</option>
                                        {deployments.map((d: any) => (
                                            <option key={d.id} value={d.deployId}>
                                                <Icon name="package" /> {d.projectName} ({d.environment} · {d.region})
                                            </option>
                                        ))}
                                    </select>
                                )}
                                <input
                                    className="input-field"
                                    style={{ flex: 1, minWidth: 200 }}
                                    placeholder={`Custom task for ${selected.name}... (optional)`}
                                    value={customTask}
                                    onChange={e => setCustomTask(e.target.value)}
                                    onKeyDown={e => e.key === 'Enter' && !triggering && triggerAgent()}
                                />
                                <button
                                    className="btn-primary"
                                    onClick={triggerAgent}
                                    disabled={triggering || selected.status === 'working'}
                                    style={{ whiteSpace: 'nowrap' }}
                                >
                                    {triggering || selected.status === 'working' ? 'Running...' : '▶ Trigger'}
                                </button>
                            </div>

                            {/* Direct Guardrail-Enforced Tool Runner */}
                            <div style={{
                                padding: 12, borderRadius: 10, background: 'rgba(15,23,42,0.55)',
                                border: '1px solid rgba(212, 162, 74,0.2)',
                            }}>
                                <div style={{ fontSize: 11, fontWeight: 700, color: '#d4a24a', marginBottom: 8 }}>
                                    <Icon name="zap" /> Direct Guardrail-Enforced Tool Execution
                                </div>
                                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                                    <select
                                        className="input-field"
                                        style={{ fontSize: 12, padding: '6px 10px' }}
                                        value={selectedToolName}
                                        onChange={e => setSelectedToolName(e.target.value)}
                                    >
                                        {(toolCatalog.length > 0 ? toolCatalog : [
                                            { name: 'repo.read_file' }, { name: 'iac.plan' }, { name: 'security.scan' },
                                            { name: 'cost.estimate' }, { name: 'cloud.metrics' }, { name: 'cloud.scale' },
                                            { name: 'deploy.rollback' }, { name: 'cloud.destroy' },
                                        ]).map((t: any) => (
                                            <option key={t.name} value={t.name}>{t.name}</option>
                                        ))}
                                    </select>
                                    <select
                                        className="input-field"
                                        style={{ fontSize: 12, padding: '6px 10px' }}
                                        value={toolEnvironment}
                                        onChange={e => setToolEnvironment(e.target.value)}
                                    >
                                        <option value="production">production</option>
                                        <option value="staging">staging</option>
                                        <option value="development">development</option>
                                    </select>
                                    {selectedToolName === 'cloud.destroy' && (
                                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#d9a441', cursor: 'pointer' }}>
                                            <input
                                                type="checkbox"
                                                checked={toolApprovedByHuman}
                                                onChange={e => setToolApprovedByHuman(e.target.checked)}
                                            />
                                            HITL Approved
                                        </label>
                                    )}
                                    <button
                                        onClick={handleInvokeTool}
                                        disabled={invokingTool}
                                        style={{
                                            padding: '6px 12px', borderRadius: 7, fontSize: 11, fontWeight: 700, cursor: 'pointer',
                                            background: 'rgba(104, 184, 138,0.16)', border: '1px solid rgba(104, 184, 138,0.35)', color: '#68b88a',
                                        }}
                                    >
                                        {invokingTool ? 'Executing...' : '▶ Run Tool'}
                                    </button>
                                </div>
                                {toolRunResult && (
                                    <div style={{
                                        marginTop: 10, padding: '8px 10px', borderRadius: 8, fontSize: 11,
                                        background: toolRunResult.guardrail?.allowed ? 'rgba(104, 184, 138,0.08)' : 'rgba(224, 108, 94,0.1)',
                                        border: `1px solid ${toolRunResult.guardrail?.allowed ? 'rgba(104, 184, 138,0.3)' : 'rgba(224, 108, 94,0.35)'}`,
                                    }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, fontWeight: 700 }}>
                                            <span style={{ color: toolRunResult.guardrail?.allowed ? '#68b88a' : '#e06c5e' }}>
                                                {toolRunResult.guardrail?.allowed ? 'GUARDRAIL ALLOWED' : 'GUARDRAIL BLOCKED'} — {toolRunResult.tool || selectedToolName}
                                            </span>
                                            {toolRunResult.durationMs && <span style={{ color: '#a2a9b1' }}>{toolRunResult.durationMs}ms</span>}
                                        </div>
                                        <div style={{ color: '#c5c9ce', fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}>
                                            {toolRunResult.output || toolRunResult.error}
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* ReAct Chain */}
                        <div className="glass-card" style={{ padding: 20, flex: 1 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                                <h3 style={{ fontSize: 14, fontWeight: 600 }}>
                                    <Icon name="search" /> Reasoning Chain {activeExec && <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>— {new Date(activeExec.createdAt).toLocaleString()}</span>}
                                </h3>
                                {executions.length > 0 && (
                                    <select
                                        className="input-field"
                                        style={{ padding: '4px 8px', fontSize: 11 }}
                                        onChange={e => {
                                            const exec = executions.find((x: any) => x.id === e.target.value);
                                            if (exec) viewExecution(exec);
                                        }}
                                        defaultValue=""
                                    >
                                        <option value="">Recent executions...</option>
                                        {executions.map((e: any) => (
                                            <option key={e.id} value={e.id}>
                                                {new Date(e.createdAt).toLocaleTimeString()} — {e.status} ({Math.round(e.durationMs / 1000)}s)
                                            </option>
                                        ))}
                                    </select>
                                )}
                            </div>

                            {liveSteps.length === 0 && !triggering ? (
                                <div style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--text-secondary)', fontSize: 13 }}>
                                    Trigger the agent to see the reasoning chain
                                </div>
                            ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 400, overflow: 'auto' }}>
                                    {liveSteps.map((step, i) => {
                                        const matchedCall = step.type === 'act'
                                            ? liveToolCalls.find((tc: any) => tc.tool === step.tool || tc.rawTool === step.tool)
                                            : null;
                                        return (
                                            <div key={step.id || i} style={{
                                                padding: '12px 14px', borderRadius: 10,
                                                background: (STEP_COLORS[step.type] || '#d4a24a') + '08',
                                                border: `1px solid ${(STEP_COLORS[step.type] || '#d4a24a')}25`,
                                                animation: 'fadeIn 0.3s ease',
                                            }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                                                    <span style={{ fontSize: 14 }}>{STEP_ICONS[step.type] || ''}</span>
                                                    <span style={{ fontSize: 11, fontWeight: 700, color: STEP_COLORS[step.type] || '#d4a24a', letterSpacing: '0.08em' }}>
                                                        {STEP_LABELS[step.type] || String(step.type || 'STEP').toUpperCase()}
                                                    </span>
                                                    {step.tool && (
                                                        <span style={{
                                                            fontSize: 10, padding: '1px 6px', borderRadius: 4,
                                                            background: 'rgba(217, 164, 65,0.1)', color: '#d9a441',
                                                            fontFamily: 'monospace',
                                                        }}>{step.tool}</span>
                                                    )}
                                                    {matchedCall && (
                                                        <span
                                                            title={matchedCall.guardrailReason}
                                                            style={{
                                                                fontSize: 10, padding: '1px 6px', borderRadius: 4, fontWeight: 700,
                                                                background: matchedCall.guardrailAllowed ? 'rgba(104, 184, 138,0.15)' : 'rgba(224, 108, 94,0.18)',
                                                                color: matchedCall.guardrailAllowed ? '#68b88a' : '#e06c5e',
                                                            }}
                                                        >
                                                            {matchedCall.guardrailAllowed ? 'Allowed' : 'Blocked'}
                                                        </span>
                                                    )}
                                                    <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--text-secondary)' }}>
                                                        {step.durationMs ? `${step.durationMs}ms` : ''}
                                                    </span>
                                                </div>
                                                <div style={{ fontSize: 12, color: '#c5c9ce', lineHeight: 1.6 }}>
                                                    {step.content || step.tool}
                                                </div>
                                                {step.input && Object.keys(step.input).length > 0 && (
                                                    <div style={{
                                                        marginTop: 6, padding: '5px 8px', borderRadius: 6,
                                                        background: 'rgba(212, 162, 74,0.08)', fontFamily: 'monospace',
                                                        fontSize: 10, color: '#8fa3b8', overflowX: 'auto',
                                                    }}>
                                                        input: {JSON.stringify(step.input)}
                                                    </div>
                                                )}
                                                {step.output && (
                                                    <div style={{
                                                        marginTop: 6, padding: '6px 10px', borderRadius: 6,
                                                        background: 'rgba(15,23,42,0.6)', fontFamily: 'monospace',
                                                        fontSize: 11, color: '#a2a9b1', overflowX: 'auto',
                                                    }}>
                                                        {step.output}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                    {(triggering || selected.status === 'working') && liveSteps.length < 6 && (
                                        <div style={{
                                            padding: '12px 14px', borderRadius: 10,
                                            background: 'rgba(212, 162, 74,0.06)',
                                            border: '1px solid rgba(212, 162, 74,0.2)',
                                            display: 'flex', alignItems: 'center', gap: 10, fontSize: 12,
                                            color: '#d4a24a',
                                        }}>
                                            <span style={{ animation: 'spin 1s linear infinite' }}>⟳</span>
                                            Thinking...
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </div>

            <style>{`
                @keyframes fadeIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
                @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
                @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
            `}</style>
        </div>
    );
}
