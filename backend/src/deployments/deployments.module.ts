import { Module } from '@nestjs/common';
import { AgentsModule } from '../agents/agents.module';
import { GithubModule } from '../github/github.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { ReleaseWatcherService } from '../pipeline/release-watcher.service';
import { ReleaseService } from '../pipeline/release.service';
import { DeploymentsController } from './deployments.controller';
import { DeploymentsService } from './deployments.service';

@Module({
    imports: [AgentsModule, GithubModule],
    controllers: [DeploymentsController],
    providers: [DeploymentsService, PipelineService, ReleaseService, ReleaseWatcherService],
    exports: [DeploymentsService, ReleaseService, ReleaseWatcherService],
})
export class DeploymentsModule {}
