/**
 * One small client for the four model providers Orbitron supports. Every call returns the provider's own token
 * counts; nothing here estimates or invents usage. Keys come from the user's stored keys or the server's env.
 */
export type LlmProvider = 'gemini' | 'openai' | 'anthropic' | 'ollama';

export interface LlmMessage {
    role: 'user' | 'assistant';
    content: string;
}
export interface LlmRequest {
    model: string;
    system: string;
    messages: LlmMessage[];
    maxTokens?: number;
    /** Sent to Ollama and older Gemini models only: current Claude, OpenAI and Gemini 3 models reject or advise against it. */
    temperature?: number;
    /** How much the model reasons before answering. Thinking tokens count against maxTokens, so short tasks ask for low. */
    effort?: 'low' | 'medium' | 'high';
    /** Per-call deadline. Reviews use a short one so a slow provider cannot stall a pipeline stage. */
    timeoutMs?: number;
    /**
     * Asked when the model does not answer in time or stays overloaded, within the same deadline: the chosen model
     * gets two thirds of it at most. The reply names the model that answered and why.
     */
    fallbackModel?: string;
    /**
     * The reply must be one JSON object. Gemini, OpenAI and Ollama are put in JSON mode; Claude follows the prompt.
     * Without it, Gemini 3 models asked to "call a tool" in text answer with a native function call that no tool was
     * declared for, and the API returns MALFORMED_FUNCTION_CALL with no text.
     */
    json?: boolean;
}
export interface LlmResponse {
    text: string;
    model: string;
    provider: LlmProvider;
    inputTokens: number;
    outputTokens: number;
    /**
     * Set when fallbackModel answered: the model that was asked first, what went wrong with it in a few words
     * ("timed out", "HTTP 429, rate limited"), and the provider's full error.
     */
    fallbackFrom?: { model: string; reason: string; error: string };
}
export interface LlmKeys {
    gemini?: string;
    openai?: string;
    anthropic?: string;
    ollamaUrl?: string;
}

export class LlmError extends Error {
    /** Worth another try: the provider is overloaded, asks for a short wait, or the connection dropped */
    readonly transient: boolean;
    /** How long the provider asked to wait, when it said */
    readonly retryAfterMs?: number;
    /** The call used its whole deadline */
    readonly timedOut: boolean;

    constructor(
        message: string,
        readonly status?: number,
        opts: { transient?: boolean; retryAfterMs?: number; timedOut?: boolean } = {},
    ) {
        super(message);
        this.transient = opts.transient ?? false;
        this.retryAfterMs = opts.retryAfterMs;
        this.timedOut = opts.timedOut ?? false;
    }
}

export interface ModelInfo {
    id: string;
    name: string;
    provider: LlmProvider;
    note: string;
}

/** Suggested models. Any other id of a known provider also works (Ollama: `ollama:<name>`). */
export const MODEL_CATALOG: ModelInfo[] = [
    { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', provider: 'gemini', note: 'Quickest and cheapest Gemini, has a free tier' },
    { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', provider: 'gemini', note: 'Thinks more; often slow when busy' },
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', provider: 'anthropic', note: 'Strong at code and infrastructure review' },
    { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', provider: 'anthropic', note: 'Fast and inexpensive' },
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', provider: 'anthropic', note: 'Most capable Claude' },
    { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', provider: 'openai', note: 'Balanced OpenAI model' },
    { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', provider: 'openai', note: 'Efficient OpenAI model' },
    { id: 'ollama:qwen3', name: 'Qwen 3 (Ollama)', provider: 'ollama', note: 'Runs on your own machine, free' },
];

/** Each provider's quickest model, asked when the chosen one does not answer in time. Ollama runs one model locally. */
const FAST: Record<LlmProvider, string | null> = {
    gemini: 'gemini-3.5-flash-lite',
    anthropic: 'claude-haiku-5-5',
    openai: 'gpt-5.6-luna',
    ollama: null,
};

/** The fallback for a model: its provider's quickest model, unless that is the model itself. */
export function fastModelOf(model: string): string | null {
    const p = providerOf(model);
    const fast = p ? FAST[p] : null;
    return fast && fast !== model ? fast : null;
}

/**
 * Default per provider, used when an agent has no model of its own. For Gemini the quickest model: Flash answered
 * reviews in five to seven seconds when it answered, and was often overloaded; Flash-Lite took one to two.
 */
const DEFAULTS: Record<LlmProvider, string> = {
    gemini: 'gemini-3.5-flash-lite',
    anthropic: 'claude-haiku-5-5',
    openai: 'gpt-5.6-luna',
    ollama: 'ollama:qwen3',
};

export function providerOf(model: string): LlmProvider | null {
    const m = (model || '').toLowerCase();
    if (m.startsWith('ollama:')) return 'ollama';
    if (m.startsWith('gemini-')) return 'gemini';
    if (m.startsWith('claude-')) return 'anthropic';
    if (/^(gpt-|o\d|chatgpt-)/.test(m)) return 'openai';
    return null;
}

export function hasKeyFor(provider: LlmProvider, keys: LlmKeys): boolean {
    return provider === 'ollama' ? Boolean(keys.ollamaUrl) : Boolean(keys[provider]);
}

/**
 * The model to use: the agent's own choice when its provider has a key, otherwise LLM_MODEL from the
 * environment, otherwise the default of the first provider that has a key. Null means no model is usable.
 */
export function pickModel(preferred: string | null | undefined, keys: LlmKeys, envModel?: string): string | null {
    for (const candidate of [preferred, envModel]) {
        const p = candidate ? providerOf(candidate) : null;
        if (candidate && p && hasKeyFor(p, keys)) return candidate;
    }
    for (const p of ['gemini', 'anthropic', 'openai', 'ollama'] as LlmProvider[]) {
        if (hasKeyFor(p, keys)) return DEFAULTS[p];
    }
    return null;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<Response>;

/** Rate limited, a server error, a gateway that gave up, or Anthropic's "overloaded" */
const TRANSIENT_STATUS = new Set([429, 500, 502, 503, 504, 529]);

/** The wait a provider asks for: a Retry-After header in seconds or as a date, or the RetryInfo detail of a Google error. */
function retryAfterMs(res: Response, data: any): number | undefined {
    const header = res.headers.get('retry-after');
    if (header) {
        const seconds = Number(header);
        if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
        const at = Date.parse(header);
        if (!Number.isNaN(at)) return Math.max(0, at - Date.now());
    }
    const delay = (Array.isArray(data?.error?.details) ? data.error.details : []).find((d: any) => typeof d?.retryDelay === 'string')?.retryDelay;
    const m = /^(\d+(?:\.\d+)?)s$/.exec(delay ?? '');
    return m ? Number(m[1]) * 1000 : undefined;
}

async function postJson(fetchImpl: FetchLike, url: string, headers: Record<string, string>, body: unknown, provider: string, timeoutMs: number): Promise<any> {
    let res: Response;
    try {
        res = await fetchImpl(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (e: any) {
        // a timeout used the whole deadline, so only a dropped or refused connection is worth another try
        if (e?.name === 'TimeoutError') throw new LlmError(`${provider} could not be reached: timed out`, undefined, { timedOut: true });
        throw new LlmError(`${provider} could not be reached: ${String(e?.message ?? e).slice(0, 120)}`, undefined, { transient: true });
    }
    const text = await res.text();
    let data: any = null;
    try {
        data = text ? JSON.parse(text) : null;
    } catch {
        /* not JSON */
    }
    if (!res.ok) {
        const msg = data?.error?.message ?? data?.error ?? text.slice(0, 200);
        throw new LlmError(`${provider} returned HTTP ${res.status}: ${String(msg).slice(0, 240)}`, res.status, {
            transient: TRANSIENT_STATUS.has(res.status),
            retryAfterMs: retryAfterMs(res, data),
        });
    }
    return data;
}

/** Waits before the second and third attempt, unless the provider names its own wait */
const RETRY_WAITS_MS = [1_000, 3_000];
/** A longer requested wait means a spent quota, not a passing spike: give up at once */
const MAX_RETRY_AFTER_MS = 10_000;
/** An attempt is not started with less time than this left before the deadline */
const MIN_ATTEMPT_MS = 5_000;
/** Time kept back for the fallback model, which answers short tasks in a few seconds */
const FALLBACK_RESERVE_MS = 15_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * One model call. A transient failure (overload, a short rate limit, a dropped connection) is tried again, at most
 * three attempts in all, and only while `timeoutMs` still allows a real attempt: the deadline covers the retries too.
 * With `fallbackModel`, a model that times out or stays overloaded hands the task to the fallback in the time left.
 */
export async function complete(
    req: LlmRequest,
    keys: LlmKeys,
    fetchImpl: FetchLike = fetch,
    timeoutMs = req.timeoutMs ?? 120_000,
    sleep: (ms: number) => Promise<void> = pause,
): Promise<LlmResponse> {
    const fallback = req.fallbackModel && req.fallbackModel !== req.model ? req.fallbackModel : undefined;
    if (!fallback) return completeWithRetries(req, keys, fetchImpl, timeoutMs, sleep);
    const started = Date.now();
    try {
        return await completeWithRetries(req, keys, fetchImpl, timeoutMs - Math.min(FALLBACK_RESERVE_MS, timeoutMs / 3), sleep);
    } catch (e) {
        const left = timeoutMs - (Date.now() - started);
        if (!(e instanceof LlmError) || !(e.transient || e.timedOut) || left < MIN_ATTEMPT_MS) throw e;
        try {
            const res = await completeWithRetries({ ...req, model: fallback, fallbackModel: undefined }, keys, fetchImpl, left, sleep);
            return { ...res, fallbackFrom: { model: req.model, reason: shortReason(e), error: e.message } };
        } catch (f) {
            if (!(f instanceof LlmError)) throw f;
            throw new LlmError(`${e.message}; ${fallback} also failed: ${f.message}`, f.status, f);
        }
    }
}

/** What went wrong, short enough for a line in the console. The provider's own text can run to a paragraph. */
function shortReason(e: LlmError): string {
    const tries = /\(tried \d+ times\)$/.exec(e.message)?.[0];
    const what = e.timedOut ? 'timed out' : e.status === 429 ? 'HTTP 429, rate limited' : e.status ? `HTTP ${e.status}` : 'connection failed';
    return tries ? `${what}, ${tries.slice(1, -1)}` : what;
}

async function completeWithRetries(
    req: LlmRequest,
    keys: LlmKeys,
    fetchImpl: FetchLike,
    timeoutMs: number,
    sleep: (ms: number) => Promise<void>,
): Promise<LlmResponse> {
    const deadline = Date.now() + timeoutMs;
    for (let attempt = 0; ; attempt++) {
        try {
            return await completeOnce(req, keys, fetchImpl, deadline - Date.now());
        } catch (e) {
            if (!(e instanceof LlmError)) throw e;
            const wait = e.transient && attempt < RETRY_WAITS_MS.length ? (e.retryAfterMs ?? RETRY_WAITS_MS[attempt]) : undefined;
            if (wait === undefined || wait > MAX_RETRY_AFTER_MS || deadline - Date.now() - wait < MIN_ATTEMPT_MS) {
                throw attempt ? new LlmError(`${e.message} (tried ${attempt + 1} times)`, e.status, e) : e;
            }
            await sleep(wait);
        }
    }
}

async function completeOnce(req: LlmRequest, keys: LlmKeys, fetchImpl: FetchLike, timeoutMs: number): Promise<LlmResponse> {
    const provider = providerOf(req.model);
    if (!provider) throw new LlmError(`Unknown model "${req.model}"`);
    if (!hasKeyFor(provider, keys))
        throw new LlmError(`No ${provider === 'ollama' ? 'OLLAMA_BASE_URL' : `${provider} API key`} is configured for model ${req.model}`);
    const maxTokens = req.maxTokens ?? 2048;
    const temperature = req.temperature ?? 0.2;

    if (provider === 'gemini') {
        // Gemini 3 is tuned for its default temperature and takes a thinking level instead of a budget
        const gemini3 = /^gemini-3/i.test(req.model);
        const data = await postJson(
            fetchImpl,
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(req.model)}:generateContent`,
            { 'x-goog-api-key': keys.gemini },
            {
                systemInstruction: { parts: [{ text: req.system }] },
                contents: req.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
                generationConfig: {
                    maxOutputTokens: maxTokens,
                    ...(req.json ? { responseMimeType: 'application/json' } : {}),
                    ...(gemini3 ? {} : { temperature }),
                    ...(gemini3 && req.effort ? { thinkingConfig: { thinkingLevel: req.effort } } : {}),
                },
            },
            'Gemini',
            timeoutMs,
        );
        const candidate = data?.candidates?.[0];
        const text = (candidate?.content?.parts ?? []).map((p: any) => p.text ?? '').join('');
        if (!text.trim()) {
            const why = data?.promptFeedback?.blockReason ?? candidate?.finishReason ?? 'no candidates';
            throw new LlmError(`Gemini returned no text (${why}${why === 'MAX_TOKENS' ? ': reasoning used the whole output budget' : ''})`);
        }
        return {
            text,
            model: req.model,
            provider,
            inputTokens: data?.usageMetadata?.promptTokenCount ?? 0,
            // Gemini bills its thinking as output but reports it apart from the answer
            outputTokens: (data?.usageMetadata?.candidatesTokenCount ?? 0) + (data?.usageMetadata?.thoughtsTokenCount ?? 0),
        };
    }

    if (provider === 'anthropic') {
        const data = await postJson(
            fetchImpl,
            'https://api.anthropic.com/v1/messages',
            { 'x-api-key': keys.anthropic, 'anthropic-version': '2023-06-01' },
            // current Claude models reject sampling parameters; effort sets how much they think
            {
                model: req.model,
                max_tokens: maxTokens,
                system: req.system,
                messages: req.messages,
                ...(req.effort ? { output_config: { effort: req.effort } } : {}),
            },
            'Anthropic',
            timeoutMs,
        );
        const text = (data?.content ?? [])
            .filter((b: any) => b.type === 'text')
            .map((b: any) => b.text)
            .join('');
        if (data?.stop_reason === 'refusal')
            throw new LlmError(`Claude declined the request${data?.stop_details?.category ? ` (${data.stop_details.category})` : ''}`);
        if (!text.trim()) throw new LlmError(`Claude returned no text (stop reason ${data?.stop_reason ?? 'unknown'})`);
        return { text, model: data?.model ?? req.model, provider, inputTokens: data?.usage?.input_tokens ?? 0, outputTokens: data?.usage?.output_tokens ?? 0 };
    }

    if (provider === 'openai') {
        const data = await postJson(
            fetchImpl,
            'https://api.openai.com/v1/chat/completions',
            { authorization: `Bearer ${keys.openai}` },
            // current OpenAI models reject non-default temperatures, so it is not sent
            {
                model: req.model,
                max_completion_tokens: maxTokens,
                messages: [{ role: 'system', content: req.system }, ...req.messages],
                ...(req.json ? { response_format: { type: 'json_object' } } : {}),
            },
            'OpenAI',
            timeoutMs,
        );
        return {
            text: data?.choices?.[0]?.message?.content ?? '',
            model: data?.model ?? req.model,
            provider,
            inputTokens: data?.usage?.prompt_tokens ?? 0,
            outputTokens: data?.usage?.completion_tokens ?? 0,
        };
    }

    const name = req.model.replace(/^ollama:/i, '');
    const data = await postJson(
        fetchImpl,
        `${keys.ollamaUrl.replace(/\/+$/, '')}/api/chat`,
        {},
        {
            model: name,
            stream: false,
            messages: [{ role: 'system', content: req.system }, ...req.messages],
            options: { temperature, num_predict: maxTokens },
            ...(req.json ? { format: 'json' } : {}),
        },
        'Ollama',
        timeoutMs,
    );
    return { text: data?.message?.content ?? '', model: req.model, provider, inputTokens: data?.prompt_eval_count ?? 0, outputTokens: data?.eval_count ?? 0 };
}

/** Pulls the first JSON object out of a model reply (models sometimes wrap it in prose or a code fence). */
export function extractJson(text: string): any | null {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    const candidates = [fenced?.[1], text];
    for (const c of candidates) {
        if (!c) continue;
        const start = c.indexOf('{');
        if (start < 0) continue;
        let depth = 0;
        let inStr = false;
        let esc = false;
        for (let i = start; i < c.length; i++) {
            const ch = c[i];
            if (inStr) {
                if (esc) esc = false;
                else if (ch === '\\') esc = true;
                else if (ch === '"') inStr = false;
                continue;
            }
            if (ch === '"') inStr = true;
            else if (ch === '{') depth++;
            else if (ch === '}' && --depth === 0) {
                try {
                    return JSON.parse(c.slice(start, i + 1));
                } catch {
                    break;
                }
            }
        }
    }
    return null;
}

/** Optional per-model prices (USD per million tokens) from MODEL_PRICES='{"model":[in,out]}'. Unknown models cost null. */
export function priceOf(model: string, env: NodeJS.ProcessEnv = process.env): { input: number; output: number } | null {
    try {
        const table = JSON.parse(env.MODEL_PRICES || '{}');
        const p = table[model];
        if (Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number' && n >= 0)) return { input: p[0], output: p[1] };
    } catch {
        /* ignore a malformed table */
    }
    return null;
}
