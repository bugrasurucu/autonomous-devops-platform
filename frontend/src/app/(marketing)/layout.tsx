'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { Wordmark } from '@/components/Logo';
import './landing.css';

const SOURCE = 'https://github.com/bugrasurucu/autonomous-devops-platform';

export default function MarketingLayout({ children }: { children: React.ReactNode }) {
    const { user } = useAuth();
    const inDocs = usePathname()?.startsWith('/docs') ?? false;
    return (
        <div className="ln">
            <header className="ln-head">
                <div className="ln-wrap">
                    <Link href="/" aria-label="Orbitron home" style={{ textDecoration: 'none' }}><Wordmark size={26} /></Link>
                    <nav className="ln-nav" aria-label="Sections">
                        <Link href="/#ledger">What runs</Link>
                        <Link href="/#isolation">Isolation</Link>
                        <Link href="/#costs">Costs</Link>
                        <Link href="/#plans">Plans</Link>
                        <Link href="/docs" className="keep" aria-current={inDocs ? 'page' : undefined}>Docs</Link>
                    </nav>
                    <div className="ln-actions">
                        {user ? (
                            <Link href="/dashboard" className="ln-btn">Open dashboard</Link>
                        ) : (
                            <>
                                <Link href="/login" className="ln-btn quiet">Sign in</Link>
                                <Link href="/login" className="ln-btn">Start free</Link>
                            </>
                        )}
                    </div>
                </div>
            </header>
            <main>{children}</main>
            <footer className="ln-foot">
                <div className="ln-wrap">
                    <Wordmark size={20} />
                    <nav aria-label="Footer">
                        <Link href="/docs">Documentation</Link>
                        <Link href="/docs/what-is-real">What is real</Link>
                        <Link href="/docs/security">Security model</Link>
                        <Link href="/docs/self-hosting">Self-hosting</Link>
                        <a href={SOURCE}>Source code</a>
                        <Link href="/login">Sign in</Link>
                    </nav>
                </div>
            </footer>
        </div>
    );
}
