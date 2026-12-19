import type { Plan } from '../generated/prisma/client';

/** The one place plan limits are defined. -1 means unlimited. */
export const PLANS: Record<Plan, { deploysPerMonth: number; tokenBudget: number; priceUsd: number }> = {
    free: { deploysPerMonth: 10, tokenBudget: 250_000, priceUsd: 0 },
    starter: { deploysPerMonth: 50, tokenBudget: 1_000_000, priceUsd: 9 },
    pro: { deploysPerMonth: -1, tokenBudget: 3_000_000, priceUsd: 29 },
    enterprise: { deploysPerMonth: -1, tokenBudget: 20_000_000, priceUsd: 0 },
};

export function isAdminEmail(email: string, env: NodeJS.ProcessEnv = process.env): boolean {
    return (env.ADMIN_EMAILS ?? '')
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
        .includes(email.toLowerCase());
}

export function monthStart(now = new Date()): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}
