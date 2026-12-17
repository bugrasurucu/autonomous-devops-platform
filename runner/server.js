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
const { execFile } = require('child_process');

const LIVE_IMAGE = 'nginx:alpine';
const PORT_MIN = 4500, PORT_MAX = 4899, MAX_MEMORY_MB = 2048, MAX_CPUS = 4, MAX_BODY = 600 * 1024;
const NAME_RE = /^orbitron-live-[a-z0-9]{1,64}$/;

function createRunner({ token, dockerBin = 'docker' }) {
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

    const readJson = (req) => new Promise((resolve, reject) => {
        let size = 0; const chunks = [];
        req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(bad('Body too large')); req.destroy(); } else chunks.push(c); });
        req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch { reject(bad('Invalid JSON')); } });
        req.on('error', reject);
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
            const body = req.method === 'POST' ? await readJson(req) : {};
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
