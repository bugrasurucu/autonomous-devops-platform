import {
    Controller,
    Get,
    Post,
    Delete,
    Param,
    Body,
    Query,
    UseGuards,
    Request,
} from '@nestjs/common';
import { AgentsService } from './agents.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@Controller('agents')
@UseGuards(JwtAuthGuard)
export class AgentsController {
    constructor(private agentsService: AgentsService) { }

    @Get()
    getAgents(@Request() req: any) {
        return this.agentsService.getAgents(req.user.userId);
    }

    @Get('tools')
    getToolsCatalog() {
        return this.agentsService.getToolsCatalog();
    }

    @Get('benchmark')
    runBenchmark() {
        return this.agentsService.runEvaluationBenchmark();
    }

    @Get('runtime-profile')
    getRuntimeProfile() {
        return this.agentsService.getRuntimeProfile();
    }

    @Get('executions/recent')
    getRecentExecutions(
        @Request() req: any,
        @Query('agentId') agentId?: string,
        @Query('deploymentId') deploymentId?: string,
        @Query('limit') limit?: string,
    ) {
        return this.agentsService.getRecentExecutions(
            req.user.userId,
            agentId,
            deploymentId,
            limit ? parseInt(limit, 10) : 15,
        );
    }

    @Post('custom')
    registerCustomAgent(
        @Request() req: any,
        @Body()
        body: {
            name: string;
            role: string;
            description: string;
            emoji?: string;
            color?: string;
            capabilities?: string[];
            mcpServers?: string[];
            customPrompt?: string;
            model?: string;
        },
    ) {
        return this.agentsService.registerCustomAgent(req.user.userId, body);
    }

    @Delete('custom/:id')
    deleteCustomAgent(@Request() req: any, @Param('id') id: string) {
        return this.agentsService.deleteCustomAgent(req.user.userId, id);
    }

    @Get(':id')
    getAgent(@Request() req: any, @Param('id') id: string) {
        return this.agentsService.getAgent(req.user.userId, id);
    }

    @Post(':id/trigger')
    triggerAgent(
        @Request() req: any,
        @Param('id') id: string,
        @Body() body: { task?: string; deploymentId?: string; context?: Record<string, any> },
    ) {
        return this.agentsService.triggerAgent(req.user.userId, id, body.task, body.deploymentId, body.context);
    }

    @Post(':id/invoke-tool')
    invokeAgentTool(
        @Request() req: any,
        @Param('id') id: string,
        @Body() body: { tool: string; input?: Record<string, any> },
    ) {
        return this.agentsService.invokeAgentTool(req.user.userId, id, body.tool, body.input || {});
    }

    @Get(':id/executions')
    getExecutions(
        @Request() req: any,
        @Param('id') id: string,
        @Query('limit') limit?: string,
    ) {
        return this.agentsService.getExecutions(req.user.userId, id, limit ? parseInt(limit) : 10);
    }

    @Get(':id/executions/:execId')
    getExecutionSteps(
        @Request() req: any,
        @Param('id') id: string,
        @Param('execId') execId: string,
    ) {
        return this.agentsService.getExecutionSteps(req.user.userId, execId);
    }

    @Post(':id/complete')
    completeAgent(
        @Request() req: any,
        @Param('id') id: string,
        @Body() body: { output?: string; success?: boolean },
    ) {
        return this.agentsService.completeAgent(
            req.user.userId,
            id,
            body.output,
            body.success ?? true,
        );
    }
}
