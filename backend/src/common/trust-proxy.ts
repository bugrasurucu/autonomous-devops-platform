/**
 * Express's `trust proxy` setting, from TRUST_PROXY. Unset, X-Forwarded-For is trusted when it comes from a loopback
 * or private address: in both shipped deployments (nginx in docker-compose.prod.yml, the Helm chart's ingress
 * controller) the API's peer is a proxy on a container network, and without this every client would share the
 * proxy's address in rate limits and the audit log. `false` turns it off; a number trusts that many hops; anything
 * else is passed on as Express reads it (addresses, subnets or loopback, linklocal, uniquelocal).
 */
export function trustProxySetting(raw: string | undefined): boolean | number | string {
    const value = (raw ?? '').trim();
    if (!value) return 'loopback, linklocal, uniquelocal';
    if (value === 'false') return false;
    if (value === 'true') return true;
    if (/^\d+$/.test(value)) return Number(value);
    return value;
}
