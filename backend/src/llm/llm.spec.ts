import { complete, extractJson, fastModelOf, LlmError, pickModel, priceOf, providerOf } from './llm';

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
        expect(pickModel('claude-sonnet-5-5', { gemini: 'k' })).toBe('gemini-3.5-flash-lite');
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

    it('asks Gemini, OpenAI and Ollama for a JSON reply when the caller needs one, and only then', async () => {
        const body = (f: jest.Mock) => JSON.parse(f.mock.calls[0][1].body);
        const g = jest.fn(reply({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }));
        await complete({ model: 'gemini-3.5-flash-lite', system: 's', messages: [], json: true }, { gemini: 'g' }, g as any);
        expect(body(g).generationConfig.responseMimeType).toBe('application/json');
        const o = jest.fn(reply({ choices: [{ message: { content: '{}' } }], usage: {} }));
        await complete({ model: 'gpt-5.6-luna', system: 's', messages: [], json: true }, { openai: 'o' }, o as any);
        expect(body(o).response_format).toEqual({ type: 'json_object' });
        const l = jest.fn(reply({ message: { content: '{}' } }));
        await complete({ model: 'ollama:qwen3', system: 's', messages: [], json: true }, { ollamaUrl: 'http://ollama:11434' }, l as any);
        expect(body(l).format).toBe('json');
        const plain = jest.fn(reply({ candidates: [{ content: { parts: [{ text: 'hi' }] } }] }));
        await complete({ model: 'gemini-3.5-flash-lite', system: 's', messages: [] }, { gemini: 'g' }, plain as any);
        expect(body(plain).generationConfig.responseMimeType).toBeUndefined();
    });

    it('explains a missing key and a provider error instead of returning made-up text', async () => {
        await expect(complete({ model: 'claude-haiku-5-5', system: '', messages: [] }, {})).rejects.toThrow(/No anthropic API key/);
        const f = jest.fn(reply({ error: { message: 'invalid api key' } }, 401));
        await expect(complete({ model: 'gemini-3.5-flash', system: '', messages: [] }, { gemini: 'bad' }, f as any)).rejects.toThrow(LlmError);
    });
});

describe('complete: thinking tokens and retries', () => {
    const answer = {
        candidates: [{ content: { parts: [{ text: 'hi' }] } }],
        usageMetadata: { promptTokenCount: 64, candidatesTokenCount: 103, thoughtsTokenCount: 169 },
    };
    const gemini = { model: 'gemini-3.5-flash', system: 's', messages: [] };
    const json =
        (body: unknown, status = 200, headers: Record<string, string> = {}) =>
        () =>
            new Response(JSON.stringify(body), { status, headers });
    const busy = json({ error: { code: 503, message: 'This model is currently experiencing high demand.', status: 'UNAVAILABLE' } }, 503);
    /** Answers each call with the next response; the last one repeats */
    const calls = (...responses: Array<() => Response>) => {
        const f = jest.fn(async () => {
            const next = responses[Math.min(f.mock.calls.length - 1, responses.length - 1)];
            return next();
        });
        return f;
    };
    const noWait = () => jest.fn(async (_ms: number) => {});

    it('counts Gemini thinking tokens as output, as Google bills them', async () => {
        const r = await complete(gemini, { gemini: 'g' }, calls(json(answer)));
        expect(r.outputTokens).toBe(103 + 169);
        expect(r.inputTokens).toBe(64);
    });

    it('tries an overloaded provider again after a short wait and returns its answer', async () => {
        const sleep = noWait();
        const f = calls(busy, json(answer));
        expect((await complete(gemini, { gemini: 'g' }, f, 45_000, sleep)).text).toBe('hi');
        expect(f).toHaveBeenCalledTimes(2);
        expect(sleep.mock.calls).toEqual([[1_000]]);

        const overloaded = json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 529);
        const a = calls(overloaded, json({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } }));
        expect((await complete({ model: 'claude-haiku-5-5', system: 's', messages: [] }, { anthropic: 'a' }, a, 45_000, noWait())).text).toBe('ok');
    });

    it('gives up after three attempts and says so', async () => {
        const sleep = noWait();
        const f = calls(busy);
        await expect(complete(gemini, { gemini: 'g' }, f, 45_000, sleep)).rejects.toThrow(/HTTP 503: This model .*\(tried 3 times\)/);
        expect(f).toHaveBeenCalledTimes(3);
        expect(sleep.mock.calls).toEqual([[1_000], [3_000]]);
    });

    it('waits as long as a short Retry-After asks, and stops at once for a spent quota', async () => {
        const sleep = noWait();
        const f = calls(json({ error: { message: 'slow down' } }, 429, { 'retry-after': '2' }), json(answer));
        await complete(gemini, { gemini: 'g' }, f, 45_000, sleep);
        expect(sleep.mock.calls).toEqual([[2_000]]);

        const quota = json(
            {
                error: {
                    code: 429,
                    message: 'You exceeded your current quota',
                    details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '41s' }],
                },
            },
            429,
        );
        const q = calls(quota, json(answer));
        const err = await complete(gemini, { gemini: 'g' }, q, 45_000, sleep).catch((e) => e);
        expect(err).toBeInstanceOf(LlmError);
        expect(err.message).toMatch(/HTTP 429: You exceeded your current quota$/);
        expect(err.retryAfterMs).toBe(41_000);
        expect(q).toHaveBeenCalledTimes(1);
    });

    it('does not try again an error that will not change, or when the deadline leaves no room', async () => {
        const denied = calls(json({ error: { message: 'API key not valid' } }, 400), json(answer));
        await expect(complete(gemini, { gemini: 'g' }, denied, 45_000, noWait())).rejects.toThrow(/HTTP 400/);
        expect(denied).toHaveBeenCalledTimes(1);

        const late = calls(busy, json(answer));
        await expect(complete(gemini, { gemini: 'g' }, late, 5_500, noWait())).rejects.toThrow(/HTTP 503/);
        expect(late).toHaveBeenCalledTimes(1);
    });

    it('tries a dropped connection again, but not a call that used the whole deadline', async () => {
        let n = 0;
        const dropped = jest.fn(async () => {
            if (n++ === 0) throw new TypeError('fetch failed');
            return json(answer)();
        });
        expect((await complete(gemini, { gemini: 'g' }, dropped as any, 45_000, noWait())).text).toBe('hi');
        expect(dropped).toHaveBeenCalledTimes(2);

        const slow = jest.fn(async () => {
            throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
        });
        await expect(complete(gemini, { gemini: 'g' }, slow as any, 45_000, noWait())).rejects.toThrow(/Gemini could not be reached: timed out$/);
        expect(slow).toHaveBeenCalledTimes(1);
    });
});

describe('complete: fallback model', () => {
    const answer = { candidates: [{ content: { parts: [{ text: 'hi' }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } };
    const ok = () => new Response(JSON.stringify(answer), { status: 200 });
    const busy = () => new Response(JSON.stringify({ error: { message: 'high demand' } }), { status: 503 });
    const timeout = () => {
        throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    };
    const req = { model: 'gemini-3.5-flash', system: 's', messages: [], fallbackModel: 'gemini-3.5-flash-lite' };
    /** Answers by model: `chosen` for the model asked first, `fast` for the fallback */
    const byModel = (chosen: () => Response, fast: () => Response) =>
        jest.fn(async (url: string) => (url.includes('/models/gemini-3.5-flash-lite:') ? fast() : chosen()));
    const noWait = async () => {};

    it("names each provider's quickest model, and none for a model that is already the quickest", () => {
        expect(fastModelOf('gemini-3.5-flash')).toBe('gemini-3.5-flash-lite');
        expect(fastModelOf('gemini-3.5-flash-lite')).toBeNull();
        expect(fastModelOf('claude-opus-5-5')).toBe('claude-haiku-5-5');
        expect(fastModelOf('gpt-5.6-terra')).toBe('gpt-5.6-luna');
        expect(fastModelOf('ollama:qwen3')).toBeNull();
        expect(fastModelOf('mystery')).toBeNull();
    });

    it('hands a model that timed out to the fallback, and says which one answered and why', async () => {
        const f = byModel(timeout, ok);
        const r = await complete(req, { gemini: 'g' }, f, 45_000, noWait);
        expect(r).toMatchObject({
            text: 'hi',
            model: 'gemini-3.5-flash-lite',
            fallbackFrom: { model: 'gemini-3.5-flash', reason: 'timed out', error: 'Gemini could not be reached: timed out' },
        });
        expect(f.mock.calls.map((c) => /models\/([^:]+):/.exec(c[0])?.[1])).toEqual(['gemini-3.5-flash', 'gemini-3.5-flash-lite']);
    });

    it('asks the fallback once the chosen model stays overloaded', async () => {
        const f = byModel(busy, ok);
        const r = await complete(req, { gemini: 'g' }, f, 45_000, noWait);
        expect(r.fallbackFrom).toMatchObject({ reason: 'HTTP 503, tried 3 times', error: 'Gemini returned HTTP 503: high demand (tried 3 times)' });

        const quota = byModel(
            () => new Response(JSON.stringify({ error: { message: 'You exceeded your current quota, please check your plan' } }), { status: 429 }),
            ok,
        );
        expect((await complete(req, { gemini: 'g' }, quota, 45_000, noWait)).fallbackFrom?.reason).toBe('HTTP 429, rate limited, tried 3 times');
        expect(f).toHaveBeenCalledTimes(4);
        expect(quota).toHaveBeenCalledTimes(4);
    });

    it('keeps an error the fallback cannot fix, and reports both when the fallback fails too', async () => {
        const denied = byModel(() => new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 400 }), ok);
        await expect(complete(req, { gemini: 'g' }, denied, 45_000, noWait)).rejects.toThrow(/^Gemini returned HTTP 400: API key not valid$/);
        expect(denied).toHaveBeenCalledTimes(1);

        const down = byModel(busy, busy);
        await expect(complete(req, { gemini: 'g' }, down, 45_000, noWait)).rejects.toThrow(
            /HTTP 503: high demand \(tried 3 times\); gemini-3.5-flash-lite also failed: Gemini returned HTTP 503: high demand \(tried 3 times\)/,
        );
        expect(down).toHaveBeenCalledTimes(6);
    });

    it('answers without a fallback when the chosen model does', async () => {
        const r = await complete(req, { gemini: 'g' }, byModel(ok, ok), 45_000, noWait);
        expect(r.model).toBe('gemini-3.5-flash');
        expect(r.fallbackFrom).toBeUndefined();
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
