/**
 * Reads a repository through its host's API and works out how to build and run it.
 *
 * Everything here comes from files that exist in the repository. When something cannot be determined the field is
 * left empty and the caller decides what to do; nothing is filled in with a guess about a "typical" stack.
 */
import * as path from 'path';

export type GitHost = 'github' | 'gitlab' | 'bitbucket';

export interface RepoRef {
    host: GitHost;
    /** owner/name (GitLab subgroups are kept: group/sub/name) */
    path: string;
}

export type Runtime = 'node' | 'python' | 'go' | 'rust' | 'java' | 'static' | 'unknown';

export interface RepoAnalysis {
    host: GitHost;
    repo: string;
    /** the folder that was analyzed and is built, for one service in a monorepo; empty or missing means the root */
    directory?: string | null;
    /** whether the host reported the repository as private (missing in analyses made before this was recorded) */
    private?: boolean;
    ref: string;
    commit: string | null;
    description: string;
    rootFiles: string[];
    runtime: Runtime;
    framework: string | null;
    runtimeVersion: string | null;
    packageManager: string | null;
    port: number;
    portSource: 'dockerfile' | 'framework-default';
    hasDockerfile: boolean;
    dockerfile: string | null;
    hasDockerignore: boolean;
    hasBuildScript: boolean;
    /** Node: package.json has scripts that run during an install (missing in analyses made before this was recorded) */
    installScripts?: boolean;
    /** pnpm and Yarn: the version the project pins, or for pnpm the major version that reads its lockfile (missing in older analyses) */
    packageManagerVersion?: string | null;
    /** Go: a dependency is written in C, so the build needs a C compiler */
    cgo?: boolean;
    /** Vite: the folder the build writes to, relative to the project, when it is not dist */
    outputDir?: string | null;
    startCommand: string | null;
    /** Python: the ASGI/WSGI target such as `main:app`; Go: the package to build such as `./cmd/api` */
    entrypoint: string | null;
    databases: string[];
    /** declared top-level dependencies (Node and Python), at most 80 names */
    dependencies: string[];
    envKeys: string[];
    monorepo: boolean;
}

export class RepoAccessError extends Error {}

const HOSTS: Record<string, GitHost> = { 'github.com': 'github', 'gitlab.com': 'gitlab', 'bitbucket.org': 'bitbucket' };
const SEGMENT = /^[A-Za-z0-9_.-]{1,100}$/;

/** `s` without trailing slashes. A loop, because /\/+$/ rescans a long run of slashes from every position. */
function trimSlashes(s: string): string {
    let end = s.length;
    while (end > 0 && s[end - 1] === '/') end--;
    return s.slice(0, end);
}

/** Accepts `owner/repo`, `https://github.com/owner/repo(.git)`, GitLab and Bitbucket URLs. */
export function parseRepoRef(input: string | null | undefined): RepoRef | null {
    if (!input || typeof input !== 'string' || input.length > 500) return null;
    let raw = trimSlashes(input.trim().replace(/\.git$/i, ''));
    let host: GitHost = 'github';
    const m = /^(?:https?:\/\/)?(?:www\.)?(github\.com|gitlab\.com|bitbucket\.org)\/(.+)$/i.exec(raw);
    if (m) {
        host = HOSTS[m[1].toLowerCase()];
        raw = m[2];
    }
    // drop /tree/<branch> and similar suffixes copied from the browser
    const suffix = /\/(?:-\/)?(?:tree|blob|src)\//.exec(raw);
    if (suffix) raw = raw.slice(0, suffix.index);
    const parts = raw.split('/').filter(Boolean);
    const maxParts = host === 'gitlab' ? 5 : 2;
    if (parts.length < 2 || parts.length > maxParts || !parts.every((p) => SEGMENT.test(p) && p !== '.' && p !== '..')) return null;
    return { host, path: parts.join('/') };
}

/**
 * A folder inside the repository, such as `apps/api`, for deploying one service of a monorepo. Returns '' for the
 * root and null for anything that is not a plain relative path (absolute paths, `..`, odd characters).
 */
export function parseDirectory(input: unknown): string | null {
    if (input === undefined || input === null) return '';
    if (typeof input !== 'string') return null;
    const raw = trimSlashes(input.trim().replace(/^\.\/+/, ''));
    if (!raw || raw === '.') return '';
    if (raw.length > 200 || raw.startsWith('/')) return null;
    const parts = raw.split('/');
    return parts.length <= 8 && parts.every((p) => SEGMENT.test(p) && p !== '.' && p !== '..') ? parts.join('/') : null;
}

/**
 * An operator's token for reading public GitHub repositories (GITHUB_READ_TOKEN). Without a token GitHub allows 60
 * requests an hour from one address, which a shared server uses up quickly. It is never used for a private
 * repository: those need the user's own connected account.
 */
export function publicReadToken(): string | null {
    return process.env.GITHUB_READ_TOKEN?.trim() || null;
}

// ─── Host access ──────────────────────────────────────────────────────────────

export interface RepoReader {
    meta(): Promise<{ defaultBranch: string; description: string; private: boolean }>;
    commit(ref: string): Promise<string | null>;
    list(ref: string, dir?: string): Promise<string[]>;
    read(ref: string, file: string): Promise<string | null>;
}

type Fetch = typeof fetch;
const TIMEOUT_MS = 10_000;
const MAX_FILE_BYTES = 256 * 1024;

/**
 * A used-up rate limit is not a permission problem: GitHub answers 403 (or 429) with x-ratelimit-remaining: 0,
 * GitLab and Bitbucket answer 429. Saying "access denied" would send people to fix the wrong thing.
 */
export function rateLimitMessage(res: Response, now = Date.now()): string | null {
    const h = res.headers;
    const exhausted = h.get('x-ratelimit-remaining') === '0' || h.get('ratelimit-remaining') === '0';
    if (res.status !== 429 && !(res.status === 403 && (exhausted || h.has('retry-after')))) return null;
    const resetAt = Number(h.get('x-ratelimit-reset') ?? h.get('ratelimit-reset'));
    const retryAfter = Number(h.get('retry-after'));
    const at = Number.isFinite(resetAt) && resetAt > 0 ? resetAt * 1000 : Number.isFinite(retryAfter) && retryAfter > 0 ? now + retryAfter * 1000 : null;
    const when = at ? `; it resets at ${new Date(at).toISOString().slice(11, 16)} UTC` : '';
    return `The repository host's rate limit is used up${when}. Connect your account to use its own limit, or run it again later.`;
}

function failure(res: Response): RepoAccessError {
    const limited = rateLimitMessage(res);
    if (limited) return new RepoAccessError(limited);
    if (res.status === 401 || res.status === 403) return new RepoAccessError(`Repository access denied (${res.status}). Connect an account that can read it.`);
    return new RepoAccessError(`Repository host returned ${res.status}`);
}

async function getJson(f: Fetch, url: string, headers: Record<string, string>): Promise<any | null> {
    const res = await f(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 404) return null;
    if (!res.ok) throw failure(res);
    return res.json();
}

/** A missing file is null; any other failure stops the analysis rather than leave a file silently unread. */
async function getText(f: Fetch, url: string, headers: Record<string, string>): Promise<string | null> {
    const res = await f(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 404) return null;
    if (!res.ok) throw failure(res);
    const text = await res.text();
    return text.length > MAX_FILE_BYTES ? text.slice(0, MAX_FILE_BYTES) : text;
}

const encPath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

export function createRepoReader(ref: RepoRef, token?: string | null, f: Fetch = fetch): RepoReader {
    const ua = { 'User-Agent': 'orbitron' };
    if (ref.host === 'github') {
        const base = `https://api.github.com/repos/${ref.path}`;
        const h = { ...ua, Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
        return {
            meta: async () => {
                const d = await getJson(f, base, h);
                if (!d) throw new RepoAccessError(`Repository ${ref.path} not found (or private and not connected)`);
                return { defaultBranch: d.default_branch || 'main', description: d.description || '', private: d.private !== false };
            },
            commit: async (r) => {
                const d = await getJson(f, `${base}/commits/${encodeURIComponent(r)}`, h).catch(() => null);
                return typeof d?.sha === 'string' ? d.sha : null;
            },
            list: async (r, dir = '') => {
                const d = await getJson(f, `${base}/contents/${encPath(dir)}?ref=${encodeURIComponent(r)}`, h);
                return Array.isArray(d) ? d.map((e: any) => (e.type === 'dir' ? `${e.name}/` : e.name)) : [];
            },
            read: (r, file) => getText(f, `${base}/contents/${encPath(file)}?ref=${encodeURIComponent(r)}`, { ...h, Accept: 'application/vnd.github.raw' }),
        };
    }
    if (ref.host === 'gitlab') {
        const base = `https://gitlab.com/api/v4/projects/${encodeURIComponent(ref.path)}`;
        const h = { ...ua, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
        return {
            meta: async () => {
                const d = await getJson(f, base, h);
                if (!d) throw new RepoAccessError(`Repository ${ref.path} not found (or private and not connected)`);
                return {
                    defaultBranch: d.default_branch || 'main',
                    description: d.description || '',
                    private: d.visibility ? d.visibility !== 'public' : !token,
                };
            },
            commit: async (r) => {
                const d = await getJson(f, `${base}/repository/commits/${encodeURIComponent(r)}`, h).catch(() => null);
                return typeof d?.id === 'string' ? d.id : null;
            },
            list: async (r, dir = '') => {
                const q = `ref=${encodeURIComponent(r)}&per_page=100${dir ? `&path=${encodeURIComponent(dir.replace(/\/$/, ''))}` : ''}`;
                const d = await getJson(f, `${base}/repository/tree?${q}`, h);
                return Array.isArray(d) ? d.map((e: any) => (e.type === 'tree' ? `${e.name}/` : e.name)) : [];
            },
            read: (r, file) => getText(f, `${base}/repository/files/${encodeURIComponent(file)}/raw?ref=${encodeURIComponent(r)}`, h),
        };
    }
    const base = `https://api.bitbucket.org/2.0/repositories/${ref.path}`;
    const h = { ...ua, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    return {
        meta: async () => {
            const d = await getJson(f, base, h);
            if (!d) throw new RepoAccessError(`Repository ${ref.path} not found (or private and not connected)`);
            return { defaultBranch: d.mainbranch?.name || 'main', description: d.description || '', private: d.is_private !== false };
        },
        commit: async (r) => {
            const d = await getJson(f, `${base}/commit/${encodeURIComponent(r)}`, h).catch(() => null);
            return typeof d?.hash === 'string' ? d.hash : null;
        },
        list: async (r, dir = '') => {
            const d = await getJson(f, `${base}/src/${encodeURIComponent(r)}/${encPath(dir)}?pagelen=100`, h);
            const prefix = dir.replace(/\/?$/, dir ? '/' : '');
            return Array.isArray(d?.values)
                ? d.values.map((e: any) => {
                      const name = String(e.path || '').slice(prefix.length);
                      return e.type === 'commit_directory' ? `${name}/` : name;
                  })
                : [];
        },
        read: (r, file) => getText(f, `${base}/src/${encodeURIComponent(r)}/${encPath(file)}`, h),
    };
}

// ─── Detection ────────────────────────────────────────────────────────────────

const has = (files: string[], name: string) => files.some((f) => f.toLowerCase() === name.toLowerCase());
/** the Node.js line a generated Dockerfile uses when the repository does not name one */
export const DEFAULT_NODE_MAJOR = 22;
const hasDir = (files: string[], name: string) => has(files, `${name}/`);

function major(version: string | null | undefined): string | null {
    const m = /(\d+)(?:\.(\d+))?/.exec(version || '');
    return m ? m[1] : null;
}

/** An open range such as ">=18" is the oldest version that works, not the one to run: it counts only when it asks for more than the default. */
function engineVersion(range: unknown): string | null {
    if (typeof range !== 'string') return null;
    const v = major(range);
    return /^\s*>/.test(range) && Number(v) <= DEFAULT_NODE_MAJOR ? null : v;
}

/** pnpm also keeps plain settings in pnpm-workspace.yaml, so only a file that lists packages makes a monorepo. */
export function listsPackages(workspace: string | null): boolean {
    const rows = (workspace || '').split('\n').map((l) => l.replace(/(^|\s)#.*$/, '').trimEnd());
    const at = rows.findIndex((l) => /^packages\s*:/.test(l));
    if (at < 0) return false;
    const inline = rows[at].slice(rows[at].indexOf(':') + 1).trim();
    if (inline) return !/^\[\s*\]$/.test(inline);
    return /^\s*-\s*\S/.test(rows.slice(at + 1).find((l) => l.trim()) ?? '');
}

const SCRIPT_FILE = /^[\w@][\w@./-]*$/;

/**
 * The file `node` should run when package.json has no start script: server.js (npm's own default), then "main", then
 * the file the dev script runs. A file counts only when it is in the repository, or when a build may write it.
 */
async function nodeEntry(pkg: any, scripts: Record<string, string>, files: string[], read: (p: string) => Promise<string | null>): Promise<string | null> {
    if (has(files, 'server.js')) return 'server.js';
    const exists = async (p: string) => (p.includes('/') ? (await read(p)) !== null : has(files, p));
    const main = typeof pkg.main === 'string' ? pkg.main.replace(/^\.\//, '') : '';
    if (SCRIPT_FILE.test(main) && !main.includes('..')) {
        for (const p of /\.[cm]?js$/.test(main) ? [main] : [`${main}.js`, `${main.replace(/\/$/, '')}/index.js`]) if (await exists(p)) return p;
        if (scripts.build && /\.[cm]?js$/.test(main)) return main;
    }
    const file = ranFile(scripts.dev);
    return file && (await exists(file)) ? file : null;
}

/** The JavaScript file a `node` or `nodemon` command runs. */
function ranFile(command: string | undefined): string | null {
    const words = String(command ?? '').split(/\s+/);
    if (words[0] !== 'node' && words[0] !== 'nodemon') return null;
    const file = words
        .slice(1)
        .find((w) => /\.[cm]?js$/.test(w))
        ?.replace(/^\.\//, '');
    return file && SCRIPT_FILE.test(file) && !file.includes('..') ? file : null;
}

const DEV_SERVER = /\b(?:next|nuxt|nuxi|remix|astro) dev\b|\bnodemon\b|\bts-node-dev\b|\btsx watch\b|\bnode --watch\b/;

/**
 * The script that starts the built program: start:prod where there is one (a new NestJS project starts with the Nest
 * CLI, a development tool), otherwise start. A start script that runs a development server gives way to one that runs
 * `next start`, or to the file itself.
 */
function productionStart(scripts: Record<string, string>, packageManager: string): string | null {
    if (scripts['start:prod']) return `${packageManager} run start:prod`;
    if (!scripts.start) return null;
    if (DEV_SERVER.test(scripts.start)) {
        const next = Object.keys(scripts).find((name) => /^[\w:.-]+$/.test(name) && /\bnext start\b/.test(scripts[name]));
        if (next) return `${packageManager} run ${next}`;
        const file = ranFile(scripts.start);
        if (file) return `node ${file}`;
    }
    return `${packageManager} start`;
}

/**
 * pnpm and Yarn: the version package.json pins. Without one, a current pnpm refuses projects written for an older
 * version (it stops at install scripts nobody approved), so the major version that wrote the lockfile is used.
 */
async function managerVersion(packageManager: string, pkg: any, files: string[], read: (p: string) => Promise<string | null>): Promise<string | null> {
    if (packageManager !== 'pnpm' && packageManager !== 'yarn') return null;
    const pinned = /^(pnpm|yarn)@(\d+\.\d+\.\d+(?:-[\w.]+)?)(?:\+|$)/.exec(String(pkg.packageManager ?? ''));
    if (pinned?.[1] === packageManager) return pinned[2];
    if (packageManager === 'yarn') return null;
    const lock = /^lockfileVersion:\s*['"]?(\d+)/m.exec((await read('pnpm-lock.yaml')) || '')?.[1];
    // 9 and 10 share a lockfile version; settings in pnpm-workspace.yaml are read from 10 on
    const wrote = lock === '5' ? 7 : lock === '6' ? 8 : lock === '9' && !has(files, 'pnpm-workspace.yaml') ? 9 : 10;
    return String(Math.max(wrote, Number(major(pkg.engines?.pnpm)) || 0));
}

function envKeys(text: string | null): string[] {
    if (!text) return [];
    return text
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#') && /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(l))
        .map((l) => l.split('=')[0].trim())
        .slice(0, 40);
}

function dockerfilePort(text: string | null): number | null {
    const m = /^\s*EXPOSE\s+(\d{2,5})/im.exec(text || '');
    const port = m ? Number(m[1]) : NaN;
    return port > 0 && port < 65536 ? port : null;
}

interface Detected {
    runtime: Runtime;
    framework: string | null;
    runtimeVersion: string | null;
    packageManager: string | null;
    port: number;
    hasBuildScript: boolean;
    installScripts?: boolean;
    packageManagerVersion?: string | null;
    cgo?: boolean;
    outputDir?: string | null;
    startCommand: string | null;
    entrypoint: string | null;
    databases: string[];
    dependencies: string[];
    monorepo: boolean;
}

const VITE_CONFIGS = ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs'].map((ext) => `vite.config.${ext}`);

/** A folder written in a Vite setting: a string (relative to Vite's root) or path.resolve(__dirname, ...) (relative to the project). */
function configuredFolder(text: string, name: string): { path: string; fromProject: boolean } | null {
    const at = text.search(new RegExp(`\\b${name}\\s*:`));
    if (at < 0) return null;
    const value = text.slice(text.indexOf(':', at) + 1, at + 300).trimStart();
    const plain = /^(['"`])([^'"`\n]+)\1/.exec(value);
    if (plain) return { path: plain[2], fromProject: false };
    const joined = /^(?:path\.)?(?:resolve|join)\((?:__dirname|import\.meta\.dirname),([^)]*)\)/.exec(value.replace(/\s/g, ''));
    const parts = joined ? [...joined[1].matchAll(/(['"`])([^'"`]+)\1/g)].map((m) => m[2]) : [];
    return parts.length ? { path: parts.join('/'), fromProject: true } : null;
}

/** The folder a Vite build writes to, relative to the project; null when it is dist or cannot be read from the settings. */
async function viteOutput(files: string[], build: string, read: (p: string) => Promise<string | null>): Promise<string | null> {
    const name = VITE_CONFIGS.find((f) => has(files, f));
    const config = ((name && (await read(name))) || '')
        .slice(0, 20_000)
        .split('\n')
        .filter((l) => !l.trimStart().startsWith('//'))
        .join('\n');
    // Vite's root holds index.html, so a project with its page at the top has no other root
    const root = has(files, 'index.html') ? null : configuredFolder(config, 'root');
    const section = config.search(/\bbuild\s*:\s*\{/);
    const flag = /--outDir[ =](\S+)/.exec(build)?.[1];
    const out = flag ? { path: flag, fromProject: false } : section < 0 ? null : configuredFolder(config.slice(section), 'outDir');
    const folder = path.posix.normalize(out?.fromProject ? out.path : `${root?.path ?? '.'}/${out?.path ?? 'dist'}`).replace(/\/$/, '');
    // it goes into a Dockerfile: plain names only, and a folder of its own, not the project or one above it
    if (!/^[\w@./-]{1,200}$/.test(folder) || folder.startsWith('/') || /(^|\/)\.{1,2}$/.test(folder)) return null;
    return folder === 'dist' ? null : folder;
}

async function detectNode(files: string[], read: (p: string) => Promise<string | null>): Promise<Detected> {
    const pkgText = await read('package.json');
    let pkg: any;
    try {
        pkg = JSON.parse(pkgText || '{}');
    } catch {
        pkg = {};
    }
    const deps: Record<string, string> = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    const scripts: Record<string, string> = pkg.scripts || {};
    const nvmrc = has(files, '.nvmrc') ? await read('.nvmrc') : null;
    const runtimeVersion = major(nvmrc) || engineVersion(pkg.engines?.node);
    const packageManager = has(files, 'pnpm-lock.yaml')
        ? 'pnpm'
        : has(files, 'yarn.lock')
          ? 'yarn'
          : has(files, 'bun.lockb') || has(files, 'bun.lock')
            ? 'bun'
            : 'npm';
    const monorepo =
        Boolean(pkg.workspaces) ||
        (has(files, 'pnpm-workspace.yaml') && listsPackages(await read('pnpm-workspace.yaml'))) ||
        has(files, 'turbo.json') ||
        has(files, 'nx.json') ||
        has(files, 'lerna.json');

    let framework: string | null = null;
    let runtime: Runtime = 'node';
    if (deps.next) framework = 'Next.js';
    else if (deps['@nestjs/core']) framework = 'NestJS';
    else if (deps.nuxt) framework = 'Nuxt';
    else if (deps['@remix-run/node'] || deps['@remix-run/serve']) framework = 'Remix';
    else if (
        (deps.vite || deps['react-scripts']) &&
        scripts.build &&
        !scripts.start &&
        !['fastify', 'express', 'hono', 'koa'].some((name) => pkg.dependencies?.[name])
    ) {
        // a client-side app: built to static files and served by nginx
        runtime = 'static';
        framework = deps['react-scripts'] ? 'Create React App' : 'Vite';
    } else if (deps.fastify) framework = 'Fastify';
    else if (deps.express) framework = 'Express';
    else if (deps.hono) framework = 'Hono';
    else if (deps.koa) framework = 'Koa';

    const databases = new Set<string>();
    if (deps.pg || deps.postgres || deps['@neondatabase/serverless']) databases.add('postgresql');
    if (deps.mysql2 || deps.mysql) databases.add('mysql');
    if (deps.mongoose || deps.mongodb) databases.add('mongodb');
    if (deps.ioredis || deps.redis || deps.bullmq) databases.add('redis');
    if (deps['@prisma/client'] || deps.prisma) {
        const schema = (await read('prisma/schema.prisma')) || '';
        const provider = /datasource\s+\w+\s*\{[^}]*provider\s*=\s*"(\w+)"/s.exec(schema)?.[1];
        if (provider === 'postgresql' || provider === 'mysql' || provider === 'mongodb') databases.add(provider);
    }

    const start = productionStart(scripts, packageManager);
    const entry = runtime === 'node' && !start ? await nodeEntry(pkg, scripts, files, read) : null;
    return {
        runtime,
        framework,
        runtimeVersion,
        packageManager,
        packageManagerVersion: await managerVersion(packageManager, pkg, files, read),
        port: runtime === 'static' ? 8080 : 3000,
        hasBuildScript: Boolean(scripts.build),
        outputDir: framework === 'Vite' ? await viteOutput(files, String(scripts.build), read) : null,
        installScripts: ['preinstall', 'install', 'postinstall', 'prepare'].some((name) => Boolean(scripts[name])),
        startCommand: runtime === 'static' ? null : (start ?? (entry ? `node ${entry}` : null)),
        entrypoint: null,
        databases: [...databases],
        dependencies: Object.keys(deps).slice(0, 80),
        monorepo,
    };
}

async function detectPython(files: string[], read: (p: string) => Promise<string | null>): Promise<Detected> {
    const req = (await read('requirements.txt')) || '';
    const pyproject = (await read('pyproject.toml')) || '';
    const text = `${req}\n${pyproject}`.toLowerCase();
    const pinned = has(files, '.python-version') ? await read('.python-version') : null;
    const requires = /requires-python\s*=\s*"[^\d]*(\d+\.\d+)/.exec(pyproject)?.[1] ?? null;
    const runtimeVersion = /^\s*(\d+\.\d+)/m.exec(pinned || '')?.[1] ?? requires;
    const packageManager = has(files, 'uv.lock') ? 'uv' : has(files, 'poetry.lock') ? 'poetry' : req ? 'pip' : pyproject ? 'pip' : null;

    const dependencies = [
        ...req
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l && !l.startsWith('#') && !l.startsWith('-')),
        ...(/dependencies\s*=\s*\[([^\]]*)\]/s.exec(pyproject)?.[1] ?? '').split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')),
    ]
        .map((l) => l.toLowerCase().match(/^[a-z0-9_.-]+(\[[a-z0-9_,.-]+\])?/)?.[0] ?? '')
        .filter(Boolean)
        .slice(0, 80);
    const dep = (name: string) => new RegExp(`(^|[\\s"'\\[,])${name}([\\s=<>~!\\[;,"']|$)`, 'm').test(text);
    let framework: string | null = null;
    let entrypoint: string | null = null;
    let startCommand: string | null = null;
    /** `module:variable` of the FastAPI or Flask object: a module at the root, or the main module of an `app` package. */
    const application = async (type: 'FastAPI' | 'Flask'): Promise<string | null> => {
        const created = new RegExp(`^(\\w+)\\s*(?::[^=\\n]+)?=\\s*(?:\\w+\\.)?${type}\\(`, 'm');
        const root = ['main', 'app', 'server'].find((name) => has(files, `${name}.py`));
        if (root) return `${root}:${created.exec((await read(`${root}.py`)) || '')?.[1] ?? 'app'}`;
        const found = hasDir(files, 'app') ? created.exec((await read('app/main.py')) || '') : null;
        return found ? `app.main:${found[1]}` : null;
    };

    if (dep('django')) {
        framework = 'Django';
        // the WSGI module lives in the project package next to manage.py
        for (const dir of files.filter((f) => f.endsWith('/')).slice(0, 12)) {
            const name = dir.slice(0, -1);
            if (await read(`${name}/wsgi.py`)) {
                entrypoint = `${name}.wsgi:application`;
                break;
            }
        }
        startCommand = entrypoint ? `gunicorn ${entrypoint} --bind 0.0.0.0:8000` : null;
    } else if (dep('fastapi')) {
        framework = 'FastAPI';
        entrypoint = await application('FastAPI');
        startCommand = entrypoint ? `uvicorn ${entrypoint} --host 0.0.0.0 --port 8000` : null;
    } else if (dep('flask')) {
        framework = 'Flask';
        entrypoint = await application('Flask');
        startCommand = entrypoint ? `gunicorn ${entrypoint} --bind 0.0.0.0:8000` : null;
    }

    const databases = new Set<string>();
    if (dep('psycopg') || dep('psycopg2') || dep('psycopg2-binary') || dep('asyncpg')) databases.add('postgresql');
    if (dep('pymysql') || dep('mysqlclient')) databases.add('mysql');
    if (dep('pymongo') || dep('motor')) databases.add('mongodb');
    if (dep('redis')) databases.add('redis');

    return {
        runtime: 'python',
        framework,
        runtimeVersion,
        packageManager,
        port: 8000,
        hasBuildScript: false,
        startCommand,
        entrypoint,
        databases: [...databases],
        dependencies,
        monorepo: false,
    };
}

async function detectGo(files: string[], read: (p: string) => Promise<string | null>, list: (dir: string) => Promise<string[]>): Promise<Detected> {
    const mod = (await read('go.mod')) || '';
    const runtimeVersion = /^go\s+(\d+\.\d+)/m.exec(mod)?.[1] ?? null;
    const framework = /gin-gonic\/gin/.test(mod)
        ? 'Gin'
        : /gofiber\/fiber/.test(mod)
          ? 'Fiber'
          : /labstack\/echo/.test(mod)
            ? 'Echo'
            : /go-chi\/chi/.test(mod)
              ? 'chi'
              : null;
    let entrypoint: string | null = has(files, 'main.go') ? '.' : null;
    // the main package may live in any file at the root, such as hello.go
    for (const f of entrypoint ? [] : files.filter((name) => name.endsWith('.go') && !name.endsWith('_test.go')).slice(0, 10)) {
        if (/^package main\b/m.test((await read(f)) || '')) {
            entrypoint = '.';
            break;
        }
    }
    if (!entrypoint && hasDir(files, 'cmd')) {
        const cmds = (await list('cmd')).filter((f) => f.endsWith('/'));
        if (cmds.length === 1) entrypoint = `./cmd/${cmds[0].slice(0, -1)}`;
    }
    const databases = new Set<string>();
    if (/jackc\/pgx|lib\/pq/.test(mod)) databases.add('postgresql');
    if (/go-sql-driver\/mysql/.test(mod)) databases.add('mysql');
    if (/mongo-driver/.test(mod)) databases.add('mongodb');
    if (/go-redis|redis\/go-redis/.test(mod)) databases.add('redis');
    return {
        runtime: 'go',
        framework,
        runtimeVersion,
        packageManager: 'go',
        // the usual SQLite driver is a C library with a Go wrapper
        cgo: /\bmattn\/go-sqlite3\b|\bgorm\.io\/driver\/sqlite\b/.test(mod),
        port: 8080,
        hasBuildScript: true,
        startCommand: null,
        entrypoint,
        databases: [...databases],
        dependencies: [],
        monorepo: false,
    };
}

/** Pure detection from a root listing and a file reader; exported for tests. */
export async function detectStack(
    files: string[],
    read: (p: string) => Promise<string | null>,
    list: (dir: string) => Promise<string[]> = async () => [],
): Promise<
    Detected & { hasDockerfile: boolean; dockerfile: string | null; hasDockerignore: boolean; portSource: RepoAnalysis['portSource']; envKeys: string[] }
> {
    const hasDockerfile = has(files, 'Dockerfile');
    const dockerfile = hasDockerfile ? await read('Dockerfile') : null;
    const envExample = has(files, '.env.example') ? await read('.env.example') : null;

    let d: Detected;
    if (has(files, 'package.json')) d = await detectNode(files, read);
    else if (has(files, 'requirements.txt') || has(files, 'pyproject.toml')) d = await detectPython(files, read);
    else if (has(files, 'go.mod')) d = await detectGo(files, read, list);
    else if (has(files, 'Cargo.toml'))
        d = {
            runtime: 'rust',
            framework: null,
            runtimeVersion: null,
            packageManager: 'cargo',
            port: 8080,
            hasBuildScript: true,
            startCommand: null,
            entrypoint: null,
            databases: [],
            dependencies: [],
            monorepo: false,
        };
    else if (has(files, 'pom.xml') || has(files, 'build.gradle') || has(files, 'build.gradle.kts'))
        d = {
            runtime: 'java',
            framework: null,
            runtimeVersion: null,
            packageManager: has(files, 'pom.xml') ? 'maven' : 'gradle',
            port: 8080,
            hasBuildScript: true,
            startCommand: null,
            entrypoint: null,
            databases: [],
            dependencies: [],
            monorepo: false,
        };
    else if (has(files, 'index.html'))
        d = {
            runtime: 'static',
            framework: null,
            runtimeVersion: null,
            packageManager: null,
            port: 8080,
            hasBuildScript: false,
            startCommand: null,
            entrypoint: null,
            databases: [],
            dependencies: [],
            monorepo: false,
        };
    else
        d = {
            runtime: 'unknown',
            framework: null,
            runtimeVersion: null,
            packageManager: null,
            port: 8080,
            hasBuildScript: false,
            startCommand: null,
            entrypoint: null,
            databases: [],
            dependencies: [],
            monorepo: false,
        };

    const exposed = dockerfilePort(dockerfile);
    return {
        ...d,
        port: exposed ?? d.port,
        portSource: exposed ? 'dockerfile' : 'framework-default',
        hasDockerfile,
        dockerfile,
        hasDockerignore: has(files, '.dockerignore'),
        envKeys: envKeys(envExample),
    };
}

export async function analyzeRepository(
    input: string,
    opts: { ref?: string | null; token?: string | null; directory?: string | null; publicToken?: string | null; fetchImpl?: Fetch } = {},
): Promise<RepoAnalysis> {
    const ref = parseRepoRef(input);
    if (!ref) throw new RepoAccessError(`"${input}" is not a repository reference (expected owner/name or a GitHub, GitLab or Bitbucket URL)`);
    const directory = parseDirectory(opts.directory);
    if (directory === null) throw new RepoAccessError(`"${String(opts.directory)}" is not a folder of the repository (expected a path such as apps/api)`);
    // the operator's token reads public GitHub repositories only; a private one needs the user's own account
    const operator = !opts.token && Boolean(opts.publicToken) && ref.host === 'github';
    const reader = createRepoReader(ref, opts.token || (operator ? opts.publicToken : null), opts.fetchImpl);
    const meta = await reader.meta();
    if (operator && meta.private) throw new RepoAccessError(`${ref.path} is private. Connect a GitHub account that can read it.`);
    const branch = opts.ref && opts.ref !== 'upload' ? opts.ref : meta.defaultBranch;
    const at = (p: string) => (directory ? `${directory}/${p}` : p);
    const [rootFiles, commit] = await Promise.all([reader.list(branch, directory), reader.commit(branch)]);
    if (rootFiles.length === 0)
        throw new RepoAccessError(
            directory
                ? `There is no folder "${directory}" on "${branch}" of ${ref.path}, or it is empty`
                : `Branch "${branch}" of ${ref.path} is empty or does not exist`,
        );
    const d = await detectStack(
        rootFiles,
        (p) => reader.read(branch, at(p)),
        (dir) => reader.list(branch, at(dir)),
    );
    return {
        host: ref.host,
        repo: ref.path,
        directory: directory || null,
        private: meta.private,
        ref: branch,
        commit,
        description: meta.description,
        rootFiles: rootFiles.slice(0, 400),
        ...d,
    };
}
