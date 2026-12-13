import { ValidationError } from './errors';

export const SUPPORTED_LOCALES = ['zh-Hans', 'en'] as const;

export type SupportedLocale = typeof SUPPORTED_LOCALES[number];

export const DEFAULT_LOCALE: SupportedLocale = 'zh-Hans';

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return value === 'zh-Hans' || value === 'en';
}

/**
 * Strict locale parser for authenticated/content APIs.
 * - `undefined` defaults to `'zh-Hans'` so all existing callers and tests remain 100% compatible.
 * - Any explicitly supplied value other than `'zh-Hans'` or `'en'` (e.g. `null`, `''`, `'fr'`, `123`)
 *   throws `ValidationError` with code/cause `'INVALID_LOCALE'` (HTTP 400).
 */
export function parseOptionalLocale(value: unknown): SupportedLocale {
  if (value === undefined) {
    return DEFAULT_LOCALE;
  }
  if (isSupportedLocale(value)) {
    return value;
  }
  throw new ValidationError('locale 必须是 zh-Hans 或 en', {
    code: 'INVALID_LOCALE',
    cause: 'INVALID_LOCALE',
    retryable: false,
  });
}

/**
 * Normalize a persisted database `source_locale` value safely, defaulting legacy/null rows to `'zh-Hans'`.
 */
export function normalizeStoredLocale(value: unknown): SupportedLocale {
  return isSupportedLocale(value) ? value : DEFAULT_LOCALE;
}

const CJK_CHARACTER_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

export function hasCjkCharacters(value: string): boolean {
  return CJK_CHARACTER_PATTERN.test(value);
}

export function assertEnglishProseHasNoCjk(value: string, path: string): void {
  if (hasCjkCharacters(value)) {
    throw new Error(`${path} must be natural English without Chinese characters`);
  }
}

export interface LegalLocaleRequestLike {
  query?: Record<string, unknown> | null;
  url?: string;
  headers?: Record<string, unknown> | null;
}

function readSingleQueryParam(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    const trimmed = value[0].trim();
    return trimmed || undefined;
  }
  return undefined;
}

function matchPermissiveLegalTag(raw: string | undefined): SupportedLocale | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'en' || normalized.startsWith('en-') || normalized.startsWith('en_')) {
    return 'en';
  }
  if (
    normalized === 'zh-hans'
    || normalized === 'zh'
    || normalized.startsWith('zh-')
    || normalized.startsWith('zh_')
  ) {
    return 'zh-Hans';
  }
  return null;
}

/**
 * Permissive locale resolver for public legal HTML endpoints (`/api/legal/privacy`, `/api/legal/support`).
 * Order: `?locale=` -> `?lang=` -> `Accept-Language` primary preference starting with `en` -> `'zh-Hans'`.
 */
export function resolveLegalLocale(req: LegalLocaleRequestLike): SupportedLocale {
  let urlParams: URLSearchParams | null = null;
  if (typeof req.url === 'string' && req.url.includes('?')) {
    try {
      urlParams = new URL(req.url, 'https://localhost').searchParams;
    } catch {
      urlParams = null;
    }
  }

  const queryLocale = readSingleQueryParam(req.query?.locale) ?? urlParams?.get('locale') ?? undefined;
  const matchedLocale = matchPermissiveLegalTag(queryLocale);
  if (matchedLocale) return matchedLocale;

  const queryLang = readSingleQueryParam(req.query?.lang) ?? urlParams?.get('lang') ?? undefined;
  const matchedLang = matchPermissiveLegalTag(queryLang);
  if (matchedLang) return matchedLang;

  const rawHeader = req.headers?.['accept-language'] ?? req.headers?.['Accept-Language'];
  const headerText = typeof rawHeader === 'string'
    ? rawHeader
    : Array.isArray(rawHeader) && typeof rawHeader[0] === 'string'
      ? rawHeader[0]
      : '';

  if (headerText) {
    const candidates = headerText
      .split(',')
      .map((entry) => {
        const [tagPart, ...params] = entry.trim().split(';');
        let q = 1;
        for (const param of params) {
          const match = param.trim().match(/^q=([0-9.]+)$/i);
          if (match) {
            const parsed = Number(match[1]);
            if (Number.isFinite(parsed)) q = parsed;
          }
        }
        return { tag: tagPart?.trim() || '', q };
      })
      .filter((item) => item.tag.length > 0 && item.q > 0)
      .sort((left, right) => right.q - left.q);

    for (const candidate of candidates) {
      const matched = matchPermissiveLegalTag(candidate.tag);
      if (matched) return matched;
    }
  }

  return DEFAULT_LOCALE;
}
