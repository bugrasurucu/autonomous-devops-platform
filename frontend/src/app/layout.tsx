import type { Metadata } from 'next';
import './reset.css';
import './globals.css';
import { Schibsted_Grotesk, Martian_Mono } from 'next/font/google';
import { AuthProvider } from '@/lib/auth-context';
import { ToastProvider } from '@/components/Toast';
import { ThemeProvider } from '@/lib/theme-context';

const sans = Schibsted_Grotesk({ subsets: ['latin'], variable: '--font-sans', display: 'swap' });
const mono = Martian_Mono({ subsets: ['latin'], variable: '--font-mono', display: 'swap' });

export const metadata: Metadata = {
    title: 'Orbitron: infrastructure agents that show their work',
    description: 'Plan, scan and provision infrastructure with OpenTofu, Checkov and Hadolint in locked-down containers. Every result is labelled REAL or NOT RUN.',
    icons: { icon: '/icon.svg' },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
    return (
        <html lang="en" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
            <body>
                <ThemeProvider>
                    <AuthProvider>
                        <ToastProvider>{children}</ToastProvider>
                    </AuthProvider>
                </ThemeProvider>
            </body>
        </html>
    );
}
