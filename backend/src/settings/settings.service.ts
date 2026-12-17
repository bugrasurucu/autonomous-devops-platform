import { AGENTS } from '../agents/definitions';
import { assertPublicUrl } from '../common/safe-url';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { encryptSecret, decryptSecret } from '../common/crypto.util';
import { isAdminEmail, monthStart, PLANS } from '../common/plans';
import { MODEL_CATALOG, providerOf } from '../llm/llm';

const KEY_PROVIDERS = ['gemini', 'anthropic', 'openai', 'ollama'];

@Injectable()
export class SettingsService {
    private readonly encryptionKey: string;

    constructor(
        private prisma: PrismaService,
        private config: ConfigService,
    ) {
        this.encryptionKey = this.config.get('ENCRYPTION_KEY', 'devops-platform-encryption-key-2026');
    }

    /** Suggested models; any id of a supported provider can be set on an agent. */
    getModels() {
        return MODEL_CATALOG;
    }

    async getAgentModels(userId: string) {
        const configs = await this.prisma.agentConfig.findMany({
            where: { userId },
        });
        return configs;
    }

    async updateAgentModel(userId: string, agentId: string, data: { model?: unknown; customPrompt?: unknown; enabled?: unknown }) {
        if (!AGENTS.some((a) => a.id === agentId)) throw new NotFoundException(`No agent named ${agentId}`);
        if (data.model !== undefined && typeof data.model !== 'string') throw new BadRequestException('model must be a string');
        const model = data.model as string | undefined;
        if (model && !providerOf(model)) throw new BadRequestException(`Unknown model "${model}"; use a Gemini, Claude, GPT or ollama:<name> id`);
        const clean = {
            ...(model !== undefined ? { model } : {}),
            ...(data.customPrompt !== undefined
                ? { customPrompt: typeof data.customPrompt === 'string' ? data.customPrompt.trim().slice(0, 2000) || null : null }
                : {}),
            ...(data.enabled !== undefined ? { enabled: Boolean(data.enabled) } : {}),
        };
        return this.prisma.agentConfig.upsert({
            where: { userId_agentId: { userId, agentId } },
            update: clean,
            create: { userId, agentId, ...clean },
        });
    }

    async getApiKeys(userId: string) {
        const keys = await this.prisma.apiKey.findMany({
            where: { userId },
            orderBy: { createdAt: 'desc' },
        });
        return keys.map((k) => ({
            ...k,
            encryptedKey: undefined,
            maskedKey: this.maskKey(this.decrypt(k.encryptedKey)),
        }));
    }

    async createApiKey(userId: string, provider: string, key: string, label?: string) {
        provider = String(provider || '').toLowerCase();
        if (!KEY_PROVIDERS.includes(provider)) throw new BadRequestException(`Provider must be one of ${KEY_PROVIDERS.join(', ')}`);
        if (!key || key.length < 8 || key.length > 512) throw new BadRequestException('The key looks invalid');
        if (provider === 'ollama') {
            // the API calls this address itself, so it gets the same check as webhook addresses
            try {
                key = (await assertPublicUrl(key, { allowHttp: true })).toString().replace(/\/$/, '');
            } catch (e: any) {
                throw new BadRequestException(`${e.message}. Ollama on a private network needs ALLOW_PRIVATE_URLS=true on the server, or OLLAMA_BASE_URL`);
            }
        }
        const created = await this.prisma.apiKey.create({
            data: {
                userId,
                provider,
                encryptedKey: this.encrypt(key),
                label: label || '',
            },
        });
        // never send the stored ciphertext back
        return { id: created.id, provider: created.provider, label: created.label, maskedKey: this.maskKey(key), createdAt: created.createdAt };
    }

    async deleteApiKey(userId: string, keyId: string) {
        const key = await this.prisma.apiKey.findFirst({
            where: { id: keyId, userId },
        });
        if (!key) throw new NotFoundException('API key not found');

        await this.prisma.apiKey.delete({ where: { id: keyId } });
        return { deleted: true };
    }

    async getUsage(userId: string) {
        const user = await this.prisma.user.findUnique({ where: { id: userId } });
        if (!user) throw new NotFoundException('User not found');
        const limits = PLANS[user.plan] ?? PLANS.free;
        const deploysThisMonth = await this.prisma.deployment.count({ where: { userId, createdAt: { gte: monthStart() } } });
        return {
            plan: user.plan,
            deploysThisMonth,
            deployLimit: isAdminEmail(user.email) ? -1 : limits.deploysPerMonth,
            tokenBudget: limits.tokenBudget,
        };
    }

    private encrypt(text: string): string {
        return encryptSecret(text, this.encryptionKey);
    }

    private decrypt(encrypted: string): string {
        try {
            return decryptSecret(encrypted, this.encryptionKey);
        } catch {
            return '***';
        }
    }

    private maskKey(key: string): string {
        if (key.length <= 8) return '****';
        return key.substring(0, 4) + '****' + key.substring(key.length - 4);
    }
}
