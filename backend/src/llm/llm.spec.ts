import { complete, extractJson, LlmError, pickModel, priceOf, providerOf } from './llm';

const reply =
    (body: unknown, status = 200) =>
    async (url: string, init: any) => {
        (reply as any).last = { url, init, body: JSON.parse(init.body) };
        return new Response(JSON.stringify(body), { status });
    };

describe('providerOf / pickModel', () => {
    it('maps model ids to providers', () => {
        expect(providerOf('gemini-3.5-flash')).toBe('gemini');
        expect(providerOf('claude-sonnet-5-5')).toBe('anthropic');
        expect(providerOf('gpt-5.6-luna')).toBe('openai');
        expect(providerOf('ollama:qwen3')).toBe('ollama');
        expect(providerOf('mystery')).toBeNull();
    });

    it("prefers the agent's model, then LLM_MODEL, then the first provider with a key", () => {
        expect(pickModel('claude-sonnet-5-5', { anthropic: 'k' })).toBe('claude-sonnet-5-5');
        expect(pickModel('claude-sonnet-5-5', { gemini: 'k' })).toBe('gemini-3.5-flash');
        expect(pickModel(null, { openai: 'k' }, 'gpt-5.6-terra')).toBe('gpt-5.6-terra');
        expect(pickModel(null, { ollamaUrl: 'http://localhost:11434' })).toBe('ollama:qwen3');
        expect(pickModel('gpt-5.6-luna', {})).toBeNull();
    });
});

describe('complete', () => {
    it('calls Gemini and returns its own token counts', async () => {
        const f = jest.fn(reply({ candidates: [{ content: { parts: [{ text: 'hi' }] } }], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 3 } }));
        const r = await complete({ model: 'gemini-3.5-flash', system: 's', messages: [{ role: 'user', content: 'u' }] }, { gemini: 'g' }, f as any);
        expect(r).toEqual({ text: 'hi', model: 'gemini-3.5-flash', provider: 'gemini', inputTokens: 12, outputTokens: 3 });
        expect(f.mock.calls[0][0]).toContain('/models/gemini-3.5-flash:generateContent');
        expect(f.mock.calls[0][1].headers['x-goog-api-key']).toBe('g');
    });

    it('calls Anthropic with the system prompt separate from the messages', async () => {
        const f = jest.fn(reply({ model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 5, output_tokens: 1 } }));
        const r = await complete({ model: 'claude-haiku-5-5', system: 'sys', messages: [{ role: 'user', content: 'u' }] }, { anthropic: 'a' }, f as any);
        const body = JSON.parse(f.mock.calls[0][1].body);
        expect(body.system).toBe('sys');
        expect(body.messages).toEqual([{ role: 'user', content: 'u' }]);
        expect(r.inputTokens).toBe(5);
        expect(body.temperature).toBeUndefined();
    });

    it('sends effort to Claude and a thinking level to Gemini 3, without a temperature', async () => {
        const a = jest.fn(reply({ model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'ok' }], usage: {} }));
        await complete({ model: 'claude-haiku-5-5', system: 's', messages: [], effort: 'low' }, { anthropic: 'a' }, a as any);
        expect(JSON.parse(a.mock.calls[0][1].body).output_config).toEqual({ effort: 'low' });
        const g = jest.fn(reply({ candidates: [{ content: { parts: [{ text: 'hi' }] } }] }));
        await complete({ model: 'gemini-3.5-flash', system: 's', messages: [], effort: 'low' }, { gemini: 'g' }, g as any);
        const cfg = JSON.parse(g.mock.calls[0][1].body).generationConfig;
        expect(cfg.thinkingConfig).toEqual({ thinkingLevel: 'low' });
        expect(cfg.temperature).toBeUndefined();
    });

    it('reports an empty reply or a refusal instead of returning blank text', async () => {
        const g = jest.fn(reply({ candidates: [{ content: {}, finishReason: 'MAX_TOKENS' }] }));
        await expect(complete({ model: 'gemini-3.5-flash', system: 's', messages: [] }, { gemini: 'g' }, g as any)).rejects.toThrow(/whole output budget/);
        const a = jest.fn(reply({ content: [], stop_reason: 'refusal', stop_details: { category: 'cyber' } }));
        await expect(complete({ model: 'claude-opus-5-5', system: 's', messages: [] }, { anthropic: 'a' }, a as any)).rejects.toThrow(/declined.*cyber/);
    });

    it('calls OpenAI and Ollama', async () => {
        const o = jest.fn(reply({ choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 7, completion_tokens: 2 } }));
        expect((await complete({ model: 'gpt-5.6-luna', system: 's', messages: [] }, { openai: 'o' }, o as any)).outputTokens).toBe(2);
        const l = jest.fn(reply({ message: { content: 'y' }, prompt_eval_count: 4, eval_count: 1 }));
        const r = await complete({ model: 'ollama:qwen3', system: 's', messages: [] }, { ollamaUrl: 'http://ollama:11434/' }, l as any);
        expect(l.mock.calls[0][0]).toBe('http://ollama:11434/api/chat');
        expect(JSON.parse(l.mock.calls[0][1].body).model).toBe('qwen3');
        expect(r.text).toBe('y');
    });

    it('explains a missing key and a provider error instead of returning made-up text', async () => {
        await expect(complete({ model: 'claude-haiku-5-5', system: '', messages: [] }, {})).rejects.toThrow(/No anthropic API key/);
        const f = jest.fn(reply({ error: { message: 'invalid api key' } }, 401));
        await expect(complete({ model: 'gemini-3.5-flash', system: '', messages: [] }, { gemini: 'bad' }, f as any)).rejects.toThrow(LlmError);
    });
});

describe('extractJson', () => {
    it('finds the JSON object in prose or a code fence', () => {
        expect(extractJson('Sure. {"a": {"b": "}"}} trailing')).toEqual({ a: { b: '}' } });
        expect(extractJson('```json\n{"tool":"x"}\n```')).toEqual({ tool: 'x' });
        expect(extractJson('no json here')).toBeNull();
    });
});

describe('priceOf', () => {
    it('reads optional prices from MODEL_PRICES and knows nothing otherwise', () => {
        expect(priceOf('m', { MODEL_PRICES: '{"m":[1,5]}' })).toEqual({ input: 1, output: 5 });
        expect(priceOf('m', {})).toBeNull();
        expect(priceOf('m', { MODEL_PRICES: 'not json' })).toBeNull();
    });
});
