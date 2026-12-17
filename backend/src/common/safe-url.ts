import { lookup } from 'dns/promises';
import { isIP } from 'net';

/**
 * Outgoing notifications go to addresses users type in. Without a check, a "webhook" could point at the
 * runner, the database or a cloud metadata endpoint inside the network the API runs in. Only public https
 * addresses are allowed. ALLOW_PRIVATE_URLS=true lifts the address check, for a single-user setup that
 * posts to services on its own network or uses an Ollama on the same machine.
 */
export class UnsafeUrlError extends Error {}

function v4(ip: string): number[] | null {
    const p = ip.split('.').map(Number);
    return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? p : null;
}

export function isPrivateAddress(ip: string): boolean {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    const a = v4(mapped ? mapped[1] : ip);
    if (a) {
        const [x, y] = a;
        return (
            x === 0 ||
            x === 10 ||
            x === 127 ||
            (x === 100 && y >= 64 && y <= 127) ||
            (x === 169 && y === 254) ||
            (x === 172 && y >= 16 && y <= 31) ||
            (x === 192 && y === 168) ||
            (x === 192 && y === 0 && a[2] === 0) ||
            (x === 198 && (y === 18 || y === 19)) ||
            x >= 224
        );
    }
    const v6 = ip.toLowerCase();
    return v6 === '::' || v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith('64:ff9b:') || v6.startsWith('2001:db8');
}

export function assertPublicHttpsUrl(raw: unknown): Promise<URL> {
    return assertPublicUrl(raw);
}

export async function assertPublicUrl(raw: unknown, opts: { allowHttp?: boolean } = {}): Promise<URL> {
    let url: URL;
    try {
        url = new URL(typeof raw === 'string' ? raw : '');
    } catch {
        throw new UnsafeUrlError('That is not a valid URL');
    }
    if (url.protocol !== 'https:' && !(opts.allowHttp && url.protocol === 'http:'))
        throw new UnsafeUrlError(opts.allowHttp ? 'Use an http:// or https:// address' : 'Use an https:// address');
    if (url.username || url.password) throw new UnsafeUrlError('Put credentials in a header or the path, not in the URL');
    if (process.env.ALLOW_PRIVATE_URLS === 'true') return url;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    let addresses: string[];
    try {
        addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((r) => r.address);
    } catch {
        throw new UnsafeUrlError(`${host} does not resolve`);
    }
    if (addresses.length === 0 || addresses.some(isPrivateAddress)) throw new UnsafeUrlError(`${host} points to a private or reserved address`);
    return url;
}
