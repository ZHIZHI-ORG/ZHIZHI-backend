# ZHIZHI 当前后端实现方案与计划

> **Status:** CURRENT
> **Release:** EXPERIMENTAL
> **Verification:** WORKTREE
> **Last verified:** 2026-12-14
> **Sources:** `api/api/`, `api/src/`, `supabase/schema.sql`, `supabase/migrations/`, `api/tests/`, `api/vercel.json`

## 1. 文档职责与事实边界

本次核对范围是 iOS 1.0（Build 18）对应的仓库代码及本地测试。生产数据库、支付和真实账号验收需分别核实。

这份文档是当前后端实现的主入口，回答四个问题：系统现在怎么运行、每项能力落在哪段代码、还缺什么、下一阶段如何实施和验收。

事实优先级：

1. `api/api/**/*.ts` 决定仓库内有哪些路由入口和允许的方法。
2. handler、service、repository、model 决定请求字段、权限、业务流程和响应。
3. `supabase/schema.sql` 与 `supabase/migrations/*.sql` 决定预期数据库结构；源码存在不证明远端已经执行迁移。
4. `api/tests/*.ts` 决定当前自动验证覆盖。
5. 领域文档保留算法依据、样例和目标计划；与代码冲突时按上面四类证据重新判定状态。

### 1.1 Build 18 的内容与交易合同

- 日运提供综合解读与四条场景。免费用户可选两条，会员可读全部，追问答案按需加载。
- 大卡按每批 20 张生成，中卡为五类各 8 张。免费用户每滚动 7 天可新解锁大卡 2 张、中卡 3 张，会员每滚动 30 天可新解锁大卡 60 张、中卡 80 张。已解锁内容可回看。
- 月费、年费与 120、330、720、1,600 知之筹对应的商品标识在 `api/src/services/commerceService.ts`。付筹解锁由内容接口和预扣账本处理。
- 合盘、流月运书和足迹印证使用独立的 V2 接口。邀请奖励按香港自然周计算，每周限两人。满足建档条件后，邀请双方各获 30 知之筹。
- 生成服务使用 `openRouterClient.ts`，模型选择见 `aiModelRouter.ts`。历史方案见 [OpenRouter 迁移](designs/openrouter-migration-2026-09-27.md)。

## 2. 当前运行架构

```text
HTTP request
  -> api/api/index.ts
  -> api/api/[...path].ts（CORS、OPTIONS、精确/动态路由）
  -> api/api/** route handler（方法、字段、身份校验）
  -> api/src/services/**（业务编排）
  -> api/src/database/repositories/**（数据访问）
  -> api/src/database/supabase.ts（Service Role / user-context client）
  -> Supabase Auth + PostgreSQL

八字创建/查询
  -> baziService
  -> baziCalculator + 事实/关系/格局工具
  -> bazi_profiles.full_chart 等持久化字段

日运、洞察、合盘和流月运书
  -> 按用户和档案校验权限，读取已生成内容
  -> 需要生成时通过服务层、数据库任务和 OpenRouter 完成请求
  -> 按内容权限和请求语言返回结果

StoreKit 交易
  -> commerceService
  -> Apple Server Library（配置证书时）
  -> 受控的本地 JWS payload 解码回退（未强制签名校验时）
  -> commerce_* 与积分流水
```

关键约束：服务端主 Supabase client 使用 Service Role Key，会绕过 RLS（Row Level Security，数据库按用户隔离行数据的规则）。因此 API handler 的 Bearer Token 校验和 repository 的 `user_id/owner_user_id` 条件属于真实授权边界，不能只依赖数据库策略。

## 3. 路由与实现清单

统一响应主要由 `api/src/utils/response.ts` 和 `api/src/utils/errors.ts` 生成。`Protected` 表示 handler 会读取 Bearer Token；`Conditional` 表示不同方法的权限不同。

| Source | HTTP contract | Auth | Implementation |
|---|---|---|---|
| `api/api/index.ts` | `/api/*` adapter | N/A | 将 Vercel 入口导出到 catch-all router |
| `api/api/[...path].ts` | `OPTIONS` + route dispatch | Public adapter | CORS、精确路由、bazi/history/insights/content 动态参数 |
| `api/api/health.ts` | `GET /api/health` | Public | 查询 `users` 表并返回 database connected/disconnected |
| `api/api/auth/check-invite-code.ts` | `POST /api/auth/check-invite-code` | Public | 只校验 `invitationCode`，不消耗次数 |
| `api/api/auth/send-code.ts` | `POST /api/auth/send-code` | Public | 校验 email 并通过 Supabase Auth 发送 OTP |
| `api/api/auth/register.ts` | `POST /api/auth/register` | Public | camelCase 请求映射到 auth service；门禁由 `INVITE_CODE_REQUIRED` 控制 |
| `api/api/auth/login.ts` | `POST /api/auth/login` | Public | `password` 或 `verificationCode` 二选一 |
| `api/api/auth/social-login.ts` | `POST /api/auth/social-login` | Public | identity token、authorizationCode；Google 另需nonce；验证身份后兑换并加密保存可撤销授权 |
| `api/api/auth/refresh-token.ts` | `POST /api/auth/refresh-token` | Public | 使用 `refreshToken` 换取新 token 对 |
| `api/api/auth/logout.ts` | `POST /api/auth/logout` | Protected | 提取 Bearer Token 并使 Supabase session 失效 |
| `api/api/auth/reset-password.ts` | `POST /api/auth/reset-password` | Public | `email + verificationCode + newPassword` |
| `api/api/auth/delete-account.ts` | `POST /api/auth/delete-account` | Protected | 撤销绑定的Apple/Google授权后，原子删除Auth及业务数据；缺少授权时409要求原生身份确认 |
| `api/api/user/profile.ts` | `GET/PUT /api/user/profile` | Protected | 读取资料；更新 `display_name/avatar_url` |
| `api/api/user/profile/extended.ts` | `PUT /api/user/profile/extended` | Protected | 更新 bio/location/career/school/mbti/notes |
| `api/api/user/invite-code.ts` | `GET /api/user/invite-code` | Protected | 获取或生成当前香港自然周邀请码（每周限 2 位）并返回双边 `+30` 点激励与补填资格合同 |
| `api/api/user/invite-code/redeem.ts` + `api/api/[...path].ts` + `api/server.ts` | `POST /api/user/invite-code/redeem` | Protected | 新注册 7 天内一次性补填好友邀请码（防自邀与 A↔B 互填，已完成本人八字建档则即时发放双方各 `+30` 点） |
| `api/api/user/invitations.ts` | `GET /api/user/invitations` | Protected | 返回当前用户邀请记录及每位受邀好友的发奖状态（`granted / pending_profile / not_applicable`） |
| `api/api/bazi/create.ts` | `POST /api/bazi/create` | Protected | 校验出生信息、真太阳时输入并计算/保存完整命盘 |
| `api/api/bazi/list.ts` | `GET /api/bazi/list` | Protected | 按 owner、分页等条件列出当前用户档案 |
| `api/api/bazi/[id].ts` | `GET/PUT/DELETE /api/bazi/:id` | Protected | 仅操作当前用户拥有的档案 |
| `api/api/bazi/[id]/context.ts` | `PUT /api/bazi/:id/context` | Protected | 仅更新本人档案的现实语境与知之理解上下文，供日运和推荐 AI 作为参考而非命理事实 |
| `api/api/bazi/[id]/chart.ts` | `GET /api/bazi/:id/chart` | Protected | 返回完整命盘计算结果 |
| `api/api/bazi/[id]/ziwei.ts` | `GET /api/bazi/:id/ziwei` | Protected | 返回紫微斗数十二宫与六级运限排盘结果 |
| `api/api/bazi/[id]/luck.ts` | `GET /api/bazi/:id/luck` | Protected | 返回大运、流年、流月、流日时间线 |
| `api/api/bazi/[id]/luck-analysis.ts` | `GET /api/bazi/:id/luck-analysis` | Protected | 返回运势分析结构 |
| `api/api/bazi/[id]/luck-bundle.ts` | `GET /api/bazi/:id/luck-bundle` | Protected | 返回面向展示的组合数据 |
| `api/api/fortune/daily.ts` | `GET /api/fortune/daily?bazi_id=` | Retired | 入口返回 HTTP 410 |
| `api/api/fortune/drilldown.ts` | `POST /api/fortune/drilldown` | Retired | 入口返回 HTTP 410 |
| `api/api/v2/fortune/daily.ts` | `POST /api/v2/fortune/daily` + `GET ?generation_id=` | Protected | POST 解析/生成完整首页日运；GET 只读轮询，不 claim、不调用 AI |
| `api/src/routes/dailyFortuneRoutes.ts` | `POST /api/v2/fortune/daily/scene-unlock` 和 `POST /api/v2/fortune/daily/qa` | Protected | 场景解锁和按需问答 |
| `api/src/routes/monthlyFortuneRoutes.ts` + `api/api/[...path].ts` + `api/server.ts` | `GET /api/v2/fortune/monthly/summary` + `POST/GET /api/v2/fortune/monthly` | Protected | 节气月五卷流月运书摘要、租约单飞生成与只读轮询 |
| `api/src/routes/synastryRoutes.ts` + `api/api/[...path].ts` + `api/server.ts` | `POST /api/v2/synastry/chart` + `POST /api/v2/synastry/report/resolve` + `GET /api/v2/synastry/report` + `POST /api/v2/synastry/monthly/resolve` + `GET /api/v2/synastry/monthly` + `POST/GET /api/v2/synastry/follow-ups` | Protected | 合盘 V1：同步 `<150ms` 确定性双盘排盘/图谱/四维分/双视角、5 篇合盘报告租约生成与权限投影、当期流月引动与幂等关系追问 |
| `api/src/routes/calibrationRoutes.ts` + `api/api/[...path].ts` + `api/server.ts` | `GET/POST /api/v2/calibration/retrodiction` + `GET/PUT /api/v2/calibration/atlas` + `GET/POST /api/v2/calibration/seals` | Protected | 足迹与印证 V1：子平 × 盲派十年岁运波峰扫描与四路宫位分流、四维命盘图谱防抖聚合与重校/归档/节气相位恢复、反脆弱三态落印与同构干支记忆召回 |
| `api/api/v2/insights/medium/daily.ts` | `POST/GET /api/v2/insights/medium/daily` | Protected | 生成或查询当日中卡批次 |
| `api/api/v2/insights/medium/events.ts` | `POST /api/v2/insights/medium/events` | Protected | 记录中卡事件 |
| `api/api/v2/insights/medium/routeUtils.ts` | Shared route utility | N/A | 中卡请求校验 |
| `api/api/v2/insights/details.ts` | `POST/GET /api/v2/insights/details` | Protected | 解锁或查询卡片详情 |
| `api/api/v2/insights/follow-ups.ts` | `POST/GET /api/v2/insights/follow-ups` | Protected | 提交或查询追问 |
| `api/api/v2/insights/contentRouteUtils.ts` | Shared route utility | N/A | 详情与追问请求校验 |
| `api/api/v2/recommendations/next.ts` + `api/api/[...path].ts` + `api/server.ts` | `POST /api/v2/recommendations/next` | Protected | 按本人八字档案、时区、会话和前批次读取/claim 下一批；只有 owner 调一次 AI，返回或轮询 `ready/generating/retry_wait` |
| `api/api/v2/recommendations/[batchId].ts` + `api/api/[...path].ts` + `api/server.ts` | `GET /api/v2/recommendations/:batch_id` | Protected | 只读回本人批次并供客户端轮询；绝不因为 GET 触发新的 AI 调用 |
| `api/api/v2/recommendations/events.ts` + `api/api/[...path].ts` + `api/server.ts` | `POST /api/v2/recommendations/events` | Protected | 幂等记录 `exposure/open`；数据库从已保存卡片派生领域、主题、位置和展示面，客户端不能伪造标签 |
| `api/api/v2/recommendations/routeUtils.ts` | Shared route utility | N/A | 推荐三条接口共用的请求解析、错误合同、UUID/IANA 时区校验与 private/no-store 响应头 |
| `api/api/insights/cards.ts` | `GET /api/insights/cards?bazi_id=` | Retired | 入口返回 HTTP 410 |
| `api/api/insights/analysis.ts` | `GET /api/insights/analysis?bazi_id=` | Retired | 入口返回 HTTP 410 |
| `api/api/insights/detail/[category].ts` | `GET /api/insights/detail/:category?bazi_id=` | Retired | 入口返回 HTTP 410 |
| `api/api/history.ts` | `/api/history` adapter | N/A | 兼容导出 `history/index.ts` |
| `api/api/history/index.ts` | `GET/POST /api/history` | Protected | 分页查询或创建用户历史记录 |
| `api/api/history/[id].ts` | `GET/DELETE /api/history/:id` | Protected | 查看或删除用户自己的记录 |
| `api/api/history/[id]/favorite.ts` | `PUT /api/history/:id/favorite` | Protected | 要求 `is_favorited` 为布尔值 |
| `api/api/commerce/status.ts` | `GET /api/commerce/status` | Protected | 返回会员、app account token及服务端内容access/全文额度；保留历史积分余额字段 |
| `api/api/commerce/transactions/sync.ts` | `POST /api/commerce/transactions/sync` | Protected | 幂等同步 StoreKit JWS 交易并更新会员/积分 |
| `api/api/commerce/points/ledger.ts` | `GET /api/commerce/points/ledger` | Protected | 分页返回积分流水，page_size 最大 50 |
| `api/api/commerce/points/consume.ts` | `POST /api/commerce/points/consume` | Retired | 入口返回 HTTP 410 |
| `api/api/commerce/notifications/apple.ts` | `POST /api/commerce/notifications/apple` | Public, Apple-signed | 验证并处理 Production App Store Server Notifications V2 |
| `api/api/commerce/notifications/apple-sandbox.ts` | `POST /api/commerce/notifications/apple-sandbox` | Public, Apple-signed | 验证并处理 Sandbox App Store Server Notifications V2 |
| `api/src/routes/cronRoutes.ts` | `GET/POST /api/internal/cron/reap-reservations` | Cron | 清理逾期知之筹预扣 |
| `api/api/legal/privacy.ts` | `GET/HEAD /api/legal/privacy` | Public | 返回 App 与订阅页使用的隐私政策 HTML |
| `api/api/legal/support.ts` | `GET/HEAD /api/legal/support` | Public | 基础会员、额度、恢复/管理订阅及支持说明 |
| `api/api/content/list.ts` | `GET /api/content/list` | Public | 按作者、类型、状态、标签和分页筛选内容 |
| `api/api/content/create.ts` | `POST /api/content/create` | Protected | 校验并创建内容 |
| `api/api/content/[id].ts` | `GET/PUT/DELETE /api/content/:id` | Conditional | GET 可匿名；PUT/DELETE 需要作者身份 |

路由文件覆盖由 `npm run test:docs` 自动检查；请求/响应语义仍需以 handler、service 和 model 评审为准。

## 4. 关键实现方案

### 4.1 认证和邀请码

2026-09-30工作树新增`oauthGrantService.ts`。`authorizationCode`为社交登录必填字段；一次性代码只在内存中兑换，refresh token以AES-256-GCM加密后保存在035的`oauth_provider_grants`，附加认证数据绑定账号、provider、subject和client ID。表仅service_role可读写，随Auth账号删除级联清除。Supabase仍负责客户端identity token验证，兑换响应的subject/client/issuer必须与已验证身份匹配。

注销前读取已绑定身份，旧账号缺少令牌时返回`APPLE_REAUTH_REQUIRED`或`GOOGLE_REAUTH_REQUIRED`（409）。iOS原地唤起原生授权后重发`{provider, authorizationCode}`；服务端不创建或切换账号，代码必须对应当前账号绑定的subject。所有授权撤销成功后才执行原子删除，已确认撤销状态会保存到最终删除成功，避免数据库重试重复撤销。

035已在生产创建空表并验证RLS/角色权限；上述API逻辑尚未部署。上线顺序为配置登录密钥及加密密钥、部署API、完成真实原生登录与注销验收、重建并分发匹配客户端。新API不再接受缺少authorizationCode的旧社交登录请求；现有Build 7归档尚不含这轮OAuth改动。

实现链路：handler 接收 iOS camelCase 字段 → `authService.ts` 调用 Supabase Auth → `UserRepository` 维护业务用户 → `inviteCodeService.ts` 校验/消费邀请关系。`INVITE_CODE_REQUIRED` 默认示例值为 `false`，代码允许通过环境变量恢复强制门禁。

社交登录已经有后端 token 接口，不代表 Apple、Google 和 Supabase Provider 已完成配置。当前配置方案、iOS 剩余工作和真实验收用例保留在 [Auth Provider Configuration](../CONTRACT-V2/auth_provider_configuration.md)。旧的 [Authentication Requirements V4.1](../CONTRACT-V2/authentication_requirements.md) 使用了与当前 handler 不一致的字段与路径，只能作为需求追溯。

### 4.2 八字计算和命理事实

`baziService.ts` 负责档案权限与持久化，`baziCalculator.ts` 负责排盘、五行、神煞、大运和结构化结果。详细算法不在这里复制：

- 五行能量当前合同：[weighted_wuxing_v2_9](weighted-wuxing-v2-9-algorithm.md)。
- 神煞当前合同：[神煞总表](../神煞总表.md)。
- 命理事实和干支关系：[命理事实层规则](mingli-fact-layer-rules.md)。
- 格局候选与后续判断：[格局判断规则](mingli-pattern-judgement-rules.md)。

当前工作树正在让 `zipingAiBrief.gan_zhi_effects` 接受统一干支作用引擎的覆盖值，并更新对应测试顺序/文案。这是本地事实，提交和发布状态尚未确认。

### 4.3 日运、洞察和历史记录

`dailyFortuneService.ts` 负责首页日运与档案校验。日运的场景选择和会员追问由 `dailyFortuneRoutes.ts` 处理。知之大卡、中卡、详情和追问分别由 `recommendationService.ts`、`mediumInsightService.ts`、`insightCardContentService.ts` 处理。

`historyService.ts` 负责足迹回看，`calibrationService.ts` 维护校准和印证。生成失败时应使用接口返回的失败或重试状态。

### 4.4 StoreKit、会员和积分

`commerceService.ts` 对商品 ID、交易 ID、original transaction ID、app account token、购买时间和 JWS payload 做一致性检查。生产运行时即使漏配开关也会强制 Apple Server Library 验签；开发/测试环境只有在未要求严格验签时才允许未验签 payload 解码。`020_commerce_transaction_atomicity.sql` 把交易记录与会员/积分交付收进同一数据库事务，重复请求会幂等返回或修复旧的半完成交付，积分退款会按当前余额幂等扣回。两个 `SECURITY DEFINER` 商业 RPC 都只授权 service role，不能由 anon/authenticated 直接加减积分。

Production 与 Sandbox 分别使用独立 App Store Server Notifications V2 URL。通知外层 JWS、交易 JWS 与续订 JWS 都先验签；服务端按 `appAccountToken`，再按 transaction/original transaction 回查用户，原子更新续订、宽限期、billing retry、退款和撤销。`TEST` 通知会直接确认；`CONSUMPTION_REQUEST` 暂只确认接收，不提交 Apple 消耗信息，正式处理 consumable 退款争议前仍需补专门决策链路。

## 5. 数据库结构与迁移顺序

`supabase/schema.sql` 是基础结构，当前包含 `users`、`bazi_profiles`、`tiangan_dizhi_lookup`、索引、触发器和 RLS。增量迁移按文件名排序。两份 `046` 脚本分别修复合盘报告领取及实现邀请激励，不可按编号去重。

| Migration | Concrete change | Dependent code |
|---|---|---|
| `supabase/migrations/002_ai_interests.sql` | 兴趣、类别模板、每日问题种子、交互记录 | 早期问题个性化数据模型 |
| `supabase/migrations/003_invite_codes.sql` | `invite_codes`、`invite_usages`、RLS | auth/invite services |
| `supabase/migrations/004_bazi_extended.sql` | `bazi_profiles` 完整命盘 JSONB、出生地/MBTI、索引 | bazi service/repository |
| `supabase/migrations/005_user_interactions.sql` | 当前 `user_interactions` 行为记录与 RLS | fortune/insights personalization |
| `supabase/migrations/006_user_extended.sql` | users 扩展资料字段 | user profile extended |
| `supabase/migrations/007_history_records.sql` | 历史记录、去重索引、RLS | history/fortune services |
| `supabase/migrations/008_commerce.sql` | 商业账号、交易、会员、积分余额/流水及函数 | commerce service/repository |
| `supabase/migrations/009_bazi_true_solar_time.sql` | 经纬度、时区、真太阳时结果 | trueSolarTimeService/bazi profile |
| `supabase/migrations/010_invite_weekly_ownership.sql` | 香港自然周邀请码归属、唯一性与原子计数 | inviteCodeService |
| `supabase/migrations/011_daily_fortune_artifacts.sql` | 首页日运 artifact、状态约束、single-flight RPC、READY 不可变 | dailyFortuneService/repository |
| `supabase/migrations/012_daily_fortune_user_context.sql` | 每档案日运现实上下文与知之理解快照 | BaziProfile/dailyFortuneService |
| `supabase/migrations/013_recommendation_engine.sql` | `recommendation_batches`、`recommendation_events`、无内容的 provider-attempt ledger、single-flight/complete/release/event/preference-snapshot RPC、revision/时区槽位、RLS 与不可变 READY 约束 | RecommendationRepository/recommendation service/iOS Insights V1 |
| `supabase/migrations/014_recommendation_candidate_pool.sql` | 兼容旧 6+3 READY，新增 24 张不可变候选池、8+4 展示合同、池续批、成功调用 metrics、卡片时间窗口事件派生及 90 天窗口记忆 RPC | RecommendationRepository/recommendation service/iOS Insights V1 |
| `supabase/migrations/015_recommendation_deck_only_pool.sql` | 保留旧 6+3/8+4 可审计数据，新增 30 张根池、10+0 三批父子链、V3 finalize/续批 RPC，并从两类推荐记忆中排除历史 center 事件 | RecommendationRepository/recommendation service/iOS Insights V1 |
| `supabase/migrations/016_medium_insight_daily_batches.sql` | 中卡批次、事件、生成锁与原五域完成条件 | mediumInsightService；完成条件现由 030 替换 |
| `supabase/migrations/017_insight_card_content.sql` | 中卡 V2 语境合同、统一详情与追问表、RLS | insightCardContentService |
| `supabase/migrations/018_insight_card_content_v2.sql` | 连续正文、大小卡按需详情、生成配额与成本 | insightCardContentService |
| `supabase/migrations/019_insight_detail_length_tolerance.sql` | 正文长度转为 Prompt 目标，保留事实和来源校验 | 详情完成 RPC |
| `supabase/migrations/020_commerce_transaction_atomicity.sql` | StoreKit 交易与权益原子交付、积分退款幂等处理、商业 RPC service-role 限权 | commerce service/repository |
| `supabase/migrations/021_commerce_lifecycle_guards.sql` | 会员状态单调推进与未追回积分退款记录 | commerce service/repository |
| `supabase/migrations/022_insight_prompt_vnext.sql` | 详情来源 Prompt 版本与证据门槛更新 | 详情 claim RPC |
| `supabase/migrations/023_medium_insight_prompt_v9.sql` | 中卡 Prompt v9 来源校验 | 详情 claim RPC |
| `supabase/migrations/024_medium_insight_prompt_v10.sql` | 中卡 Prompt v10 来源校验 | 详情 claim RPC |
| `supabase/migrations/025_prompt_permissions_vnext.sql` | Prompt 权限版本来源校验 | 详情 claim RPC |
| `supabase/migrations/033_recommendation_complete_deck.sql` | 30张完整批次交付与详情来源校验，移除续批函数 | 2026-09-30已部署并经真实账号验证 |
| `supabase/migrations/034_account_deletion_search_path.sql` | 修正账号级联注销RPC的search_path | 2026-09-30已部署，邮箱账号真实注销通过 |
| `supabase/migrations/035_oauth_provider_grants.sql` | 服务端专用第三方授权加密存储表 | 2026-09-30已部署空表；OAuth API仍等待密钥配置及发布 |
| `supabase/migrations/026_complete_fact_projection_vnext.sql` | 完整事实投影与来源版本校验 | 详情 claim RPC；现由 030 更新来源版本 |
| `supabase/migrations/027_auth_user_delete_cascade.sql` | Auth 用户与业务用户外键级联 | 账号删除 |
| `supabase/migrations/028_insight_detail_history_persistence.sql` | 既有日运与详情回填可重读历史 | history records |
| `supabase/migrations/029_atomic_account_deletion_rpc.sql` | service-role 账号原子删除 RPC | auth service |
| `supabase/migrations/030_remove_study_category.sql` | 学习替换为整体；中卡五域各八张，大卡五类；详情来源限制 | medium / recommendation / insight content |
| `supabase/migrations/031_recommendation_prompt_v15.sql` | 将详情 RPC 的两个大卡来源检查同步为 Prompt V15，保留其余验证与权限 | 2026-09-27 已应用并逐字比对函数变更 |
| `supabase/migrations/032_base_membership_access.sql` | 基础会员access、分卡型全文额度、统一10:30、同源永久复读、历史原始访问权限收口 | 本地真实PG验证通过，未应用生产 |

| `supabase/migrations/036_generation_recovery_and_prompt_contract.sql` | 瞬时生成失败进入冷却、每个生成记录每 24 小时最多 9 次领取、旧瞬时失败恢复；Prompt 版本不再作为详情来源权限门禁 | 2026-10-01 已应用生产并读回验证 |
| `supabase/migrations/037_atomic_business_registration.sql` | 业务用户、邀请归属与次数原子创建；仅 service_role 可调用，失败不删除 Auth 用户 | 2026-10-01 已应用生产并读回验证 |
| `supabase/migrations/038_bilingual_content_renditions.sql` | 中英双语内容转写表 `content_renditions`、single-flight 领取/完成/重试/失败 RPC、原内容表 `source_locale` 与双语 Prompt 版本兼容 | 本地实现与单元测试已接入，待 staging/生产迁移验证 |
| `supabase/migrations/039_monthly_fortune_reports.sql` | 流月运书 `monthly_fortune_artifacts` 表、无终态 failed 租约 RPC、`get_content_access` 增量 `monthly_fortune_enabled` 与 `content_renditions` 的 `monthly_fortune` 来源扩展 | 本地工作树实现，待远端数据库迁移验证 |
| `supabase/migrations/040_synastry.sql` | 合盘 V1 表 `synastry_partner_slots`、`synastry_reports`、`synastry_monthly_windows`、`synastry_follow_ups`、原子租约/额度 RPC、`get_content_access` 增量合盘权限字段与 `content_renditions` 合盘双语转写扩展 | 本地工作树实现，待远端数据库迁移验证 |
| `supabase/migrations/041_footprints_calibration.sql` | 足迹与印证 V1 表 `calibration_episodes`（含 `bazi_tags` GIN 索引）与 `calibration_atlas_snapshots`、RLS 与所有权不变触发器 | 2026-12-09 已应用生产 |
| `supabase/migrations/042_synastry_owner_guard_hotfix.sql` | 合盘本人 `is_owner` 与关系人槽位防绕过热修 | 2026-12-09 已应用生产 |
| `supabase/migrations/043_security_locks_ownership_and_chart_revision.sql` | 租约用户锁、档案所有权与命盘版本哈希收口 | 2026-12-09 已应用生产 |
| `supabase/migrations/044_two_phase_credits_ledger_and_apple_consumption.sql` | 两阶段点数预扣账本（`reserve/commit/release`）、年卡 `+120` 迎新点数与 Apple FIFO 消费上报审计 | 2026-12-09 已应用生产 |
| `supabase/migrations/045_quota_v2_deck20_lazy_qa_and_synastry_trial2.sql` | `base_membership_v2` 滚动窗口额度、大卡 20 张批次、日运 4 选 2 `scene-unlock` + 懒加载 `/qa` 与合盘 `trial_2` | 2026-12-09 已应用生产 |
| `supabase/migrations/046_fix_synastry_claim_report_ambiguity.sql` | 消除合盘报告领取函数中的列名歧义 | `claim_synastry_report` |
| `supabase/migrations/046_referral_rewards_and_weekly_limit_2.sql` | 邀请奖励、每周两位名额及注册后补填 | `inviteCodeService.ts` |
| `supabase/migrations/047_complimentary_membership.sql` | 支持可撤销的赠送会员资格 | `content_member_until` |

源码不能判断远端迁移是否完成。部署验收必须读取目标项目的 migration/table/function 状态，并对 RLS 与 service-role 行为分别验证。

## 6. 环境变量与外部依赖

| Variable | Required by code | Behavior when absent |
|---|---|---|
| `SUPABASE_URL` | Backend startup | 模块加载失败 |
| `SUPABASE_SERVICE_KEY` | Backend startup/data access | 模块加载失败 |
| `SUPABASE_ANON_KEY` | Auth/user-context client | auth 请求会回退使用 service key；生产仍应显式配置 |
| `SUPABASE_REQUEST_TIMEOUT_MS` | Optional | 默认 5000ms |
| `INVITE_CODE_REQUIRED` | Optional | 只有字符串 `true` 开启注册门禁 |
| `OAUTH_GRANT_ENCRYPTION_KEY` | OAuth grant storage | 32字节随机密钥的base64；缺失或无效时不兑换/读取授权、不存明文，记录原因并继续已验证的登录。注销仍要求成功撤销；更换前必须重加密存量授权 |
| `APPLE_SIGN_IN_CLIENT_ID` / `APPLE_SIGN_IN_TEAM_ID` / `APPLE_SIGN_IN_KEY_ID` / `APPLE_SIGN_IN_PRIVATE_KEY` | Apple code exchange/revocation | 缺少配置时不能保存或撤销Apple授权，但不阻断已通过Supabase身份验证的登录；与StoreKit验签配置分开 |
| `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` | Google server code exchange | 使用与iOS GIDServerClientID相同的Web客户端；缺少时不兑换或保存授权，不阻断已验证登录，注销所需的重新授权仍会报错 |
| `OPENROUTER_API_KEY` | Required for AI | 缺少时生成不可用，不返回示例内容 |
| `DAILY_FORTUNE_V2_GENERATION_ENABLED` | Optional | 默认开启；关闭后不新生成，仍可读取 READY |
| `DAILY_FORTUNE_AI_MODEL` | Daily fortune V2 generation | 未配置时 V2 生成失败且不产出内容 |
| `DAILY_FORTUNE_AI_TIMEOUT_MS` | Optional | V2 AI 请求默认 90000ms，范围 1–100000ms；领取租约默认 150 秒 |
| `DAILY_FORTUNE_MAX_ACTIVE_GENERATIONS` | Optional | V2 数据库生成并发上限默认 20 |
| `SYNASTRY_V1_GENERATION_ENABLED` | Optional | 默认开启；关闭后不触发新的合盘 AI 生成，仍可读既有 READY 报告/流月与同步排盘 |
| `SYNASTRY_AI_MODEL` | Synastry V1 generation | 未配置时回退 `DAILY_FORTUNE_AI_MODEL`（默认 `google/gemini-3.8-flash`）；缺失 key 或上游异常时返回 `503 SYNASTRY_UNAVAILABLE`，无 mock 回退 |
| `SYNASTRY_AI_TIMEOUT_MS` | Optional | 合盘 AI 请求默认 90000ms，范围 1–120000ms |
| `RECOMMENDATIONS_V1_ENABLED` | Optional | 只有字符串 `true` 开启新的推荐批次生成；关闭时上方推荐明确不可用，不注入 mock/fallback |
| `RECOMMENDATION_AI_MODEL` | Recommendation V1 generation | 未配置时可读取 `DAILY_FORTUNE_AI_MODEL`；两者都无时新批次直接不可用，不生成替代内容 |
| `RECOMMENDATION_AI_TIMEOUT_MS` | Optional | 未配置时可回退 `DAILY_FORTUNE_AI_TIMEOUT_MS`，默认 90000ms，范围 1–100000ms，预留落库时间 |
| `RECOMMENDATION_MAX_ACTIVE_GENERATIONS` | Optional | Recommendation 数据库生成并发上限；未配置使用服务端默认值 |
| `RECOMMENDATION_MAX_NEW_BATCHES_PER_24H` | Optional | 每用户滚动 24 小时新建批次上限，默认 6，范围 1–50；不限制同一批的 join/retry |
| `RECOMMENDATION_MAX_PROVIDER_ATTEMPTS_GLOBAL_PER_24H` | Optional | 全项目滚动 24 小时 provider 尝试上限，默认 100，范围 1–1000000；上线前必须按预算明确设置 |
| `COMMERCE_PURCHASES_ENABLED` | Optional release switch | 只有字符串 `true` 允许客户端展示可购买状态；默认关闭，不代表具体功能 gate |
| `COMMERCE_SANDBOX_DELIVERY_ENABLED` | Production Sandbox guard | 默认关闭；只有 `true` 且用户在测试账号 allowlist 时，生产后端才交付 Sandbox/App Review 交易 |
| `COMMERCE_SANDBOX_TEST_USER_IDS` | Production Sandbox allowlist | 逗号分隔的专用测试账号 `users.id`；禁止加入普通生产用户 |
| `APPLE_IAP_BUNDLE_ID` | StoreKit server verification | 生产值为 `com.ZHI9-25`；无完整配置时不能创建 verifier |
| `APPLE_IAP_ENVIRONMENT` | Optional | 生产应为 `Production`；未配置默认 Sandbox |
| `APPLE_IAP_APP_APPLE_ID` | Optional by Apple environment | 生产值为 `6758699042`；未配置时传 undefined |
| `APPLE_IAP_ROOT_CERTIFICATES_BASE64` | StoreKit server verification | 无证书时走回退或失败 |
| `APPLE_IAP_REQUIRE_SIGNED_VERIFICATION` | Optional outside production | `true` 时缺配置/验签失败直接拒绝；production/production Vercel 环境无条件严格验签 |

不要在文档、日志或测试 fixture 中写真实 key、token、证书或用户数据。

## 7. 外部运行证据

下表刻意把“代码具备能力”和“外部系统已可用”分开。本轮没有执行网络或控制台探测。

| Dependency | Verification | Checked on | Evidence | Current conclusion | Required next action |
|---|---|---|---|---|---|
| Vercel production deployment | EXTERNAL_UNVERIFIED | 2026-07-11 | Not probed in this documentation pass | 只确认 `api/vercel.json` 和 deploy script 存在 | 记录 deployment URL、commit、health 响应和日志 |
| Supabase schema/migrations/RLS | EXTERNAL_UNVERIFIED | 2026-08-05 | Not probed in this implementation pass | 只确认本地 SQL 002-015，Recommendation RPC/RLS 尚未 readback | 在 staging 依序执行 013、014、015 并读取 table/function/RLS 状态 |
| Supabase Auth email/Apple/Google providers | EXTERNAL_UNVERIFIED | 2026-07-11 | Not probed in this documentation pass | 后端调用路径存在，Provider 状态未知 | 分别用有效/无效 token 验证登录合同 |
| OpenRouter generation | VERIFIED_PRODUCTION_PATH | 2026-09-27 | 协议/内容回归、100 例结构评测、构建和 PostgreSQL smoke 通过；真实生成与正式域名登录/读取/新追问通过 | 模型 google/gemini-3.8-flash；推荐 V15；详情来源版本 031 已应用 | 本次未操作实体 iPhone，实机显示另行确认 |
| Gemini generation | EXTERNAL_UNVERIFIED | 2026-07-23 | V2 transport/Prompt/schema unit tests only | V2 没有 fallback；真实模型尚未调用 | 在 staging 配置固定模型，验证内容质量和失败路径 |
| Recommendation V1 Gemini / behavioral loop | EXTERNAL_UNVERIFIED | 2026-08-05 | 本地 16-window/96-KB 检索、30 张 Structured Output、10+10+10 编排、机械事实/时间窗口引用和离线结构评测 | 未调用真实模型；未证明 30 张输出的延迟/截断、命理事件题材质量或 exposure/open 线上闭环 | 固定模型与匿名测试档案跑三批展示及下一候选池；人工审读样本、输入预算、token、延迟和下一次 AI 输入 |
| Apple StoreKit server verification | PARTIAL_EXTERNAL | 2026-08-19 | 12 个 commerce service tests、Sandbox TEST notification local smoke、iOS Commerce contract tests；production Supabase function/privilege readback；App Store Connect API readback | migration 020 已应用且商业 RPC 只允许 service role；五个商品已补齐双语元数据、175 个地区、价格、订阅组本地化和审核截图，均为 `READY_TO_SUBMIT`；生产 Vercel 尚未部署本轮 StoreKit 代码/验签变量，两个通知 URL 与真实 Apple JWS 尚未验证 | 隔离部署后配置 Production/Sandbox V2 URL，执行真实 Sandbox 购买、续订、恢复和退款 |
| iOS end-to-end flows | EXTERNAL_UNVERIFIED | 2026-08-05 | 10+0 合同、剩 5 张预取边界和逐项展开隔离测试通过；Simulator build passed; no live API run | 上方推荐与下方真实 analysis/detail 链路已在源码解耦，未证明线上可用 | 部署 staging 后用真实账号、三柱和四柱档案验收三批大卡与独立逐项展开 |

## 8. 验证方案

在 `api/` 运行 `npm ci`、`npm run type-check`、`npm run build` 和 `npm run test:docs`。业务测试脚本见 `api/package.json`，持续集成步骤见 `.github/workflows/docs-integrity.yml`。

`test:membership-postgres` 和 `test:membership-lease-commit-postgres` 使用本机临时 PostgreSQL 实例执行迁移与并发测试。线上部署、生产数据和真实第三方授权需要独立核验。

## 2026-10-08 授权保存与登录可用性

`socialLogin` 继续先通过 Supabase 校验身份令牌与 nonce，再执行授权凭据保存。`rememberLoginAuthorization` 只吸收授权保存服务的 `ServiceUnavailableError`：缺少或错误的密钥配置、上游服务不可用、授权表或存储不可用会记录 provider 与原因，不再把已验证登录变成503。缺失配置不会消耗一次性授权码，也不会伪造已保存授权；身份或授权码无效等校验错误继续抛出。

账号注销使用独立的严格撤销流程。需要重新授权却缺少配置、撤销失败或存储失败时，不执行账号删除；这次没有放宽注销条件。

本地验证：回归先复现 `OAUTH_CONFIGURATION_MISSING` 导致登录503，再通过修复；28项OAuth测试覆盖两种登录方式、全部必需授权配置、主身份验证失败、身份绑定不匹配和注销边界，认证基础/账号安全回归及类型检查通过。源码尚未部署，真实 Apple/Google 原生授权与撤销仍未验收。
