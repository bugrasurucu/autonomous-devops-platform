import { Controller, Get, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantsService } from './tenants.service';

/**
 * Every account has one organization that carries its plan and agent token budget. Deployments,
 * incidents and keys belong to the user; there is no shared workspace, so there are no member routes.
 */
@Controller('tenants')
@UseGuards(JwtAuthGuard)
export class TenantsController {
    constructor(private tenantsService: TenantsService) {}

    @Get('me')
    async getMine(@Request() req: any) {
        const org = await this.tenantsService.getOrCreateOrgForUser(req.user.userId);
        return { id: org.id, name: org.name, plan: org.plan, monthlyTokenBudget: org.monthlyTokenBudget, createdAt: org.createdAt };
    }

    @Get('audit-logs')
    getAuditLogs(@Request() req: any, @Query('limit') limit?: string) {
        return this.tenantsService.getAuditLogs(req.user.userId, limit ? parseInt(limit, 10) : 50);
    }

    @Get('audit-logs/export')
    exportAuditLogs(@Request() req: any, @Query('format') format?: 'json' | 'csv') {
        return this.tenantsService.exportAuditLogs(req.user.userId, format === 'csv' ? 'csv' : 'json');
    }
}
