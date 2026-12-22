import { createHash, createPrivateKey, createPublicKey, type KeyObject, randomUUID, sign } from 'crypto';

/**
 * Orbitron as an OpenID Connect issuer. A cloud account trusts tokens from this address for one organization and one
 * environment, so Orbitron can ask for a short-lived role session and stores no cloud key.
 *
 * Off unless both are set:
 *   OIDC_ISSUER_URL   the public https address of the API, such as https://orbitron.example.com/api
 *   OIDC_PRIVATE_KEY  an RSA private key in PEM form, or that PEM in base64
 */
export interface Issuer {
    url: string;
    key: KeyObject;
    kid: string;
}

const TOKEN_SECONDS = 300;
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');

/** Null when it is not configured. Throws when it is configured wrongly: a half-working issuer is worse than none. */
export function loadIssuer(env: NodeJS.ProcessEnv = process.env): Issuer | null {
    const raw = env.OIDC_PRIVATE_KEY?.trim();
    const address = env.OIDC_ISSUER_URL?.trim();
    if (!raw && !address) return null;
    if (!raw || !address) throw new Error('OIDC_ISSUER_URL and OIDC_PRIVATE_KEY must be set together');
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        throw new Error('OIDC_ISSUER_URL is not a valid URL');
    }
    const local = env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !local) || url.search || url.hash || url.username) throw new Error('OIDC_ISSUER_URL must be a plain https address');
    let key: KeyObject;
    try {
        key = createPrivateKey(raw.includes('-----BEGIN') ? raw.replace(/\\n/g, '\n') : Buffer.from(raw, 'base64').toString('utf8'));
    } catch {
        throw new Error('OIDC_PRIVATE_KEY is not a readable private key');
    }
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
        throw new Error('OIDC_PRIVATE_KEY must be an RSA key of 2048 bits or more');
    const { e, n } = createPublicKey(key).export({ format: 'jwk' });
    // RFC 7638 thumbprint: members in this order, no spaces
    const kid = createHash('sha256')
        .update(JSON.stringify({ e, kty: 'RSA', n }))
        .digest('base64url');
    return { url: url.toString().replace(/\/$/, ''), key, kid };
}

export function discovery(issuer: Issuer) {
    return {
        issuer: issuer.url,
        jwks_uri: `${issuer.url}/.well-known/jwks.json`,
        response_types_supported: ['id_token'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        claims_supported: ['iss', 'sub', 'aud', 'iat', 'nbf', 'exp', 'jti'],
    };
}

export function jwks(issuer: Issuer) {
    const { e, n } = createPublicKey(issuer.key).export({ format: 'jwk' });
    return { keys: [{ kty: 'RSA', use: 'sig', alg: 'RS256', kid: issuer.kid, e, n }] };
}

/** What a role's trust policy must name. The organization id keeps one organization out of another's account. */
export const subjectOf = (orgId: string, environment: string) => `organization:${orgId}:environment:${environment}`;

export function mintToken(issuer: Issuer, subject: string, audience = 'sts.amazonaws.com', now = Math.floor(Date.now() / 1000)): string {
    const body = `${b64({ alg: 'RS256', typ: 'JWT', kid: issuer.kid })}.${b64({
        iss: issuer.url,
        sub: subject,
        aud: audience,
        iat: now,
        nbf: now - 5,
        exp: now + TOKEN_SECONDS,
        jti: randomUUID(),
    })}`;
    return `${body}.${sign('RSA-SHA256', Buffer.from(body), issuer.key).toString('base64url')}`;
}
