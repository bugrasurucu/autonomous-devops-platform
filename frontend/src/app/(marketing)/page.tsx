import Link from 'next/link';
import { BrandIcon } from '@/components/Logo';
import { Icon, type IconName } from '@/components/Icon';

type Stamp = 'real' | 'held' | 'notrun';

/* A sample run. Every line here is something the platform really does; durations are from real runs against LocalStack. */
const RUN: { s: Stamp; label: string; tool: string; t: string; out: React.ReactNode }[] = [
    { s: 'real', label: 'REAL', tool: 'tofu validate', t: '0.9 s', out: <>valid, <em>0 warnings</em></> },
    { s: 'real', label: 'REAL', tool: 'checkov', t: '2.1 s', out: <><em>3 failed</em> · 41 passed · CKV_AWS_18 S3 access logging</> },
    { s: 'real', label: 'REAL', tool: 'hadolint', t: '0.2 s', out: <><em>1 warning</em> · DL3008 pin apt package versions</> },
    { s: 'real', label: 'REAL', tool: 'tofu plan', t: '6.0 s', out: <><em>+1 to add</em>, 0 to change, 0 to destroy (LocalStack)</> },
    { s: 'real', label: 'REAL', tool: 'aws prices', t: '2.2 s', out: <>production <em>$154.43/mo</em> from the public price list</> },
    { s: 'held', label: 'HELD', tool: 'tofu apply', t: '—', out: <>waiting for your approval, nothing has been created</> },
    { s: 'notrun', label: 'NOT RUN', tool: 'gcp prices', t: '—', out: <>no API key configured, showing a static estimate instead</> },
];

type Row = { icon?: string; glyph?: IconName; what: string; how: string; stamp: Stamp; label: string };
const LEDGER: Row[] = [
    { icon: 'opentofu', what: 'OpenTofu validate, plan, apply', how: 'Ephemeral container job. Apply runs against LocalStack and needs approval.', stamp: 'real', label: 'REAL' },
    { glyph: 'scan', what: 'Checkov', how: 'IaC security scan in a job with no network.', stamp: 'real', label: 'REAL' },
    { glyph: 'lint', what: 'Hadolint', how: 'Dockerfile lint in a job with no network.', stamp: 'real', label: 'REAL' },
    { icon: 'docker', what: 'Deploy and self-heal containers', how: 'Through the runner. Needs Docker on the host.', stamp: 'held', label: 'IF INSTALLED' },
    { icon: 'kubernetes', what: 'Release to Kubernetes', how: 'The generated manifests, checked and applied to a cluster you give the runner.', stamp: 'held', label: 'IF INSTALLED' },
    { icon: 'prometheus', what: 'Incident signals', how: 'Alertmanager posts to your private webhook; with PROMETHEUS_URL set, your metrics are checked too.', stamp: 'held', label: 'IF INSTALLED' },
    { glyph: 'cost', what: 'AWS and Azure prices', how: 'Public price lists, cached for 24 hours. Opt in with LIVE_PRICING.', stamp: 'real', label: 'REAL' },
    { glyph: 'model', what: 'GCP prices, security score, budget gate', how: 'A fixed rule and price model. Useful for comparison, not a quote.', stamp: 'notrun', label: 'MODEL' },
    { glyph: 'deploy', what: 'Apply in your AWS account', how: 'Applies only the plan you approved, without stored keys. Built, not yet run against AWS itself.', stamp: 'held', label: 'IF ENABLED' },
    { glyph: 'deploy', what: 'Apply in Azure or GCP accounts', how: 'Not built yet. The generated workflow does it from your own repository.', stamp: 'notrun', label: 'PLANNED' },
];

const PRICES: { cloud: string; lines: string; total: string; stamp: Stamp; label: string }[] = [
    { cloud: 'AWS', lines: 'Fargate 36.04 · RDS t4g.small Multi-AZ 51.32 · ALB 22.27 · NAT, IPv4 and KMS 44.80', total: '154.43', stamp: 'real', label: 'LIVE' },
    { cloud: 'Azure', lines: 'Container Apps 11.83 · PostgreSQL D2ds v5 133.62 · ACR 5.07', total: '150.52', stamp: 'real', label: 'LIVE' },
    { cloud: 'GCP', lines: 'Cloud Run 52.56 · Cloud SQL high availability 102.02', total: '154.58', stamp: 'notrun', label: 'ESTIMATE' },
    { cloud: 'Kubernetes', lines: '25% of a D2s v5 node; database not included', total: '17.52', stamp: 'real', label: 'LIVE' },
];

const PLANS = [
    { name: 'Free', price: '$0', items: ['10 deployments a month', '250,000 agent tokens'] },
    { name: 'Starter', price: '$9', items: ['50 deployments a month', '1,000,000 agent tokens'] },
    { name: 'Pro', price: '$29', items: ['Unlimited deployments', '3,000,000 agent tokens'] },
    { name: 'Enterprise', price: 'Custom', items: ['Unlimited deployments', '20,000,000 agent tokens'] },
];

export default function Landing() {
    return (
        <>
            <section className="ln-hero">
                <div className="ln-wrap">
                    <h1>Infrastructure agents that show their work.</h1>
                    <p className="lede">
                        Orbitron plans, scans and provisions with OpenTofu, Checkov and Hadolint inside locked-down containers.
                        Each result is labelled <strong>REAL</strong> when a tool ran, and <strong>NOT RUN</strong> when it did not.
                    </p>
                    <div className="ln-cta">
                        <Link href="/login" className="ln-btn">Start free</Link>
                        <Link href="/docs" className="ln-btn outline">Read the docs</Link>
                    </div>

                    <div className="ln-slab" style={{ marginTop: 64 }} role="figure" aria-label="Sample run record">
                        <div className="ln-slab-head">
                            <span><b>run a41f9c</b> · acme/api-service · LocalStack</span>
                            <span>sample run, same labels as the dashboard</span>
                        </div>
                        <ol className="ln-run">
                            {RUN.map((r, i) => (
                                <li key={r.tool} style={{ ['--i' as string]: i }}>
                                    <span className={`stamp ${r.s}`}>{r.label}</span>
                                    <span className="tool">{r.tool}</span>
                                    <span className="t">{r.t}</span>
                                    <span className="out">{r.out}</span>
                                </li>
                            ))}
                        </ol>
                        <div className="ln-slab-foot">Apply never runs on its own: it stays HELD until a person approves it.</div>
                    </div>
                </div>
            </section>

            <section className="ln-sec" id="ledger">
                <div className="ln-wrap">
                    <h2>What runs, and how sure we are.</h2>
                    <p className="intro">
                        A DevOps tool that quietly simulates things is worse than none. Here is every capability and its real status,
                        with notes for each row in <Link href="/docs/what-is-real">What is real</Link>.
                    </p>
                    <div className="body ln-white">
                        <table className="ln-table">
                            <thead><tr><th>Capability</th><th>How it runs</th><th style={{ textAlign: 'right' }}>Status</th></tr></thead>
                            <tbody>
                                {LEDGER.map((r) => (
                                    <tr key={r.what}>
                                        <td className="what"><span className="who">{r.icon ? <BrandIcon name={r.icon} size={18} /> : <Icon name={r.glyph!} size={18} />}{r.what}</span></td>
                                        <td className="how">{r.how}</td>
                                        <td className="num"><span className={`stamp ${r.stamp}`}>{r.label}</span></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            </section>

            <section className="ln-sec" id="isolation">
                <div className="ln-wrap ln-iso">
                    <div>
                        <h2>Jobs run in a box with nothing in it.</h2>
                        <p className="intro">
                            The API has no Docker socket. Only the runner does, and it accepts a short list of token-authenticated calls.
                            Every scan and every apply is a throw-away container that is removed when it ends.
                        </p>
                        <div className="ln-flow" style={{ marginTop: 36 }} aria-label="API calls runner, runner starts job">
                            <div className="ln-node"><b>API</b><span>No Docker socket, no Docker CLI.</span></div>
                            <div className="ln-link">token</div>
                            <div className="ln-node"><b>Runner</b><span>The only holder of the socket. It takes a short list of calls, never raw Docker commands.</span></div>
                            <div className="ln-link">artifacts on stdin</div>
                            <div className="ln-node job"><b>Job</b><span>Lives for one scan or one plan, then is removed.</span></div>
                        </div>
                    </div>
                    <dl className="ln-dl" style={{ marginTop: 6 }}>
                        <dt>Filesystem</dt><dd>Read-only root. Work happens in memory-backed scratch space.</dd>
                        <dt>Privileges</dt><dd>All capabilities dropped, <code>no-new-privileges</code>, user 10001.</dd>
                        <dt>Network</dt><dd>None for scans. Providers come from a read-only mirror, so plans do not download them.</dd>
                        <dt>Limits</dt><dd>256 processes, 1 to 3 GB memory, a timeout, and a kill when the caller disconnects.</dd>
                        <dt>State</dt><dd>One volume per deployment. A second job for the same deployment is refused.</dd>
                        <dt>Approval</dt><dd><code>apply</code> and <code>destroy</code> are rejected unless approved, on the API and again on the runner.</dd>
                    </dl>
                </div>
            </section>

            <section className="ln-sec" id="costs">
                <div className="ln-wrap">
                    <h2>Prices from the price list, not from a guess.</h2>
                    <p className="intro">
                        AWS, Azure and Kubernetes node prices are read from the clouds&apos; public price lists, no account or key needed. The rest are
                        marked ESTIMATE so you never mistake a model for a quote. Production workload, monthly, USD.
                    </p>
                    <div className="body ln-white">
                        <table className="ln-table">
                            <thead><tr><th>Cloud</th><th>Line items</th><th style={{ textAlign: 'right' }}>Total</th><th style={{ textAlign: 'right' }}>Source</th></tr></thead>
                            <tbody>
                                {PRICES.map((p) => (
                                    <tr key={p.cloud}>
                                        <td className="what">{p.cloud}</td>
                                        <td className="how">{p.lines}</td>
                                        <td className="num">${p.total}</td>
                                        <td className="num"><span className={`stamp ${p.stamp}`}>{p.label}</span></td>
                                    </tr>
                                ))}
                            </tbody>
                            <tfoot><tr><td colSpan={4} style={{ fontWeight: 400, color: 'var(--ink-3)', fontSize: 14 }}>An app with PostgreSQL, December 2026, us-east-1 and eastus. LIVE totals include some list-price lines, such as the NAT gateway. Data transfer and logs are not included.</td></tr></tfoot>
                        </table>
                    </div>
                </div>
            </section>

            <section className="ln-sec" id="plans">
                <div className="ln-wrap">
                    <h2>Pay for deployments and agent tokens.</h2>
                    <p className="intro">Limits are enforced by the API, so the numbers below are the numbers you get. Billing runs through Stripe.</p>
                    <div className="body ln-plans">
                        {PLANS.map((p) => (
                            <div className="ln-plan" key={p.name}>
                                <h3>{p.name}</h3>
                                <div className="price">{p.price}{p.price !== 'Custom' && <small>a month</small>}</div>
                                <ul>{p.items.map((i) => <li key={i}>{i}</li>)}</ul>
                            </div>
                        ))}
                    </div>
                </div>
            </section>

            <section className="ln-sec">
                <div className="ln-wrap ln-run-it">
                    <div>
                        <h2>Run it on your own machine.</h2>
                        <p className="intro">Everything above works locally with Docker. No cloud account is needed to try plan and apply, because the target is LocalStack.</p>
                        <div className="ln-cta">
                            <Link href="/docs/getting-started" className="ln-btn">Read the setup guide</Link>
                            <Link href="/docs/self-hosting" className="ln-btn outline">Run it for a team</Link>
                        </div>
                        <div className="ln-built" aria-label="Built on">
                            <span><BrandIcon name="postgresql" size={18} />PostgreSQL</span>
                            <span><BrandIcon name="prometheus" size={18} />Prometheus</span>
                            <span><BrandIcon name="grafana" size={18} />Grafana</span>
                            <span><BrandIcon name="helm" size={18} />Helm chart</span>
                            <span><BrandIcon name="githubactions" size={18} />GitHub Actions</span>
                            <span><BrandIcon name="stripe" size={18} />Stripe</span>
                        </div>
                    </div>
                    <pre className="ln-code"><code>
<span className="c"># clone, set two secrets, start</span>{'\n'}
<span className="p">$ </span>cp .env.example .env{'\n'}
<span className="p">$ </span>docker compose up --build -d{'\n'}
{'\n'}
<span className="c"># optional: the runner for real scans and applies</span>{'\n'}
<span className="p">$ </span>docker compose --profile live up -d{'\n'}
{'\n'}
<span className="c"># dashboard on :3000, API on :3001</span>
                    </code></pre>
                </div>
            </section>
        </>
    );
}
