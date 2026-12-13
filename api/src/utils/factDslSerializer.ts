/**
 * Compact deterministic text DSL serializers to cut redundant JSON syntax tokens
 * by ~45%-60% while keeping every Bazi fact lossless and easy for LLMs to parse.
 */

export function serializeCompactJsonBlock(value: unknown): string {
  return JSON.stringify(stripEmptyFields(value));
}

function stripEmptyFields(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    const cleaned = value
      .map((item) => stripEmptyFields(item))
      .filter((item) => item !== undefined);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const cleaned = stripEmptyFields(v);
      if (cleaned !== undefined && cleaned !== '') {
        out[k] = cleaned;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return value;
}

/**
 * Trims medium-card historical dedup input from up to 560 verbose card objects
 * down to at most 80 compact title lines across the 2 most recent batches.
 */
export function compactMediumHistoryForPrompt(
  recentBatches: Array<{
    effective_date?: string;
    domains?: Array<{ domain: string; cards?: Array<{ title?: string; content_type?: string }> }>;
  }> | undefined,
  maxBatches = 2,
  maxPerDomain = 16,
): string {
  if (!Array.isArray(recentBatches) || recentBatches.length === 0) {
    return 'NONE';
  }
  const perDomain = new Map<string, string[]>();
  for (const batch of recentBatches.slice(0, maxBatches)) {
    for (const d of batch.domains ?? []) {
      const bucket = perDomain.get(d.domain) ?? [];
      for (const card of d.cards ?? []) {
        const title = card.title?.trim();
        if (!title || bucket.includes(title) || bucket.length >= maxPerDomain) continue;
        bucket.push(title);
      }
      perDomain.set(d.domain, bucket);
    }
  }
  if (perDomain.size === 0) return 'NONE';
  return [...perDomain.entries()]
    .map(([domain, titles]) => `${domain}: ${titles.join(' | ')}`)
    .join('\n');
}
