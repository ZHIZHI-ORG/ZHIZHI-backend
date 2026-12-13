import {
  MEDIUM_INSIGHT_CONTENT_TYPES,
  MEDIUM_INSIGHT_DOMAINS,
  MediumInsightAiCard,
  MediumInsightAiOutput,
  MediumInsightDomain,
  MediumInsightFactSnapshot,
} from '../models/MediumInsight';
import { hasCjkCharacters, SupportedLocale } from './locale';

export class MediumInsightContentError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly invalidSlots: string[] = [],
  ) {
    super(message);
    this.name = 'MediumInsightContentError';
  }
}

export function validateMediumInsightOutput(input: {
  output: unknown;
  snapshot: MediumInsightFactSnapshot;
  recentCards?: unknown;
  locale?: SupportedLocale;
}): MediumInsightAiOutput {
  const output = input.output;
  if (!isRecord(output) || !Array.isArray(output.domains)) {
    throw new MediumInsightContentError('INVALID_SCHEMA', '输出必须包含 domains 数组');
  }

  const knownRefs = new Set(input.snapshot.facts.map((fact) => fact.ref));
  if (knownRefs.size !== input.snapshot.facts.length || knownRefs.size === 0) {
    throw new MediumInsightContentError('INVALID_FACT_SNAPSHOT', '事实引用必须非空且唯一');
  }

  const domains = output.domains.map((rawDomain, domainIndex) => {
    if (!isRecord(rawDomain) || !isDomain(rawDomain.domain) || !Array.isArray(rawDomain.cards)) {
      throw new MediumInsightContentError('INVALID_DOMAIN', `domains[${domainIndex}] 无效`);
    }
    const domain = rawDomain.domain;
    if (rawDomain.cards.length !== 8) {
      throw new MediumInsightContentError('INVALID_CARDINALITY', `${domain} 必须恰好包含 8 张卡`);
    }
    return {
      domain,
      cards: rawDomain.cards.map((rawCard, cardIndex) => validateCard({
        rawCard,
        domain,
        cardIndex,
        knownRefs,
        locale: input.locale,
      })),
    };
  });

  if (domains.length !== MEDIUM_INSIGHT_DOMAINS.length) {
    throw new MediumInsightContentError('INVALID_CARDINALITY', `必须恰好包含 ${MEDIUM_INSIGHT_DOMAINS.length} 个领域`);
  }
  if (new Set(domains.map((item) => item.domain)).size !== MEDIUM_INSIGHT_DOMAINS.length) {
    throw new MediumInsightContentError('DUPLICATE_DOMAIN', '领域必须唯一');
  }
  for (const domain of MEDIUM_INSIGHT_DOMAINS) {
    if (!domains.some((item) => item.domain === domain)) {
      throw new MediumInsightContentError('MISSING_DOMAIN', `缺少 ${domain} 领域`);
    }
  }

  return {
    domains: MEDIUM_INSIGHT_DOMAINS.map((domain) => domains.find((item) => item.domain === domain)!),
  };
}

function validateCard(input: {
  rawCard: unknown;
  domain: MediumInsightDomain;
  cardIndex: number;
  knownRefs: Set<string>;
  locale?: SupportedLocale;
}): MediumInsightAiCard {
  const slot = `${input.domain}:${input.cardIndex}`;
  if (!isRecord(input.rawCard)) {
    throw new MediumInsightContentError('INVALID_CARD', `${slot} 必须是对象`, [slot]);
  }
  const { title, preview, content_type: contentType, fact_refs: factRefs } = input.rawCard;
  if (typeof title !== 'string' || !title.trim()) {
    throw new MediumInsightContentError('INVALID_TITLE', `${slot} 标题不能为空`, [slot]);
  }
  const normalizedPreview = typeof preview === 'string' ? preview.trim() : '';
  if (!normalizedPreview) {
    throw new MediumInsightContentError('INVALID_PREVIEW', `${slot} 卡面段落不能为空`, [slot]);
  }
  if (input.locale === 'en' && (hasCjkCharacters(title) || hasCjkCharacters(normalizedPreview))) {
    throw new MediumInsightContentError('INVALID_TEXT', `${slot} English card text must not contain Chinese characters`, [slot]);
  }
  if (!MEDIUM_INSIGHT_CONTENT_TYPES.includes(contentType as never)) {
    throw new MediumInsightContentError('INVALID_CONTENT_TYPE', `${slot} content_type 无效`, [slot]);
  }
  if (!Array.isArray(factRefs) || factRefs.length < 1 || factRefs.length > 4) {
    throw new MediumInsightContentError('INVALID_FACT_REFS', `${slot} 必须引用 1–4 个事实`, [slot]);
  }
  if (factRefs.some((ref) => typeof ref !== 'string' || !input.knownRefs.has(ref))) {
    throw new MediumInsightContentError('UNKNOWN_FACT_REF', `${slot} 引用了未知事实`, [slot]);
  }
  if (new Set(factRefs).size !== factRefs.length) {
    throw new MediumInsightContentError('DUPLICATE_FACT_REF', `${slot} 事实引用重复`, [slot]);
  }
  return {
    title: title.trim(),
    preview: normalizedPreview,
    content_type: contentType as MediumInsightAiCard['content_type'],
    fact_refs: factRefs as string[],
  };
}

function isDomain(value: unknown): value is MediumInsightDomain {
  return MEDIUM_INSIGHT_DOMAINS.includes(value as never);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
