import type { BundleFile } from './bundle';
import { openPullRequest } from './pull-request';

describe('openPullRequest', () => {
    const files: BundleFile[] = [
        { path: 'Dockerfile', content: 'FROM node:24-alpine', language: 'dockerfile', origin: 'generated' },
        { path: 'k8s/deployment.yaml', content: 'kind: Deployment', language: 'yaml', origin: 'generated' },
        { path: '.github/workflows/deploy-api.yml', content: 'name: deploy', language: 'yaml', origin: 'generated' },
        { path: 'package.json', content: '{}', language: 'text', origin: 'repository' },
    ];

    const github = () => {
        const sent: Array<{ url: string; body: any }> = [];
        const fetchImpl = async (url: string, init?: RequestInit) => {
            const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
            sent.push({ url, body });
            const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
            if (url.includes('/git/ref/heads/')) return reply({ object: { sha: 'base' } });
            if (url.endsWith('/git/commits/base')) return reply({ tree: { sha: 'tree0' } });
            if (url.endsWith('/git/trees')) return reply({ sha: 'tree1' });
            if (url.endsWith('/git/commits')) return reply({ sha: 'commit1' });
            if (url.endsWith('/git/refs')) return reply({});
            if (url.endsWith('/pulls')) return reply({ html_url: 'https://github.com/acme/mono/pull/7', number: 7 });
            return new Response('{}', { status: 404 });
        };
        return { sent, fetchImpl };
    };
    const opts = { repo: 'acme/mono', base: 'main', branch: 'orbitron/dep-1', title: 'Deployment files', body: 'b', files, token: 't' };

    it('sends only generated files, and puts them in the service folder except the workflow', async () => {
        const gh = github();
        const r = await openPullRequest({ ...opts, directory: 'apps/api' }, gh.fetchImpl);
        expect(r.files).toEqual(['apps/api/Dockerfile', 'apps/api/k8s/deployment.yaml', '.github/workflows/deploy-api.yml']);
        const tree = gh.sent.find((s) => s.url.endsWith('/git/trees')).body.tree.map((t: any) => t.path);
        expect(tree).toEqual(r.files);
        expect(r.number).toBe(7);
    });

    it('keeps the paths as they are for the root of a repository', async () => {
        const r = await openPullRequest(opts, github().fetchImpl);
        expect(r.files).toEqual(['Dockerfile', 'k8s/deployment.yaml', '.github/workflows/deploy-api.yml']);
    });
});
