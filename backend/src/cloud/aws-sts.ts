/** A role session: three values that stop working on their own, never written to the database or the logs. */
export interface AwsSession {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken: string;
}

export class StsError extends Error {
    constructor(
        readonly code: string,
        message: string,
    ) {
        super(message);
    }
}

export const ROLE_ARN = /^arn:aws:iam::(\d{12}):role\/[\w+=,.@/-]{1,512}$/;
const READ_ONLY = 'arn:aws:iam::aws:policy/ReadOnlyAccess';
const LOCAL_HOSTS = ['localhost', '127.0.0.1', 'host.docker.internal'];

/** AWS's endpoint of the region. AWS_STS_ENDPOINT replaces it for tests on this machine, never in production. */
export function stsEndpoint(region: string, env: NodeJS.ProcessEnv = process.env): string {
    const override = env.AWS_STS_ENDPOINT;
    if (override && env.NODE_ENV !== 'production' && LOCAL_HOSTS.includes(new URL(override).hostname)) return override;
    return `https://sts.${region}.amazonaws.com/`;
}

const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]+)</${name}>`).exec(xml)?.[1];

/**
 * Trades an identity token for a role session. With `readOnly` the session is limited to what both the role and AWS's
 * ReadOnlyAccess policy allow, so making a plan cannot change the account, whatever the role may do.
 */
export async function assumeRole(o: {
    roleArn: string;
    token: string;
    region: string;
    session: string;
    readOnly: boolean;
    seconds: number;
}): Promise<AwsSession> {
    const body = new URLSearchParams({
        Action: 'AssumeRoleWithWebIdentity',
        Version: '2011-06-15',
        RoleArn: o.roleArn,
        RoleSessionName: o.session.replace(/[^\w+=,.@-]/g, '-').slice(0, 64),
        WebIdentityToken: o.token,
        DurationSeconds: String(o.seconds),
    });
    if (o.readOnly) body.set('PolicyArns.member.1.arn', READ_ONLY);
    let res: Response;
    try {
        res = await fetch(stsEndpoint(o.region), { method: 'POST', body, signal: AbortSignal.timeout(20_000) });
    } catch (e) {
        throw new StsError('Unreachable', `AWS STS did not answer (${(e as Error).message})`);
    }
    const xml = await res.text();
    if (!res.ok) throw new StsError(tag(xml, 'Code') ?? `HTTP ${res.status}`, (tag(xml, 'Message') ?? 'no reason given').slice(0, 300));
    const accessKeyId = tag(xml, 'AccessKeyId');
    const secretAccessKey = tag(xml, 'SecretAccessKey');
    const sessionToken = tag(xml, 'SessionToken');
    if (!accessKeyId || !secretAccessKey || !sessionToken) throw new StsError('Malformed', 'AWS STS answered without credentials');
    return { accessKeyId, secretAccessKey, sessionToken };
}
