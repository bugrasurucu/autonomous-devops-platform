'use strict';
/**
 * A small HTTP service to try a full release with. It has no dependencies, listens on PORT (3000 when unset)
 * and stops cleanly on SIGTERM, which is what `docker stop` and a rollback send. It answers with GREETING, a
 * variable to try the Variables section with.
 */
const http = require('node:http');

const port = Number(process.env.PORT) || 3000;
const greeting = process.env.GREETING ?? null;
const startedAt = new Date().toISOString();

const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(`${JSON.stringify(body)}\n`);
};

const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (req.method !== 'GET') return send(res, 405, { error: 'only GET is served' });
    if (pathname === '/') return send(res, 200, { service: 'orbitron-example', node: process.version, greeting, startedAt });
    if (pathname === '/healthz') return send(res, 200, { ok: true });
    return send(res, 404, { error: `nothing at ${pathname}` });
});

server.listen(port, () => console.log(`listening on port ${port}`));

for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => server.close(() => process.exit(0)));
}
