'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { useToast } from '@/components/Toast';
import { ErrorNote, Loading, PageHead, Panel, useData } from '@/components/ui';
import { api } from '@/lib/api';
import type { Provider } from '@/lib/types';

const ENV_NOTE: Record<string, string> = {
    production: 'Stops after the scans and the price for your approval',
    staging: 'Runs straight through',
    development: 'Runs straight through, smallest sizes',
};

export default function NewDeploymentPage() {
    const router = useRouter();
    const toast = useToast();
    const targets = useData(() => api.deployments.targets());
    const github = useData(() => api.github.status().catch(() => ({ connected: false })));
    const usage = useData(() => api.settings.usage());
    const cloud = useData(() => api.cloud.overview().catch(() => null));

    const [repo, setRepo] = useState('');
    const [branch, setBranch] = useState('');
    const [directory, setDirectory] = useState('');
    const [projectName, setProjectName] = useState('');
    const [provider, setProvider] = useState<Provider>('aws');
    const [region, setRegion] = useState('');
    const [environment, setEnvironment] = useState('staging');
    /** the AWS account this run would plan against, when one is connected for the environment */
    const account = provider === 'aws' ? cloud.data?.connections.find((c) => c.environment === environment)?.account : undefined;
    const [budget, setBudget] = useState('100');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const [repoQuery, setRepoQuery] = useState('');
    const [repos, setRepos] = useState<Array<{ fullName: string; private: boolean; defaultBranch?: string; language?: string | null }>>([]);

    const target = targets.data?.targets.find((t) => t.provider === provider);
    const chosenRegion = target?.regions.includes(region) ? region : (target?.regions[0] ?? '');

    useEffect(() => {
        if (!github.data?.connected) return;
        const t = setTimeout(() => {
            api.github.repos(repoQuery || undefined).then(setRepos).catch(() => setRepos([]));
        }, 250);
        return () => clearTimeout(t);
    }, [github.data?.connected, repoQuery]);

    const limitReached = useMemo(() => {
        const u = usage.data;
        return !!u && u.deployLimit !== -1 && u.deploysThisMonth >= u.deployLimit;
    }, [usage.data]);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        const b = Number(budget);
        if (!repo.trim()) return setError('Enter a repository: owner/name, or a GitHub, GitLab or Bitbucket URL.');
        if (!Number.isFinite(b) || b < 0) return setError('The budget must be zero or a positive number of dollars.');
        setBusy(true);
        try {
            const { deployId } = await api.deployments.create({
                repo: repo.trim(),
                branch: branch.trim() || undefined,
                directory: directory.trim() || undefined,
                projectName: projectName.trim() || undefined,
                provider,
                region: chosenRegion,
                environment,
                budget: b,
            });
            toast.success('Pipeline started', deployId);
            router.push(`/dashboard/deployments/${deployId}`);
        } catch (err: any) {
            setError(err.message);
            setBusy(false);
        }
    };

    if (targets.loading) return <Loading />;
    if (targets.error) return <ErrorNote error={targets.error} retry={targets.reload} />;
    const t = targets.data!;

    return (
        <>
            <PageHead
                back={{ href: '/dashboard/deployments', label: 'Deployments' }}
                title="New deployment"
                lead="Orbitron downloads the repository, writes the Dockerfile, infrastructure and CI workflow for the target you pick, scans and prices them, then builds the image and runs it on the runner."
            />

            {limitReached && (
                <div className="notice bad" style={{ marginBottom: 16 }}>
                    <div>
                        <strong>Monthly limit reached.</strong> Your {usage.data!.plan} plan allows {usage.data!.deployLimit} deployments a month.{' '}
                        <Link href="/dashboard/billing">See plans</Link>
                    </div>
                </div>
            )}
            {t.runner === 'none' && (
                <div className="notice" style={{ marginBottom: 16 }}>
                    <div>
                        <strong>No runner is configured.</strong> The pipeline will analyze, generate, scan and price, but it cannot build or run the app until RUNNER_URL is set.
                    </div>
                </div>
            )}

            <form onSubmit={submit} className="grid-main">
                <div>
                    <Panel title="Source">
                        <div className="field">
                            <label className="label" htmlFor="repo">
                                Repository
                            </label>
                            <input id="repo" className="input-field mono" placeholder="owner/name or https://gitlab.com/group/project" value={repo} onChange={(e) => setRepo(e.target.value)} autoComplete="off" spellCheck={false} required />
                            <p className="hint">Public repositories work without signing in to anything. Private GitHub repositories need a connected access token.</p>
                        </div>
                        {github.data?.connected && (
                            <div className="field">
                                <label className="label" htmlFor="repo-search">
                                    Or pick one of yours
                                </label>
                                <input id="repo-search" className="input-field" placeholder="Search your GitHub repositories" value={repoQuery} onChange={(e) => setRepoQuery(e.target.value)} />
                                {repos.length > 0 && (
                                    <ul style={{ listStyle: 'none', marginTop: 6, maxHeight: 200, overflowY: 'auto', border: '1px solid var(--border-color)', borderRadius: 5 }}>
                                        {repos.slice(0, 30).map((r) => (
                                            <li key={r.fullName}>
                                                <button
                                                    type="button"
                                                    className="choice"
                                                    style={{ width: '100%', border: 0, borderRadius: 0, background: repo === r.fullName ? 'var(--bg-tertiary)' : 'transparent', display: 'flex', justifyContent: 'space-between' }}
                                                    onClick={() => {
                                                        setRepo(r.fullName);
                                                        if (r.defaultBranch) setBranch(r.defaultBranch);
                                                    }}
                                                >
                                                    <span className="mono small">{r.fullName}</span>
                                                    <span className="small muted">
                                                        {r.private ? 'private' : 'public'}
                                                        {r.language ? `, ${r.language}` : ''}
                                                    </span>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </div>
                        )}
                        <div className="grid-2" style={{ marginTop: 16 }}>
                            <div>
                                <label className="label" htmlFor="branch">
                                    Branch, tag or commit
                                </label>
                                <input id="branch" className="input-field mono" placeholder="default branch" value={branch} onChange={(e) => setBranch(e.target.value)} spellCheck={false} />
                            </div>
                            <div>
                                <label className="label" htmlFor="name">
                                    Project name
                                </label>
                                <input id="name" className="input-field" placeholder="from the repository" value={projectName} onChange={(e) => setProjectName(e.target.value)} maxLength={80} />
                            </div>
                        </div>
                        <div className="field" style={{ marginTop: 16 }}>
                            <label className="label" htmlFor="directory">
                                Directory
                            </label>
                            <input
                                id="directory"
                                className="input-field mono"
                                placeholder="the repository root"
                                value={directory}
                                onChange={(e) => setDirectory(e.target.value)}
                                aria-describedby="directory-hint"
                                autoComplete="off"
                                spellCheck={false}
                            />
                            <p className="hint" id="directory-hint">
                                For a monorepo: the folder of the one service to deploy, such as apps/api. It is analyzed, built and run on its own.
                            </p>
                        </div>
                    </Panel>

                    <Panel title="Target">
                        <div className="choices" role="group" aria-label="Cloud">
                            {t.targets.map((x) => (
                                <button type="button" key={x.provider} className="choice" aria-pressed={provider === x.provider} onClick={() => setProvider(x.provider)}>
                                    <div className="choice-title">{x.name}</div>
                                    <div className="choice-note">{x.runtime}</div>
                                </button>
                            ))}
                        </div>
                        <div className="grid-2" style={{ marginTop: 16 }}>
                            <div>
                                <label className="label" htmlFor="region">
                                    Region
                                </label>
                                <select id="region" className="input-field" value={chosenRegion} onChange={(e) => setRegion(e.target.value)} disabled={provider === 'kubernetes'}>
                                    {target?.regions.map((r) => (
                                        <option key={r} value={r}>
                                            {r}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label className="label" htmlFor="budget">
                                    Monthly budget in dollars
                                </label>
                                <input id="budget" className="input-field num" type="number" min={0} step={1} value={budget} onChange={(e) => setBudget(e.target.value)} />
                                <p className="hint">The run fails at the cost stage when the estimate is above it. 0 means no budget.</p>
                            </div>
                        </div>
                        <div className="field" style={{ marginTop: 16 }}>
                            <span className="label">Environment</span>
                            <div className="choices" role="group" aria-label="Environment">
                                {t.environments.map((env) => (
                                    <button type="button" key={env} className="choice" aria-pressed={environment === env} onClick={() => setEnvironment(env)}>
                                        <div className="choice-title" style={{ textTransform: 'capitalize' }}>
                                            {env}
                                        </div>
                                        <div className="choice-note">{ENV_NOTE[env]}</div>
                                    </button>
                                ))}
                            </div>
                        </div>
                    </Panel>
                </div>

                <aside style={{ position: 'sticky', top: 72 }}>
                    <Panel title="What will run">
                        <ol className="small secondary" style={{ paddingLeft: 18, display: 'grid', gap: 6 }}>
                            <li>Read the repository and detect the runtime, port and databases.</li>
                            <li>Write the Dockerfile (only if the repository has none), OpenTofu for {target?.name ?? provider}, and a GitHub Actions workflow.</li>
                            <li>Run tofu validate, Checkov and Hadolint on those files.</li>
                            <li>Price the resources{!account && t.provisioning === 'localstack' && provider === 'aws' ? ', then apply them to LocalStack' : ''}.</li>
                            {account && <li>Plan the changes in AWS account {account} with read-only access.</li>}
                            {(environment === 'production' || account) && <li>Wait for your approval.</li>}
                            {account && <li>Apply the plan you approved in that account. AWS bills you for what it creates.</li>}
                            <li>{t.runner === 'runner' ? 'Build the image, run it and check that it answers over HTTP.' : 'Release is skipped: no runner is configured.'}</li>
                        </ol>
                        {!account && (
                            <p className="small muted" style={{ marginTop: 12 }}>
                                Nothing is created in a real cloud account. To deploy for real, open the generated files as a pull request and let your CI apply them.
                            </p>
                        )}
                        {error && (
                            <div style={{ marginTop: 14 }}>
                                <ErrorNote error={error} />
                            </div>
                        )}
                        <button className="btn-primary" type="submit" disabled={busy || limitReached} style={{ width: '100%', justifyContent: 'center', marginTop: 16 }}>
                            {busy ? 'Starting' : 'Start the pipeline'}
                        </button>
                        {usage.data && usage.data.deployLimit !== -1 && (
                            <p className="hint" style={{ textAlign: 'center' }}>
                                {usage.data.deploysThisMonth} of {usage.data.deployLimit} deployments used this month
                            </p>
                        )}
                    </Panel>
                </aside>
            </form>
        </>
    );
}
