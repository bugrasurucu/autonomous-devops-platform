/** @type {import('next').NextConfig} */
const backend = process.env.BACKEND_URL || 'http://localhost:3001';

module.exports = {
    output: 'standalone',
    // the repository root has its own package.json for the dev scripts; this app is its own workspace
    turbopack: { root: __dirname },
    outputFileTracingRoot: __dirname,
    poweredByHeader: false,
    skipTrailingSlashRedirect: true,
    async rewrites() {
        return [
            // the API and its Socket.IO endpoint (long-polling, upgraded to WebSocket where the proxy allows)
            { source: '/api/:path*', destination: `${backend}/api/:path*` },
            // Socket.IO only answers on /socket.io/ with the slash, so keep it (see skipTrailingSlashRedirect)
            { source: '/socket.io/', destination: `${backend}/socket.io/` },
        ];
    },
    async headers() {
        return [
            {
                source: '/:path*',
                headers: [
                    { key: 'X-Content-Type-Options', value: 'nosniff' },
                    { key: 'X-Frame-Options', value: 'DENY' },
                    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
                ],
            },
        ];
    },
};
