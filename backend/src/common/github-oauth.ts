/**
 * Settings of the one GitHub OAuth app. An OAuth app accepts a single callback address, so signing in and connecting
 * an account both return to GITHUB_REDIRECT_URI (/api/github/callback), and the signed state says which one it was.
 */
export function githubOAuth(get: (key: string) => string | undefined) {
    const clientId = get('GITHUB_CLIENT_ID') || '';
    const clientSecret = get('GITHUB_CLIENT_SECRET') || '';
    // Left out when it is not set: GitHub then uses the address registered in the OAuth app
    const redirect: { redirect_uri?: string } = get('GITHUB_REDIRECT_URI') ? { redirect_uri: get('GITHUB_REDIRECT_URI') } : {};
    return {
        configured: Boolean(clientId && clientSecret) && !clientId.startsWith('your_'),
        authorizeUrl: (scope: string, state: string) =>
            `https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id: clientId, ...redirect, scope, state }).toString()}`,
        exchange: async (code: string): Promise<{ access_token?: string; error?: string; error_description?: string }> => {
            const res = await fetch('https://github.com/login/oauth/access_token', {
                method: 'POST',
                headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
                body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, ...redirect }),
            });
            return (await res.json()) as { access_token?: string; error?: string; error_description?: string };
        },
    };
}
