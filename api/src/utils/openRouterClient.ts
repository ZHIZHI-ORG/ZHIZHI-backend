export type AiProviderErrorCode =
  | 'configuration' | 'timeout' | 'network' | 'provider_auth'
  | 'provider_payment' | 'provider_rate_limit' | 'provider_request'
  | 'provider_unavailable' | 'provider_blocked' | 'candidate'
  | 'finish_reason' | 'invalid_json' | 'invalid_schema'
  | 'input_too_large' | 'response_too_large';

export class AiProviderError extends Error {
  constructor(
    public readonly code: AiProviderErrorCode,
    message: string,
    public readonly retryable: boolean,
    public readonly providerStatus?: number,
    public readonly finishReason?: string,
    public readonly providerDetail?: string,
  ) {
    super(message);
    this.name = 'AiProviderError';
    Object.setPrototypeOf(this, AiProviderError.prototype);
  }
}

export interface AiTransportRequest {
  model: string;
  timeoutMs: number;
  maxProviderResponseBytes?: number;
  serviceTier?: 'default' | 'flex';
  enableFlexFallback?: boolean;
  flexFallbackTimeoutMs?: number;
  defaultFallbackTimeoutMs?: number;
  systemPrompt: string;
  userPrompt: string;
  generationConfig: {
    temperature: number;
    topP: number;
    maxOutputTokens: number;
    reasoningEffort?: 'low' | 'medium' | 'high';
    jsonSchema?: object;
  };
}

export interface AiExecutionMeta {
  service_tier_requested: 'default' | 'flex';
  service_tier_actual: 'default' | 'flex';
  flex_fallback_triggered: boolean;
}

const EXECUTION_META_SYMBOL = Symbol('zhizhi.aiExecutionMeta');

export interface AiTransport {
  generate(request: AiTransportRequest): Promise<unknown>;
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;
const TRANSIENT_RETRY_DELAYS_MS = [250, 750] as const;

export class OpenRouterClient implements AiTransport {
  constructor(private readonly fetchImpl: FetchLike = fetch) {}

  async generate(request: AiTransportRequest): Promise<unknown> {
    const apiKey = process.env.OPENROUTER_API_KEY?.trim();
    if (!apiKey) throw new AiProviderError('configuration', 'OPENROUTER_API_KEY is required', false);
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(request.model)) {
      throw new AiProviderError('configuration', 'AI model must be an explicit OpenRouter provider/model ID', false);
    }
    const maxBytes = request.maxProviderResponseBytes ?? 256 * 1024;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1
      || !Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1) {
      throw new AiProviderError('configuration', 'AI timeout and response size limit must be positive integers', false);
    }
    const requestedTier = request.serviceTier ?? 'default';
    if (requestedTier === 'flex' && request.enableFlexFallback) {
      const flexTimeoutMs = request.flexFallbackTimeoutMs ?? request.timeoutMs;
      const defaultTimeoutMs = request.defaultFallbackTimeoutMs ?? request.timeoutMs;
      try {
        const result = await this.executeSingleTier(apiKey, request, 'flex', flexTimeoutMs, maxBytes);
        return attachExecutionMeta(result, {
          service_tier_requested: 'flex',
          service_tier_actual: 'flex',
          flex_fallback_triggered: false,
        });
      } catch (error) {
        if (!shouldFallbackFromFlex(error)) {
          throw error;
        }
        const fallbackResult = await this.executeSingleTier(apiKey, request, 'default', defaultTimeoutMs, maxBytes);
        return attachExecutionMeta(fallbackResult, {
          service_tier_requested: 'flex',
          service_tier_actual: 'default',
          flex_fallback_triggered: true,
        });
      }
    }

    const result = await this.executeSingleTier(apiKey, request, requestedTier, request.timeoutMs, maxBytes);
    return attachExecutionMeta(result, {
      service_tier_requested: requestedTier,
      service_tier_actual: requestedTier,
      flex_fallback_triggered: false,
    });
  }

  private async executeSingleTier(
    apiKey: string,
    request: AiTransportRequest,
    serviceTier: 'default' | 'flex',
    timeoutMs: number,
    maxBytes: number,
  ): Promise<unknown> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
      throw new AiProviderError('configuration', 'AI timeout and response size limit must be positive integers', false);
    }
    const config = request.generationConfig;
    const body = JSON.stringify({
      model: request.model,
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userPrompt },
      ],
      stream: false,
      service_tier: serviceTier,
      provider: { require_parameters: true },
      temperature: config.temperature,
      top_p: config.topP,
      max_tokens: config.maxOutputTokens,
      reasoning: { effort: config.reasoningEffort ?? 'low', exclude: true },
      ...(config.jsonSchema ? {
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'zhizhi_content', strict: true, schema: config.jsonSchema },
        },
      } : {}),
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      for (let attempt = 0; ; attempt += 1) {
        try {
          const response = await this.fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body,
            signal: controller.signal,
          });
          const declaredLength = Number(response.headers.get('content-length'));
          if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
            throw new AiProviderError('response_too_large', 'AI response exceeded the size limit', true, response.status);
          }
          const raw = await response.text();
          if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
            throw new AiProviderError('response_too_large', 'AI response exceeded the size limit', true, response.status);
          }
          if (!response.ok) throw httpError(response.status, errorMessage(raw));
          let parsed: unknown;
          try { parsed = JSON.parse(raw); } catch {
            throw new AiProviderError('invalid_json', 'OpenRouter returned invalid JSON', true, response.status);
          }
          // OpenRouter can report provider failures in a successful HTTP envelope.
          if (isRecord(parsed) && isRecord(parsed.error)) {
            throw httpError(
              typeof parsed.error.code === 'number' ? parsed.error.code : 502,
              errorMessage(raw),
            );
          }
          return parsed;
        } catch (error) {
          const normalized = normalizeError(error, controller.signal.aborted);
          const delay = TRANSIENT_RETRY_DELAYS_MS[attempt];
          // For flex tier with fallback enabled, fail fast to default tier instead of burning retries.
          const allowTransientRetry = !(serviceTier === 'flex' && request.enableFlexFallback);
          if (!allowTransientRetry || delay === undefined || controller.signal.aborted
            || !['network', 'provider_unavailable'].includes(normalized.code)) throw normalized;
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

function shouldFallbackFromFlex(error: unknown): boolean {
  if (!(error instanceof AiProviderError)) return false;
  if (error.code === 'timeout' || error.code === 'provider_rate_limit' || error.code === 'provider_unavailable') {
    return true;
  }
  // If a provider rejects service_tier=flex with 400/404, fall back cleanly to default tier.
  return error.code === 'provider_request' && (error.providerStatus === 400 || error.providerStatus === 404);
}

function attachExecutionMeta(response: unknown, meta: AiExecutionMeta): unknown {
  if (isRecord(response)) {
    Object.defineProperty(response, EXECUTION_META_SYMBOL, {
      value: meta,
      enumerable: false,
      configurable: true,
    });
  }
  return response;
}

export function readAiExecutionMeta(response: unknown): AiExecutionMeta | null {
  if (!isRecord(response)) return null;
  const meta = (response as Record<symbol, unknown>)[EXECUTION_META_SYMBOL];
  return (meta as AiExecutionMeta | undefined) ?? null;
}

export function readAiText(response: unknown): string {
  if (!isRecord(response) || !Array.isArray(response.choices) || response.choices.length !== 1) {
    throw new AiProviderError('candidate', 'AI must return exactly one completion', true);
  }
  const choice = response.choices[0];
  if (!isRecord(choice) || !isRecord(choice.message)) {
    throw new AiProviderError('candidate', 'AI completion message is missing', true);
  }
  if (choice.finish_reason === 'content_filter' || choice.message.refusal) {
    throw new AiProviderError('provider_blocked', 'AI provider refused the request', false);
  }
  if (choice.finish_reason !== 'stop') {
    throw new AiProviderError(
      'finish_reason', 'AI completion did not finish normally',
      choice.finish_reason === 'length' || choice.finish_reason === 'error',
      undefined, typeof choice.finish_reason === 'string' ? choice.finish_reason : undefined,
    );
  }
  if (Array.isArray(choice.message.tool_calls) && choice.message.tool_calls.length > 0) {
    throw new AiProviderError('candidate', 'Unexpected tool call in text completion', true);
  }
  if (typeof choice.message.content !== 'string' || !choice.message.content.trim()) {
    throw new AiProviderError('candidate', 'AI completion has no final text', true);
  }
  // reasoning and reasoning_details are never treated as user-facing content.
  return choice.message.content;
}

export function readAiUsage(response: unknown) {
  const usage = isRecord(response) && isRecord(response.usage) ? response.usage : {};
  const details = isRecord(usage.completion_tokens_details) ? usage.completion_tokens_details : {};
  const promptDetails = isRecord(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {};
  const billedOutput = integer(usage.completion_tokens);
  const thinking = integer(details.reasoning_tokens);
  return {
    prompt: integer(usage.prompt_tokens),
    output: billedOutput !== null && thinking !== null ? Math.max(0, billedOutput - thinking) : null,
    thinking,
    billedOutput,
    total: integer(usage.total_tokens),
    cached: integer(promptDetails.cached_tokens),
  };
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeError(error: unknown, timedOut: boolean): AiProviderError {
  if (error instanceof AiProviderError) return error;
  if (timedOut || (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name))) {
    return new AiProviderError('timeout', 'AI request timed out', true);
  }
  return new AiProviderError('network', 'AI network request failed', true);
}

function httpError(status: number, detail?: string): AiProviderError {
  const code = status === 401 || status === 403 ? 'provider_auth'
    : status === 402 ? 'provider_payment'
    : status === 429 ? 'provider_rate_limit'
    : status >= 500 ? 'provider_unavailable' : 'provider_request';
  return new AiProviderError(code, `OpenRouter rejected the request (${status})`, status === 429 || status >= 500, status, undefined, detail);
}

function errorMessage(raw: string): string | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (isRecord(value) && isRecord(value.error) && typeof value.error.message === 'string') {
      return value.error.message.replace(/sk-or-[A-Za-z0-9_-]+/g, '[redacted]').replace(/\s+/g, ' ').trim().slice(0, 500);
    }
  } catch { /* HTTP status still supplies the error category. */ }
  return undefined;
}
