'use client';

import Link from 'next/link';
import { Icon } from '@/components/Icon';
import { DeployStamp, Empty, ErrorNote, IncidentStamp, Loading, PageHead, Panel, ReleaseStamp, useData } from '@/components/ui';
import { api } from '@/lib/api';
import { ago, duration, providerName, repoLabel, usd } from '@/lib/format';
import { useLiveEvent } from '@/lib/live';

export default function OverviewPage() {
    const stats = useData(() => api.getStats());
    const deployments = useData(() => api.deployments.list(8));
    const incidents = useData(() => api.incidents.list('active', 5));
    const activity = useData(() => api.getActivities(12));

    useLiveEvent(['DEPLOYMENT_UPDATED', 'INCIDENT_CREATED', 'INCIDENT_RESOLVED'], () => {
        stats.reload();
        deployments.reload();
        incidents.reload();
    });
    useLiveEvent('NEW_ACTIVITY', () => activity.reload());

    const s = stats.data;
    const waiting = (deployments.data ?? []).filter((d) => d.status === 'awaiting_approval');
    const down = (deployments.data ?? []).filter((d) => d.release?.status === 'unhealthy');

    return (
        <>
            <PageHead
                title="Overview"
                lead="What ran, what is answering, and what is waiting for you."
                actions={
                    <Link href="/dashboard/deployments/new" className="btn-primary">
                        <Icon name="rocket" /> New deployment
                    </Link>
                }
            />

            {stats.error && <ErrorNote error={stats.error} retry={stats.reload} />}
            {s && (
                <div className="figures" style={{ marginBottom: 22 }}>
                    <Figure value={s.deploymentsThisMonth} label="Deployments this month" />
                    <Figure value={s.successRate === null ? 'None yet' : `${s.successRate}%`} label="Finished runs that passed" />
                    <Figure value={s.liveReleases} label={s.unhealthyReleases ? `Releases answering, ${s.unhealthyReleases} down` : 'Releases answering'} />
                    <Figure value={usd(s.plannedMonthlyUsd, 0)} label="Planned cloud cost a month" />
                    <Figure value={s.medianDurationSeconds === null ? 'None yet' : duration(s.medianDurationSeconds)} label="Median pipeline time" />
                </div>
            )}

            {(waiting.length > 0 || down.length > 0 || (incidents.data?.length ?? 0) > 0) && (
                <Panel title="Waiting for you" flush>
                    <ul className="ledger">
                        {waiting.map((d) => (
                            <li key={d.deployId}>
                                <Link href={`/dashboard/deployments/${d.deployId}`} className="ledger-row" style={{ textDecoration: 'none' }}>
                                    <span className="ledger-n" />
                                    <span className="stamp held">approve</span>
                                    <span>
                                        <span className="ledger-title">{d.projectName}</span>
                                        <span className="ledger-summary" style={{ display: 'block' }}>
                                            Scanned and priced at {usd(d.cost)} a month; production waits for your approval before it is applied and released.
                                        </span>
                                    </span>
                                    <span className="ledger-meta">{ago(d.createdAt)}</span>
                                </Link>
                            </li>
                        ))}
                        {down.map((d) => (
                            <li key={`down-${d.deployId}`}>
                                <Link href={`/dashboard/deployments/${d.deployId}`} className="ledger-row" style={{ textDecoration: 'none' }}>
                                    <span className="ledger-n" />
                                    <ReleaseStamp status="unhealthy" />
                                    <span>
                                        <span className="ledger-title">{d.projectName}</span>
                                        <span className="ledger-summary" style={{ display: 'block' }}>The release is not answering and automatic recovery did not bring it back.</span>
                                    </span>
                                    <span className="ledger-meta">{d.release?.image?.split(':')[1]}</span>
                                </Link>
                            </li>
                        ))}
                        {(incidents.data ?? []).map((i) => (
                            <li key={i.id}>
                                <Link href="/dashboard/incidents" className="ledger-row" style={{ textDecoration: 'none' }}>
                                    <span className="ledger-n" />
                                    <IncidentStamp incident={i} />
                                    <span>
                                        <span className="ledger-title">{i.title}</span>
                                        <span className="ledger-summary" style={{ display: 'block' }}>
                                            {i.severity} severity, from {i.source}
                                            {i.resolution ? `. ${i.resolution}` : ''}
                                        </span>
                                    </span>
                                    <span className="ledger-meta">{ago(i.createdAt)}</span>
                                </Link>
                            </li>
                        ))}
                    </ul>
                </Panel>
            )}

            <div className="grid-main" style={{ marginTop: 18 }}>
                <Panel
                    title="Recent deployments"
                    actions={
                        <Link href="/dashboard/deployments" className="small secondary">
                            All deployments
                        </Link>
                    }
                    flush
                >
                    {deployments.loading && <Loading />}
                    {deployments.error && <div className="panel-body"><ErrorNote error={deployments.error} retry={deployments.reload} /></div>}
                    {deployments.data?.length === 0 && (
                        <Empty
                            title="No deployments yet"
                            action={
                                <Link href="/dashboard/deployments/new" className="btn-primary">
                                    Deploy a repository
                                </Link>
                            }
                        >
                            Point Orbitron at a repository. It reads the code, writes the Dockerfile, infrastructure and workflow, scans and prices them, then builds and runs
                            the app.
                        </Empty>
                    )}
                    {!!deployments.data?.length && (
                        <div className="table-wrap">
                            <table className="table">
                                <thead>
                                    <tr>
                                        <th>Project</th>
                                        <th>Pipeline</th>
                                        <th>Release</th>
                                        <th>Target</th>
                                        <th className="right">Started</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {deployments.data.map((d) => (
                                        <tr key={d.deployId}>
                                            <td>
                                                <Link className="cell-link" href={`/dashboard/deployments/${d.deployId}`}>
                                                    {d.projectName}
                                                </Link>
                                                <div className="mono muted" style={{ fontSize: 12 }}>
                                                    {repoLabel(d.githubRepo)}
                                                    {d.repoDirectory ? `/${d.repoDirectory}` : ''}
                                                </div>
                                            </td>
                                            <td>
                                                <DeployStamp status={d.status} />
                                            </td>
                                            <td>
                                                <ReleaseStamp status={d.release?.status} />
                                            </td>
                                            <td className="small secondary">
                                                {providerName[d.provider]} {d.environment}
                                            </td>
                                            <td className="right small muted">{ago(d.createdAt)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </Panel>

                <Panel title="Activity" flush>
                    {activity.loading && <Loading />}
                    {activity.data?.length === 0 && <p className="panel-body small muted">Pipeline steps, releases and recoveries show up here as they happen.</p>}
                    <ol style={{ listStyle: 'none' }}>
                        {(activity.data ?? []).map((a) => (
                            <li key={a.id} style={{ padding: '10px 16px', borderBottom: '1px solid var(--border-color)', fontSize: 13.5 }}>
                                <div className="row" style={{ alignItems: 'baseline', flexWrap: 'nowrap' }}>
                                    <span className={`status-dot ${a.type === 'error' ? 'error' : a.type === 'success' ? 'active' : a.type === 'warning' ? 'working' : 'idle'}`} style={{ flex: 'none', animation: 'none' }} />
                                    <span style={{ overflowWrap: 'anywhere' }}>
                                        {a.deployId ? <Link href={`/dashboard/deployments/${a.deployId}`}>{a.text}</Link> : a.text}
                                    </span>
                                </div>
                                <div className="muted small" style={{ marginLeft: 16 }}>
                                    {ago(a.createdAt)}
                                </div>
                            </li>
                        ))}
                    </ol>
                </Panel>
            </div>
        </>
    );
}

function Figure({ value, label }: { value: React.ReactNode; label: string }) {
    return (
        <div className="figure">
            <div className="figure-value">{value}</div>
            <div className="figure-label">{label}</div>
        </div>
    );
}
