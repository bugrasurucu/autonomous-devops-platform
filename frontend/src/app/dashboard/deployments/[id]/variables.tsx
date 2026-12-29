'use client';

import { useRef, useState, type FormEvent } from 'react';
import { Icon } from '@/components/Icon';
import { useToast } from '@/components/Toast';
import { Confirm, ErrorNote, Panel, useData } from '@/components/ui';
import { api } from '@/lib/api';
import { parseEnvFile, type Variable } from '@/lib/env-file';
import { ago } from '@/lib/format';
import type { Deployment, Variables } from '@/lib/types';

/* ── Variables: names are shown, values only ever travel towards the app ── */

export function VariablesPanel({ d, busy, onRestart }: { d: Deployment; busy: boolean; onRestart: () => void }) {
    const toast = useToast();
    const vars = useData(() => api.deployments.variables(d.deployId), [d.deployId, d.release?.status, d.release?.variablesAt, d.analysis?.commit]);
    const [name, setName] = useState('');
    const [value, setValue] = useState('');
    const [file, setFile] = useState('');
    const [removing, setRemoving] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const valueField = useRef<HTMLInputElement>(null);

    const change = async (work: () => Promise<Variables>, done: string) => {
        setSaving(true);
        setError(null);
        try {
            const next = await work();
            vars.setData(next);
            toast.success(done, next.pending ? 'Restart the app to apply the change.' : 'The app gets the change with its next start.');
            return true;
        } catch (e: any) {
            setError(e.message);
            return false;
        } finally {
            setSaving(false);
        }
    };
    const save = (variables: Variable[]) => change(() => api.deployments.saveVariables(d.deployId, variables), variables.length === 1 ? `${variables[0].name} saved` : `${variables.length} variables saved`);

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (await save([{ name: name.trim(), value }])) {
            setName('');
            setValue('');
        }
    };
    const submitFile = async (e: FormEvent) => {
        e.preventDefault();
        const { variables, skipped } = parseEnvFile(file);
        if (skipped.length) return setError(`Line ${skipped.join(', ')} is not NAME=value on one line. Nothing was saved.`);
        if (!variables.length) return setError('There is no NAME=value line in this text.');
        if (await save(variables)) setFile('');
    };
    const pick = (n: string) => {
        setName(n);
        setValue('');
        valueField.current?.focus();
    };

    const data = vars.data;
    const known = data?.variables.some((v) => v.name === name.trim());
    return (
        <Panel title="Variables">
            <p className="small secondary">Environment variables your app starts with. Values are stored encrypted and are not shown again.</p>
            {data?.pending && (
                <div className="notice" style={{ marginTop: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                    <div style={{ flex: '1 1 180px' }}>The running app does not have the last change yet.</div>
                    <button className="btn-primary btn-sm" onClick={onRestart} disabled={busy || saving || d.active}>
                        <Icon name="refresh" /> {busy ? 'Working' : 'Restart with it'}
                    </button>
                </div>
            )}
            {vars.error && !data && (
                <div style={{ marginTop: 12 }}>
                    <ErrorNote error={vars.error} retry={vars.reload} />
                </div>
            )}

            {data && data.variables.length + data.suggested.length > 0 && (
                <ul style={{ listStyle: 'none', marginTop: 12 }} aria-label="Variables of this app">
                    {data.variables.map((v) => (
                        <Row key={v.name} name={v.name} note={`set ${ago(v.updatedAt)}`}>
                            <button className="btn-ghost btn-sm" onClick={() => pick(v.name)} aria-label={`Replace ${v.name}`}>
                                Replace
                            </button>
                            <button className="btn-ghost btn-sm" onClick={() => setRemoving(v.name)} aria-label={`Remove ${v.name}`}>
                                Remove
                            </button>
                        </Row>
                    ))}
                    {data.suggested.map((n) => (
                        <Row key={n} name={n} note="in .env.example, no value">
                            <button className="btn-ghost btn-sm" onClick={() => pick(n)} aria-label={`Set ${n}`}>
                                Set
                            </button>
                        </Row>
                    ))}
                </ul>
            )}

            <form onSubmit={submit} style={{ marginTop: 16 }} autoComplete="off">
                <div className="field">
                    <label className="label" htmlFor="var-name">
                        Name
                    </label>
                    <input id="var-name" className="input-field mono" value={name} onChange={(e) => setName(e.target.value)} placeholder="DATABASE_URL" pattern="\s*[A-Za-z_][A-Za-z0-9_]*\s*" title="Letters, digits and _, not starting with a digit" maxLength={100} spellCheck={false} autoCapitalize="none" required />
                </div>
                <div className="field">
                    <label className="label" htmlFor="var-value">
                        Value
                    </label>
                    <input id="var-value" ref={valueField} className="input-field mono" type="password" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="new-password" />
                </div>
                <button className="btn-ghost btn-sm" style={{ marginTop: 12 }} disabled={saving || !name.trim()}>
                    {saving ? 'Saving' : known ? 'Replace value' : 'Save variable'}
                </button>
            </form>

            <details style={{ marginTop: 14 }}>
                <summary className="small secondary" style={{ cursor: 'pointer' }}>
                    Paste a .env file
                </summary>
                <form onSubmit={submitFile} style={{ marginTop: 10 }}>
                    <label className="label" htmlFor="var-file">
                        One NAME=value on each line
                    </label>
                    <textarea id="var-file" className="input-field mono" rows={5} value={file} onChange={(e) => setFile(e.target.value)} spellCheck={false} autoComplete="off" />
                    <button className="btn-ghost btn-sm" style={{ marginTop: 10 }} disabled={saving || !file.trim()}>
                        Save these
                    </button>
                </form>
            </details>
            {error && (
                <p className="small" role="alert" style={{ color: 'var(--danger)', marginTop: 10 }}>
                    {error}
                </p>
            )}
            <p className="hint" style={{ marginTop: 12 }}>
                PORT is set for you. An app that reads a variable while it is built, such as a VITE_ or NEXT_PUBLIC_ name, needs Run again instead of a restart.
            </p>

            <Confirm
                open={!!removing}
                title={`Remove ${removing ?? 'this variable'}?`}
                confirmLabel="Remove"
                danger
                busy={saving}
                onClose={() => !saving && setRemoving(null)}
                onConfirm={async () => {
                    if (removing) await change(() => api.deployments.removeVariable(d.deployId, removing), `${removing} removed`);
                    setRemoving(null);
                }}
            >
                Its value is deleted and cannot be read back. The running app keeps it until it restarts.
            </Confirm>
        </Panel>
    );
}

function Row({ name, note, children }: { name: string; note: string; children: React.ReactNode }) {
    return (
        <li className="row" style={{ padding: '8px 0', borderTop: '1px solid var(--border-color)' }}>
            <div style={{ flex: '1 1 140px', minWidth: 0 }}>
                <div className="mono small" style={{ overflowWrap: 'anywhere' }}>
                    {name}
                </div>
                <div className="muted" style={{ fontSize: 12.5 }}>
                    {note}
                </div>
            </div>
            {children}
        </li>
    );
}
