'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Icon } from '@/components/Icon';
import { DeployStamp, Empty, ErrorNote, Loading, PageHead, Panel, ReleaseStamp, useData } from '@/components/ui';
import { api } from '@/lib/api';
import { ago, duration, providerName, repoLabel, usd } from '@/lib/format';
import { useLiveEvent } from '@/lib/live';
import type { DeploymentSummary } from '@/lib/types';

const FILTERS: Array<{ id: string; label: string; test: (d: DeploymentSummary) => boolean }> = [
    { id: 'all', label: 'All', test: () => true },
    { id: 'approval', label: 'Waiting for approval', test: (d) => d.status === 'awaiting_approval' },
    { id: 'running', label: 'Running', test: (d) => d.status === 'running' || d.status === 'pending' },
    { id: 'live', label: 'Answering', test: (d) => d.release?.status === 'healthy' },
    { id: 'failed', label: 'Failed or down', test: (d) => d.status === 'failed' || d.release?.status === 'unhealthy' },
];

const STAGE_NAME: Record<string, string> = {
    analyze: 'analysis',
    generate: 'generation',
    verify: 'scans',
    cost: 'cost check',
    approval: 'approval',
    provision: 'provisioning',
    release: 'release',
};

export default function DeploymentsPage() {
    const list = useData(() => api.deployments.list(200));
    const [filter, setFilter] = useState('all');
    const [query, setQuery] = useState('');

    useLiveEvent('DEPLOYMENT_UPDATED', () => list.reload());

    const rows = useMemo(() => {
        const f = FILTERS.find((x) => x.id === filter) ?? FILTERS[0];
        const q = query.trim().toLowerCase();
        return (list.data ?? []).filter((d) => f.test(d) && (!q || `${d.projectName} ${d.githubRepo} ${d.deployId}`.toLowerCase().includes(q)));
    }, [list.data, filter, query]);

    return (
        <>
            <PageHead
                title="Deployments"
                lead="Every run of the pipeline, with where it stopped and whether the release is answering."
                actions={
                    <Link href="/dashboard/deployments/new" className="btn-primary">
                        <Icon name="rocket" /> New deployment
                    </Link>
                }
            />

            <div className="row" style={{ marginBottom: 14, justifyContent: 'space-between' }}>
                <div className="row" role="group" aria-label="Filter deployments">
                    {FILTERS.map((f) => {
                        const n = (list.data ?? []).filter(f.test).length;
                        return (
                            <button key={f.id} className="btn-ghost btn-sm" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)} style={filter === f.id ? { borderColor: 'var(--accent)', color: 'var(--text-primary)' } : undefined}>
                                {f.label}
                                <span className="mono muted">{n}</span>
                            </button>
                        );
                    })}
                </div>
                <input className="input-field" style={{ maxWidth: 260 }} placeholder="Filter by name, repo or id" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Filter by name, repository or id" />
            </div>

            <Panel flush>
                {list.loading && <Loading />}
                {list.error && (
                    <div className="panel-body">
                        <ErrorNote error={list.error} retry={list.reload} />
                    </div>
                )}
                {list.data?.length === 0 && (
                    <Empty
                        title="No deployments yet"
                        action={
                            <Link href="/dashboard/deployments/new" className="btn-primary">
                                Deploy a repository
                            </Link>
                        }
                    >
                        Give Orbitron a public repository on GitHub, GitLab or Bitbucket, or connect GitHub for your private ones.
                    </Empty>
                )}
                {!!list.data?.length && rows.length === 0 && <p className="panel-body small muted">Nothing matches this filter.</p>}
                {rows.length > 0 && (
                    <div className="table-wrap">
                        <table className="table">
                            <thead>
                                <tr>
                                    <th>Project</th>
                                    <th>Pipeline</th>
                                    <th>Release</th>
                                    <th>Target</th>
                                    <th className="right">Cost a month</th>
                                    <th className="right">Took</th>
                                    <th className="right">Started</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((d) => (
                                    <tr key={d.deployId}>
                                        <td style={{ minWidth: 220 }}>
                                            <Link className="cell-link" href={`/dashboard/deployments/${d.deployId}`}>
                                                {d.projectName}
                                            </Link>
                                            <div className="mono muted" style={{ fontSize: 12 }}>
                                                {repoLabel(d.githubRepo)}
                                                {d.repoDirectory ? `/${d.repoDirectory}` : ''}
                                                {d.commit ? ` @ ${d.commit.slice(0, 7)}` : d.githubBranch ? ` @ ${d.githubBranch}` : ''}
                                            </div>
                                        </td>
                                        <td>
                                            <DeployStamp status={d.status} />
                                            {d.status === 'failed' && d.stage && <div className="small muted" style={{ marginTop: 4 }}>at {STAGE_NAME[d.stage] ?? d.stage}</div>}
                                        </td>
                                        <td>
                                            <ReleaseStamp status={d.release?.status} />
                                            {d.release?.url && d.release.status === 'healthy' && (
                                                <div style={{ marginTop: 4 }}>
                                                    <a href={d.release.url} target="_blank" rel="noreferrer" className="small mono">
                                                        open
                                                    </a>
                                                </div>
                                            )}
                                        </td>
                                        <td className="small secondary" style={{ whiteSpace: 'nowrap' }}>
                                            {providerName[d.provider]}
                                            <div className="muted">
                                                {d.environment}, {d.region}
                                            </div>
                                        </td>
                                        <td className="right num small">{d.cost ? usd(d.cost) : <span className="muted">not priced</span>}</td>
                                        <td className="right num small muted">{d.duration ? duration(d.duration) : ''}</td>
                                        <td className="right small muted" style={{ whiteSpace: 'nowrap' }}>
                                            {ago(d.createdAt)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </Panel>
        </>
    );
}
