import * as crypto from 'crypto';
import { decryptSecret, encryptSecret, signOAuthState, verifyOAuthState } from './crypto.util';

const SECRET = 'test-encryption-secret';

/** CryptoJS's passphrase format, as older versions stored keys: Salted__ + salt + AES-256-CBC, key and IV from EVP_BytesToKey. */
function legacyEncrypt(plaintext: string, secret: string): string {
    const salt = crypto.randomBytes(8);
    let material = Buffer.alloc(0);
    let block = Buffer.alloc(0);
    while (material.length < 48) {
        block = crypto
            .createHash('md5')
            .update(Buffer.concat([block, Buffer.from(secret), salt]))
            .digest();
        material = Buffer.concat([material, block]);
    }
    const cipher = crypto.createCipheriv('aes-256-cbc', material.subarray(0, 32), material.subarray(32, 48));
    return Buffer.concat([Buffer.from('Salted__'), salt, cipher.update(plaintext, 'utf8'), cipher.final()]).toString('base64');
}

describe('encryptSecret and decryptSecret', () => {
    it('round-trips, with a new IV every time', () => {
        const a = encryptSecret('sk-live-ünïcode', SECRET);
        const b = encryptSecret('sk-live-ünïcode', SECRET);
        expect(a).toMatch(/^v2:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
        expect(a).not.toBe(b);
        expect(decryptSecret(a, SECRET)).toBe('sk-live-ünïcode');
        expect(decryptSecret('', SECRET)).toBe('');
    });

    it('refuses a wrong secret and a changed ciphertext', () => {
        const stored = encryptSecret('token', SECRET);
        expect(() => decryptSecret(stored, 'another-secret')).toThrow();
        const [iv, tag, data] = stored.slice(3).split(':');
        const flipped = (parseInt(data[0], 16) ^ 1).toString(16) + data.slice(1);
        expect(() => decryptSecret(`v2:${iv}:${tag}:${flipped}`, SECRET)).toThrow();
    });

    it('refuses a shortened authentication tag', () => {
        const [iv, tag, data] = encryptSecret('token', SECRET).slice(3).split(':');
        expect(() => decryptSecret(`v2:${iv}:${tag.slice(0, 8)}:${data}`, SECRET)).toThrow('Malformed');
        expect(() => decryptSecret(`v2:${iv.slice(0, 8)}:${tag}:${data}`, SECRET)).toThrow('Malformed');
        expect(() => decryptSecret('v2:only:two', SECRET)).toThrow('Malformed');
    });

    it('reads keys stored in the older CryptoJS format, and gives an empty string for a wrong secret', () => {
        const old = legacyEncrypt('ghp_legacy', SECRET);
        expect(decryptSecret(old, SECRET)).toBe('ghp_legacy');
        expect(decryptSecret(old, 'another-secret')).not.toBe('ghp_legacy');
        expect(decryptSecret('not base64 at all', SECRET)).toBe('');
    });
});

describe('OAuth state', () => {
    it('returns the user for a fresh state signed with the same secret', () => {
        expect(verifyOAuthState(signOAuthState('user-1', SECRET), SECRET)).toBe('user-1');
    });

    it('refuses another secret, an expired state and a tampered one', () => {
        expect(verifyOAuthState(signOAuthState('user-1', SECRET), 'other')).toBeNull();
        expect(verifyOAuthState(signOAuthState('user-1', SECRET, -1), SECRET)).toBeNull();
        const decoded = Buffer.from(signOAuthState('user-1', SECRET), 'base64url').toString('utf8');
        const forged = Buffer.from(decoded.replace('user-1', 'user-2'), 'utf8').toString('base64url');
        expect(verifyOAuthState(forged, SECRET)).toBeNull();
        expect(verifyOAuthState('', SECRET)).toBeNull();
    });
});
