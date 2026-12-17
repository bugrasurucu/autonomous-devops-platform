'use client';

import { useMemo, useState } from 'react';
import { useToast } from '@/components/Toast';
import { Empty, ErrorNote, Loading, PageHead, Panel, useData } from '@/components/ui';
import { api } from '@/lib/api';
import { ago } from '@/lib/format';

/** Turns `POST /api/deployments/dep-1/approve` into something a person reads. */
function describe(action: string): string {
    const [method, path = ''] = action.split(' ');
    const p = path.replace(/^\/api\//, '');
    const rules: Array<[RegExp, string]> = [
        [/^deployments$/, 'Started a deployment'],
        [/^deployments\/([^/]+)\/approve$/, 'Approved $1'],
        [/^deployments\/([^/]+)\/reject$/, 'Rejected $1'],
        [/^deployments\/([^/]+)\/rerun$/, 'Ran $1 again'],
        [/^deployments\/([^/]+)\/rollback$/, 'Rolled back $1'],
        [/^deployments\/([^/]+)\/restart$/, 'Restarted $1'],
        [/^deployments\/([^/]+)\/stop$/, 'Stopped $1'],
        [/^deployments\/([^/]+)\/destroy$/, 'Destroyed the resources of $1'],
        [/^deployments\/([^/]+)\/pull-request$/, 'Opened a pull request for $1'],
        [/^incidents$/, 'Reported an incident'],
        [/^incidents\/[^/]+\/resolve$/, 'Resolved an incident'],
        [/^incidents\/[^/]+\/remediate$/, 'Ran recovery on an incident'],
        [/^agents\/([^/]+)\/run$/, 'Gave the $1 a task'],
        [/^settings\/api-keys/, method === 'DELETE' ? 'Removed a model key' : 'Added a model key'],
        [/^settings\/agent-models\/([^/]+)$/, 'Changed the settings of $1'],
        [/^auth\/login$/, 'Signed in'],
        [/^auth\/change-password$/, 'Changed the password'],
        [/^auth\/2fa\/verify$/, 'Turned on two-factor sign-in'],
        [/^auth\/2fa\/disable$/, 'Turned off two-factor sign-in'],
        [/^github\/connect$/, 'Connected GitHub'],
        [/^github\/disconnect$/, 'Disconnected GitHub'],
        [/^notifications\/channels/, 'Changed notification channels'],
        [/^billing\/checkout$/, 'Changed the plan'],
    ];
    for (const [re, text] of rules) {
        const m = re.exec(p);
        if (m) return text.replace('$1', m[1] ?? '');
    }
    return `${method} ${p}`;
}

export default function AuditPage() {
    const toast = useToast();
    const logs = useData(() => api.tenant.getAuditLogs(200));
    const [query, setQuery] = useState('');
    const rows = useMemo(() => {
        const q = query.trim().toLowerCase();
        return (logs.data ?? []).map((l) => {
            let status = 'success';
            try {
                status = JSON.parse(l.metadata ?? '{}').status ?? 'success';
            } catch {
                /* older rows */
            }
            return { ...l, text: describe(l.action), status };
        }).filter((l) => !q || `${l.text} ${l.action}`.toLowerCase().includes(q));
    }, [logs.data, query]);

    const exportCsv = async () => {
        try {
            const csv = await api.tenant.exportAuditLogs('csv');
            const url = URL.createObjectURL(new Blob([typeof csv === 'string' ? csv : JSON.stringify(csv)], { type: 'text/csv' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = `orbitron-audit-${new Date().toISOString().slice(0, 10)}.csv`;
            a.click();
            URL.revokeObjectURL(url);
        } catch (e: any) {
            toast.error('Could not export', e.message);
        }
    };

    return (
        <>
            <PageHead
                title="Audit log"
                lead="Every change made with your account: who started, approved, rolled back or removed what, and whether it worked. Keys, passwords and codes are never recorded."
                actions={
                    <button className="btn-ghost" onClick={exportCsv}>
                        Export CSV
                    </button>
                }
            />
            <input className="input-field" style={{ maxWidth: 320, marginBottom: 14 }} placeholder="Filter" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Filter the audit log" />
            <Panel flush>
                {logs.loading && <Loading />}
                {logs.error && (
                    <div className="panel-body">
                        <ErrorNote error={logs.error} retry={logs.reload} />
                    </div>
                )}
                {logs.data?.length === 0 && <Empty title="Nothing recorded yet">Changes show up here as soon as you make them.</Empty>}
                {rows.length > 0 && (
                    <div className="table-wrap">
                        <table className="table">
                            <thead>
                                <tr>
                                    <th>What</th>
                                    <th>Result</th>
                                    <th>Request</th>
                                    <th>From</th>
                                    <th className="right">When</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((l) => (
                                    <tr key={l.id}>
                                        <td>{l.text}</td>
                                        <td>
                                            <span className={`stamp ${l.status === 'failed' ? 'failed' : 'real'}`}>{l.status === 'failed' ? 'failed' : 'done'}</span>
                                        </td>
                                        <td className="mono small muted" style={{ overflowWrap: 'anywhere' }}>
                                            {l.action}
                                        </td>
                                        <td className="mono small muted">{l.ipAddress}</td>
                                        <td className="right small muted" style={{ whiteSpace: 'nowrap' }} title={new Date(l.createdAt).toLocaleString()}>
                                            {ago(l.createdAt)}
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
