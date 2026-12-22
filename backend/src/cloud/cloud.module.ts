import { Module } from '@nestjs/common';
import { TenantsModule } from '../tenants/tenants.module';
import { CloudController, IssuerController } from './cloud.controller';
import { CloudService } from './cloud.service';

@Module({
    imports: [TenantsModule],
    controllers: [IssuerController, CloudController],
    providers: [CloudService],
    exports: [CloudService],
})
export class CloudModule {}
