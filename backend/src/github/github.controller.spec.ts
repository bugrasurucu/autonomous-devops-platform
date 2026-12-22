import { AuthService } from '../auth/auth.service';
import { GithubController } from './github.controller';
import { GithubService } from './github.service';

const CALLBACK = 'http://localhost:3001/api/github/callback';
const ENV = { GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'secret', GITHUB_REDIRECT_URI: CALLBACK, FRONTEND_URL: 'http://console.test,http://other.test' };

function setup(existing: Record<string, unknown> | null = null, emails: unknown = [{ email: 'a@b.co', primary: true, verified: true }]) {
    const prisma = {
        user: {
            findUnique: jest.fn().mockResolvedValue(existing),
            create: jest.fn(({ data }) => Promise.resolve({ id: 'new', ...data })),
            update: jest.fn(({ data }) => Promise.resolve({ id: 'u1', ...data })),
        },
    };
    const auth = new AuthService(prisma as any, { sign: () => 'jwt' } as any, { sendWelcome: () => Promise.resolve() } as any);
    const github = new GithubService(prisma as any, { get: (k: string, d?: string) => process.env[k] ?? d } as any);
    const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation((url: any) => {
        const body = String(url).includes('access_token') ? { access_token: 'gho_x' } : String(url).endsWith('/emails') ? emails : { login: 'octo' };
        return Promise.resolve(new Response(JSON.stringify(body)));
    });
    const controller = new GithubController(github, auth);
    const back = async (state: string) => {
        const redirect = jest.fn();
        await controller.callback('code', state, { redirect } as any);
        return redirect.mock.calls[0][0] as string;
    };
    return { auth, github, prisma, fetch, back };
}
const param = (url: string, key: string) => new URL(url).searchParams.get(key);

describe('the GitHub OAuth callback', () => {
    const before = { ...process.env };
    beforeEach(() => Object.assign(process.env, ENV));
    afterEach(() => {
        process.env = { ...before };
        jest.restoreAllMocks();
    });

    it('signing in and connecting use the one registered address', () => {
        const { auth, github } = setup();
        expect(param(auth.getGithubOAuthUrl(), 'redirect_uri')).toBe(CALLBACK);
        expect(param(github.getOAuthUrl('u1'), 'redirect_uri')).toBe(CALLBACK);
    });

    it('finishes a sign-in or a connection, as the state says', async () => {
        const { auth, github, prisma, fetch, back } = setup();
        expect(await back(param(auth.getGithubOAuthUrl(), 'state'))).toBe('http://console.test/login#token=jwt');
        expect(JSON.parse(fetch.mock.calls[0][1].body as string).redirect_uri).toBe(CALLBACK);
        expect(await back(param(github.getOAuthUrl('u1'), 'state'))).toBe('http://console.test/dashboard/settings?github=connected');
        expect(prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'u1' } }));
    });

    it('refuses a forged state without asking GitHub', async () => {
        const { fetch, back } = setup();
        expect(await back('forged')).toBe('http://console.test/dashboard/settings?github=error');
        expect(fetch).not.toHaveBeenCalled();
    });

    it('does not open an account through an address GitHub has not verified', async () => {
        const { auth, prisma, back } = setup({ id: 'u1' }, [{ email: 'victim@b.co', primary: true, verified: false }]);
        expect(await back(param(auth.getGithubOAuthUrl(), 'state'))).toBe('http://console.test/login?error=github_failed');
        expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('is no way around two-factor sign-in', async () => {
        const { auth, back } = setup({ id: 'u1', passwordHash: 'x', twoFactorEnabled: true });
        expect(await back(param(auth.getGithubOAuthUrl(), 'state'))).toBe('http://console.test/login?error=github_2fa');
    });

    it('sends nobody to GitHub with a missing or example client, and omits an unset callback', () => {
        const { auth } = setup();
        process.env.GITHUB_REDIRECT_URI = '';
        expect(param(auth.getGithubOAuthUrl(), 'redirect_uri')).toBeNull();
        process.env.GITHUB_CLIENT_ID = 'your_github_client_id';
        expect(auth.getGithubOAuthUrl()).toBeNull();
    });
});
