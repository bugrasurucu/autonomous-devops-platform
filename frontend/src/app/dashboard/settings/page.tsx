'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useToast } from '@/components/Toast';
import { Confirm, ErrorNote, Loading, PageHead, Panel, useData } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { ago } from '@/lib/format';
import { CloudAccounts } from './CloudAccounts';

const SECTIONS = [
    { id: 'profile', label: 'Profile' },
    { id: 'models', label: 'Model keys' },
    { id: 'github', label: 'GitHub' },
    { id: 'cloud', label: 'AWS accounts' },
    { id: 'notifications', label: 'Notifications' },
    { id: 'security', label: 'Password and sign-in' },
    { id: 'data', label: 'Your data' },
];

export default function SettingsPage() {
    return (
        <Suspense fallback={<Loading />}>
            <Settings />
        </Suspense>
    );
}

function Settings() {
    // the GitHub OAuth callback returns here with ?github=connected or ?github=error
    const params = useSearchParams();
    const [section, setSection] = useState(params.get('github') ? 'github' : 'profile');

    return (
        <>
            <PageHead title="Settings" />
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 190px) minmax(0, 1fr)', gap: 24 }} className="settings-grid">
                <nav aria-label="Settings sections" className="settings-nav">
                    {SECTIONS.map((s) => (
                        <button key={s.id} className="nav-link" aria-current={section === s.id ? 'page' : undefined} onClick={() => setSection(s.id)} style={{ width: '100%', background: section === s.id ? 'var(--bg-tertiary)' : 'none', border: 0, cursor: 'pointer', textAlign: 'left' }}>
                            {s.label}
                        </button>
                    ))}
                </nav>
                <div style={{ minWidth: 0, maxWidth: 760 }}>
                    {section === 'profile' && <Profile />}
                    {section === 'models' && <ModelKeys />}
                    {section === 'github' && <GitHub />}
                    {section === 'cloud' && <CloudAccounts />}
                    {section === 'notifications' && <Notifications />}
                    {section === 'security' && <Security />}
                    {section === 'data' && <YourData />}
                </div>
            </div>
            <style>{`@media (max-width: 760px) { .settings-grid { grid-template-columns: minmax(0, 1fr) !important; } .settings-nav { display: flex; overflow-x: auto; gap: 4px; } .settings-nav .nav-link { width: auto !important; white-space: nowrap; } }`}</style>
        </>
    );
}

function Profile() {
    const { user, updateUser } = useAuth();
    const toast = useToast();
    const [name, setName] = useState(user?.name ?? '');
    const [company, setCompany] = useState(user?.company ?? '');
    const [busy, setBusy] = useState(false);
    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        try {
            await api.updateProfile({ name, company });
            updateUser({ name, company });
            toast.success('Profile saved');
        } catch (err: any) {
            toast.error('Could not save', err.message);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Panel title="Profile">
            <form onSubmit={save}>
                <div className="field">
                    <label className="label" htmlFor="p-email">
                        Email
                    </label>
                    <input id="p-email" className="input-field" value={user?.email ?? ''} disabled />
                </div>
                <div className="field">
                    <label className="label" htmlFor="p-name">
                        Name
                    </label>
                    <input id="p-name" className="input-field" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
                </div>
                <div className="field">
                    <label className="label" htmlFor="p-company">
                        Company
                    </label>
                    <input id="p-company" className="input-field" value={company} onChange={(e) => setCompany(e.target.value)} maxLength={100} />
                </div>
                <button className="btn-primary" type="submit" disabled={busy} style={{ marginTop: 16 }}>
                    {busy ? 'Saving' : 'Save profile'}
                </button>
            </form>
        </Panel>
    );
}

const KEY_HELP: Record<string, { label: string; placeholder: string; note: string }> = {
    gemini: { label: 'Google Gemini', placeholder: 'AIza...', note: 'Has a free tier. Create a key in Google AI Studio.' },
    anthropic: { label: 'Anthropic', placeholder: 'sk-ant-...', note: 'Claude models.' },
    openai: { label: 'OpenAI', placeholder: 'sk-...', note: 'GPT models.' },
    ollama: { label: 'Ollama address', placeholder: 'https://ollama.example.com', note: 'Your own Ollama server. Free; the API must be able to reach it.' },
};

function ModelKeys() {
    const toast = useToast();
    const keys = useData(() => api.settings.apiKeys());
    const [provider, setProvider] = useState('gemini');
    const [key, setKey] = useState('');
    const [busy, setBusy] = useState(false);
    const [remove, setRemove] = useState<string | null>(null);

    const add = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        try {
            await api.settings.createApiKey({ provider, key: key.trim() });
            setKey('');
            toast.success('Key saved', 'Agents use it from their next review or task.');
            keys.reload();
        } catch (err: any) {
            toast.error('Could not save the key', err.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <Panel title="Model keys">
                <p className="small secondary" style={{ marginBottom: 14 }}>
                    Keys are encrypted before they are stored and are only sent to their provider. The pipeline&apos;s scans and checks run without any key; a key adds the agents&apos; reviews and tasks.
                </p>
                {keys.loading && <Loading />}
                {keys.error && <ErrorNote error={keys.error} retry={keys.reload} />}
                {keys.data?.length === 0 && <p className="small muted">No keys yet.</p>}
                <ul style={{ listStyle: 'none' }}>
                    {(keys.data ?? []).map((k) => (
                        <li key={k.id} className="row" style={{ padding: '9px 0', borderTop: '1px solid var(--border-color)', flexWrap: 'nowrap' }}>
                            <span style={{ fontWeight: 600, minWidth: 120 }}>{KEY_HELP[k.provider]?.label ?? k.provider}</span>
                            <span className="mono small secondary" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {k.maskedKey}
                            </span>
                            <span className="small muted">{ago(k.createdAt)}</span>
                            <button className="btn-ghost btn-sm" onClick={() => setRemove(k.id)}>
                                Remove
                            </button>
                        </li>
                    ))}
                </ul>
            </Panel>
            <Panel title="Add a key">
                <form onSubmit={add}>
                    <div className="choices" role="group" aria-label="Provider">
                        {Object.entries(KEY_HELP).map(([id, h]) => (
                            <button type="button" key={id} className="choice" aria-pressed={provider === id} onClick={() => setProvider(id)}>
                                <div className="choice-title">{h.label}</div>
                                <div className="choice-note">{h.note}</div>
                            </button>
                        ))}
                    </div>
                    <div className="row" style={{ marginTop: 14, flexWrap: 'nowrap' }}>
                        <input className="input-field mono" type={provider === 'ollama' ? 'url' : 'password'} placeholder={KEY_HELP[provider].placeholder} value={key} onChange={(e) => setKey(e.target.value)} aria-label={KEY_HELP[provider].label} autoComplete="off" required />
                        <button className="btn-primary" type="submit" disabled={busy || key.trim().length < 8}>
                            {busy ? 'Saving' : 'Save key'}
                        </button>
                    </div>
                </form>
            </Panel>
            <Confirm
                open={!!remove}
                title="Remove this key?"
                confirmLabel="Remove"
                danger
                onClose={() => setRemove(null)}
                onConfirm={async () => {
                    try {
                        await api.settings.deleteApiKey(remove!);
                        toast.info('Key removed');
                        keys.reload();
                    } catch (err: any) {
                        toast.error('Could not remove the key', err.message);
                    }
                    setRemove(null);
                }}
            >
                Agents that use this provider stop reviewing until another key is added.
            </Confirm>
        </>
    );
}

function GitHub() {
    const toast = useToast();
    const status = useData(() => api.github.status());
    const oauth = useData(() => api.github.oauthUrl().catch(() => null));
    const [token, setToken] = useState('');
    const [busy, setBusy] = useState(false);
    const failed = useSearchParams().get('github') === 'error';

    const connect = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        try {
            const r = await api.github.connect({ token: token.trim() });
            setToken('');
            toast.success('GitHub connected', r.username);
            status.reload();
        } catch (err: any) {
            toast.error('Could not connect', err.message);
        } finally {
            setBusy(false);
        }
    };

    if (status.loading) return <Loading />;
    const s = status.data;
    return (
        <Panel title="GitHub" actions={s?.connected ? <span className="stamp real">connected</span> : <span className="stamp notrun">not connected</span>}>
            <p className="small secondary" style={{ marginBottom: 14 }}>
                Public repositories deploy without this. A connection lets Orbitron download private repositories and open pull requests with the generated files.
            </p>
            {s?.connected ? (
                <div className="row">
                    <span>
                        Connected as <strong>{s.username}</strong>
                    </span>
                    <button
                        className="btn-ghost btn-sm"
                        style={{ marginLeft: 'auto' }}
                        onClick={async () => {
                            await api.github.disconnect().catch(() => undefined);
                            toast.info('GitHub disconnected');
                            status.reload();
                        }}
                    >
                        Disconnect
                    </button>
                </div>
            ) : (
                <>
                    {failed && <p role="alert" className="small" style={{ color: 'var(--danger)', marginBottom: 14 }}>GitHub did not complete the connection. Try again, or use an access token.</p>}
                    {oauth.data?.url && oauth.data.configured !== false && (
                        <a className="btn-primary" href={oauth.data.url} style={{ marginBottom: 16 }}>
                            Connect with GitHub
                        </a>
                    )}
                    <form onSubmit={connect}>
                        <label className="label" htmlFor="gh-token">
                            Or use a fine-grained access token
                        </label>
                        <div className="row" style={{ flexWrap: 'nowrap' }}>
                            <input id="gh-token" className="input-field mono" type="password" placeholder="github_pat_..." value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
                            <button className="btn-primary" type="submit" disabled={busy || token.trim().length < 20}>
                                {busy ? 'Checking' : 'Connect'}
                            </button>
                        </div>
                        <p className="hint">Give it read access to Contents, and write access to Contents and Pull requests if you want pull requests. It is encrypted before it is stored.</p>
                    </form>
                </>
            )}
        </Panel>
    );
}

const EVENTS: Array<{ id: string; label: string }> = [
    { id: 'incident.created', label: 'Incident opened' },
    { id: 'incident.resolved', label: 'Incident resolved' },
    { id: 'deploy.failed', label: 'Deployment failed' },
    { id: 'deploy.approval', label: 'Waiting for approval' },
    { id: 'deploy.success', label: 'Deployment finished' },
];

const CHANNEL: Record<string, { label: string; field: string; placeholder: string; type: string }> = {
    slack: { label: 'Slack', field: 'webhookUrl', placeholder: 'https://hooks.slack.com/services/...', type: 'url' },
    webhook: { label: 'Webhook', field: 'webhookUrl', placeholder: 'https://example.com/orbitron', type: 'url' },
    pagerduty: { label: 'PagerDuty', field: 'routingKey', placeholder: 'Events API v2 integration key', type: 'text' },
    email: { label: 'Email', field: 'email', placeholder: 'oncall@example.com', type: 'email' },
};

function Notifications() {
    const toast = useToast();
    const channels = useData(() => api.notifications.list());
    const [type, setType] = useState('slack');
    const [name, setName] = useState('');
    const [target, setTarget] = useState('');
    const [events, setEvents] = useState<string[]>(['incident.created', 'incident.resolved', 'deploy.failed', 'deploy.approval']);
    const [busy, setBusy] = useState<string | null>(null);

    const add = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy('add');
        try {
            await api.notifications.create({ name: name || CHANNEL[type].label, type, config: { [CHANNEL[type].field]: target.trim() }, enabledOn: events });
            setTarget('');
            setName('');
            toast.success('Channel added');
            channels.reload();
        } catch (err: any) {
            toast.error('Could not add the channel', err.message);
        } finally {
            setBusy(null);
        }
    };

    const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

    return (
        <>
            <Panel title="Notification channels" flush>
                {channels.loading && <Loading />}
                {channels.error && (
                    <div className="panel-body">
                        <ErrorNote error={channels.error} retry={channels.reload} />
                    </div>
                )}
                {channels.data?.length === 0 && <p className="panel-body small muted">No channels yet. The dashboard shows every event live either way.</p>}
                <ul style={{ listStyle: 'none' }}>
                    {(channels.data ?? []).map((c: any) => (
                        <li key={c.id} style={{ padding: '12px 16px', borderTop: '1px solid var(--border-color)' }}>
                            <div className="row" style={{ flexWrap: 'nowrap' }}>
                                <span style={{ fontWeight: 600 }}>{c.name}</span>
                                <span className="small muted">
                                    {CHANNEL[c.type]?.label ?? c.type}, {c.target}
                                </span>
                                <span style={{ marginLeft: 'auto' }} className="row">
                                    <label className="row small" style={{ cursor: 'pointer' }}>
                                        <input
                                            type="checkbox"
                                            checked={c.enabled}
                                            onChange={async (e) => {
                                                await api.notifications.update(c.id, { enabled: e.target.checked }).catch((err) => toast.error('Could not change it', err.message));
                                                channels.reload();
                                            }}
                                        />
                                        on
                                    </label>
                                    <button
                                        className="btn-ghost btn-sm"
                                        disabled={busy === c.id}
                                        onClick={async () => {
                                            setBusy(c.id);
                                            const r = await api.notifications.test(c.id).catch((err) => ({ ok: false, message: err.message }));
                                            if (r.ok) toast.success('Test sent', c.name);
                                            else toast.error('Test failed', r.message);
                                            setBusy(null);
                                        }}
                                    >
                                        Send a test
                                    </button>
                                    <button
                                        className="btn-ghost btn-sm"
                                        onClick={async () => {
                                            await api.notifications.delete(c.id).catch((err) => toast.error('Could not remove it', err.message));
                                            channels.reload();
                                        }}
                                    >
                                        Remove
                                    </button>
                                </span>
                            </div>
                            <div className="row" style={{ marginTop: 8 }}>
                                {EVENTS.map((ev) => (
                                    <label key={ev.id} className="row small secondary" style={{ cursor: 'pointer', gap: 5 }}>
                                        <input
                                            type="checkbox"
                                            checked={c.enabledOn.includes(ev.id)}
                                            onChange={async () => {
                                                await api.notifications.update(c.id, { enabledOn: toggle(c.enabledOn, ev.id) }).catch((err) => toast.error('Could not change it', err.message));
                                                channels.reload();
                                            }}
                                        />
                                        {ev.label}
                                    </label>
                                ))}
                            </div>
                        </li>
                    ))}
                </ul>
            </Panel>
            <Panel title="Add a channel">
                <form onSubmit={add}>
                    <div className="choices" role="group" aria-label="Channel type">
                        {Object.entries(CHANNEL).map(([id, c]) => (
                            <button type="button" key={id} className="choice" aria-pressed={type === id} onClick={() => setType(id)}>
                                <div className="choice-title">{c.label}</div>
                            </button>
                        ))}
                    </div>
                    <div className="grid-2" style={{ marginTop: 14 }}>
                        <div>
                            <label className="label" htmlFor="ch-target">
                                {type === 'email' ? 'Address' : type === 'pagerduty' ? 'Integration key' : 'Webhook address'}
                            </label>
                            <input id="ch-target" className="input-field mono" type={CHANNEL[type].type} placeholder={CHANNEL[type].placeholder} value={target} onChange={(e) => setTarget(e.target.value)} required />
                        </div>
                        <div>
                            <label className="label" htmlFor="ch-name">
                                Name
                            </label>
                            <input id="ch-name" className="input-field" placeholder={CHANNEL[type].label} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
                        </div>
                    </div>
                    <fieldset style={{ border: 0, marginTop: 14 }}>
                        <legend className="label">Send when</legend>
                        <div className="row">
                            {EVENTS.map((ev) => (
                                <label key={ev.id} className="row small" style={{ cursor: 'pointer', gap: 5 }}>
                                    <input type="checkbox" checked={events.includes(ev.id)} onChange={() => setEvents((l) => toggle(l, ev.id))} />
                                    {ev.label}
                                </label>
                            ))}
                        </div>
                    </fieldset>
                    {type !== 'email' && type !== 'pagerduty' && <p className="hint">Only public https addresses are accepted.</p>}
                    <button className="btn-primary" type="submit" disabled={busy === 'add' || !target.trim() || events.length === 0} style={{ marginTop: 14 }}>
                        {busy === 'add' ? 'Adding' : 'Add channel'}
                    </button>
                </form>
            </Panel>
        </>
    );
}

function Security() {
    const toast = useToast();
    const twofa = useData(() => api.twoFactor.status());
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [setup, setSetup] = useState<{ secret: string; otpauthUri: string; recoveryCodes: string[] } | null>(null);
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState(false);

    const changePassword = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        try {
            await api.changePassword(current, next);
            setCurrent('');
            setNext('');
            toast.success('Password changed');
        } catch (err: any) {
            toast.error('Could not change the password', err.message);
        } finally {
            setBusy(false);
        }
    };

    const verify = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        try {
            if (twofa.data?.enabled) {
                await api.twoFactor.disable(code);
                toast.info('Two-factor sign-in is off');
            } else {
                await api.twoFactor.verify(code);
                setSetup(null);
                toast.success('Two-factor sign-in is on');
            }
            setCode('');
            twofa.reload();
        } catch (err: any) {
            toast.error('That code did not work', err.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <Panel title="Password">
                <form onSubmit={changePassword}>
                    <div className="field">
                        <label className="label" htmlFor="pw-current">
                            Current password
                        </label>
                        <input id="pw-current" className="input-field" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
                        <p className="hint">Leave empty if you signed up with GitHub and have no password yet.</p>
                    </div>
                    <div className="field">
                        <label className="label" htmlFor="pw-next">
                            New password
                        </label>
                        <input id="pw-next" className="input-field" type="password" autoComplete="new-password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} required />
                    </div>
                    <button className="btn-primary" type="submit" disabled={busy || next.length < 8} style={{ marginTop: 16 }}>
                        Change password
                    </button>
                </form>
            </Panel>
            <Panel title="Two-factor sign-in" actions={twofa.data && <span className={`stamp ${twofa.data.enabled ? 'real' : 'notrun'}`}>{twofa.data.enabled ? 'on' : 'off'}</span>}>
                <p className="small secondary" style={{ marginBottom: 12 }}>
                    A six-digit code from an authenticator app (RFC 6238) is asked for after your password.
                </p>
                {!twofa.data?.enabled && !setup && (
                    <button
                        className="btn-primary"
                        onClick={async () => {
                            try {
                                setSetup((await api.twoFactor.setup()) as any);
                            } catch (err: any) {
                                toast.error('Could not start the setup', err.message);
                            }
                        }}
                    >
                        Set up two-factor sign-in
                    </button>
                )}
                {setup && (
                    <div style={{ marginBottom: 14 }}>
                        <p className="small">Add this secret to your authenticator app, then enter the code it shows.</p>
                        <pre className="code-view" tabIndex={0} style={{ margin: '8px 0', borderRadius: 5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                            {setup.secret}
                        </pre>
                        <p className="small secondary">Recovery codes, shown once. Keep them somewhere safe:</p>
                        <pre className="code-view" tabIndex={0} style={{ margin: '8px 0', borderRadius: 5 }}>
                            {setup.recoveryCodes.join('\n')}
                        </pre>
                    </div>
                )}
                {(setup || twofa.data?.enabled) && (
                    <form onSubmit={verify} className="row" style={{ flexWrap: 'nowrap' }}>
                        <input className="input-field mono" inputMode="numeric" autoComplete="one-time-code" placeholder={twofa.data?.enabled ? 'Code or recovery code' : '123456'} value={code} onChange={(e) => setCode(e.target.value)} aria-label="Authenticator code" />
                        <button className={twofa.data?.enabled ? 'btn-ghost' : 'btn-primary'} type="submit" disabled={busy || code.trim().length < 6}>
                            {twofa.data?.enabled ? 'Turn off' : 'Turn on'}
                        </button>
                    </form>
                )}
            </Panel>
        </>
    );
}

function YourData() {
    const toast = useToast();
    const { logout } = useAuth();
    const [confirm, setConfirm] = useState(false);
    const [busy, setBusy] = useState(false);
    return (
        <>
            <Panel title="Export">
                <p className="small secondary" style={{ marginBottom: 12 }}>
                    Downloads your account, deployments, incidents and settings as JSON. Keys and tokens are not included.
                </p>
                <button
                    className="btn-ghost"
                    onClick={async () => {
                        try {
                            const data = await api.exportData();
                            const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = `orbitron-export-${new Date().toISOString().slice(0, 10)}.json`;
                            a.click();
                            URL.revokeObjectURL(url);
                        } catch (err: any) {
                            toast.error('Could not export', err.message);
                        }
                    }}
                >
                    Download my data
                </button>
            </Panel>
            <Panel title="Delete account">
                <p className="small secondary" style={{ marginBottom: 12 }}>
                    Deletes your account and everything in it. Running releases are stopped and their containers and images removed first.
                </p>
                <button className="btn-danger" onClick={() => setConfirm(true)}>
                    Delete my account
                </button>
            </Panel>
            <Confirm
                open={confirm}
                title="Delete your account?"
                confirmLabel="Delete account"
                danger
                busy={busy}
                onClose={() => setConfirm(false)}
                onConfirm={async () => {
                    setBusy(true);
                    try {
                        await api.deleteAccount();
                        logout();
                        // a full load so nothing of the deleted account stays in memory
                        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
                        window.location.assign('/');
                    } catch (err: any) {
                        toast.error('Could not delete the account', err.message);
                        setBusy(false);
                        setConfirm(false);
                    }
                }}
            >
                Your deployments, incidents, keys and settings are deleted. This cannot be undone.
            </Confirm>
        </>
    );
}
