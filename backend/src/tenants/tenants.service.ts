import { PLANS } from '../common/plans';
import { Injectable, ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Plan } from '../generated/prisma/client';

const PLAN_TOKEN_BUDGETS = Object.fromEntries(Object.entries(PLANS).map(([k, v]) => [k, v.tokenBudget])) as Record<Plan, number>;

@Injectable()
export class TenantsService {
    constructor(private prisma: PrismaService) {}

    async createOrganization(userId: string, name: string) {
        const slug = name
            .toLowerCase()
            .replace(/[^a-z0-9]/g, '-')
            .replace(/-+/g, '-');
        const k8sNamespace = `tenant-${slug}-${Date.now()}`.substring(0, 63);

        const existing = await this.prisma.organization.findUnique({ where: { slug } });
        if (existing) throw new ConflictException('Organization slug already taken');

        const org = await this.prisma.organization.create({
            data: {
                name,
                slug,
                k8sNamespace,
                monthlyTokenBudget: PLAN_TOKEN_BUDGETS.free,
                members: {
                    create: { userId, role: 'owner' },
                },
            },
            include: { members: true },
        });

        return org;
    }

    async getOrganizationByUserId(userId: string) {
        const membership = await this.prisma.organizationMember.findFirst({
            where: { userId },
            include: { org: true },
            orderBy: { createdAt: 'asc' },
        });
        return membership?.org ?? null;
    }

    async updatePlan(orgId: string, plan: Plan) {
        return this.prisma.organization.update({
            where: { id: orgId },
            data: { plan, monthlyTokenBudget: PLAN_TOKEN_BUDGETS[plan] },
        });
    }

    async getOrCreateOrgForUser(userId: string) {
        const existing = await this.getOrganizationByUserId(userId);
        if (existing) return existing;

        const user = await this.prisma.user.findUnique({ where: { id: userId } });
        const baseName = user?.name ?? `org-${userId.substring(0, 8)}`;

        // Try base name first, then add unique suffix on conflict
        try {
            return await this.createOrganization(userId, baseName);
        } catch (e: any) {
            if (e?.status === 409 || e?.message?.includes('slug already taken')) {
                const suffix = userId.substring(0, 6);
                return this.createOrganization(userId, `${baseName}-${suffix}`);
            }
            throw e;
        }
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
            const rows = logs.map((l) =>
                [l.id, l.action, l.resource || '', l.ipAddress || '', l.createdAt.toISOString(), `"${(l.metadata || '').replace(/"/g, '""')}"`].join(','),
            );
            return { format: 'csv', count: logs.length, data: [header, ...rows].join('\n') };
        }
        return { format: 'json', count: logs.length, data: logs };
    }
}
