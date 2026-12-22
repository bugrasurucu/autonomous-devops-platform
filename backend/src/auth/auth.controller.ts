import { Controller, Post, Get, Put, Delete, Body, UseGuards, Request, Res } from '@nestjs/common';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { consoleUrl } from '../common/console-url';
import { LoginDto, RegisterDto } from './auth.dto';

@Controller('auth')
export class AuthController {
    constructor(private authService: AuthService) {}

    @Post('register')
    async register(@Body() body: RegisterDto) {
        return this.authService.register(body.email, body.password, body.name || 'User');
    }

    @Post('login')
    async login(@Body() body: LoginDto) {
        return this.authService.login(body.email, body.password, body.totpCode);
    }

    @UseGuards(JwtAuthGuard)
    @Get('me')
    async me(@Request() req: any) {
        return this.authService.getProfile(req.user.userId);
    }

    @UseGuards(JwtAuthGuard)
    @Put('profile')
    async updateProfile(@Request() req: any, @Body() body: { name?: string; company?: string; avatar?: string }) {
        return this.authService.updateProfile(req.user.userId, body);
    }

    @UseGuards(JwtAuthGuard)
    @Put('plan')
    async upgradePlan(@Request() req: any, @Body() body: { plan: string }) {
        return this.authService.upgradePlan(req.user.userId, body.plan);
    }

    @UseGuards(JwtAuthGuard)
    @Post('change-password')
    async changePassword(@Request() req: any, @Body() body: { currentPassword?: string; newPassword: string }) {
        return this.authService.changePassword(req.user.userId, body.currentPassword, body.newPassword);
    }

    @UseGuards(JwtAuthGuard)
    @Get('export')
    async exportData(@Request() req: any) {
        return this.authService.exportUserData(req.user.userId);
    }

    @UseGuards(JwtAuthGuard)
    @Delete('account')
    async deleteAccount(@Request() req: any) {
        return this.authService.deleteAccount(req.user.userId);
    }

    @UseGuards(JwtAuthGuard)
    @Post('2fa/setup')
    async setupTwoFactor(@Request() req: any) {
        return this.authService.setupTwoFactor(req.user.userId);
    }

    @UseGuards(JwtAuthGuard)
    @Post('2fa/verify')
    async verifyTwoFactor(@Request() req: any, @Body() body: { code: string }) {
        return this.authService.verifyTwoFactor(req.user.userId, body.code);
    }

    @UseGuards(JwtAuthGuard)
    @Post('2fa/disable')
    async disableTwoFactor(@Request() req: any, @Body() body: { code: string }) {
        return this.authService.disableTwoFactor(req.user.userId, body.code);
    }

    @UseGuards(JwtAuthGuard)
    @Get('2fa/status')
    async twoFactorStatus(@Request() req: any) {
        return this.authService.getTwoFactorStatus(req.user.userId);
    }

    /** GitHub returns to /api/github/callback, the one address its OAuth app accepts. */
    @Get('github')
    githubOAuthLogin(@Res() res: any) {
        res.redirect(this.authService.getGithubOAuthUrl() ?? `${consoleUrl()}/login?error=github_unconfigured`);
    }
}
