/** @type {import('next').NextConfig} */
const backend = process.env.BACKEND_URL || 'http://localhost:3001';

/**
 * Content-Security-Policy. Pages are prerendered, so Next's inline bootstrap scripts carry no nonce and need
 * 'unsafe-inline'; the policy still refuses scripts from any other host, plugins, framing, a changed <base> and forms
 * posting elsewhere. With NEXT_PUBLIC_API_URL on another origin, the console calls it and opens its socket there.
 */
function contentSecurityPolicy() {
    const connect = ["'self'"];
    const api = process.env.NEXT_PUBLIC_API_URL;
    if (api && /^https?:\/\//.test(api)) {
        const origin = new URL(api).origin;
        connect.push(origin, origin.replace(/^http/, 'ws'));
    }
    const dev = process.env.NODE_ENV !== 'production';
    return [
        "default-src 'self'",
        `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self'",
        `connect-src ${connect.join(' ')}`,
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    ].join('; ');
}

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
                    { key: 'Content-Security-Policy', value: contentSecurityPolicy() },
                    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
                ],
            },
        ];
    },
};
