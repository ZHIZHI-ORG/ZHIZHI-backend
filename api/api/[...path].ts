import { VercelRequest, VercelResponse } from '@vercel/node';

import healthHandler from './health';

import checkInviteCodeHandler from './auth/check-invite-code';
import sendCodeHandler from './auth/send-code';
import registerHandler from './auth/register';
import loginHandler from './auth/login';
import socialLoginHandler from './auth/social-login';
import refreshTokenHandler from './auth/refresh-token';
import logoutHandler from './auth/logout';
import resetPasswordHandler from './auth/reset-password';
import deleteAccountHandler from './auth/delete-account';

import profileHandler from './user/profile';
import inviteCodeHandler from './user/invite-code';
import inviteCodeRedeemHandler from './user/invite-code/redeem';
import invitationsHandler from './user/invitations';
import profileExtendedHandler from './user/profile/extended';

import baziCreateHandler from './bazi/create';
import baziListHandler from './bazi/list';
import baziByIdHandler from './bazi/[id]';
import baziContextHandler from './bazi/[id]/context';
import baziChartHandler from './bazi/[id]/chart';
import baziZiweiHandler from './bazi/[id]/ziwei';
import baziLuckHandler from './bazi/[id]/luck';
import baziLuckAnalysisHandler from './bazi/[id]/luck-analysis';
import baziLuckBundleHandler from './bazi/[id]/luck-bundle';

import fortuneDailyHandler from './fortune/daily';
import fortuneDrilldownHandler from './fortune/drilldown';
import fortuneDailyV2Handler from './v2/fortune/daily';
import {
  handleResolveDailyFortuneQa,
  handleUnlockDailyFortuneScene,
} from '../src/routes/dailyFortuneRoutes';
import { handleReapCreditsReservations } from '../src/routes/cronRoutes';
import {
  monthlyFortuneHandler,
  monthlyFortuneSummaryHandler,
} from '../src/routes/monthlyFortuneRoutes';
import {
  synastryChartHandler,
  synastryFollowUpsHandler,
  synastryMonthlyHandler,
  synastryMonthlyResolveHandler,
  synastryReportHandler,
  synastryReportResolveHandler,
} from '../src/routes/synastryRoutes';
import {
  calibrationAtlasHandler,
  calibrationRetrodictionHandler,
  calibrationSealsHandler,
} from '../src/routes/calibrationRoutes';
import recommendationNextHandler from './v2/recommendations/next';
import recommendationEventsHandler from './v2/recommendations/events';
import recommendationBatchHandler from './v2/recommendations/[batchId]';
import mediumInsightDailyHandler from './v2/insights/medium/daily';
import mediumInsightEventsHandler from './v2/insights/medium/events';
import insightDetailsV2Handler from './v2/insights/details';
import insightFollowUpsV2Handler from './v2/insights/follow-ups';

import insightCardsHandler from './insights/cards';
import insightAnalysisHandler from './insights/analysis';
import insightDetailHandler from './insights/detail/[category]';

import historyHandler from './history/index';
import historyByIdHandler from './history/[id]';
import historyFavoriteHandler from './history/[id]/favorite';

import commerceStatusHandler from './commerce/status';
import commerceTransactionSyncHandler from './commerce/transactions/sync';
import commercePointsLedgerHandler from './commerce/points/ledger';
import commercePointsConsumeHandler from './commerce/points/consume';
import commerceAppleNotificationHandler from './commerce/notifications/apple';
import commerceAppleSandboxNotificationHandler from './commerce/notifications/apple-sandbox';

import privacyPolicyHandler from './legal/privacy';
import supportHandler from './legal/support';

import contentListHandler from './content/list';
import contentCreateHandler from './content/create';
import contentByIdHandler from './content/[id]';

type Handler = (req: VercelRequest, res: VercelResponse) => unknown | Promise<unknown>;

const legacyGoneHandler: Handler = (_req, res) =>
  res.status(410).json({
    success: false,
    error: {
      code: 'LEGACY_ENDPOINT_RETIRED',
      message: 'This legacy AI endpoint has been retired; please upgrade to /api/v2.',
    },
  });

const routes: Record<string, Handler> = {
  '/api/health': healthHandler,

  '/api/auth/check-invite-code': checkInviteCodeHandler,
  '/api/auth/send-code': sendCodeHandler,
  '/api/auth/register': registerHandler,
  '/api/auth/login': loginHandler,
  '/api/auth/social-login': socialLoginHandler,
  '/api/auth/refresh-token': refreshTokenHandler,
  '/api/auth/logout': logoutHandler,
  '/api/auth/reset-password': resetPasswordHandler,
  '/api/auth/delete-account': deleteAccountHandler,

  '/api/user/profile': profileHandler,
  '/api/user/invite-code': inviteCodeHandler,
  '/api/user/invite-code/redeem': inviteCodeRedeemHandler,
  '/api/user/invitations': invitationsHandler,
  '/api/user/profile/extended': profileExtendedHandler,

  '/api/bazi/create': baziCreateHandler,
  '/api/bazi/list': baziListHandler,

  '/api/fortune/daily': legacyGoneHandler,
  '/api/fortune/drilldown': legacyGoneHandler,
  '/api/v2/fortune/daily': fortuneDailyV2Handler,
  '/api/v2/fortune/daily/scene-unlock': handleUnlockDailyFortuneScene,
  '/api/v2/fortune/daily/qa': handleResolveDailyFortuneQa,
  '/api/v2/fortune/monthly': monthlyFortuneHandler,
  '/api/v2/fortune/monthly/summary': monthlyFortuneSummaryHandler,
  '/api/v2/recommendations/next': recommendationNextHandler,
  '/api/v2/recommendations/events': recommendationEventsHandler,
  '/api/v2/insights/medium/daily': mediumInsightDailyHandler,
  '/api/v2/insights/medium/events': mediumInsightEventsHandler,
  '/api/v2/insights/details': insightDetailsV2Handler,
  '/api/v2/insights/follow-ups': insightFollowUpsV2Handler,
  '/api/v2/synastry/chart': synastryChartHandler,
  '/api/v2/synastry/report/resolve': synastryReportResolveHandler,
  '/api/v2/synastry/report': synastryReportHandler,
  '/api/v2/synastry/monthly/resolve': synastryMonthlyResolveHandler,
  '/api/v2/synastry/monthly': synastryMonthlyHandler,
  '/api/v2/synastry/follow-ups': synastryFollowUpsHandler,
  '/api/v2/calibration/retrodiction': calibrationRetrodictionHandler,
  '/api/v2/calibration/atlas': calibrationAtlasHandler,
  '/api/v2/calibration/seals': calibrationSealsHandler,

  '/api/insights/cards': legacyGoneHandler,
  '/api/insights/analysis': legacyGoneHandler,

  '/api/history': historyHandler,

  '/api/commerce/status': commerceStatusHandler,
  '/api/commerce/transactions/sync': commerceTransactionSyncHandler,
  '/api/commerce/points/ledger': commercePointsLedgerHandler,
  '/api/commerce/points/consume': commercePointsConsumeHandler,
  '/api/commerce/notifications/apple': commerceAppleNotificationHandler,
  '/api/commerce/notifications/apple-sandbox': commerceAppleSandboxNotificationHandler,
  '/api/internal/cron/reap-reservations': handleReapCreditsReservations,

  '/api/legal/privacy': privacyPolicyHandler,
  '/api/legal/support': supportHandler,

  '/api/content/list': contentListHandler,
  '/api/content/create': contentCreateHandler,
};

function resolveRoute(pathname: string): { handler?: Handler; params: Record<string, string> } {
  const exact = routes[pathname];
  if (exact) {
    return { handler: exact, params: {} };
  }

  if (pathname.startsWith('/api/bazi/')) {
    const parts = pathname.replace('/api/bazi/', '').split('/').filter(Boolean);
    const id = parts[0];
    const child = parts[1];

    if (id && id !== 'list' && id !== 'create') {
      if (child === 'chart') {
        return { handler: baziChartHandler, params: { id } };
      }
      if (child === 'ziwei') {
        return { handler: baziZiweiHandler, params: { id } };
      }
      if (child === 'context') {
        return { handler: baziContextHandler, params: { id } };
      }
      if (child === 'luck') {
        return { handler: baziLuckHandler, params: { id } };
      }
      if (child === 'luck-analysis') {
        return { handler: baziLuckAnalysisHandler, params: { id } };
      }
      if (child === 'luck-bundle') {
        return { handler: baziLuckBundleHandler, params: { id } };
      }
      if (!child) {
        return { handler: baziByIdHandler, params: { id } };
      }
    }
  }

  if (pathname.startsWith('/api/history/')) {
    const parts = pathname.replace('/api/history/', '').split('/').filter(Boolean);
    const id = parts[0];
    const child = parts[1];

    if (id) {
      return {
        handler: child === 'favorite' ? historyFavoriteHandler : historyByIdHandler,
        params: { id },
      };
    }
  }

  if (pathname.startsWith('/api/insights/detail/')) {
    const category = pathname.replace('/api/insights/detail/', '');
    if (category) {
      return { handler: legacyGoneHandler, params: { category } };
    }
  }

  if (pathname.startsWith('/api/content/')) {
    const id = pathname.replace('/api/content/', '').split('/').filter(Boolean)[0];
    if (id && id !== 'list' && id !== 'create') {
      return { handler: contentByIdHandler, params: { id } };
    }
  }

  if (pathname.startsWith('/api/v2/recommendations/')) {
    const batchId = pathname.replace('/api/v2/recommendations/', '').split('/').filter(Boolean)[0];
    if (batchId && batchId !== 'next' && batchId !== 'events') {
      return { handler: recommendationBatchHandler, params: { batchId } };
    }
  }

  return { params: {} };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  const url = new URL(req.url || '/', `https://${req.headers.host || 'zhizhi-api.vercel.app'}`);

  if (req.method === 'OPTIONS') {
    if (url.pathname === '/api/v2/fortune/daily') {
      return fortuneDailyV2Handler(req, res);
    }
    if (url.pathname === '/api/v2/fortune/monthly') {
      return monthlyFortuneHandler(req, res);
    }
    if (url.pathname === '/api/v2/fortune/monthly/summary') {
      return monthlyFortuneSummaryHandler(req, res);
    }
    if (url.pathname === '/api/v2/recommendations/next') {
      return recommendationNextHandler(req, res);
    }
    if (url.pathname === '/api/v2/recommendations/events') {
      return recommendationEventsHandler(req, res);
    }
    if (/^\/api\/v2\/recommendations\/[^/]+$/.test(url.pathname)) {
      return recommendationBatchHandler(req, res);
    }
    if (url.pathname === '/api/v2/insights/medium/daily') {
      return mediumInsightDailyHandler(req, res);
    }
    if (url.pathname === '/api/v2/insights/medium/events') {
      return mediumInsightEventsHandler(req, res);
    }
    if (url.pathname === '/api/v2/insights/details') {
      return insightDetailsV2Handler(req, res);
    }
    if (url.pathname === '/api/v2/insights/follow-ups') {
      return insightFollowUpsV2Handler(req, res);
    }
    if (url.pathname === '/api/v2/synastry/chart') {
      return synastryChartHandler(req, res);
    }
    if (url.pathname === '/api/v2/synastry/report/resolve') {
      return synastryReportResolveHandler(req, res);
    }
    if (url.pathname === '/api/v2/synastry/report') {
      return synastryReportHandler(req, res);
    }
    if (url.pathname === '/api/v2/synastry/monthly/resolve') {
      return synastryMonthlyResolveHandler(req, res);
    }
    if (url.pathname === '/api/v2/synastry/monthly') {
      return synastryMonthlyHandler(req, res);
    }
    if (url.pathname === '/api/v2/synastry/follow-ups') {
      return synastryFollowUpsHandler(req, res);
    }
    return res.status(200).send('');
  }

  const { handler: routeHandler, params } = resolveRoute(url.pathname);

  if (!routeHandler) {
    return res.status(404).json({
      success: false,
      error: { code: 'ROUTE_NOT_FOUND', message: `Not Found: ${url.pathname}` },
    });
  }

  const routedReq = req as VercelRequest & {
    query: Record<string, any>;
    params?: Record<string, string>;
  };
  routedReq.query = { ...req.query, ...params };
  routedReq.params = params;

  return routeHandler(routedReq, res);
}
