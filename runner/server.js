'use strict';
/**
 * Orbitron runner — the ONLY component that touches the Docker socket.
 *
 * It exposes a deliberately narrow HTTP API for the API server's "live containers" so that a compromised
 * API cannot ask the host's Docker daemon for arbitrary things:
 *   - one fixed image (nginx:alpine); no caller-supplied image, command, mounts, env or flags
 *   - container names must match orbitron-live-<[a-z0-9]+>
 *   - host ports limited to 4500-4899
 *   - memory <= 2048 MB, cpus <= 4
 *   - every request needs `Authorization: Bearer $RUNNER_TOKEN`; the server refuses to start without a token
 * No dependencies; docker is invoked with execFile (no shell).
 */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const LIVE_IMAGE = 'nginx:alpine';
const PORT_MIN = 4500, PORT_MAX = 4899, MAX_MEMORY_MB = 2048, MAX_CPUS = 4, MAX_BODY = 600 * 1024;
const NAME_RE = /^orbitron-live-[a-z0-9]{1,64}$/;
const SCAN_TOOLS = new Set(['validate', 'checkov', 'hadolint']);
const SCAN_MAX_FILES = 50, SCAN_MAX_FILE = 256 * 1024, SCAN_MAX_TOTAL = 4 * 1024 * 1024, SCAN_MAX_OUT = 8 * 1024 * 1024;
const SCAN_BODY_LIMIT = 6 * 1024 * 1024;

function safeRelPath(name) {
    if (typeof name !== 'string' || !name || name.includes('\0')) return null;
    const n = path.posix.normalize(name.replace(/\\/g, '/'));
    if (n.startsWith('/') || n === '..' || n.startsWith('../') || n === '.' || n.endsWith('/')) return null;
    return n;
}

function createRunner({ token, dockerBin = 'docker', scannerImage = process.env.SCANNER_IMAGE || 'orbitron-scanner:latest', scanTimeoutMs = 180000 }) {
    if (!token || token.length < 16) throw new Error('RUNNER_TOKEN must be set (at least 16 characters)');
    const tokenBuf = Buffer.from(token);

    const docker = (args) => new Promise((resolve, reject) => {
        execFile(dockerBin, args, { timeout: 60000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) return reject(new Error(String(stderr || err.message).split('\n')[0].slice(0, 200)));
            resolve({ stdout, stderr });
        });
    });

    const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
    const needName = (name) => { if (!NAME_RE.test(String(name))) throw bad('Invalid container name'); return name; };

    const authorized = (req) => {
        const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
        if (!m) return false;
        const given = Buffer.from(m[1]);
        return given.length === tokenBuf.length && crypto.timingSafeEqual(given, tokenBuf);
    };

    const readJson = (req, limit = MAX_BODY) => new Promise((resolve, reject) => {
        let size = 0; let tooBig = false; const chunks = [];
        req.on('data', (c) => { size += c.length; if (size > limit) tooBig = true; else chunks.push(c); });
        req.on('end', () => { if (tooBig) return reject(bad('Body too large')); try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch { reject(bad('Invalid JSON')); } });
        req.on('error', reject);
    });


    /**
     * One scanner tool in an ephemeral container: artifacts are streamed in as a tar on stdin, nothing from the
     * caller is a docker flag. No network except `validate` (provider download), read-only root, tmpfs workdir,
     * all capabilities dropped, non-root, memory/cpu/pid limits, no env, no pulls, removed afterwards.
     */
    const runScan = (tool, files) => new Promise((resolve) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitron-scan-'));
        const finish = (r) => { fs.rm(dir, { recursive: true, force: true }, () => {}); resolve(r); };
        try {
            for (const f of files) {
                const target = path.join(dir, f.name);
                if (!target.startsWith(dir + path.sep)) continue;
                fs.mkdirSync(path.dirname(target), { recursive: true });
                fs.writeFileSync(target, f.content);
            }
        } catch (e) { return finish({ available: false, code: 1, stdout: '', stderr: `could not stage artifacts: ${e.message}`, timedOut: false }); }
        const name = `orbitron-scan-${crypto.randomBytes(8).toString('hex')}`;
        const args = ['run', '--rm', '-i', '--name', name, '--pull', 'never',
            '--network', tool === 'validate' ? 'bridge' : 'none',
            '--read-only', '--tmpfs', '/work:rw,exec,size=512m,uid=10001,gid=10001', '--tmpfs', '/tmp:rw,size=256m,uid=10001,gid=10001',
            '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
            '--pids-limit', '256', '--memory', '1g', '--memory-swap', '1g', '--cpus', '2',
            '--user', '10001:10001', scannerImage, tool];
        const tar = spawn('tar', ['-c', '-C', dir, '.'], { stdio: ['ignore', 'pipe', 'ignore'] });
        const job = spawn(dockerBin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '', stderr = '', timedOut = false, done = false;
        const cap = (cur, chunk) => (cur.length < SCAN_MAX_OUT ? cur + chunk.toString() : cur);
        job.stdout.on('data', (c) => { stdout = cap(stdout, c); });
        job.stderr.on('data', (c) => { stderr = cap(stderr, c); });
        tar.stdout.pipe(job.stdin);
        job.stdin.on('error', () => {});
        const timer = setTimeout(() => { timedOut = true; execFile(dockerBin, ['rm', '-f', name], () => {}); job.kill('SIGKILL'); }, scanTimeoutMs);
        const end = (code, spawnErr) => {
            if (done) return; done = true; clearTimeout(timer);
            if (spawnErr) return finish({ available: false, code: 1, stdout: '', stderr: String(spawnErr.message).slice(0, 300), timedOut: false });
            const missingImage = /Unable to find image|No such image|pull access denied/i.test(stderr);
            if (missingImage) return finish({ available: false, code: code ?? 1, stdout: '', stderr: `scanner image ${scannerImage} not found - build it: docker compose --profile live build scanner`, timedOut: false });
            finish({ available: true, code: typeof code === 'number' ? code : 1, stdout, stderr: stderr.slice(0, 4000), timedOut });
        };
        job.on('error', (e) => end(null, e));
        job.on('close', (code) => end(code));
    });

    const routes = {
        'POST /v1/start': async (_q, b) => {
            needName(b.name);
            if (!Number.isInteger(b.port) || b.port < PORT_MIN || b.port > PORT_MAX) throw bad(`Port must be ${PORT_MIN}-${PORT_MAX}`);
            if (typeof b.html !== 'string' || Buffer.byteLength(b.html) > 512 * 1024) throw bad('Invalid or oversized html');
            const tmp = path.join(os.tmpdir(), `orbitron-${crypto.randomBytes(8).toString('hex')}.html`);
            fs.writeFileSync(tmp, b.html);
            try {
                await docker(['rm', '-f', b.name]).catch(() => {});
                await docker(['run', '-d', '--name', b.name, '-p', `${b.port}:80`, LIVE_IMAGE]);
                await docker(['cp', tmp, `${b.name}:/usr/share/nginx/html/index.html`]);
            } finally { fs.unlink(tmp, () => {}); }
            return { ok: true };
        },
        'POST /v1/scan': async (_q, b) => {
            if (!SCAN_TOOLS.has(b.tool)) throw bad('Unknown tool');
            if (!Array.isArray(b.files) || b.files.length === 0 || b.files.length > SCAN_MAX_FILES) throw bad(`files must be 1-${SCAN_MAX_FILES}`);
            let total = 0; const files = [];
            for (const f of b.files) {
                const rel = safeRelPath(f && f.name);
                if (!rel || typeof f.content !== 'string') throw bad('Invalid file entry');
                const bytes = Buffer.byteLength(f.content);
                total += bytes;
                if (bytes > SCAN_MAX_FILE || total > SCAN_MAX_TOTAL) throw bad('Artifacts too large');
                files.push({ name: rel, content: f.content });
            }
            return runScan(b.tool, files);
        },
        'POST /v1/remove': async (_q, b) => { await docker(['rm', '-f', needName(b.name)]).catch(() => {}); return { ok: true }; },
        'POST /v1/restart': async (_q, b) => { await docker(['restart', '-t', '10', needName(b.name)]); return { ok: true }; },
        'POST /v1/update': async (_q, b) => {
            needName(b.name);
            const args = ['update'];
            if (b.memoryMb === undefined && b.cpus === undefined) throw bad('Nothing to update');
            if (b.memoryMb !== undefined) {
                if (!Number.isInteger(b.memoryMb) || b.memoryMb < 64 || b.memoryMb > MAX_MEMORY_MB) throw bad(`memoryMb must be 64-${MAX_MEMORY_MB}`);
                args.push(`--memory=${b.memoryMb}m`, `--memory-swap=${b.memoryMb}m`);
            }
            if (b.cpus !== undefined) {
                if (typeof b.cpus !== 'number' || !(b.cpus >= 0.1 && b.cpus <= MAX_CPUS)) throw bad(`cpus must be 0.1-${MAX_CPUS}`);
                args.push(`--cpus=${b.cpus}`);
            }
            await docker([...args, b.name]);
            return { ok: true };
        },
        'GET /v1/inspect': async (q) => {
            const name = needName(q.get('name'));
            let out;
            try {
                out = await docker(['inspect', '--format', '{{.Id}}|{{.State.Running}}|{{.State.StartedAt}}|{{.State.Status}}|{{.HostConfig.Memory}}|{{.HostConfig.NanoCpus}}', name]);
            } catch { throw Object.assign(new Error('not found'), { status: 404 }); }
            const [id, running, startedAt, status, mem, nano] = out.stdout.trim().split('|');
            return { id, running: running === 'true', startedAt, status, memBytes: Number(mem) || 0, nanoCpus: Number(nano) || 0 };
        },
        'GET /v1/logs': async (q) => {
            const name = needName(q.get('name'));
            const tail = Math.min(Math.max(parseInt(q.get('tail') || '35', 10) || 35, 1), 200);
            let out;
            try { out = await docker(['logs', '--tail', String(tail), name]); } catch { throw Object.assign(new Error('not found'), { status: 404 }); }
            return { logs: `${out.stdout}\n${out.stderr}`.split('\n').map((l) => l.trim()).filter(Boolean) };
        },
    };

    return http.createServer(async (req, res) => {
        const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
        try {
            const url = new URL(req.url, 'http://runner');
            if (req.method === 'GET' && url.pathname === '/healthz') return send(200, { status: 'ok' });
            if (!authorized(req)) return send(401, { error: 'unauthorized' });
            const handler = routes[`${req.method} ${url.pathname}`];
            if (!handler) return send(404, { error: 'not found' });
            const body = req.method === 'POST' ? await readJson(req, url.pathname === '/v1/scan' ? SCAN_BODY_LIMIT : MAX_BODY) : {};
            send(200, await handler(url.searchParams, body));
        } catch (e) {
            send(e.status || 500, { error: e.message || 'error' });
        }
    });
}

module.exports = { createRunner, LIVE_IMAGE };

if (require.main === module) {
    const port = Number(process.env.RUNNER_PORT || 4600);
    createRunner({ token: process.env.RUNNER_TOKEN || '' }).listen(port, '0.0.0.0', () => console.log(`orbitron-runner listening on :${port}`));
}
