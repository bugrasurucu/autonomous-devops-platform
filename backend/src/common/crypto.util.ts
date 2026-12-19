import * as crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const V2_PREFIX = 'v2:';

function deriveKey(rawSecret: string): Buffer {
    return crypto.createHash('sha256').update(rawSecret).digest();
}

/**
 * Encrypts plaintext using Node.js native AES-256-GCM.
 * Output format: `v2:<iv_hex>:<authTag_hex>:<ciphertext_hex>`
 */
export function encryptSecret(plaintext: string, rawSecret: string): string {
    const key = deriveKey(rawSecret);
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${V2_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts a secret produced by `encryptSecret` (AES-256-GCM `v2:...`),
 * and reads keys stored in the older CryptoJS format.
 */
export function decryptSecret(ciphertext: string, rawSecret: string): string {
    if (!ciphertext) return '';
    if (ciphertext.startsWith(V2_PREFIX)) {
        const parts = ciphertext.slice(V2_PREFIX.length).split(':');
        if (parts.length !== 3) {
            throw new Error('Malformed v2 encrypted payload');
        }
        const [ivHex, authTagHex, encryptedHex] = parts;
        const key = deriveKey(rawSecret);
        const iv = Buffer.from(ivHex, 'hex');
        const authTag = Buffer.from(authTagHex, 'hex');
        const encrypted = Buffer.from(encryptedHex, 'hex');
        // GCM accepts tags as short as 4 bytes unless told the length: a short tag is far easier to forge
        if (iv.length !== IV_LENGTH || authTag.length !== TAG_LENGTH) {
            throw new Error('Malformed v2 encrypted payload');
        }
        const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
        decipher.setAuthTag(authTag);
        const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
        return decrypted.toString('utf8');
    }

    return decryptLegacy(ciphertext, rawSecret);
}

/**
 * Keys stored by older versions used CryptoJS's passphrase format: base64 of `Salted__` + 8-byte salt + AES-256-CBC
 * data, with key and IV from OpenSSL's EVP_BytesToKey (MD5). Read them with Node's crypto; a wrong secret yields ''.
 */
function decryptLegacy(ciphertext: string, rawSecret: string): string {
    try {
        const raw = Buffer.from(ciphertext, 'base64');
        if (raw.length < 32 || raw.subarray(0, 8).toString('latin1') !== 'Salted__') return '';
        const salt = raw.subarray(8, 16);
        let material = Buffer.alloc(0);
        let block = Buffer.alloc(0);
        while (material.length < 48) {
            block = crypto
                .createHash('md5')
                .update(Buffer.concat([block, Buffer.from(rawSecret, 'utf8'), salt]))
                .digest();
            material = Buffer.concat([material, block]);
        }
        const decipher = crypto.createDecipheriv('aes-256-cbc', material.subarray(0, 32), material.subarray(32, 48));
        return Buffer.concat([decipher.update(raw.subarray(16)), decipher.final()]).toString('utf8');
    } catch {
        return '';
    }
}

/**
 * Creates an HMAC-SHA256 signed, time-limited OAuth state parameter to prevent CSRF.
 */
export function signOAuthState(userId: string, secret: string, ttlMs = 10 * 60 * 1000): string {
    const exp = Date.now() + ttlMs;
    const nonce = crypto.randomBytes(8).toString('hex');
    const payload = `${userId}.${exp}.${nonce}`;
    const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    return Buffer.from(`${payload}.${sig}`, 'utf8').toString('base64url');
}

/**
 * Verifies an HMAC-SHA256 signed OAuth state parameter and returns the `userId`.
 */
export function verifyOAuthState(stateToken: string, secret: string): string | null {
    try {
        if (!stateToken || typeof stateToken !== 'string') return null;
        const decoded = Buffer.from(stateToken, 'base64url').toString('utf8');
        if (Buffer.from(decoded, 'utf8').toString('base64url') !== stateToken) {
            return null;
        }
        const parts = decoded.split('.');
        if (parts.length !== 4) return null;
        const [userId, expStr, nonce, providedSig] = parts;
        const exp = Number(expStr);
        if (!userId || Number.isNaN(exp) || Date.now() > exp || !/^[0-9a-f]{64}$/i.test(providedSig)) {
            return null;
        }
        const payload = `${userId}.${expStr}.${nonce}`;
        const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
        const a = Buffer.from(providedSig, 'hex');
        const b = Buffer.from(expectedSig, 'hex');
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
            return null;
        }
        return userId;
    } catch {
        return null;
    }
}
