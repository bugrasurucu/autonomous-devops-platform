import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { PrismaService } from '../prisma/prisma.service';

/** Field names whose values never reach the audit log: keys, passwords, codes, channel settings. */
const SECRET = /pass|token|secret|key|code|config|auth|credential|signature|otp|^value$/i;
const SKIP = [/^\/api\/billing\/webhook/, /^\/api\/incidents\/hooks\//];

/** An app's variables: the names that changed. Their request holds values, so anything that is not a name is hidden. */
const variableNames = (v: unknown) =>
    Array.isArray(v) ? v.slice(0, 100).map((x) => (/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(String(x?.name)) && x?.name ? x.name : '[redacted]')) : '[redacted]';

/** Keeps the shape of a request body for the record, without secret values or large payloads. */
export function redactBody(body: unknown, depth = 0): unknown {
    if (body === null || body === undefined) return body;
    if (typeof body === 'string') return body.length > 200 ? `${body.slice(0, 200)}…` : body;
    if (typeof body !== 'object') return body;
    if (depth > 2) return '[object]';
    if (Array.isArray(body)) return body.slice(0, 20).map((v) => redactBody(v, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(body as Record<string, unknown>).slice(0, 30)) {
        out[k] = SECRET.test(k) ? '[redacted]' : k === 'variables' ? variableNames(v) : redactBody(v, depth + 1);
    }
    return out;
}

/** Records every change (anything but GET, HEAD and OPTIONS) with who made it and whether it worked. */
@Injectable()
export class AuditLogInterceptor implements NestInterceptor {
    private readonly logger = new Logger(AuditLogInterceptor.name);

    constructor(private readonly prisma: PrismaService) {}

    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        const req = context.switchToHttp().getRequest();
        const method: string = req.method;
        const path: string = String(req.originalUrl ?? req.url ?? '').split('?')[0];
        if (['GET', 'HEAD', 'OPTIONS'].includes(method) || SKIP.some((r) => r.test(path))) return next.handle();

        const write = (status: 'success' | 'failed', error?: string) => {
            const userId: string | undefined = req.user?.userId ?? req.user?.id;
            const metadata = JSON.stringify({ body: redactBody(req.body), status, ...(error ? { error: error.slice(0, 300) } : {}) }).slice(0, 4000);
            this.prisma.auditLog
                .create({ data: { userId, action: `${method} ${path}`, resource: path.split('/')[2] || 'unknown', metadata, ipAddress: req.ip ?? null } })
                .catch((e) => this.logger.warn(`audit log not written: ${e?.message ?? e}`));
        };

        return next.handle().pipe(
            tap({
                next: () => write('success'),
                error: (e) => write('failed', e?.message),
            }),
        );
    }
}
