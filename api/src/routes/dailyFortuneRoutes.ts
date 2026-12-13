import { VercelRequest, VercelResponse } from '@vercel/node';
import { getCurrentUser } from '../utils/auth';
import { Response } from '../utils/response';
import { AppError, ErrorCode, formatError, NotFoundError, ValidationError } from '../utils/errors';
import { dailyFortuneArtifactRepository } from '../database/repositories/DailyFortuneArtifactRepository';
import { contentRenditionRepository } from '../database/repositories/ContentRenditionRepository';
import { allowsTestMembership, getContentAccess } from '../services/contentAccessService';
import { generateSingleDailyFortuneQaWithAi, parseDailyFortuneContent } from '../utils/dailyFortuneAi';
import { resolveAiExecutionPlan } from '../utils/aiModelRouter';
import { normalizeStoredLocale, parseOptionalLocale } from '../utils/locale';
import type { DailyFortuneAiContent, DailyFortuneFactPackage } from '../models/DailyFortune';

const VALID_SCENES = new Set(['career', 'wealth', 'love', 'health']);

async function loadArtifactContentForLocale(
  userId: string,
  artifactId: string,
  requestedLocale?: string,
) {
  const row = await dailyFortuneArtifactRepository.findById(userId, artifactId);
  if (!row || row.status !== 'ready' || !row.content_json) {
    throw new NotFoundError('日运记录不存在或尚未生成完成');
  }
  const sourceLocale = normalizeStoredLocale(row.source_locale);
  const targetLocale = parseOptionalLocale(requestedLocale) ?? sourceLocale;
  let content: DailyFortuneAiContent = row.content_json;
  let effectiveLocale = sourceLocale;

  if (targetLocale !== sourceLocale) {
    const rendition = await contentRenditionRepository.findByTarget(
      userId,
      'daily_fortune',
      row.id,
      targetLocale,
    );
    if (rendition?.status === 'ready' && rendition.payload_json) {
      content = parseDailyFortuneContent(rendition.payload_json, targetLocale);
      effectiveLocale = targetLocale;
    }
  }
  return { row, content, effectiveLocale };
}

export async function handleUnlockDailyFortuneScene(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' } });
  }
  try {
    const user = await getCurrentUser(req);
    const body = (req.body || {}) as Record<string, any>;
    const artifactId = typeof body.artifact_id === 'string' ? body.artifact_id.trim() : '';
    const scene = typeof body.scene === 'string' ? body.scene.trim() : '';
    const itemIndex = Number(body.item_index);
    if (!artifactId || !VALID_SCENES.has(scene) || (itemIndex !== 0 && itemIndex !== 1)) {
      throw new ValidationError('artifact_id、scene 与 item_index (0 或 1) 均为必填项');
    }

    const { content } = await loadArtifactContentForLocale(user.id, artifactId, body.locale);
    const matchedScene = content.selected_scenes.find((s) => s.scene === scene);
    const matchedItem = matchedScene?.items[itemIndex];
    if (!matchedScene || !matchedItem) {
      throw new NotFoundError('当日日运未包含该板块条目');
    }

    const itemKey = `${scene}:${itemIndex}`;
    const unlockResult = await dailyFortuneArtifactRepository.unlockSceneItem({
      userId: user.id,
      artifactId,
      itemKey,
      allowSandbox: allowsTestMembership(user.id),
    });

    if (!unlockResult.unlocked) {
      const access = await getContentAccess(user.id);
      throw new AppError(
        '免费用户每日可从 4 条板块解读中任选 2 条展开，升级会员可阅读全部 5 条与 10 组追问',
        ErrorCode.MEMBERSHIP_REQUIRED,
        403,
        {
          reason: unlockResult.reason ?? 'FREE_SCENE_LIMIT_REACHED',
          unlocked_items: unlockResult.unlocked_items,
          limit: unlockResult.limit,
          access,
        },
      );
    }

    const access = await getContentAccess(user.id);
    const isMember = access.home_follow_ups_enabled && access.home_reading_count === 5;
    const response = Response.ok({
      unlocked: true,
      already_unlocked: unlockResult.already_unlocked,
      item_key: itemKey,
      unlocked_items: unlockResult.unlocked_items,
      limit: unlockResult.limit,
      item: {
        ...matchedItem,
        is_locked: false,
        follow_up_questions: isMember ? matchedItem.follow_up_questions : [],
        locked_follow_up_questions: isMember
          ? []
          : matchedItem.follow_up_questions.map(({ question }) => ({ question })),
      },
      access,
    });
    return res.status(response.statusCode).json(response.body);
  } catch (error) {
    const err = formatError(error);
    return res.status(err.statusCode).json(err.body);
  }
}

export async function handleResolveDailyFortuneQa(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' } });
  }
  try {
    const user = await getCurrentUser(req);
    const body = (req.body || {}) as Record<string, any>;
    const artifactId = typeof body.artifact_id === 'string' ? body.artifact_id.trim() : '';
    const sectionKey = typeof body.section_key === 'string' ? body.section_key.trim() : '';
    const questionIndex = Number(body.question_index);
    if (
      !artifactId
      || !(sectionKey === 'overall' || /^(career|wealth|love|health):[01]$/.test(sectionKey))
      || (questionIndex !== 0 && questionIndex !== 1)
    ) {
      throw new ValidationError('artifact_id、section_key 与 question_index (0 或 1) 格式无效');
    }

    const { row, content, effectiveLocale } = await loadArtifactContentForLocale(
      user.id,
      artifactId,
      body.locale,
    );

    let sectionTitle = content.overall.headline;
    let sectionBody = content.overall.body;
    let qaPair = content.overall.follow_up_questions[questionIndex];
    if (sectionKey !== 'overall') {
      const [sceneName, idxStr] = sectionKey.split(':');
      const matchedScene = content.selected_scenes.find((s) => s.scene === sceneName);
      const item = matchedScene?.items[Number(idxStr)];
      if (!item) {
        throw new NotFoundError('未找到对应的日运条目');
      }
      sectionTitle = item.title;
      sectionBody = item.body;
      qaPair = item.follow_up_questions[questionIndex];
    }

    if (!qaPair) {
      throw new NotFoundError('未找到对应的日运追问');
    }

    // Legacy pre-generated answer already present on the artifact
    const access = await getContentAccess(user.id);
    const isMember = access.home_follow_ups_enabled && access.home_reading_count === 5;
    if (!isMember) {
      throw new AppError(
        '日运追问解读为会员专属权益',
        ErrorCode.MEMBERSHIP_REQUIRED,
        403,
        { access },
      );
    }

    if (qaPair.answer && qaPair.answer.trim().length > 0) {
      const response = Response.ok({
        status: 'ready',
        artifact_id: artifactId,
        section_key: sectionKey,
        question_index: questionIndex,
        question: qaPair.question,
        answer: qaPair.answer.trim(),
      });
      return res.status(response.statusCode).json(response.body);
    }

    const claim = await dailyFortuneArtifactRepository.claimQa({
      userId: user.id,
      artifactId,
      sectionKey,
      questionIndex,
      questionText: qaPair.question,
      sourceLocale: effectiveLocale,
      allowSandbox: allowsTestMembership(user.id),
    });

    if (claim.outcome === 'membership_required') {
      throw new AppError('日运追问解读为会员专属权益', ErrorCode.MEMBERSHIP_REQUIRED, 403, { access });
    }
    if (claim.outcome === 'ready' && claim.qaId) {
      const existing = await dailyFortuneArtifactRepository.findQaById(user.id, claim.qaId);
      const response = Response.ok({
        status: 'ready',
        artifact_id: artifactId,
        section_key: sectionKey,
        question_index: questionIndex,
        question: qaPair.question,
        answer: existing?.answer_text ?? '',
      });
      return res.status(response.statusCode).json(response.body);
    }
    if (claim.outcome === 'join' || claim.outcome === 'wait') {
      const response = Response.ok({
        status: 'generating',
        artifact_id: artifactId,
        section_key: sectionKey,
        question_index: questionIndex,
        question: qaPair.question,
        retry_after_ms: 1500,
      });
      return res.status(202).json(response.body);
    }

    const qaId = claim.qaId!;
    const leaseToken = claim.leaseToken!;
    const facts = row.fact_snapshot_json as DailyFortuneFactPackage;
    const executionPlan = resolveAiExecutionPlan({
      isMember: true,
      module: 'daily_qa',
      locale: effectiveLocale,
    });

    try {
      const generated = await generateSingleDailyFortuneQaWithAi({
        facts,
        sectionKey,
        sectionTitle,
        sectionBody,
        question: qaPair.question,
        locale: effectiveLocale,
        executionPlan,
      });
      await dailyFortuneArtifactRepository.finalizeQa({
        qaId,
        userId: user.id,
        leaseToken,
        leaseEpoch: claim.leaseEpoch,
        answerText: generated.answer,
        modelUsed: generated.modelUsed,
      });
      const response = Response.ok({
        status: 'ready',
        artifact_id: artifactId,
        section_key: sectionKey,
        question_index: questionIndex,
        question: qaPair.question,
        answer: generated.answer,
      });
      return res.status(response.statusCode).json(response.body);
    } catch (genErr) {
      await dailyFortuneArtifactRepository.markQaRetryWait({
        qaId,
        userId: user.id,
        leaseToken,
        leaseEpoch: claim.leaseEpoch,
        retryAfterSeconds: 10,
        lastError: genErr instanceof Error ? genErr.message : String(genErr),
      }).catch(() => {});
      throw genErr;
    }
  } catch (error) {
    const err = formatError(error);
    return res.status(err.statusCode).json(err.body);
  }
}
