import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { IncidentsService, NewIncident } from './incidents.service';
import { userFromWebhookToken, webhookToken } from './webhook-token';

@Controller('incidents')
@UseGuards(JwtAuthGuard)
export class IncidentsController {
    constructor(private readonly incidents: IncidentsService) {}

    @Get()
    findAll(@Request() req: any, @Query('limit') limit?: string, @Query('status') status?: string) {
        return this.incidents.findAll(req.user.userId, Number(limit) || 30, status);
    }

    @Get('stats')
    stats(@Request() req: any) {
        return this.incidents.stats(req.user.userId);
    }

    @Post()
    create(@Request() req: any, @Body() body: NewIncident) {
        return this.incidents.create(req.user.userId, { ...body, source: 'manual' });
    }

    /** Runs the release watcher once now. */
    @Post('check')
    check(@Request() req: any) {
        return this.incidents.checkNow(req.user.userId);
    }

    /** The address to give Alertmanager (or anything that can POST JSON); it carries its own signed token. */
    @Get('webhook')
    webhook(@Request() req: any) {
        return { path: `/api/incidents/hooks/alertmanager/${webhookToken(req.user.userId)}` };
    }

    @Get(':id')
    get(@Request() req: any, @Param('id') id: string) {
        return this.incidents.get(req.user.userId, id);
    }

    @Post(':id/resolve')
    resolve(@Request() req: any, @Param('id') id: string, @Body() body: { resolution?: string }) {
        return this.incidents.resolve(req.user.userId, id, body?.resolution);
    }

    @Post(':id/remediate')
    remediate(@Request() req: any, @Param('id') id: string) {
        return this.incidents.remediate(req.user.userId, id);
    }
}

/** Alert senders post here without a login; the token in the path names and authenticates the account. */
@Controller('incidents/hooks')
export class IncidentHooksController {
    constructor(private readonly incidents: IncidentsService) {}

    @Post(':provider/:token')
    @HttpCode(202)
    async receive(@Param('provider') provider: string, @Param('token') token: string, @Body() payload: Record<string, any>) {
        const userId = userFromWebhookToken(token);
        if (!userId || !(await this.incidents.userExists(userId))) throw new NotFoundException();
        return this.incidents.ingestWebhook(userId, provider, payload ?? {});
    }
}
