'use client';

import { useState, useEffect } from 'react';
import { Wordmark } from '@/components/Logo';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import Link from 'next/link';

const GITHUB_ERRORS: Record<string, string> = {
    github_failed: 'GitHub sign-in failed. Try again, or sign in with your email.',
    github_unconfigured: 'GitHub sign-in is not set up on this installation. Sign in with your email.',
    github_2fa: 'This account uses two-factor sign-in. Sign in with your email, password and code.',
};

export default function LoginPage() {
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [totpCode, setTotpCode] = useState('');
    const [needs2FA, setNeeds2FA] = useState(false);
    const [error, setError] = useState('');
    const [isRegister, setIsRegister] = useState(false);
    const [name, setName] = useState('');
    const [loading, setLoading] = useState(false);
    const { login, register, loginWithToken } = useAuth();
    const router = useRouter();

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
        const token = hashParams.get('token') || params.get('token');
        const err = params.get('error');
        if (token) {
            if (window.location.hash) {
                window.history.replaceState(null, '', window.location.pathname);
            }
            // eslint-disable-next-line react-hooks/set-state-in-effect -- the OAuth token arrives in the URL once, on mount
            setLoading(true);
            loginWithToken(token)
                .then(() => router.push('/dashboard'))
                .catch(e => { setError(e.message); setLoading(false); });
        }
        if (err && GITHUB_ERRORS[err]) setError(GITHUB_ERRORS[err]);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once for the URL the page was opened with
    }, []);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setLoading(true);
        try {
            if (isRegister) {
                await register(email, password, name || 'User');
            } else {
                await login(email, password, needs2FA ? totpCode : undefined);
            }
            router.push('/dashboard');
        } catch (err: any) {
            if (err?.message === '2FA_REQUIRED' || String(err?.message || '').includes('2FA')) {
                setNeeds2FA(true);
                setError('Two-Factor Authentication enabled: please enter your 6-digit TOTP or recovery code.');
            } else {
                setError(err.message || 'Authentication failed');
            }
        } finally {
            setLoading(false);
        }
    };

    const label: React.CSSProperties = { display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 };

    return (
        <div style={{ display: 'flex', minHeight: '100vh', background: 'var(--bg-primary)' }}>
            {/* Left: what you are signing in to */}
            <div className="login-panel-left" style={{ flex: 1, background: '#0d0f11', borderRight: '1px solid var(--border-color)', padding: '48px 56px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                <Link href="/" style={{ textDecoration: 'none', color: 'var(--text-primary)' }}><Wordmark size={26} /></Link>
                <div style={{ maxWidth: 520 }}>
                    <h1 style={{ fontSize: 40, lineHeight: 1.05, fontWeight: 700, letterSpacing: '-0.04em', marginBottom: 18 }}>
                        Every result says whether it ran.
                    </h1>
                    <p style={{ color: 'var(--text-secondary)', fontSize: 16, lineHeight: 1.6, marginBottom: 32 }}>
                        Scans and plans come from real tools in locked-down containers. Anything that did not run is marked NOT RUN, never filled in.
                    </p>
                    <div style={{ border: '1px solid var(--border-color)', borderRadius: 6, background: 'var(--bg-secondary)', fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>
                        {[
                            ['real', 'REAL', 'tofu plan', '+1 to add'],
                            ['held', 'HELD', 'tofu apply', 'waiting for approval'],
                            ['notrun', 'NOT RUN', 'gcp prices', 'no API key'],
                        ].map(([c, l, t, o]) => (
                            <div key={t} style={{ display: 'grid', gridTemplateColumns: '84px 110px 1fr', gap: 12, padding: '11px 16px', borderBottom: '1px solid var(--border-color)', alignItems: 'baseline' }}>
                                <span className={`stamp ${c}`}>{l}</span><span>{t}</span><span style={{ color: 'var(--text-secondary)' }}>{o}</span>
                            </div>
                        ))}
                    </div>
                </div>
                <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>Sample records, same labels as the dashboard.</span>
            </div>

            {/* Right: form */}
            <div style={{ width: 460, maxWidth: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '60px 48px' }}>
                <div style={{ marginBottom: 28 }}>
                    <h2 style={{ fontSize: 26, fontWeight: 700, letterSpacing: '-0.03em', marginBottom: 6 }}>
                        {isRegister ? 'Create your account' : 'Sign in'}
                    </h2>
                    <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                        {isRegister ? 'The free plan includes 10 deployments a month. No card needed.' : 'Use the email you registered with, or GitHub.'}
                    </p>
                </div>

                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                    {isRegister && (
                        <div>
                            <label htmlFor="name" style={label}>Name</label>
                            <input id="name" type="text" className="input-field" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
                        </div>
                    )}
                    <div>
                        <label htmlFor="email" style={label}>Email</label>
                        <input id="email" type="email" className="input-field" autoComplete="email" placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} required />
                    </div>
                    <div>
                        <label htmlFor="password" style={label}>Password</label>
                        <input id="password" type="password" className="input-field" autoComplete={isRegister ? 'new-password' : 'current-password'} placeholder={isRegister ? 'At least 8 characters' : ''} value={password} onChange={(e) => setPassword(e.target.value)} required minLength={isRegister ? 8 : 1} />
                    </div>
                    {needs2FA && !isRegister && (
                        <div>
                            <label htmlFor="totp" style={label}>Authenticator or recovery code</label>
                            <input id="totp" type="text" className="input-field" autoComplete="one-time-code" placeholder="6-digit code or 10-character recovery code" value={totpCode} onChange={(e) => setTotpCode(e.target.value)} required />
                        </div>
                    )}

                    {error && (
                        <div role="alert" style={{ padding: '10px 14px', border: '1px solid var(--danger)', borderRadius: 5, color: 'var(--danger)', fontSize: 13 }}>
                            {error}
                        </div>
                    )}

                    <button type="submit" className="btn-primary" disabled={loading} style={{ width: '100%', padding: 13, fontSize: 15 }}>
                        {loading ? 'Please wait' : isRegister ? 'Create account' : 'Sign in'}
                    </button>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, color: 'var(--text-muted)', fontSize: 13 }}>
                        <div style={{ flex: 1, height: 1, background: 'var(--border-color)' }} />or<div style={{ flex: 1, height: 1, background: 'var(--border-color)' }} />
                    </div>

                    <a href={`${process.env.NEXT_PUBLIC_API_URL || '/api'}/auth/github`} className="btn-ghost"
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, width: '100%', padding: 13, textDecoration: 'none', fontSize: 14 }}>
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
                        </svg>
                        Continue with GitHub
                    </a>
                </form>

                <div style={{ marginTop: 22, fontSize: 14, color: 'var(--text-secondary)' }}>
                    {isRegister ? 'Already have an account?' : 'New to Orbitron?'}
                    <button type="button" onClick={() => { setIsRegister(!isRegister); setError(''); }}
                        style={{ background: 'none', border: 'none', color: 'var(--text-primary)', textDecoration: 'underline', textUnderlineOffset: 3, cursor: 'pointer', marginLeft: 6, fontWeight: 600, fontSize: 14 }}>
                        {isRegister ? 'Sign in' : 'Create an account'}
                    </button>
                </div>
            </div>

            <style>{`
                @media (max-width: 900px) { .login-panel-left { display: none !important; } }
            `}</style>
        </div>
    );
}
