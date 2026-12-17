import { Module } from '@nestjs/common';
import { IncidentsController } from './incidents.controller';
import { IncidentsService } from './incidents.service';
import { AgentsModule } from '../agents/agents.module';
import { SignalWatcherService } from './signals/signal-watcher.service';

@Module({
    imports: [AgentsModule],
    controllers: [IncidentsController],
    providers: [IncidentsService, SignalWatcherService],
})
export class IncidentsModule { }
