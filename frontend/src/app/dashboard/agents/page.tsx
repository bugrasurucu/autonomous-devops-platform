'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useToast } from '@/components/Toast';
import { Empty, ErrorNote, Loading, PageHead, Panel, useData } from '@/components/ui';
import { api } from '@/lib/api';
import { ago, tokens, usd } from '@/lib/format';
import { useLiveEvent } from '@/lib/live';
import type { Agent, AgentExecution, AgentStep, ModelInfo } from '@/lib/types';

const STAGE_TITLE: Record<string, string> = {
    analyze: 'analysis',
    generate: 'generation',
    verify: 'scans',
    cost: 'cost',
    approval: 'approval',
    provision: 'provisioning',
    release: 'release',
};

export default function AgentsPage() {
    const agents = useData(() => api.agents.list());
    const models = useData(() => api.agents.models());
    const tools = useData(() => api.agents.tools());
    const [selected, setSelected] = useState<string | null>(null);

    if (agents.loading) return <Loading />;
    if (agents.error) return <ErrorNote error={agents.error} retry={agents.reload} />;
    const list = agents.data ?? [];
    const agent = list.find((a) => a.id === selected) ?? list[0];
    const noKeys = list.length > 0 && !Object.values(list[0].keys).some(Boolean);

    return (
        <>
            <PageHead
                title="Agents"
                lead="Each stage of the pipeline belongs to one agent. The checks run whether or not a model is configured; with a model, the agent also reviews the results and can be asked to investigate with its tools."
            />
            {noKeys && (
                <div className="notice" style={{ marginBottom: 18 }}>
                    <div>
                        <strong>No model key yet.</strong> The pipeline runs every scan and check without one, but agent reviews and tasks need a Gemini, Anthropic or OpenAI key, or a local Ollama.{' '}
                        <Link href="/dashboard/settings">Add a key in Settings</Link>
                    </div>
                </div>
            )}

            <div className="table-wrap panel" style={{ marginBottom: 18 }}>
                <table className="table">
                    <thead>
                        <tr>
                            <th>Agent</th>
                            <th>Owns</th>
                            <th>Model</th>
                            <th className="right">Calls this month</th>
                            <th className="right">Tokens</th>
                            <th className="right">Cost</th>
                        </tr>
                    </thead>
                    <tbody>
                        {list.map((a) => (
                            <tr key={a.id} style={a.id === agent?.id ? { background: 'var(--bg-tertiary)' } : undefined}>
                                <td>
                                    <button className="cell-link" onClick={() => setSelected(a.id)} style={{ background: 'none', border: 0, padding: 0, font: 'inherit', fontWeight: 600, color: 'var(--text-primary)', cursor: 'pointer' }} aria-pressed={a.id === agent?.id}>
                                        {a.name}
                                    </button>
                                    {!a.enabled && <span className="stamp notrun" style={{ marginLeft: 8 }}>off</span>}
                                    <div className="mono muted" style={{ fontSize: 12 }}>
                                        {a.id}
                                    </div>
                                </td>
                                <td className="small secondary">{a.stages.map((s) => STAGE_TITLE[s] ?? s).join(', ')}</td>
                                <td className="small mono nowrap">{a.model ?? <span className="muted">none</span>}</td>
                                <td className="right num small">{a.month.calls}</td>
                                <td className="right num small">{tokens(a.month.inputTokens + a.month.outputTokens)}</td>
                                <td className="right num small">{usd(a.month.costUsd, 4)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            {agent && (
                <div className="grid-main">
                    <div className="stack">
                        <RunTask agent={agent} />
                        <History agentId={agent.id} />
                    </div>
                    <div className="stack">
                        <Configure key={agent.id} agent={agent} models={models.data ?? []} onSaved={agents.reload} />
                        <Panel title="Tools">
                            <p className="small secondary" style={{ marginBottom: 10 }}>
                                {agent.duty}
                            </p>
                            <ul style={{ listStyle: 'none' }}>
                                {agent.tools.map((t) => {
                                    const info = tools.data?.find((x) => x.name === t);
                                    return (
                                        <li key={t} style={{ padding: '7px 0', borderTop: '1px solid var(--border-color)' }}>
                                            <span className="mono small" style={{ fontWeight: 600 }}>
                                                {t}
                                            </span>
                                            {info && <div className="small muted">{info.description}</div>}
                                        </li>
                                    );
                                })}
                            </ul>
                        </Panel>
                    </div>
                </div>
            )}
        </>
    );
}

function RunTask({ agent }: { agent: Agent }) {
    const toast = useToast();
    const deployments = useData(() => api.deployments.list(50));
    const [task, setTask] = useState('');
    const [deployId, setDeployId] = useState('');
    const [running, setRunning] = useState(false);
    const [steps, setSteps] = useState<AgentStep[]>([]);
    const [result, setResult] = useState<AgentExecution | null>(null);

    useLiveEvent('AGENT_STEP', (p) => {
        if (running && p?.agentId === agent.id && p.step) setSteps((s) => [...s.filter((x) => x.n !== p.step.n), p.step]);
    });

    const run = async (e: React.FormEvent) => {
        e.preventDefault();
        setRunning(true);
        setSteps([]);
        setResult(null);
        try {
            const r = await api.agents.run(agent.id, task.trim(), deployId || undefined);
            setResult(r);
            setSteps(r.steps);
        } catch (err: any) {
            toast.error('The task did not run', err.message);
        } finally {
            setRunning(false);
        }
    };

    const examples: Record<string, string> = {
        'bootstrap-agent': 'What does this repository need to run in production?',
        'infra-agent': 'Is the generated infrastructure missing anything for production?',
        'pipeline-agent': 'Explain the scan findings and which ones matter.',
        'finops-agent': 'Where could this deployment cost less?',
        'sre-agent': 'Is the release healthy? Check its logs and status.',
    };

    return (
        <Panel title={`Ask the ${agent.name} agent`}>
            <form onSubmit={run}>
                <label className="label" htmlFor="task">
                    Task
                </label>
                <textarea id="task" className="input-field" rows={3} value={task} onChange={(e) => setTask(e.target.value)} placeholder={examples[agent.id]} maxLength={2000} required />
                <div className="row" style={{ marginTop: 12, flexWrap: 'nowrap' }}>
                    <select className="input-field" value={deployId} onChange={(e) => setDeployId(e.target.value)} aria-label="Deployment to work on" style={{ flex: 1 }}>
                        <option value="">No deployment</option>
                        {(deployments.data ?? []).map((d) => (
                            <option key={d.deployId} value={d.deployId}>
                                {d.projectName} ({d.deployId})
                            </option>
                        ))}
                    </select>
                    <button className="btn-primary" type="submit" disabled={running || !task.trim() || !agent.enabled || !agent.model}>
                        {running ? 'Working' : 'Run'}
                    </button>
                </div>
                {!agent.model && <p className="hint">This agent has no model. Add a key in Settings or pick a model on the right.</p>}
                {!agent.enabled && <p className="hint">This agent is turned off.</p>}
            </form>

            {(running || steps.length > 0) && (
                <ol style={{ listStyle: 'none', marginTop: 16 }}>
                    {steps.map((s) => (
                        <StepView key={s.n} s={s} />
                    ))}
                    {running && (
                        <li className="row small muted" style={{ padding: '8px 0' }}>
                            <span className="orbit-loader" style={{ width: 14, height: 14 }} /> thinking
                        </li>
                    )}
                </ol>
            )}
            {result && (
                <div className="review" style={{ borderLeftColor: result.status === 'completed' ? 'var(--success)' : 'var(--danger)' }}>
                    <div className="review-head">
                        {result.status === 'completed' ? 'Answer' : 'Failed'}, {result.steps.length} steps, {((result.durationMs ?? 0) / 1000).toFixed(1)} s
                    </div>
                    {result.result}
                </div>
            )}
        </Panel>
    );
}

function StepView({ s }: { s: AgentStep }) {
    return (
        <li className="check" style={{ gridTemplateColumns: '40px minmax(0, 1fr)' }}>
            <span className="mono muted small">{s.n}</span>
            <div style={{ minWidth: 0 }}>
                {s.thought && <div className="secondary">{s.thought}</div>}
                {s.tool && (
                    <div style={{ marginTop: 4 }}>
                        <span className="mono small" style={{ fontWeight: 600 }}>
                            {s.tool}
                        </span>
                        {s.input !== undefined && <span className="mono muted small"> {JSON.stringify(s.input).slice(0, 160)}</span>}
                    </div>
                )}
                {s.observation && (
                    <details style={{ marginTop: 4 }}>
                        <summary className="small muted" style={{ cursor: 'pointer' }}>
                            What the tool returned
                        </summary>
                        <pre className="code-view" tabIndex={0} style={{ marginTop: 6, maxHeight: 220, borderRadius: 5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                            {s.observation}
                        </pre>
                    </details>
                )}
                {s.error && <div className="small" style={{ color: 'var(--danger)' }}>{s.error}</div>}
            </div>
        </li>
    );
}

function History({ agentId }: { agentId: string }) {
    const runs = useData(() => api.agents.executions(agentId, 15), [agentId]);
    const [open, setOpen] = useState<string | null>(null);
    return (
        <Panel title="Earlier tasks" flush>
            {runs.loading && <Loading />}
            {runs.data?.length === 0 && <Empty title="No tasks yet">Tasks you run are kept here with every step and tool call. Pipeline reviews are on each deployment.</Empty>}
            <ul style={{ listStyle: 'none' }}>
                {(runs.data ?? []).map((r) => (
                    <li key={r.id} style={{ borderTop: '1px solid var(--border-color)', padding: '10px 16px' }}>
                        <button onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id} className="row" style={{ width: '100%', background: 'none', border: 0, padding: 0, color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer', flexWrap: 'nowrap' }}>
                            <span className={`stamp ${r.status === 'completed' ? 'real' : r.status === 'failed' ? 'failed' : 'live'}`}>{r.status === 'completed' ? 'answered' : r.status}</span>
                            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.task}</span>
                            <span className="small muted" style={{ whiteSpace: 'nowrap' }}>
                                {ago(r.createdAt)}
                            </span>
                        </button>
                        {open === r.id && (
                            <div style={{ marginTop: 8 }}>
                                <ol style={{ listStyle: 'none' }}>
                                    {r.steps.map((s) => (
                                        <StepView key={s.n} s={s} />
                                    ))}
                                </ol>
                                {r.result && <div className="review">{r.result}</div>}
                            </div>
                        )}
                    </li>
                ))}
            </ul>
        </Panel>
    );
}

function Configure({ agent, models, onSaved }: { agent: Agent; models: ModelInfo[]; onSaved: () => void }) {
    const toast = useToast();
    const [model, setModel] = useState(agent.configuredModel ?? '');
    const [prompt, setPrompt] = useState(agent.customPrompt ?? '');
    const [enabled, setEnabled] = useState(agent.enabled);
    const [busy, setBusy] = useState(false);
    const usable = (m: ModelInfo) => agent.keys[m.provider];

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        try {
            await api.agents.configure(agent.id, { model, customPrompt: prompt, enabled });
            toast.success('Agent saved', agent.name);
            onSaved();
        } catch (err: any) {
            toast.error('Could not save', err.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Panel title="Model and instructions">
            <form onSubmit={save}>
                <div className="field">
                    <label className="label" htmlFor="model">
                        Model
                    </label>
                    <select id="model" className="input-field" value={model} onChange={(e) => setModel(e.target.value)}>
                        <option value="">Default for the first key you added{agent.model && !agent.configuredModel ? ` (${agent.model})` : ''}</option>
                        {models.map((m) => (
                            <option key={m.id} value={m.id} disabled={!usable(m) && m.id !== model}>
                                {m.name}
                                {usable(m) ? '' : ' (no key)'}
                            </option>
                        ))}
                    </select>
                    {models.find((m) => m.id === model)?.note && <p className="hint">{models.find((m) => m.id === model)!.note}</p>}
                </div>
                <div className="field">
                    <label className="label" htmlFor="prompt">
                        Extra instructions
                    </label>
                    <textarea id="prompt" className="input-field" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={2000} placeholder="For example: our services must run as non-root and log JSON." />
                    <p className="hint">Added to the agent&apos;s own instructions for reviews and tasks.</p>
                </div>
                <label className="row small" style={{ marginTop: 14, cursor: 'pointer' }}>
                    <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Reviews and tasks are on
                </label>
                <p className="hint">Turning an agent off skips its reviews; the checks of its stages still run.</p>
                <button className="btn-primary" type="submit" disabled={busy} style={{ marginTop: 14 }}>
                    {busy ? 'Saving' : 'Save'}
                </button>
            </form>
        </Panel>
    );
}
