import { randomBytes } from 'crypto';
import { Injectable } from '@nestjs/common';
import { PLANS } from '../common/plans';
import { PrismaService } from '../prisma/prisma.service';
import { Plan, Prisma } from '../generated/prisma/client';

const PLAN_TOKEN_BUDGETS = Object.fromEntries(Object.entries(PLANS).map(([k, v]) => [k, v.tokenBudget])) as Record<Plan, number>;

/** Lowercase ASCII words of a display name joined by hyphens, at most 40 characters, so it fits in a DNS label. */
export function orgSlugBase(name: string): string {
    const words = name
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '') // ğ → g, é → e
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
    let base = '';
    for (const word of words) {
        const next = base ? `${base}-${word}` : word;
        if (next.length > 40) break;
        base = next;
    }
    return base || words[0]?.slice(0, 40) || 'org';
}

/** One CSV cell. A value a spreadsheet would run as a formula gets a leading apostrophe, so it stays text. */
export function csvCell(value: string | null | undefined): string {
    const v = value ?? '';
    const text = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

@Injectable()
export class TenantsService {
    constructor(private prisma: PrismaService) {}

    /**
     * A new organization owned by the user. The slug is the name's words plus 8 random hex characters, so people with
     * the same name never collide, and `tenant-<slug>` is a valid namespace of at most 56 characters.
     */
    async createOrganization(userId: string, name: string, db: Prisma.TransactionClient = this.prisma) {
        const slug = `${orgSlugBase(name)}-${randomBytes(4).toString('hex')}`;
        return db.organization.create({
            data: {
                name,
                slug,
                k8sNamespace: `tenant-${slug}`,
                monthlyTokenBudget: PLAN_TOKEN_BUDGETS.free,
                members: { create: { userId, role: 'owner' } },
            },
        });
    }

    async getOrganizationByUserId(userId: string) {
        const membership = await this.prisma.organizationMember.findFirst({
            where: { userId },
            include: { org: true },
            orderBy: { createdAt: 'asc' },
        });
        return membership?.org ?? null;
    }

    /** The organization's plan and its owners': the deployment limit is counted per user, the token budget per organization. */
    async updatePlan(orgId: string, plan: Plan) {
        const deploys = PLANS[plan].deploysPerMonth;
        const [org] = await this.prisma.$transaction([
            this.prisma.organization.update({
                where: { id: orgId },
                data: { plan, monthlyTokenBudget: PLAN_TOKEN_BUDGETS[plan] },
            }),
            this.prisma.user.updateMany({
                where: { orgMemberships: { some: { orgId, role: 'owner' } } },
                data: { plan, deployLimit: deploys === -1 ? 999999 : deploys },
            }),
        ]);
        return org;
    }

    /**
     * The user's organization, made on first use. A new user's dashboard asks for it from several requests at once, so
     * creation runs under a lock per user: the first request creates it, the others wait and then read the same one.
     */
    async getOrCreateOrgForUser(userId: string) {
        const existing = await this.getOrganizationByUserId(userId);
        if (existing) return existing;

        return this.prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 0))`;
            const membership = await tx.organizationMember.findFirst({ where: { userId }, include: { org: true }, orderBy: { createdAt: 'asc' } });
            if (membership) return membership.org;
            const user = await tx.user.findUnique({ where: { id: userId }, select: { name: true } });
            return this.createOrganization(userId, user?.name || 'org', tx);
        });
    }

    /**
     * The caller's audit log (every mutating API call is recorded by AuditLogInterceptor)
     */
    async getAuditLogs(userId: string, limit = 50) {
        return this.prisma.auditLog.findMany({
            where: { userId },
            orderBy: { createdAt: 'desc' },
            take: Math.min(Math.max(limit, 1), 200),
        });
    }

    async exportAuditLogs(userId: string, format: 'json' | 'csv' = 'json') {
        const logs = await this.getAuditLogs(userId, 200);
        if (format === 'csv') {
            const header = 'id,action,resource,ipAddress,createdAt,metadata';
            const rows = logs.map((l) => [l.id, l.action, l.resource, l.ipAddress, l.createdAt.toISOString(), l.metadata].map(csvCell).join(','));
            return { format: 'csv', count: logs.length, data: [header, ...rows].join('\n') };
        }
        return { format: 'json', count: logs.length, data: logs };
    }
}
