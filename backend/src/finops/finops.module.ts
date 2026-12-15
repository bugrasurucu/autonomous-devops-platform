import { Module } from '@nestjs/common';
import { FinopsController } from './finops.controller';
import { FinopsService } from './finops.service';
import { AgentsModule } from '../agents/agents.module';

@Module({
    imports: [AgentsModule],
    controllers: [FinopsController],
    providers: [FinopsService],
})
export class FinopsModule { }
