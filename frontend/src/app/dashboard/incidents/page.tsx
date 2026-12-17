'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Icon } from '@/components/Icon';
import { useToast } from '@/components/Toast';
import { Empty, ErrorNote, IncidentStamp, Loading, PageHead, Panel, useData } from '@/components/ui';
import { api } from '@/lib/api';
import { ago } from '@/lib/format';
import { useLiveEvent } from '@/lib/live';
import type { Incident } from '@/lib/types';

const TABS = [
    { id: 'open', label: 'Open', status: undefined as string | undefined },
    { id: 'resolved', label: 'Resolved', status: 'resolved' },
];

const SOURCE: Record<string, string> = { watcher: 'release watcher', prometheus: 'Prometheus', webhook: 'webhook', manual: 'reported by hand' };

export default function IncidentsPage() {
    const toast = useToast();
    const [tab, setTab] = useState('open');
    const stats = useData(() => api.incidents.stats());
    const list = useData(async () => {
        const rows = await api.incidents.list(tab === 'resolved' ? 'resolved' : undefined, 100);
        return tab === 'open' ? rows.filter((i) => i.status !== 'resolved') : rows;
    }, [tab]);
    const deployments = useData(() => api.deployments.list(100));
    const [busy, setBusy] = useState<string | null>(null);
    const [showNew, setShowNew] = useState(false);

    useLiveEvent(['INCIDENT_CREATED', 'INCIDENT_RESOLVED', 'DEPLOYMENT_UPDATED'], () => {
        list.reload();
        stats.reload();
    });

    const run = async (key: string, fn: () => Promise<unknown>, done: string) => {
        setBusy(key);
        try {
            await fn();
            toast.success(done);
            await Promise.all([list.reload(), stats.reload()]);
        } catch (e: any) {
            toast.error('That did not work', e.message);
        } finally {
            setBusy(null);
        }
    };

    const s = stats.data;
    return (
        <>
            <PageHead
                title="Incidents"
                lead="The release watcher probes every running release. Two failed checks in a row open an incident; it restarts the container, raises memory after an out-of-memory kill, then rolls back. An incident closes only when the app answers again."
                actions={
                    <>
                        <button
                            className="btn-ghost"
                            disabled={busy === 'check'}
                            onClick={() =>
                                run(
                                    'check',
                                    async () => {
                                        const r = await api.incidents.check();
                                        const bad = r.filter((x) => !x.ok).length;
                                        toast.info(`Checked ${r.length} release${r.length === 1 ? '' : 's'}`, bad ? `${bad} did not answer` : 'All answered');
                                    },
                                    'Check finished',
                                )
                            }
                        >
                            <Icon name="refresh" /> Check releases now
                        </button>
                        <button className="btn-primary" onClick={() => setShowNew((v) => !v)} aria-expanded={showNew}>
                            Report an incident
                        </button>
                    </>
                }
            />

            {s && (
                <div className="figures" style={{ marginBottom: 18 }}>
                    <div className="figure">
                        <div className="figure-value">{s.active + s.investigating}</div>
                        <div className="figure-label">Open now</div>
                    </div>
                    <div className="figure">
                        <div className="figure-value">{s.resolved}</div>
                        <div className="figure-label">Resolved, {s.autoResolved} without a person</div>
                    </div>
                    <div className="figure">
                        <div className="figure-value">{s.mttrMinutes === null ? 'None yet' : `${s.mttrMinutes} min`}</div>
                        <div className="figure-label">Mean time to resolve</div>
                    </div>
                </div>
            )}

            {showNew && <NewIncident deployments={(deployments.data ?? []).map((d) => ({ id: d.deployId, name: d.projectName }))} onDone={() => { setShowNew(false); list.reload(); stats.reload(); }} />}

            <div className="tabs" role="tablist" style={{ marginBottom: 0 }}>
                {TABS.map((t) => (
                    <button key={t.id} role="tab" className="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} style={{ fontFamily: 'var(--font-sans)', fontSize: 14 }}>
                        {t.label}
                    </button>
                ))}
            </div>
            <Panel flush>
                {list.loading && <Loading />}
                {list.error && <div className="panel-body"><ErrorNote error={list.error} retry={list.reload} /></div>}
                {list.data?.length === 0 && (
                    <Empty title={tab === 'open' ? 'Nothing is open' : 'No resolved incidents yet'}>
                        {tab === 'open' ? 'Every release the watcher checks is answering, and no alert has fired.' : 'Incidents show up here once they close, with what closed them.'}
                    </Empty>
                )}
                <ul style={{ listStyle: 'none' }}>
                    {(list.data ?? []).map((i) => (
                        <IncidentRow
                            key={i.id}
                            i={i}
                            busy={busy}
                            onRemediate={() => run(i.id, () => api.incidents.remediate(i.id), 'Recovery finished')}
                            onResolve={() => run(i.id, () => api.incidents.resolve(i.id, 'Resolved by hand'), 'Incident resolved')}
                        />
                    ))}
                </ul>
            </Panel>

            <WebhookPanel />
        </>
    );
}

function IncidentRow({ i, busy, onRemediate, onResolve }: { i: Incident; busy: string | null; onRemediate: () => void; onResolve: () => void }) {
    const [open, setOpen] = useState(i.status !== 'resolved');
    const actions = i.actions ?? [];
    return (
        <li style={{ borderBottom: '1px solid var(--border-color)', padding: '14px 16px' }}>
            <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
                <IncidentStamp incident={i} />
                <div style={{ flex: 1, minWidth: 0 }}>
                    <button onClick={() => setOpen((o) => !o)} aria-expanded={open} style={{ background: 'none', border: 0, padding: 0, color: 'inherit', font: 'inherit', fontWeight: 600, textAlign: 'left', cursor: 'pointer' }}>
                        {i.title}
                    </button>
                    <div className="small muted">
                        {i.severity} severity, {SOURCE[i.source] ?? i.source}, opened {ago(i.createdAt)}
                        {i.resolvedAt ? `, closed ${ago(i.resolvedAt)}` : ''}
                        {i.deployId && (
                            <>
                                {', '}
                                <Link href={`/dashboard/deployments/${i.deployId}`} className="mono">
                                    {i.deployId}
                                </Link>
                            </>
                        )}
                    </div>
                </div>
                {i.status !== 'resolved' && (
                    <div className="row" style={{ flex: 'none' }}>
                        {i.deployId && (
                            <button className="btn-ghost btn-sm" onClick={onRemediate} disabled={busy === i.id}>
                                {busy === i.id ? 'Working' : 'Try recovery'}
                            </button>
                        )}
                        <button className="btn-ghost btn-sm" onClick={onResolve} disabled={busy === i.id}>
                            Mark resolved
                        </button>
                    </div>
                )}
            </div>
            {open && (i.description || actions.length > 0 || i.resolution) && (
                <div style={{ margin: '10px 0 0 92px' }} className="small">
                    {i.description && <p className="secondary" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{i.description}</p>}
                    {actions.length > 0 && (
                        <ol style={{ listStyle: 'none', marginTop: 8 }}>
                            {actions.map((a, k) => (
                                <li key={k} className="check" style={{ gridTemplateColumns: '84px minmax(0, 1fr)' }}>
                                    <span className={`stamp ${!a.executed ? 'notrun' : a.ok ? 'real' : 'failed'}`}>{!a.executed ? 'not run' : a.ok ? 'worked' : 'failed'}</span>
                                    <span>
                                        <span className="mono">{a.action}</span> <span className="secondary">{a.summary}</span> <span className="muted">{ago(a.at)}</span>
                                    </span>
                                </li>
                            ))}
                        </ol>
                    )}
                    {i.resolution && (
                        <p style={{ marginTop: 8 }}>
                            <span className="muted">Resolution: </span>
                            {i.resolution}
                        </p>
                    )}
                </div>
            )}
        </li>
    );
}

function NewIncident({ deployments, onDone }: { deployments: Array<{ id: string; name: string }>; onDone: () => void }) {
    const toast = useToast();
    const [title, setTitle] = useState('');
    const [description, setDescription] = useState('');
    const [severity, setSeverity] = useState('medium');
    const [deployId, setDeployId] = useState('');
    const [busy, setBusy] = useState(false);
    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        try {
            await api.incidents.create({ title, description: description || undefined, severity, deployId: deployId || undefined });
            toast.success('Incident opened');
            onDone();
        } catch (err: any) {
            toast.error('Could not open the incident', err.message);
        } finally {
            setBusy(false);
        }
    };
    return (
        <form className="panel" onSubmit={submit} style={{ marginBottom: 18 }}>
            <div className="panel-head">
                <h2>Report an incident</h2>
            </div>
            <div className="panel-body">
                <div className="field">
                    <label className="label" htmlFor="inc-title">
                        What is wrong
                    </label>
                    <input id="inc-title" className="input-field" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} />
                </div>
                <div className="field">
                    <label className="label" htmlFor="inc-desc">
                        Details
                    </label>
                    <textarea id="inc-desc" className="input-field" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} />
                </div>
                <div className="grid-2" style={{ marginTop: 16 }}>
                    <div>
                        <label className="label" htmlFor="inc-sev">
                            Severity
                        </label>
                        <select id="inc-sev" className="input-field" value={severity} onChange={(e) => setSeverity(e.target.value)}>
                            {['critical', 'high', 'medium', 'low'].map((x) => (
                                <option key={x}>{x}</option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="label" htmlFor="inc-dep">
                            Deployment
                        </label>
                        <select id="inc-dep" className="input-field" value={deployId} onChange={(e) => setDeployId(e.target.value)}>
                            <option value="">None</option>
                            {deployments.map((d) => (
                                <option key={d.id} value={d.id}>
                                    {d.name} ({d.id})
                                </option>
                            ))}
                        </select>
                        <p className="hint">Linked incidents can be recovered with a restart or a rollback.</p>
                    </div>
                </div>
                <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
                    <button className="btn-primary" type="submit" disabled={busy || !title.trim()}>
                        {busy ? 'Opening' : 'Open incident'}
                    </button>
                </div>
            </div>
        </form>
    );
}

function WebhookPanel() {
    const hook = useData(() => api.incidents.webhook());
    const toast = useToast();
    const url = hook.data && typeof window !== 'undefined' ? `${window.location.origin}${hook.data.path}` : '';
    return (
        <div style={{ marginTop: 18 }}>
            <Panel title="Send alerts from Alertmanager">
                <p className="small secondary" style={{ marginBottom: 10 }}>
                    Add this address as a webhook receiver. A firing alert opens an incident named after its alertname; the matching resolved alert closes it. Put <span className="mono">deploy_id</span> in the
                    alert labels to link it to a deployment. Anyone with the address can open incidents in your account, so keep it private.
                </p>
                {hook.error && <ErrorNote error={hook.error} />}
                {url && (
                    <div className="row" style={{ flexWrap: 'nowrap' }}>
                        <input className="input-field mono small" readOnly value={url} aria-label="Webhook address" onFocus={(e) => e.currentTarget.select()} />
                        <button
                            className="btn-ghost btn-sm"
                            onClick={() => {
                                void navigator.clipboard?.writeText(url);
                                toast.info('Address copied');
                            }}
                        >
                            Copy
                        </button>
                    </div>
                )}
            </Panel>
        </div>
    );
}
