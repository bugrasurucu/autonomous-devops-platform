import { GithubService } from './github.service';

function setup() {
    const user: Record<string, any> = { id: 'u1', githubToken: null, githubUsername: null };
    const prisma = {
        user: {
            findUnique: jest.fn(() => Promise.resolve(user)),
            update: jest.fn(({ data }) => Promise.resolve(Object.assign(user, data))),
        },
    };
    const config = {
        get: (k: string, d: string) => ({ ENCRYPTION_KEY: 'unit-test-encryption-key', GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'secret' })[k] ?? d,
    };
    return { svc: new GithubService(prisma as any, config as any), user };
}

const answer = (status: number, body: unknown) =>
    jest.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

describe('GithubService', () => {
    afterEach(() => jest.restoreAllMocks());

    it('ties the OAuth state to the user who started it', () => {
        const { svc } = setup();
        const state = new URL(svc.getOAuthUrl('u1')).searchParams.get('state');
        expect(svc.verifyOAuthStateToken(state)).toBe('u1');
        expect(svc.verifyOAuthStateToken(`${state}x`)).toBeNull();
        expect(svc.verifyOAuthStateToken(undefined)).toBeNull();
    });

    it('stores a checked token encrypted and uses it for repositories', async () => {
        const { svc, user } = setup();
        const fetch = answer(200, { login: 'octo' });
        await expect(svc.connectWithTokenOrUsername('u1', { token: ' tok_abc ' })).resolves.toEqual({ connected: true, username: 'octo' });
        expect(user.githubToken).not.toContain('tok_abc');
        await expect(svc.getRepoToken('u1')).resolves.toBe('tok_abc');

        fetch.mockResolvedValue(new Response(JSON.stringify([{ name: 'API' }, { name: 'web' }])));
        await expect(svc.listRepos('u1', 'api')).resolves.toMatchObject([{ name: 'API' }]);
        const [url, init] = fetch.mock.calls.at(-1);
        expect(url).toContain('/user/repos');
        expect((init.headers as any).Authorization).toBe('Bearer tok_abc');
    });

    it('stores nothing for a refused token or a user GitHub does not have', async () => {
        const { svc, user } = setup();
        answer(401, {});
        await expect(svc.connectWithTokenOrUsername('u1', { token: 'bad' })).rejects.toThrow(/Invalid GitHub/);
        answer(404, {});
        await expect(svc.connectWithTokenOrUsername('u1', { username: 'no-such-user' })).rejects.toThrow(/no user named no-such-user/);
        await expect(svc.connectWithTokenOrUsername('u1', {})).rejects.toThrow(/Please provide/);
        expect(user.githubToken).toBeNull();
    });

    it('a username alone lists public repositories and is never sent as a token', async () => {
        const { svc } = setup();
        const fetch = answer(200, { login: 'octo' });
        await svc.connectWithTokenOrUsername('u1', { username: '@octo' });
        await expect(svc.getRepoToken('u1')).resolves.toBeNull();
        fetch.mockResolvedValue(new Response('[]'));
        await svc.listRepos('u1');
        const [url, init] = fetch.mock.calls.at(-1);
        expect(url).toContain('/users/octo/repos');
        expect(init.headers).not.toHaveProperty('Authorization');
    });

    it('a failed OAuth exchange keeps the old connection', async () => {
        const { svc, user } = setup();
        answer(200, { error: 'bad_verification_code', error_description: 'expired' });
        await expect(svc.exchangeCode('u1', 'c')).rejects.toThrow(/expired/);
        expect(user.githubToken).toBeNull();
        await expect(svc.getStatus('u1')).resolves.toEqual({ connected: false, oauthConfigured: true });
    });
});
