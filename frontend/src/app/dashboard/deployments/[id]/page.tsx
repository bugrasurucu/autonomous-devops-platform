'use client';

import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Icon } from '@/components/Icon';
import { useToast } from '@/components/Toast';
import { CheckStamp, Confirm, DeployStamp, ErrorNote, Loading, PageHead, Panel, ReleaseStamp, StageStamp, useData } from '@/components/ui';
import { api } from '@/lib/api';
import { agentName, ago, between, duration, providerName, repoLabel, usd } from '@/lib/format';
import { useLive, useLiveEvent } from '@/lib/live';
import type { Deployment, Stage } from '@/lib/types';
import { VariablesPanel } from './variables';

type Pending = null | 'approve' | 'reject' | 'rerun' | 'restart' | 'stop' | 'destroy' | 'remove' | 'pr' | { rollback: string };

export default function DeploymentPage() {
    const { id } = useParams<{ id: string }>();
    const router = useRouter();
    const toast = useToast();
    const { connected } = useLive();
    const dep = useData(() => api.deployments.get(id), [id]);
    const [confirm, setConfirm] = useState<Pending>(null);
    const [busy, setBusy] = useState(false);

    useLiveEvent('DEPLOYMENT_UPDATED', (p) => p?.deployId === id && dep.reload());

    // fall back to polling while the pipeline runs and the live connection is down
    const d = dep.data;
    const moving = !!d && (d.active || d.status === 'running' || d.status === 'pending' || d.release?.status === 'building' || d.release?.status === 'starting');
    useEffect(() => {
        if (!moving || connected) return;
        const t = setInterval(() => dep.reload(), 4000);
        return () => clearInterval(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [moving, connected]);

    if (dep.loading) return <Loading label="Loading the deployment" />;
    if (dep.error || !d) return <ErrorNote error={dep.error ?? 'Deployment not found'} retry={dep.reload} />;

    const act = async (what: Exclude<Pending, null>) => {
        setBusy(true);
        try {
            if (what === 'approve') {
                await api.deployments.approve(id);
                toast.success('Approved', 'The pipeline continues with provisioning and release.');
            } else if (what === 'reject') {
                await api.deployments.reject(id);
                toast.info('Rejected', 'Nothing was applied or released.');
            } else if (what === 'rerun') {
                await api.deployments.rerun(id);
                toast.success('Pipeline restarted', 'It runs again from the analysis, on the latest commit.');
            } else if (what === 'restart') {
                const r = await api.deployments.restart(id);
                if (r.ok === false) toast.error('Restart did not help', r.summary);
                else toast.success('Restarted', r.summary);
            } else if (what === 'stop') {
                await api.deployments.stop(id);
                toast.info('Stopped', 'The container is stopped. Its images are kept for a rollback.');
            } else if (what === 'pr') {
                const r = await api.deployments.pullRequest(id);
                toast.success(`Pull request #${r.number} opened`, r.branch);
                window.open(r.url, '_blank', 'noopener');
            } else if (what === 'destroy') {
                const r = await api.deployments.destroy(id);
                toast.info('Destroyed', r.results.map((x) => x.summary).join('; ') || 'Nothing was running.');
            } else if (what === 'remove') {
                await api.deployments.remove(id);
                toast.info('Deployment deleted');
                router.replace('/dashboard/deployments');
                return;
            } else if (typeof what === 'object') {
                const r = await api.deployments.rollback(id, what.rollback);
                if (r.ok) toast.success('Rolled back', r.summary);
                else toast.error('Rollback did not answer', r.summary);
            }
            await dep.reload();
        } catch (e: any) {
            toast.error('That did not work', e.message);
        } finally {
            setBusy(false);
            setConfirm(null);
        }
    };

    const waitingApproval = d.status === 'awaiting_approval';
    const cloudPlan = cloudPlanOf(d);
    const finished = !d.active && ['success', 'failed', 'cancelled'].includes(d.status);
    const verify = d.pipeline?.find((s) => s.id === 'verify');

    return (
        <>
            <PageHead
                back={{ href: '/dashboard/deployments', label: 'Deployments' }}
                title={
                    <span className="row" style={{ gap: 12 }}>
                        {d.projectName} <DeployStamp status={d.status} />
                    </span>
                }
                lead={
                    <span className="mono small">
                        {repoLabel(d.githubRepo)}
                        {d.repoDirectory ? `/${d.repoDirectory}` : ''}
                        {d.commit ? ` @ ${d.commit.slice(0, 7)}` : d.githubBranch ? ` @ ${d.githubBranch}` : ''} to {providerName[d.provider]} {d.region}, {d.environment}. {d.deployId}, started {ago(d.createdAt)}
                        {d.duration ? `, took ${duration(d.duration)}` : ''}
                    </span>
                }
                actions={
                    <>
                        {d.analysis?.host === 'github' && d.bundle && (
                            <button className="btn-ghost btn-sm" onClick={() => setConfirm('pr')} disabled={busy}>
                                <Icon name="branch" /> Open pull request
                            </button>
                        )}
                        {finished && (
                            <button className="btn-ghost btn-sm" onClick={() => setConfirm('rerun')} disabled={busy}>
                                <Icon name="refresh" /> Run again
                            </button>
                        )}
                    </>
                }
            />

            {waitingApproval && (
                <div className="notice" style={{ marginBottom: 18, alignItems: 'center' }}>
                    <Icon name="lock" />
                    <div style={{ flex: 1 }}>
                        <strong>{cloudPlan ? `AWS account ${cloudPlan.account} waits for you.` : 'Production waits for you.'}</strong> {verify?.summary ? `Scans: ${verify.summary}. ` : ''}
                        {d.costReport ? `Estimated ${usd(d.costReport.monthlyUsd)} a month${d.costReport.budgetUsd ? ` against a ${usd(d.costReport.budgetUsd, 0)} budget` : ''}. ` : ''}
                        {cloudPlan
                            ? `Approving creates ${cloudPlan.create} and changes ${cloudPlan.update} resources in that account, and you pay AWS for them. Orbitron cannot remove them for you afterwards.`
                            : 'Approving continues with provisioning and the release.'}
                    </div>
                    <div className="row">
                        <button className="btn-ghost btn-sm" onClick={() => setConfirm('reject')} disabled={busy}>
                            Reject
                        </button>
                        <button className="btn-primary btn-sm" onClick={() => setConfirm('approve')} disabled={busy}>
                            Approve
                        </button>
                    </div>
                </div>
            )}
            {d.error && d.status === 'failed' && (
                <div style={{ marginBottom: 18 }}>
                    <ErrorNote error={d.error} />
                </div>
            )}

            <div className="grid-main">
                <div className="stack">
                    <Panel title="Pipeline" actions={d.active ? <span className="stamp live">running</span> : undefined} flush>
                        <Ledger stages={d.pipeline ?? []} ended={!moving && ['failed', 'cancelled', 'success'].includes(d.status)} />
                    </Panel>
                    {d.bundle && <BundleView d={d} />}
                    {d.analysis && <AnalysisView d={d} />}
                </div>
                <div className="stack">
                    <ReleasePanel d={d} busy={busy} onAction={setConfirm} />
                    <VariablesPanel d={d} busy={busy} onRestart={() => act('restart')} />
                    {d.costReport && <CostPanel d={d} />}
                    <Panel title="Clean up">
                        <p className="small secondary" style={{ marginBottom: 12 }}>
                            Destroy removes the container, its images{d.release?.platform === 'kubernetes' ? ' and its Kubernetes namespace' : ''}
                            {d.provider === 'aws' ? ' and the LocalStack resources' : ''}. Delete does the same and removes this record.
                        </p>
                        <div className="row">
                            <button className="btn-ghost btn-sm" onClick={() => setConfirm('destroy')} disabled={busy || d.active}>
                                Destroy resources
                            </button>
                            <button className="btn-danger btn-sm" onClick={() => setConfirm('remove')} disabled={busy || d.active}>
                                Delete deployment
                            </button>
                        </div>
                    </Panel>
                </div>
            </div>

            <ConfirmFor pending={confirm} d={d} busy={busy} onConfirm={act} onClose={() => !busy && setConfirm(null)} />
        </>
    );
}

/* ── The ledger: one row per stage, opened to show what actually ran ── */

function Ledger({ stages, ended }: { stages: Stage[]; ended: boolean }) {
    const [open, setOpen] = useState<Record<string, boolean>>({});
    // the stage that needs attention starts open; once the user toggles a stage, their choice wins
    const focus = stages.find((s) => ['failed', 'waiting', 'running', 'warning'].includes(s.status))?.id;
    const isOpen = (id: string) => open[id] ?? id === focus;

    if (stages.length === 0) return <p className="panel-body small muted">The pipeline has not started yet.</p>;
    return (
        <ol className="ledger">
            {stages.map((s, i) => {
                const expanded = isOpen(s.id);
                const hasDetail = s.checks.length > 0 || !!s.review;
                return (
                    <li key={s.id}>
                        <button className="ledger-row" aria-expanded={hasDetail ? expanded : undefined} onClick={() => hasDetail && setOpen((o) => ({ ...o, [s.id]: !expanded }))} style={{ cursor: hasDetail ? 'pointer' : 'default' }}>
                            <span className="ledger-n">{String(i + 1).padStart(2, '0')}</span>
                            <span>
                                <StageStamp status={s.status} ended={ended} />
                            </span>
                            <span style={{ minWidth: 0 }}>
                                <span className="ledger-title">{s.title}</span>
                                {s.agentId && <span className="ledger-agent">{agentName[s.agentId]}</span>}
                                {s.summary && <span className="ledger-summary" style={{ display: 'block' }}>{s.summary}</span>}
                            </span>
                            <span className="ledger-meta">
                                {s.startedAt ? between(s.startedAt, s.finishedAt) : ''}
                                {hasDetail && <Icon name="down" style={{ marginLeft: 8, transform: expanded ? 'rotate(180deg)' : undefined }} />}
                            </span>
                        </button>
                        {expanded && hasDetail && (
                            <div className="ledger-detail">
                                {s.checks.map((c) => (
                                    <div className="check" key={c.id}>
                                        <span>
                                            <CheckStamp check={c} />
                                        </span>
                                        <div style={{ minWidth: 0 }}>
                                            <span className="check-tool">{c.tool}</span>
                                            {c.durationMs !== undefined && <span className="mono muted small"> {c.durationMs < 1000 ? `${c.durationMs} ms` : duration(c.durationMs / 1000)}</span>}
                                            <div className="secondary" style={{ overflowWrap: 'anywhere' }}>
                                                {c.summary}
                                            </div>
                                            {!!c.findings?.length && (
                                                <ul className="findings">
                                                    {c.findings.slice(0, c.cloudPlan ? undefined : 40).map((f, k) => (
                                                        <li key={`${f.id}-${k}`}>
                                                            <span className={`mono lvl-${f.level}`}>{f.level}</span>
                                                            <span>
                                                                <span className="mono">{f.id}</span> {f.message}
                                                                {(f.file || f.resource) && <span className="muted mono"> {[f.file, f.resource].filter(Boolean).join(' ')}</span>}
                                                            </span>
                                                        </li>
                                                    ))}
                                                    {!c.cloudPlan && c.findings.length > 40 && <li className="muted">and {c.findings.length - 40} more</li>}
                                                </ul>
                                            )}
                                        </div>
                                    </div>
                                ))}
                                {s.review && (
                                    <div className="review">
                                        <div className="review-head">
                                            {agentName[s.review.agentId]} review
                                            {s.review.model ? `, ${s.review.model}` : ''}
                                            {s.review.inputTokens ? `, ${s.review.inputTokens + (s.review.outputTokens ?? 0)} tokens` : ''}
                                        </div>
                                        {s.review.note && <p className="muted review-note">{s.review.note}</p>}
                                        {s.review.text ?? <span className="muted">Not reviewed: {s.review.skipped}</span>}
                                    </div>
                                )}
                            </div>
                        )}
                    </li>
                );
            })}
        </ol>
    );
}

/* ── Release: the running container, its probe, logs and history ── */

function ReleasePanel({ d, busy, onAction }: { d: Deployment; busy: boolean; onAction: (p: Pending) => void }) {
    const r = d.release;
    const [logs, setLogs] = useState<string[] | null>(null);
    const [logsError, setLogsError] = useState<string | null>(null);
    const status = useData(() => (r ? api.deployments.status(d.deployId) : Promise.resolve(null)), [d.deployId, r?.status, r?.image]);

    const loadLogs = async () => {
        setLogsError(null);
        try {
            setLogs((await api.deployments.logs(d.deployId, 150)).lines);
        } catch (e: any) {
            setLogsError(e.message);
        }
    };

    if (!r) {
        return (
            <Panel title="Release">
                <p className="small secondary">
                    {d.status === 'awaiting_approval' ? 'Released after approval.' : d.status === 'failed' || d.status === 'cancelled' ? 'Not released.' : 'Released at the end of the pipeline.'}
                </p>
            </Panel>
        );
    }
    const c = status.data?.container;
    const p = status.data?.probe;
    const live = r.status === 'healthy' || r.status === 'unhealthy';
    const cluster = r.platform === 'kubernetes';
    const output = r.status === 'build-failed' ? 'Build output' : r.status === 'unhealthy' ? (cluster ? 'Pods, events and logs' : 'Container logs') : null;
    return (
        <Panel title="Release" actions={<ReleaseStamp status={r.status} />}>
            {r.url && r.status === 'healthy' && (
                <a href={r.url} target="_blank" rel="noreferrer" className="btn-primary btn-sm" style={{ marginBottom: 14 }}>
                    <Icon name="link" /> Open the app
                </a>
            )}
            <dl className="kv">
                <dt>Image</dt>
                <dd className="mono">{r.image ?? 'none'}</dd>
                {cluster ? (
                    <>
                        <dt>Kubernetes</dt>
                        <dd>
                            namespace <span className="mono">{r.namespace}</span>, forwarded to port {r.port}
                        </dd>
                    </>
                ) : (
                    <>
                        <dt>Container</dt>
                        <dd className="mono">
                            {r.container}, port {r.port}
                        </dd>
                    </>
                )}
                <dt>Dockerfile</dt>
                <dd>{r.dockerfile === 'repository' ? "the repository's own" : 'generated'}</dd>
                {r.buildSeconds !== undefined && (
                    <>
                        <dt>Build</dt>
                        <dd>{duration(r.buildSeconds)}</dd>
                    </>
                )}
                {c && (
                    <>
                        <dt>State</dt>
                        <dd>
                            {cluster ? c.status : c.running ? 'running' : c.status}
                            {c.oomKilled ? ', killed for memory' : ''}
                            {c.restartCount ? `, ${c.restartCount} restarts` : ''}
                        </dd>
                        {c.pods && c.pods.length > 0 && (
                            <>
                                <dt>Pods</dt>
                                <dd className="mono small">
                                    {c.pods.map((pod) => (
                                        <div key={pod.name}>
                                            {pod.name} {pod.ready ? 'ready' : pod.phase.toLowerCase()}
                                            {pod.restarts ? `, ${pod.restarts} restarts` : ''}
                                        </div>
                                    ))}
                                </dd>
                            </>
                        )}
                        <dt>Limits</dt>
                        <dd>
                            {c.memBytes ? `${Math.round(c.memBytes / 1048576)} MB` : 'no memory limit'}, {c.nanoCpus ? `${c.nanoCpus / 1e9} CPU` : 'no CPU limit'}
                        </dd>
                    </>
                )}
                {(p || r.lastProbe) && (
                    <>
                        <dt>HTTP probe</dt>
                        <dd>
                            {p ? (p.reachable ? `${p.status} in ${p.ms} ms` : p.error ?? 'no answer') : r.lastProbe!.reachable ? `${r.lastProbe!.status} in ${r.lastProbe!.ms} ms` : 'no answer'}
                            {!p && r.lastProbe && <span className="muted">, {ago(r.lastProbe.at)}</span>}
                        </dd>
                    </>
                )}
            </dl>

            {(live || (r.status === 'stopped' && r.image)) && (
                <div className="row" style={{ marginTop: 14 }}>
                    <button className="btn-ghost btn-sm" onClick={() => onAction('restart')} disabled={busy || d.active}>
                        <Icon name="refresh" /> {live ? 'Restart' : 'Start again'}
                    </button>
                    {live && (
                        <>
                            <button className="btn-ghost btn-sm" onClick={() => onAction('stop')} disabled={busy || d.active}>
                                Stop
                            </button>
                            <button className="btn-ghost btn-sm" onClick={loadLogs}>
                                <Icon name="terminal" /> {logs ? 'Refresh logs' : 'Logs'}
                            </button>
                        </>
                    )}
                </div>
            )}
            {logsError && <p className="small" style={{ color: 'var(--danger)', marginTop: 8 }}>{logsError}</p>}
            {logs && (
                <pre className="code-view" tabIndex={0} style={{ marginTop: 12, maxHeight: 280, borderRadius: 5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {logs.length ? logs.join('\n') : 'The container has written nothing yet.'}
                </pre>
            )}
            {output && r.log && (
                <details style={{ marginTop: 12 }}>
                    <summary className="small secondary" style={{ cursor: 'pointer' }}>
                        {output}
                    </summary>
                    <pre className="code-view" tabIndex={0} style={{ marginTop: 8, maxHeight: 320, borderRadius: 5, whiteSpace: 'pre-wrap' }}>
                        {r.log}
                    </pre>
                </details>
            )}

            {r.history.length > 0 && (
                <>
                    <h3 className="small" style={{ fontWeight: 600, margin: '18px 0 6px' }}>
                        Release history
                    </h3>
                    <ol style={{ listStyle: 'none' }}>
                        {[...r.history].reverse().map((h, i) => {
                            const current = h.image === r.image;
                            const canRollback = !current && (h.result === 'healthy' || h.result === 'rolled-back') && !d.active;
                            return (
                                <li key={`${h.image}-${i}`} className="row small" style={{ padding: '6px 0', borderTop: '1px solid var(--border-color)', flexWrap: 'nowrap' }}>
                                    <span className={`stamp ${h.result === 'healthy' ? 'real' : h.result === 'rolled-back' ? 'notrun' : 'failed'}`} style={{ flex: 'none' }}>
                                        {h.result === 'healthy'
                                            ? 'answered'
                                            : h.result === 'rolled-back'
                                              ? 'rollback'
                                              : h.result === 'build-failed'
                                                ? 'no build'
                                                : h.result === 'not-applied'
                                                  ? 'not applied'
                                                  : 'down'}
                                    </span>
                                    <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={h.image}>
                                        {h.image.split(':').pop()}
                                    </span>
                                    <span className="muted" style={{ marginLeft: 'auto', whiteSpace: 'nowrap' }}>
                                        {current ? 'current' : ago(h.at)}
                                    </span>
                                    {canRollback && (
                                        <button className="btn-ghost btn-sm" style={{ padding: '3px 8px' }} onClick={() => onAction({ rollback: h.image })} disabled={busy}>
                                            Roll back
                                        </button>
                                    )}
                                </li>
                            );
                        })}
                    </ol>
                </>
            )}
        </Panel>
    );
}

/* ── Cost: what was priced, from where, against the budget ── */

function CostPanel({ d }: { d: Deployment }) {
    const c = d.costReport!;
    const [compare, setCompare] = useState<Array<{ provider: string; monthlyUsd: number; live: boolean }> | null>(null);
    return (
        <Panel
            title="Cost a month"
            actions={
                c.withinBudget === null ? undefined : (
                    <span className={`stamp ${c.withinBudget ? 'real' : 'failed'}`}>{c.withinBudget ? 'in budget' : 'over budget'}</span>
                )
            }
        >
            <div className="figure-value" style={{ marginBottom: 2 }}>
                {usd(c.monthlyUsd)}
            </div>
            <p className="small muted" style={{ marginBottom: 12 }}>
                {c.budgetUsd ? `Budget ${usd(c.budgetUsd, 0)}. ` : 'No budget set. '}
                Priced {ago(c.generatedAt)}.
            </p>
            <table className="table" style={{ fontSize: 13 }}>
                <tbody>
                    {c.lines.map((l, i) => (
                        <tr key={i}>
                            <td style={{ padding: '7px 0' }}>
                                {l.service}
                                <div className="muted small">{l.sku}</div>
                            </td>
                            <td className="right num" style={{ padding: '7px 0', whiteSpace: 'nowrap' }}>
                                {usd(l.monthlyUsd)}
                                <div className="small" style={{ color: l.source === 'live' ? 'var(--success)' : 'var(--text-muted)' }}>
                                    {l.source === 'live' ? 'live price' : 'list estimate'}
                                </div>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {c.excluded.length > 0 && <p className="small muted" style={{ marginTop: 10 }}>Not included: {c.excluded.join('; ')}.</p>}
            {d.provider !== 'kubernetes' && (
                <div style={{ marginTop: 12 }}>
                    {!compare ? (
                        <button className="btn-ghost btn-sm" onClick={() => api.deployments.compare(d.deployId).then(setCompare).catch(() => setCompare([]))}>
                            Compare clouds
                        </button>
                    ) : (
                        <dl className="kv">
                            {compare.map((x) => (
                                <div key={x.provider} style={{ display: 'contents' }}>
                                    <dt>{providerName[x.provider]}</dt>
                                    <dd className="num">
                                        {usd(x.monthlyUsd)}
                                        {x.provider === d.provider && <span className="muted"> (this one)</span>}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    )}
                </div>
            )}
        </Panel>
    );
}

/* ── Generated files ── */

function BundleView({ d }: { d: Deployment }) {
    const files = d.bundle!.files;
    const [active, setActive] = useState(files[0]?.path);
    const file = files.find((f) => f.path === active) ?? files[0];
    if (!file) return null;
    return (
        <Panel
            title="Generated files"
            actions={
                <button
                    className="btn-ghost btn-sm"
                    onClick={() => {
                        void navigator.clipboard?.writeText(file.content);
                    }}
                >
                    Copy file
                </button>
            }
            flush
        >
            <div className="tabs" role="tablist">
                {files.map((f) => (
                    <button key={f.path} role="tab" className="tab" aria-selected={f.path === file.path} onClick={() => setActive(f.path)}>
                        {f.path}
                        {f.origin === 'repository' && <span className="muted"> (yours)</span>}
                    </button>
                ))}
            </div>
            <pre className="code-view" tabIndex={0} role="tabpanel" aria-label={file.path}>
                {file.content}
            </pre>
            {d.bundle!.notes.length > 0 && (
                <ul className="panel-body small secondary" style={{ paddingLeft: 32, borderTop: '1px solid var(--border-color)' }}>
                    {d.bundle!.notes.map((n, i) => (
                        <li key={i}>{n}</li>
                    ))}
                </ul>
            )}
        </Panel>
    );
}

function AnalysisView({ d }: { d: Deployment }) {
    const a = d.analysis!;
    return (
        <Panel title="What the analysis found">
            <dl className="kv">
                <dt>Runtime</dt>
                <dd>
                    {a.runtime}
                    {a.runtimeVersion ? ` ${a.runtimeVersion}` : ''}
                    {a.framework ? `, ${a.framework}` : ''}
                    {a.packageManager ? `, ${a.packageManager}` : ''}
                </dd>
                <dt>Port</dt>
                <dd>
                    {a.port} <span className="muted">({a.portSource === 'dockerfile' ? 'from the Dockerfile' : 'framework default'})</span>
                </dd>
                <dt>Dockerfile</dt>
                <dd>{a.hasDockerfile ? 'in the repository, used as is' : 'none, one was generated'}</dd>
                {a.startCommand && (
                    <>
                        <dt>Start</dt>
                        <dd className="mono">{a.startCommand}</dd>
                    </>
                )}
                <dt>Databases</dt>
                <dd>{a.databases.length ? a.databases.join(', ') : 'none detected'}</dd>
                {a.envKeys.length > 0 && (
                    <>
                        <dt>Environment</dt>
                        <dd className="mono small">{a.envKeys.join(' ')}</dd>
                    </>
                )}
                {a.dependencies.length > 0 && (
                    <>
                        <dt>Dependencies</dt>
                        <dd className="small secondary">
                            {a.dependencies.slice(0, 24).join(', ')}
                            {a.dependencies.length > 24 ? ` and ${a.dependencies.length - 24} more` : ''}
                        </dd>
                    </>
                )}
                {a.directory && (
                    <>
                        <dt>Folder</dt>
                        <dd className="mono">{a.directory}</dd>
                    </>
                )}
                {a.monorepo && (
                    <>
                        <dt>Layout</dt>
                        <dd>Looks like a monorepo: the root is built. To deploy one service, start a deployment with its folder as the directory.</dd>
                    </>
                )}
            </dl>
        </Panel>
    );
}

/** The plan against a real account that this run would apply, if it changes anything. */
const cloudPlanOf = (d: Deployment) => {
    const plan = (d.pipeline ?? []).flatMap((s) => s.checks).find((c) => c.cloudPlan)?.cloudPlan;
    return plan && plan.create + plan.update > 0 ? plan : undefined;
};

/* ── One dialog for every action that changes something ── */

function ConfirmFor({ pending, d, busy, onConfirm, onClose }: { pending: Pending; d: Deployment; busy: boolean; onConfirm: (p: Exclude<Pending, null>) => void; onClose: () => void }) {
    const cloudPlan = cloudPlanOf(d);
    const inAccount = (d.pipeline ?? []).some((s) => s.checks.some((c) => c.id === 'cloud-plan'));
    const copy: Record<string, { title: string; body: React.ReactNode; label: string; danger?: boolean }> = {
        approve: cloudPlan
            ? {
                  title: `Change AWS account ${cloudPlan.account}?`,
                  body: `Orbitron applies the plan you see on this page and nothing else: ${cloudPlan.create} resources created, ${cloudPlan.update} changed. AWS bills you for them from then on.`,
                  label: 'Approve and apply',
              }
            : { title: 'Approve this production deployment?', body: 'The pipeline continues: it provisions what the target supports locally, builds the image and runs it.', label: 'Approve' },
        reject: { title: 'Reject this deployment?', body: 'The run stops here. Nothing is provisioned or released.', label: 'Reject', danger: true },
        rerun: { title: 'Run the pipeline again?', body: 'It downloads the latest commit of the branch and runs every stage again. Production waits for approval again.', label: 'Run again' },
        restart: { title: d.release?.status === 'stopped' ? 'Start the release again?' : 'Restart the container?', body: 'The container restarts (with more memory if it was killed for memory) and is probed. If it was removed, or its variables changed, it is started again from its image.', label: d.release?.status === 'stopped' ? 'Start again' : 'Restart' },
        stop: { title: 'Stop the release?', body: 'The container stops answering. Its images are kept, so you can roll back or restart later.', label: 'Stop', danger: true },
        pr: {
            title: 'Open a pull request with these files?',
            body: (
                <>
                    Orbitron pushes {d.bundle?.files.length ?? 0} files to a new branch <span className="mono">orbitron/{d.deployId}</span> in <span className="mono">{d.githubRepo}</span> and opens a pull request. Your
                    default branch is not changed.
                </>
            ),
            label: 'Open pull request',
        },
        destroy: { title: 'Destroy what this deployment created?', body: `The container and its images are removed${inAccount ? '. What was created in your AWS account stays there: remove it with tofu destroy in the generated infra folder' : d.provider === 'aws' ? ', and the LocalStack resources are destroyed' : ''}. The record and its files stay.`, label: 'Destroy', danger: true },
        remove: { title: 'Delete this deployment?', body: `${inAccount ? 'What was created in your AWS account stays there and keeps costing money until you remove it.' : 'Its resources are destroyed.'} The record, files and history are deleted. This cannot be undone.`, label: 'Delete', danger: true },
    };
    const key: string | null = pending === null ? null : typeof pending === 'object' ? 'rollback' : pending;
    const c: { title: string; body: React.ReactNode; label: string; danger?: boolean } | null =
        key === 'rollback'
            ? {
                  title: 'Roll back to this image?',
                  body: (
                      <>
                          The container is replaced by one from <span className="mono">{(pending as { rollback: string }).rollback}</span> and probed. If it does not answer, the release is marked down and you can pick another image.
                      </>
                  ),
                  label: 'Roll back',
              }
            : key
              ? copy[key]
              : null;
    return (
        <Confirm open={!!pending} title={c?.title ?? ''} confirmLabel={c?.label ?? 'Confirm'} danger={c?.danger} busy={busy} onConfirm={() => pending && onConfirm(pending)} onClose={onClose}>
            {c?.body}
        </Confirm>
    );
}
