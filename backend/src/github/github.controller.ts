import { Controller, Get, Post, Delete, Query, UseGuards, Request, Res, UnauthorizedException, Logger } from '@nestjs/common';
import { Response } from 'express';
import { GithubService } from './github.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthService } from '../auth/auth.service';
import { consoleUrl } from '../common/console-url';

@Controller('github')
export class GithubController {
    private readonly logger = new Logger(GithubController.name);

    constructor(
        private githubService: GithubService,
        private authService: AuthService,
    ) {}

    /** Returns the GitHub OAuth authorization URL */
    @UseGuards(JwtAuthGuard)
    @Get('oauth-url')
    getOAuthUrl(@Request() req: any) {
        return {
            url: this.githubService.getOAuthUrl(req.user.userId),
            configured: this.githubService.isOAuthConfigured(),
        };
    }

    /** Connect GitHub directly with a username (public repos) or Personal Access Token */
    @UseGuards(JwtAuthGuard)
    @Post('connect')
    connect(@Request() req: any, @Query('username') qUsername?: string) {
        const body = req.body || {};
        return this.githubService.connectWithTokenOrUsername(req.user.userId, {
            username: body.username || qUsername,
            token: body.token,
        });
    }

    /**
     * The OAuth app's callback: GitHub returns here with ?code=...&state=... after a sign-in and after connecting an
     * account. The signed state tells the two apart.
     */
    @Get('callback')
    async callback(@Query('code') code: string, @Query('state') state: string, @Res() res: Response) {
        if (this.authService.isGithubLoginState(state)) {
            try {
                const { token } = await this.authService.githubLogin(code, state);
                // The token goes in the URL fragment: never sent to a server, logged or leaked through Referer
                return res.redirect(`${consoleUrl()}/login#token=${encodeURIComponent(token)}`);
            } catch (err: any) {
                this.logger.warn(`GitHub sign-in failed: ${err?.message}`);
                return res.redirect(`${consoleUrl()}/login?error=${err?.message === '2FA_REQUIRED' ? 'github_2fa' : 'github_failed'}`);
            }
        }
        try {
            const userId = this.githubService.verifyOAuthStateToken(state);
            if (!userId) throw new UnauthorizedException('Invalid or expired OAuth state');
            await this.githubService.exchangeCode(userId, code);
            return res.redirect(`${consoleUrl()}/dashboard/settings?github=connected`);
        } catch (err: any) {
            this.logger.warn(`GitHub connection failed: ${err?.message}`);
            return res.redirect(`${consoleUrl()}/dashboard/settings?github=error`);
        }
    }

    /** Returns whether GitHub is connected and the username if so */
    @UseGuards(JwtAuthGuard)
    @Get('status')
    getStatus(@Request() req: any) {
        return this.githubService.getStatus(req.user.userId);
    }

    /** Disconnects GitHub by clearing stored token */
    @UseGuards(JwtAuthGuard)
    @Delete('disconnect')
    disconnect(@Request() req: any) {
        return this.githubService.disconnect(req.user.userId);
    }

    /** Lists the authenticated user's GitHub repos */
    @UseGuards(JwtAuthGuard)
    @Get('repos')
    listRepos(@Request() req: any, @Query('search') search?: string) {
        return this.githubService.listRepos(req.user.userId, search);
    }
}
