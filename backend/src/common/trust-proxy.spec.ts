import type { AddressInfo } from 'net';
import express from 'express';
import { trustProxySetting } from './trust-proxy';

/** The address the API would see for a request that arrives from this machine with the given X-Forwarded-For. */
async function seenAddress(setting: ReturnType<typeof trustProxySetting>, forwardedFor: string): Promise<string> {
    const app = express();
    app.set('trust proxy', setting);
    app.get('/', (req, res) => res.send(req.ip));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    try {
        const { port } = server.address() as AddressInfo;
        const res = await fetch(`http://127.0.0.1:${port}/`, { headers: { 'X-Forwarded-For': forwardedFor } });
        return await res.text();
    } finally {
        server.close();
    }
}

describe('trustProxySetting', () => {
    it('reads TRUST_PROXY', () => {
        expect(trustProxySetting(undefined)).toBe('loopback, linklocal, uniquelocal');
        expect(trustProxySetting(' ')).toBe('loopback, linklocal, uniquelocal');
        expect(trustProxySetting('false')).toBe(false);
        expect(trustProxySetting('true')).toBe(true);
        expect(trustProxySetting('2')).toBe(2);
        expect(trustProxySetting('10.0.0.0/8')).toBe('10.0.0.0/8');
    });

    it('sees the client behind a proxy on a private address, not the proxy', async () => {
        expect(await seenAddress(trustProxySetting(undefined), '203.0.113.7')).toBe('203.0.113.7');
    });

    it('takes the address the proxy saw, not one the client wrote into the header', async () => {
        // the client sent "X-Forwarded-For: 198.51.100.1"; the proxy appended the address it saw
        expect(await seenAddress(trustProxySetting(undefined), '198.51.100.1, 203.0.113.7')).toBe('203.0.113.7');
    });

    it('ignores the header when turned off', async () => {
        expect(await seenAddress(trustProxySetting('false'), '203.0.113.7')).toBe('127.0.0.1');
    });
});
