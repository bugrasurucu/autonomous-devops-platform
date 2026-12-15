import { Module } from '@nestjs/common';
import { CostMonitorService } from './cost-monitor.service';
import { CostMonitorController } from './cost-monitor.controller';
import { AgentsModule } from '../agents/agents.module';

@Module({
    imports: [AgentsModule],
    controllers: [CostMonitorController],
    providers: [CostMonitorService],
    exports: [CostMonitorService],
})
export class CostMonitorModule { }
