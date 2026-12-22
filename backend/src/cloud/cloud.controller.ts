import { Body, Controller, Delete, Get, Header, Param, Put, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CloudService } from './cloud.service';
import { discovery, jwks } from './oidc';

/** Public: a cloud account reads these to check the tokens Orbitron signs. */
@Controller('.well-known')
export class IssuerController {
    constructor(private readonly cloud: CloudService) {}

    @Get('openid-configuration')
    @Header('Cache-Control', 'public, max-age=3600')
    configuration() {
        return discovery(this.cloud.getIssuer());
    }

    @Get('jwks.json')
    @Header('Cache-Control', 'public, max-age=3600')
    keys() {
        return jwks(this.cloud.getIssuer());
    }
}

@Controller('cloud')
@UseGuards(JwtAuthGuard)
export class CloudController {
    constructor(private readonly cloud: CloudService) {}

    @Get()
    overview(@Request() req: any) {
        return this.cloud.overview(req.user.userId);
    }

    @Put(':environment')
    save(@Request() req: any, @Param('environment') environment: string, @Body() body: any) {
        return this.cloud.save(req.user.userId, environment, body ?? {});
    }

    @Delete(':environment')
    remove(@Request() req: any, @Param('environment') environment: string) {
        return this.cloud.remove(req.user.userId, environment);
    }
}
