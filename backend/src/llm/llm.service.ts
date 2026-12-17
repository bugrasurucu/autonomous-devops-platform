import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { decryptSecret } from '../common/crypto.util';
import { PrismaService } from '../prisma/prisma.service';
import { complete, LlmKeys, LlmRequest, LlmResponse, pickModel, providerOf } from './llm';

/** Resolves which keys and model a user's agent may use, and calls the model. */
@Injectable()
export class LlmService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly config: ConfigService,
    ) {}

    /** The user's own stored keys win over the server's environment. */
    async keysFor(userId: string): Promise<LlmKeys> {
        const keys: LlmKeys = {
            gemini: this.config.get<string>('GEMINI_API_KEY') || undefined,
            openai: this.config.get<string>('OPENAI_API_KEY') || undefined,
            anthropic: this.config.get<string>('ANTHROPIC_API_KEY') || undefined,
            ollamaUrl: this.config.get<string>('OLLAMA_BASE_URL') || undefined,
        };
        const stored = await this.prisma.apiKey.findMany({ where: { userId, isValid: true }, orderBy: { createdAt: 'desc' } });
        const secret = this.config.get<string>('ENCRYPTION_KEY', '');
        for (const k of [...stored].reverse()) {
            let value: string;
            try {
                value = decryptSecret(k.encryptedKey, secret);
            } catch {
                continue;
            }
            const p = k.provider.toLowerCase();
            if (p === 'gemini' || p === 'google') keys.gemini = value;
            else if (p === 'openai') keys.openai = value;
            else if (p === 'anthropic') keys.anthropic = value;
            else if (p === 'ollama') keys.ollamaUrl = value;
        }
        return keys;
    }

    async modelFor(userId: string, agentId: string): Promise<{ model: string | null; keys: LlmKeys }> {
        const [keys, cfg] = await Promise.all([this.keysFor(userId), this.prisma.agentConfig.findUnique({ where: { userId_agentId: { userId, agentId } } })]);
        return { model: pickModel(cfg?.model, keys, this.config.get<string>('LLM_MODEL')), keys };
    }

    complete(req: LlmRequest, keys: LlmKeys): Promise<LlmResponse> {
        return complete(req, keys);
    }

    describe(model: string | null): string {
        if (!model) return 'no model configured';
        return `${model} (${providerOf(model)})`;
    }
}
