import { Controller, Get, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { FinopsService } from './finops.service';

@Controller('finops')
@UseGuards(JwtAuthGuard)
export class FinopsController {
    constructor(private readonly finops: FinopsService) {}

    @Get()
    overview(@Request() req: any) {
        return this.finops.overview(req.user.userId);
    }

    @Get('compare')
    compare(@Query('environment') environment?: string, @Query('postgres') postgres?: string) {
        return this.finops.compare(environment || 'production', postgres === 'true');
    }
}
