'use client';

import { useState } from 'react';
import { useToast } from '@/components/Toast';
import { Confirm, ErrorNote, Loading, Panel, useData } from '@/components/ui';
import { api } from '@/lib/api';
import { ago } from '@/lib/format';

const ENVIRONMENTS = ['production', 'staging', 'development'];

/** The trust policy of the role: this server's tokens, for this organization and one environment, and nobody else's. */
function trustPolicy(issuer: string, subject: string, account: string) {
    const host = issuer.replace(/^https?:\/\//, '');
    return JSON.stringify(
        {
            Version: '2012-10-17',
            Statement: [
                {
                    Effect: 'Allow',
                    Principal: { Federated: `arn:aws:iam::${account}:oidc-provider/${host}` },
                    Action: 'sts:AssumeRoleWithWebIdentity',
                    Condition: { StringEquals: { [`${host}:aud`]: 'sts.amazonaws.com', [`${host}:sub`]: subject } },
                },
            ],
        },
        null,
        2,
    );
}

export function CloudAccounts() {
    const toast = useToast();
    const cloud = useData(() => api.cloud.overview());
    const [environment, setEnvironment] = useState('staging');
    const [form, setForm] = useState({ roleArn: '', stateBucket: '', stateRegion: 'us-east-1' });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [remove, setRemove] = useState<string | null>(null);

    if (cloud.loading) return <Loading />;
    if (cloud.error || !cloud.data) return <ErrorNote error={cloud.error ?? 'No answer from the server'} retry={cloud.reload} />;
    const { issuer, subjects, connections } = cloud.data;

    if (!issuer)
        return (
            <Panel title="AWS accounts">
                <p className="small secondary">
                    This server cannot reach AWS accounts yet. Whoever runs it has to give it a signing key and a public https address (<span className="mono">OIDC_ISSUER_URL</span> and{' '}
                    <span className="mono">OIDC_PRIVATE_KEY</span>), and allow real accounts on the runner. Until then, use the generated workflow to deploy to AWS.
                </p>
            </Panel>
        );

    const account = /^arn:aws:iam::(\d{12}):/.exec(form.roleArn)?.[1] ?? '<account-id>';
    const policy = trustPolicy(issuer, subjects[environment], account);

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
            await api.cloud.save(environment, form);
            toast.success('AWS account connected', `The next ${environment} run plans against it and waits for your approval.`);
            setForm({ ...form, roleArn: '' });
            cloud.reload();
        } catch (err: any) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <Panel title="AWS accounts">
                <p className="small secondary" style={{ marginBottom: 14 }}>
                    Orbitron stores no AWS key. For each run it asks your role for access that ends by itself. It shows you the plan first, and changes your account only after you approve that plan.
                </p>
                {connections.length === 0 && <p className="small muted">No account is connected.</p>}
                <ul style={{ listStyle: 'none' }}>
                    {connections.map((c) => (
                        <li key={c.environment} className="row" style={{ padding: '9px 0', borderTop: '1px solid var(--border-color)' }}>
                            <span style={{ fontWeight: 600, minWidth: 110 }}>{c.environment}</span>
                            <span className="mono small secondary" style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                                {c.roleArn}
                            </span>
                            {c.verifiedAt && <span className="small muted">checked {ago(c.verifiedAt)}</span>}
                            <button className="btn-ghost btn-sm" onClick={() => setRemove(c.environment)}>
                                Disconnect
                            </button>
                        </li>
                    ))}
                </ul>
            </Panel>
            <Panel title="Connect an account">
                <form onSubmit={save} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 14 }}>
                    <label className="small">
                        Environment
                        <select className="input-field" value={environment} onChange={(e) => setEnvironment(e.target.value)}>
                            {ENVIRONMENTS.map((x) => (
                                <option key={x}>{x}</option>
                            ))}
                        </select>
                    </label>
                    <div className="small">
                        <p>
                            In AWS, add an identity provider with the URL <span className="mono" style={{ overflowWrap: 'anywhere' }}>{issuer}</span> and the audience <span className="mono">sts.amazonaws.com</span>. Then create a role with
                            this trust policy:
                        </p>
                        <pre className="code-view" tabIndex={0} style={{ margin: '8px 0', borderRadius: 5 }}>
                            {policy}
                        </pre>
                        <button type="button" className="btn-ghost btn-sm" onClick={() => void navigator.clipboard?.writeText(policy).then(() => toast.success('Trust policy copied'))}>
                            Copy trust policy
                        </button>
                    </div>
                    <label className="small">
                        Role ARN
                        <input className="input-field mono" placeholder="arn:aws:iam::123456789012:role/orbitron-staging" value={form.roleArn} onChange={(e) => setForm({ ...form, roleArn: e.target.value.trim() })} autoComplete="off" required />
                    </label>
                    <label className="small">
                        S3 bucket for the OpenTofu state
                        <input className="input-field mono" value={form.stateBucket} onChange={(e) => setForm({ ...form, stateBucket: e.target.value.trim() })} autoComplete="off" required />
                    </label>
                    <label className="small">
                        Region of the bucket
                        <input className="input-field mono" value={form.stateRegion} onChange={(e) => setForm({ ...form, stateRegion: e.target.value.trim() })} autoComplete="off" required />
                    </label>
                    {error && <ErrorNote error={error} />}
                    <div>
                        <button className="btn-primary" type="submit" disabled={busy}>
                            {busy ? 'Checking the role' : 'Check and connect'}
                        </button>
                    </div>
                </form>
            </Panel>
            <Confirm
                open={!!remove}
                title={`Disconnect the ${remove} account?`}
                confirmLabel="Disconnect"
                danger
                onClose={() => setRemove(null)}
                onConfirm={async () => {
                    try {
                        await api.cloud.remove(remove!);
                        toast.success('Account disconnected');
                        cloud.reload();
                    } catch (err: any) {
                        toast.error('Could not disconnect the account', err.message);
                    } finally {
                        setRemove(null);
                    }
                }}
            >
                Orbitron can no longer plan or apply there. Everything it created stays in your AWS account and keeps costing money until you remove it.
            </Confirm>
        </>
    );
}
