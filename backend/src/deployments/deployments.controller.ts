import { Body, Controller, Delete, Get, Param, Post, Put, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CreateDeploymentInput, DeploymentsService } from './deployments.service';

@Controller('deployments')
@UseGuards(JwtAuthGuard)
export class DeploymentsController {
    constructor(private readonly deployments: DeploymentsService) {}

    @Get('targets')
    targets() {
        return this.deployments.targets();
    }

    @Post()
    create(@Request() req: any, @Body() body: CreateDeploymentInput) {
        return this.deployments.create(req.user.userId, body);
    }

    @Get()
    list(@Request() req: any, @Query('limit') limit?: string) {
        return this.deployments.list(req.user.userId, Number(limit) || 50);
    }

    @Get(':id')
    get(@Request() req: any, @Param('id') id: string) {
        return this.deployments.get(req.user.userId, id);
    }

    @Get(':id/status')
    status(@Request() req: any, @Param('id') id: string) {
        return this.deployments.status(req.user.userId, id);
    }

    @Get(':id/logs')
    logs(@Request() req: any, @Param('id') id: string, @Query('tail') tail?: string) {
        return this.deployments.logs(req.user.userId, id, Number(tail) || 100);
    }

    @Get(':id/compare')
    compare(@Request() req: any, @Param('id') id: string) {
        return this.deployments.compare(req.user.userId, id);
    }

    @Get(':id/variables')
    variables(@Request() req: any, @Param('id') id: string) {
        return this.deployments.variables(req.user.userId, id);
    }

    @Put(':id/variables')
    saveVariables(@Request() req: any, @Param('id') id: string, @Body() body: { variables?: unknown }) {
        return this.deployments.saveVariables(req.user.userId, id, body?.variables);
    }

    @Delete(':id/variables/:name')
    removeVariable(@Request() req: any, @Param('id') id: string, @Param('name') name: string) {
        return this.deployments.removeVariable(req.user.userId, id, name);
    }

    @Post(':id/approve')
    approve(@Request() req: any, @Param('id') id: string) {
        return this.deployments.approve(req.user.userId, id);
    }

    @Post(':id/reject')
    reject(@Request() req: any, @Param('id') id: string, @Body() body: { reason?: string }) {
        return this.deployments.reject(req.user.userId, id, body?.reason);
    }

    @Post(':id/rerun')
    rerun(@Request() req: any, @Param('id') id: string) {
        return this.deployments.rerun(req.user.userId, id);
    }

    @Post(':id/rollback')
    rollback(@Request() req: any, @Param('id') id: string, @Body() body: { image?: string }) {
        return this.deployments.rollback(req.user.userId, id, body?.image);
    }

    @Post(':id/restart')
    restart(@Request() req: any, @Param('id') id: string) {
        return this.deployments.restart(req.user.userId, id);
    }

    @Post(':id/stop')
    stop(@Request() req: any, @Param('id') id: string) {
        return this.deployments.stop(req.user.userId, id);
    }

    @Post(':id/pull-request')
    pullRequest(@Request() req: any, @Param('id') id: string) {
        return this.deployments.pullRequest(req.user.userId, id);
    }

    @Post(':id/destroy')
    destroy(@Request() req: any, @Param('id') id: string) {
        return this.deployments.destroy(req.user.userId, id);
    }

    @Delete(':id')
    remove(@Request() req: any, @Param('id') id: string) {
        return this.deployments.remove(req.user.userId, id);
    }
}
