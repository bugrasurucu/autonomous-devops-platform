import { Module } from '@nestjs/common';
import { DeploymentsModule } from '../deployments/deployments.module';
import { IncidentHooksController, IncidentsController } from './incidents.controller';
import { IncidentsService } from './incidents.service';
import { SignalWatcherService } from './signals/signal-watcher.service';

@Module({
    imports: [DeploymentsModule],
    controllers: [IncidentsController, IncidentHooksController],
    providers: [IncidentsService, SignalWatcherService],
    exports: [IncidentsService],
})
export class IncidentsModule {}
