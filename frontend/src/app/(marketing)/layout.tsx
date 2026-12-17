'use client';

import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { Wordmark } from '@/components/Logo';
import './landing.css';

const REPO = 'https://github.com/bugrasurucu/autonomous-devops-platform';

export default function MarketingLayout({ children }: { children: React.ReactNode }) {
    const { user } = useAuth();
    return (
        <div className="ln">
            <header className="ln-head">
                <div className="ln-wrap">
                    <Link href="/" aria-label="Orbitron home" style={{ textDecoration: 'none' }}><Wordmark size={26} /></Link>
                    <nav className="ln-nav" aria-label="Sections">
                        <a href="#ledger">What runs</a>
                        <a href="#isolation">Isolation</a>
                        <a href="#costs">Costs</a>
                        <a href="#plans">Plans</a>
                        <a href={REPO}>Source</a>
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
                        <a href={REPO}>Source on GitHub</a>
                        <a href={`${REPO}#what-is-real`}>What is real and what is modelled</a>
                        <a href={`${REPO}#security-model`}>Security model</a>
                        <Link href="/login">Sign in</Link>
                    </nav>
                </div>
            </footer>
        </div>
    );
}
