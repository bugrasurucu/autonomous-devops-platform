import { Body, Controller, Get, Param, Post, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AgentRuntimeService } from './agent-runtime.service';
import { AgentsService } from './agents.service';

@Controller('agents')
@UseGuards(JwtAuthGuard)
export class AgentsController {
    constructor(
        private readonly agents: AgentsService,
        private readonly runtime: AgentRuntimeService,
    ) {}

    @Get()
    list(@Request() req: any) {
        return this.agents.list(req.user.userId);
    }

    @Get('tools')
    tools() {
        return this.agents.tools();
    }

    @Get('models')
    models() {
        return this.agents.models();
    }

    @Get('executions')
    executions(@Request() req: any, @Query('agentId') agentId?: string, @Query('limit') limit?: string) {
        return this.agents.executions(req.user.userId, agentId, Number(limit) || 20);
    }

    @Get('executions/:id')
    execution(@Request() req: any, @Param('id') id: string) {
        return this.agents.execution(req.user.userId, id);
    }

    @Get(':id')
    get(@Request() req: any, @Param('id') id: string) {
        return this.agents.get(req.user.userId, id);
    }

    /** Runs the agent on a task with its tools; returns the finished execution with every step. */
    @Post(':id/run')
    async run(@Request() req: any, @Param('id') id: string, @Body() body: { task: string; deployId?: string }) {
        const exec = await this.runtime.runTask(req.user.userId, id, String(body?.task ?? '').slice(0, 4000), body?.deployId || undefined);
        return this.agents.execution(req.user.userId, exec.id);
    }
}
