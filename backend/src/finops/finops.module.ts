import { Module } from '@nestjs/common';
import { TenantsModule } from '../tenants/tenants.module';
import { FinopsController } from './finops.controller';
import { FinopsService } from './finops.service';

@Module({
    imports: [TenantsModule],
    controllers: [FinopsController],
    providers: [FinopsService],
})
export class FinopsModule {}
