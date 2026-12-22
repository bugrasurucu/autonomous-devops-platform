import { createPublicKey, generateKeyPairSync, verify } from 'crypto';
import { discovery, jwks, loadIssuer, mintToken, subjectOf } from './oidc';

const pem = (bits: number) => generateKeyPairSync('rsa', { modulusLength: bits }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const KEY = pem(2048);
const URL_ = 'https://orbitron.example.com/api';
const part = (token: string, i: number) => JSON.parse(Buffer.from(token.split('.')[i], 'base64url').toString());

describe('identity issuer', () => {
    it('is off when nothing is set, and refuses half a configuration', () => {
        expect(loadIssuer({})).toBeNull();
        expect(() => loadIssuer({ OIDC_ISSUER_URL: URL_ })).toThrow('together');
        expect(() => loadIssuer({ OIDC_PRIVATE_KEY: KEY })).toThrow('together');
    });

    it.each([
        ['http address', 'http://orbitron.example.com/api', KEY, 'https'],
        ['a query', `${URL_}?a=1`, KEY, 'https'],
        ['not a URL', 'orbitron', KEY, 'valid URL'],
        ['not a key', URL_, 'hello', 'readable'],
        ['a short key', URL_, pem(1024), '2048'],
    ])('refuses %s', (_name, url, key, message) => {
        expect(() => loadIssuer({ OIDC_ISSUER_URL: url, OIDC_PRIVATE_KEY: key })).toThrow(message);
    });

    it('allows plain http on this machine, but not in production', () => {
        const env = { OIDC_ISSUER_URL: 'http://127.0.0.1:3001/api', OIDC_PRIVATE_KEY: KEY };
        expect(loadIssuer(env)?.url).toBe('http://127.0.0.1:3001/api');
        expect(() => loadIssuer({ ...env, NODE_ENV: 'production' })).toThrow('https');
    });

    it('reads the key as PEM, as PEM with escaped line breaks, and as base64', () => {
        const kids = [KEY, KEY.replace(/\n/g, '\\n'), Buffer.from(KEY).toString('base64')].map(
            (k) => loadIssuer({ OIDC_ISSUER_URL: `${URL_}/`, OIDC_PRIVATE_KEY: k }).kid,
        );
        expect(new Set(kids).size).toBe(1);
    });

    it('signs a five-minute token that the published key verifies', () => {
        const issuer = loadIssuer({ OIDC_ISSUER_URL: URL_, OIDC_PRIVATE_KEY: KEY });
        const token = mintToken(issuer, subjectOf('org-1', 'staging'), undefined, 1_000_000);
        const { keys } = jwks(issuer);
        const [h, b, s] = token.split('.');
        expect(verify('RSA-SHA256', Buffer.from(`${h}.${b}`), createPublicKey({ key: keys[0], format: 'jwk' }), Buffer.from(s, 'base64url'))).toBe(true);
        expect(part(token, 0).kid).toBe(keys[0].kid);
        expect(part(token, 1)).toMatchObject({ iss: URL_, sub: 'organization:org-1:environment:staging', aud: 'sts.amazonaws.com', exp: 1_000_300 });
        expect(discovery(issuer).jwks_uri).toBe(`${URL_}/.well-known/jwks.json`);
    });

    it('publishes no private part of the key', () => {
        const [key] = jwks(loadIssuer({ OIDC_ISSUER_URL: URL_, OIDC_PRIVATE_KEY: KEY })).keys;
        expect(Object.keys(key).sort()).toEqual(['alg', 'e', 'kid', 'kty', 'n', 'use']);
    });
});
