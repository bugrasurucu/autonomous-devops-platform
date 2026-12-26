import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { decryptSecret, encryptSecret } from '../common/crypto.util';
import { PrismaService } from '../prisma/prisma.service';

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const MAX_VARIABLES = 100;
const MAX_VALUE_BYTES = 16 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024;
/** shorter values ("true", "3000") are no secrets, and hiding them would make a log unreadable */
const MIN_HIDDEN = 8;

/** Names a deployment cannot set; the runner refuses them too. */
export const RESERVED_VARIABLES = new Map([
    ['PORT', 'Orbitron'],
    ['PATH', 'the image'],
]);

/** The length of a stored value in bytes, read off its ciphertext (AES-GCM keeps the length). */
const storedBytes = (encrypted: string) => (encrypted.split(':')[3] ?? '').length / 2;

/** The password in an address such as postgres://user:password@host, as written and decoded. */
function addressPassword(value: string): string[] {
    const written = /^[a-z][a-z0-9+.-]*:\/\/[^/?#:@]*:([^/?#@]+)@/i.exec(value)?.[1];
    if (!written) return [];
    try {
        return [written, decodeURIComponent(written)];
    } catch {
        return [written];
    }
}

/** Text a build, an app or its host wrote, with the values it was given (as they are, or in base64) replaced by their names. */
export function hideValues(values: Record<string, string>, text: string): string {
    return Object.entries(values)
        .flatMap(([name, value]) => [value, Buffer.from(value).toString('base64'), ...addressPassword(value)].map((secret) => [name, secret]))
        .filter(([, secret]) => secret.length >= MIN_HIDDEN)
        .sort(([, a], [, b]) => b.length - a.length)
        .reduce((out, [name, secret]) => out.replaceAll(secret, () => `[${name}]`), text);
}

/**
 * The environment variables of a deployment's app. Values are encrypted with ENCRYPTION_KEY and leave this service in
 * one way: to the runner that starts the app. Pages and the API see names; no error message repeats a value.
 */
@Injectable()
export class VariablesService {
    private readonly key: string;

    constructor(
        private readonly prisma: PrismaService,
        config: ConfigService,
    ) {
        this.key = config.get('ENCRYPTION_KEY', 'devops-platform-encryption-key-2026');
    }

    list(deploymentId: string): Promise<Array<{ name: string; updatedAt: Date }>> {
        return this.prisma.deploymentVariable.findMany({ where: { deploymentId }, orderBy: { name: 'asc' }, select: { name: true, updatedAt: true } });
    }

    /** The values, and the change they belong to: a release keeps `changedAt` to tell later whether it runs with them. */
    async of(deploymentId: string): Promise<{ values: Record<string, string>; changedAt: string | null }> {
        const d = await this.prisma.deployment.findUniqueOrThrow({
            where: { id: deploymentId },
            select: { variablesChangedAt: true, variables: { select: { name: true, value: true }, orderBy: { name: 'asc' } } },
        });
        const values = d.variables.map(({ name, value }) => {
            try {
                return [name, decryptSecret(value, this.key)];
            } catch {
                throw new ConflictException(`${name} cannot be read: it was stored with another ENCRYPTION_KEY. Restore that key, or save the variables again`);
            }
        });
        return { values: Object.fromEntries(values), changedAt: d.variablesChangedAt?.toISOString() ?? null };
    }

    /** Adds variables or replaces their values. All or none are stored. */
    async save(deploymentId: string, input: unknown): Promise<void> {
        const given = this.check(input);
        const stored = await this.prisma.deploymentVariable.findMany({ where: { deploymentId }, select: { name: true, value: true } });
        const sizes = new Map(stored.map((v) => [v.name, storedBytes(v.value)]));
        for (const [name, value] of given) sizes.set(name, Buffer.byteLength(value));
        if (sizes.size > MAX_VARIABLES) throw new BadRequestException(`A deployment can have at most ${MAX_VARIABLES} variables`);
        if ([...sizes.values()].reduce((a, b) => a + b, 0) > MAX_TOTAL_BYTES) throw new BadRequestException('The variables are larger than 64 KB together');
        await this.prisma.$transaction([
            ...[...given].map(([name, plain]) => {
                const value = encryptSecret(plain, this.key);
                return this.prisma.deploymentVariable.upsert({
                    where: { deploymentId_name: { deploymentId, name } },
                    create: { deploymentId, name, value },
                    update: { value },
                });
            }),
            this.prisma.deployment.update({ where: { id: deploymentId }, data: { variablesChangedAt: new Date() } }),
        ]);
    }

    /** False when there is no such variable. */
    async remove(deploymentId: string, name: string): Promise<boolean> {
        const { count } = await this.prisma.deploymentVariable.deleteMany({ where: { deploymentId, name } });
        if (count) await this.prisma.deployment.update({ where: { id: deploymentId }, data: { variablesChangedAt: new Date() } });
        return count > 0;
    }

    /** hideValues with the values the deployment has now. */
    async hide(deploymentId: string, text: string): Promise<string> {
        return hideValues((await this.of(deploymentId)).values, text);
    }

    private check(input: unknown): Map<string, string> {
        if (!Array.isArray(input) || !input.length) throw new BadRequestException('Give the variables as a list of names and values');
        const given = new Map<string, string>();
        input.forEach((v, i) => {
            const at = `Variable ${i + 1}`;
            const { name, value } = (v ?? {}) as { name?: unknown; value?: unknown };
            if (typeof name !== 'string' || typeof value !== 'string') throw new BadRequestException(`${at} needs a name and a value`);
            // the name is not repeated: this is where a value pasted into the wrong field ends up
            if (!NAME_RE.test(name))
                throw new BadRequestException(`${at}: a name has letters, digits and _, does not start with a digit and is at most 100 long`);
            if (RESERVED_VARIABLES.has(name)) throw new BadRequestException(`${name} is set by ${RESERVED_VARIABLES.get(name)}`);
            if (given.has(name)) throw new BadRequestException(`${name} is given twice`);
            if (/[\r\n\0]/.test(value)) throw new BadRequestException(`${name} has a line break; a value must be one line`);
            if (Buffer.byteLength(value) > MAX_VALUE_BYTES) throw new BadRequestException(`${name} is larger than 16 KB`);
            given.set(name, value);
        });
        return given;
    }
}
