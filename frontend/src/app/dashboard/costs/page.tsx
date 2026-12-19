'use client';

import Link from 'next/link';
import { Fragment, useState } from 'react';
import { Empty, ErrorNote, Loading, PageHead, Panel, useData } from '@/components/ui';
import { api } from '@/lib/api';
import { ago, providerName, tokens, usd } from '@/lib/format';

export default function CostsPage() {
    const overview = useData(() => api.finops.overview());
    const [env, setEnv] = useState('production');
    const [postgres, setPostgres] = useState(false);
    const compare = useData(() => api.finops.compare(env, postgres), [env, postgres]);
    const [open, setOpen] = useState<string | null>(null);

    if (overview.loading) return <Loading />;
    if (overview.error) return <ErrorNote error={overview.error} retry={overview.reload} />;
    const o = overview.data!;
    const tokenShare = o.agents.budgetTokens ? Math.min(100, Math.round((o.agents.tokens / o.agents.budgetTokens) * 100)) : 0;
    const cheapest = compare.data?.[0]?.monthlyUsd ?? 0;

    return (
        <>
            <PageHead
                title="Costs"
                lead="What each deployment would cost a month on its target, priced from what the generated infrastructure actually provisions. Lines say whether the price came live from the provider's public price list or from Orbitron's list estimate."
            />

            <div className="figures" style={{ marginBottom: 18 }}>
                <div className="figure">
                    <div className="figure-value">{usd(o.plannedMonthlyUsd)}</div>
                    <div className="figure-label">A month for successful deployments</div>
                </div>
                <div className="figure">
                    <div className="figure-value">{o.overBudget}</div>
                    <div className="figure-label">Priced above their budget</div>
                </div>
                <div className="figure">
                    <div className="figure-value">{usd(o.agents.costUsd)}</div>
                    <div className="figure-label">Model spend this month</div>
                </div>
                <div className="figure">
                    <div className="figure-value">{tokens(o.agents.tokens)}</div>
                    <div className="figure-label">
                        Tokens, {tokenShare}% of {tokens(o.agents.budgetTokens)}
                    </div>
                </div>
            </div>

            <div className="grid-main">
                <Panel title="By deployment" flush>
                    {o.deployments.length === 0 ? (
                        <Empty title="Nothing priced yet" action={<Link href="/dashboard/deployments/new" className="btn-primary">Deploy a repository</Link>}>
                            A deployment is priced at its cost stage, after its infrastructure is generated and scanned.
                        </Empty>
                    ) : (
                        <div className="table-wrap">
                            <table className="table">
                                <thead>
                                    <tr>
                                        <th>Deployment</th>
                                        <th>Target</th>
                                        <th className="right">A month</th>
                                        <th className="right">Budget</th>
                                        <th>Prices</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {o.deployments.map((d) => (
                                        <Fragment key={d.deployId}>
                                            <tr>
                                                <td>
                                                    <button onClick={() => setOpen(open === d.deployId ? null : d.deployId)} aria-expanded={open === d.deployId} style={{ background: 'none', border: 0, padding: 0, color: 'var(--text-primary)', font: 'inherit', fontWeight: 600, cursor: 'pointer', textAlign: 'left' }}>
                                                        {d.projectName}
                                                    </button>
                                                    <div className="small muted">
                                                        <Link href={`/dashboard/deployments/${d.deployId}`} className="mono">
                                                            {d.deployId}
                                                        </Link>
                                                        , {d.status === 'success' ? 'deployed' : d.status.replace('_', ' ')}
                                                    </div>
                                                </td>
                                                <td className="small secondary">
                                                    {providerName[d.provider]}
                                                    <div className="muted">
                                                        {d.environment}, {d.region}
                                                    </div>
                                                </td>
                                                <td className="right num">{usd(d.monthlyUsd)}</td>
                                                <td className="right num small">
                                                    {d.budget ? usd(d.budget, 0) : <span className="muted">none</span>}
                                                    {d.withinBudget === false && <div className="stamp failed" style={{ marginTop: 4 }}>over</div>}
                                                </td>
                                                <td className="small secondary">
                                                    {d.liveLines ? `${d.liveLines} of ${d.lines.length} live` : 'list estimate'}
                                                    <div className="muted">{ago(d.pricedAt)}</div>
                                                </td>
                                            </tr>
                                            {open === d.deployId && (
                                                <tr>
                                                    <td colSpan={5} style={{ background: 'var(--bg-secondary)' }}>
                                                        <table className="table" style={{ fontSize: 13 }}>
                                                            <tbody>
                                                                {d.lines.map((l, i) => (
                                                                    <tr key={i}>
                                                                        <td style={{ padding: '6px 0' }}>
                                                                            {l.service} <span className="muted">{l.sku}</span>
                                                                            {l.notes && <div className="muted small">{l.notes}</div>}
                                                                        </td>
                                                                        <td className="right num" style={{ padding: '6px 0' }}>
                                                                            {usd(l.monthlyUsd)}
                                                                        </td>
                                                                        <td className="right small" style={{ padding: '6px 0', color: l.source === 'live' ? 'var(--success)' : 'var(--text-muted)' }}>
                                                                            {l.source === 'live' ? 'live' : 'estimate'}
                                                                        </td>
                                                                    </tr>
                                                                ))}
                                                            </tbody>
                                                        </table>
                                                        {d.excluded.length > 0 && <p className="small muted" style={{ marginTop: 8 }}>Not included: {d.excluded.join('; ')}.</p>}
                                                    </td>
                                                </tr>
                                            )}
                                        </Fragment>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </Panel>

                <div className="stack">
                    <Panel title="Same app, each cloud">
                        <p className="small secondary" style={{ marginBottom: 12 }}>
                            One container with a load balancer or its managed equivalent, sized for the environment.
                        </p>
                        <div className="row" style={{ marginBottom: 12, flexWrap: 'nowrap' }}>
                            <select className="input-field" value={env} onChange={(e) => setEnv(e.target.value)} aria-label="Environment">
                                <option value="production">production</option>
                                <option value="staging">staging</option>
                                <option value="development">development</option>
                            </select>
                            <label className="row small" style={{ whiteSpace: 'nowrap', cursor: 'pointer' }}>
                                <input type="checkbox" checked={postgres} onChange={(e) => setPostgres(e.target.checked)} /> PostgreSQL
                            </label>
                        </div>
                        {compare.error && <ErrorNote error={compare.error} />}
                        <ul style={{ listStyle: 'none' }}>
                            {(compare.data ?? []).map((c) => (
                                <li key={c.provider} style={{ padding: '8px 0', borderTop: '1px solid var(--border-color)' }}>
                                    <div className="row" style={{ justifyContent: 'space-between' }}>
                                        <span>{providerName[c.provider]}</span>
                                        <span className="num">{usd(c.monthlyUsd)}</span>
                                    </div>
                                    <div style={{ height: 4, background: 'var(--bg-tertiary)', borderRadius: 2, marginTop: 6 }}>
                                        <div style={{ width: `${Math.max(4, (cheapest / Math.max(c.monthlyUsd, 0.01)) * 100)}%`, height: '100%', background: c.monthlyUsd === cheapest ? 'var(--success)' : 'var(--text-muted)', borderRadius: 2 }} />
                                    </div>
                                    <div className="small muted" style={{ marginTop: 3 }}>
                                        {c.live ? 'includes live prices' : 'list estimate'}
                                    </div>
                                </li>
                            ))}
                        </ul>
                    </Panel>

                    <Panel title="Where prices come from">
                        <dl className="kv">
                            {(['aws', 'azure', 'gcp'] as const).map((p) => {
                                const x = o.pricing[p];
                                return (
                                    <div key={p} style={{ display: 'contents' }}>
                                        <dt>{providerName[p]}</dt>
                                        <dd>
                                            {x.live ? (
                                                <>
                                                    live, {x.region}, fetched {ago(x.fetchedAt)}
                                                </>
                                            ) : x.enabled && x.keySet === false ? (
                                                <>
                                                    live pricing on, but <span className="mono">GCP_PRICING_API_KEY</span> is not set
                                                </>
                                            ) : x.enabled ? (
                                                'live pricing on, waiting for the first fetch'
                                            ) : (
                                                'list estimate'
                                            )}
                                        </dd>
                                    </div>
                                );
                            })}
                        </dl>
                        <p className="hint" style={{ marginTop: 10 }}>
                            Turn live prices on with <span className="mono">LIVE_PRICING=aws,azure,gcp</span>. The AWS and Azure price lists are public; Google&apos;s
                            catalog also needs an API key in <span className="mono">GCP_PRICING_API_KEY</span>.
                        </p>
                    </Panel>
                </div>
            </div>
        </>
    );
}
