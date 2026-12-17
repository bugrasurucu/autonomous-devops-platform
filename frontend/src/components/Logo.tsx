import { BRAND_ICONS } from './brand-icons';

/**
 * Orbitron mark: a ring (the environment) with one node in orbit (the agent that acts on it).
 * Single stroke weight, two shapes, legible at 16px.
 */
export function LogoMark({ size = 24, ring = 'currentColor', node = 'var(--accent)' }: { size?: number; ring?: string; node?: string }) {
    return (
        <svg width={size} height={size} viewBox="0 0 32 32" role="img" aria-label="Orbitron" fill="none">
            <circle cx="16" cy="16" r="9.5" stroke={ring} strokeWidth="2.8" />
            <circle cx="23" cy="9" r="3.8" fill={node} />
        </svg>
    );
}

export function Wordmark({ size = 22 }: { size?: number }) {
    return (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9, fontWeight: 700, letterSpacing: '-0.03em', fontSize: size * 0.82, color: 'inherit' }}>
            <LogoMark size={size} />
            Orbitron
        </span>
    );
}

/** Real brand marks (simple-icons, CC0 path data) for the tools Orbitron actually runs or talks to. */
export function BrandIcon({ name, size = 20 }: { name: keyof typeof BRAND_ICONS | string; size?: number }) {
    const b = BRAND_ICONS[name];
    if (!b) return null;
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={b.title} fill="currentColor">
            <path d={b.path} />
        </svg>
    );
}
