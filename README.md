# 知之 ZHIZHI 后端

> **Status:** CURRENT
> **Release:** SHIPPABLE
> **Verification:** WORKTREE
> **Last verified:** 2026-12-14
> **Sources:** `api/api/`, `api/src/`, `supabase/`, `api/tests/`, `api/package.json`

本仓库包含知之 iOS 1.0（Build 18）使用的 TypeScript API 和 Supabase SQL。涵盖认证、档案、日运、知之卡片、流月运书、合盘、足迹与印证、会员、知之筹及邀请奖励。

这份 README 只负责开发入口。具体实现、接口清单、数据库迁移、环境变量、部署约束和后续计划统一维护在 [当前后端实现方案](docs/current-backend-implementation.md)，所有文档的权威级别与适用范围见 [文档地图](docs/README.md)。

## 当前系统边界

```text
iOS / API consumer
  -> Vercel route adapter (`api/api/[...path].ts`)
  -> route handler (`api/api/**`)
  -> service (`api/src/services/**`)
  -> repository / Supabase Auth (`api/src/database/**`)
  -> Supabase PostgreSQL

fortune / insights
  -> OpenRouter（OPENROUTER_API_KEY）
  -> 生成失败时返回不可用状态
```

- Vercel 入口是 `api/api/index.ts`，由 `api/api/[...path].ts` 分发请求。部分 V2 处理函数位于 `api/src/routes/`。
- 基础表见 `supabase/schema.sql`。增量 SQL 见 `supabase/migrations/`，其中两份 `046_*.sql` 分别用于合盘和邀请奖励，均需保留。
- 代码合并和本地测试不能证明生产迁移、支付或登录端到端状态。

## 本地启动

要求：Node.js 20+、npm、可用的 Supabase 项目配置。

```bash
cd api
npm ci
cp .env.example .env
# 填写 SUPABASE_URL、SUPABASE_ANON_KEY、SUPABASE_SERVICE_KEY
npm run doctor
npm run dev:node
```

默认 Node 本地服务入口由 `api/server.ts` 提供；Vercel 路由行为使用：

```bash
cd api
npm run dev
```

健康检查：`GET /api/health`。它会真实查询 `users` 表；`database: connected` 才表示这次请求的数据库检查成功。

## 验证

```bash
cd api
npm run type-check
npm run test:docs
```

业务回归测试仍按 `api/package.json` 中的 `test:*` 脚本分别运行。文档完整性检查只验证结构化事实覆盖和链接，不声称自动证明自然语言语义正确。

## 部署

部署根目录是 `api/`，Vercel 配置在 `api/vercel.json`：

```bash
cd api
npm run deploy
```

部署前请核对 Supabase、OpenRouter、第三方登录和 StoreKit 的服务端配置。变量说明见 [当前后端实现方案](docs/current-backend-implementation.md#6-环境变量与外部依赖)。

## 文档入口

- [文档地图：每份文档的状态、用途和证据](docs/README.md)
- [当前后端实现方案：系统、API、数据库、部署和实施计划](docs/current-backend-implementation.md)
- [神煞总表](神煞总表.md)
- [五行能量算法](docs/weighted-wuxing-v2-9-algorithm.md)

早期 API 合同、实施清单、Supabase/Vercel 教程仍保留供追溯，不再作为当前实现入口。
