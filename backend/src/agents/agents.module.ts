import { Module } from '@nestjs/common';
import { GithubModule } from '../github/github.module';
import { TenantsModule } from '../tenants/tenants.module';
import { TokenBudgetModule } from '../token-budget/token-budget.module';
import { AgentRuntimeService } from './agent-runtime.service';
import { AgentsController } from './agents.controller';
import { AgentsService } from './agents.service';

@Module({
    imports: [TokenBudgetModule, TenantsModule, GithubModule],
    controllers: [AgentsController],
    providers: [AgentsService, AgentRuntimeService],
    exports: [AgentsService, AgentRuntimeService],
})
export class AgentsModule {}
