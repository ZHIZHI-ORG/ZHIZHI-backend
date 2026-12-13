# OpenRouter 迁移计划 · 2026-09-27

用户要求：把知之的 AI 调用从 Gemini 官方直连切换到 OpenRouter，制定计划并完成实现。按现有模型讨论使用 `google/gemini-3.8-flash`，普通服务档位。

## 实施方案

复用当前 Node fetch、业务服务和校验器，新增唯一共用 `openRouterClient.ts`。直接删除 Google 原生网络协议、候选解析和旧直连客户端；不引入第二套 provider 引擎或 Google fallback。

```text
日运 / 大卡 / 中卡 / 详情与追问 / 既有 fortune 入口
  -> 各自 Prompt、JSON Schema、事实与输出校验
  -> OpenRouterClient (Bearer token, JSON Schema, default tier)
  -> OpenRouter /api/v1/chat/completions
  -> choices[0].message.content + usage
  -> 原有批次、详情、历史、前端 DTO
```

1. 新客户端处理请求、超时、有限瞬时错误重试、非成功 HTTP 与 HTTP 200 error、拒绝/截断/空内容、响应大小限制；只把最终 content 当正文，忽略 reasoning 文本。
2. 所有生成器改用 OpenRouter 的响应与 usage。completion_tokens 已包含 reasoning_tokens，保持现有业务用量字段语义，不能重复加价。
3. `geminiClient.ts` 改为 `fortuneAi.ts`，现存旧入口同样使用新客户端，移除 API key 缺失/请求失败时的示例内容回退。
4. 保持四个现有模型环境变量的继承关系，默认改为 OpenRouter 模型 ID；凭证改为 OPENROUTER_API_KEY。保持 iOS 接口、命理事实和数据库表结构。真实验收发现大卡时间引用约束未写入生成提示，最终以 Prompt V15 明确既有时间交集要求，并同步数据库详情入口的两个版本检查。
5. 添加客户端网络合同测试，更新四类 AI 输出测试夹具和原有业务回归；执行 type-check、build、日运、中卡、大卡、详情/追问及文档检查。
6. 准备仅含本次迁移的生产发布包，保留已上线其他行为。OpenRouter 密钥和余额就绪后，验证真实生成、记录、轮询与缓存，发布后再次核验正式域名。只恢复已确认由旧 Google 认证/计费失败留下的任务，保留 READY 与历史内容。

## 范围与风险

这次预计超过 8 个文件，主要是调用方、测试夹具与文档随协议同步修改。只有一个新共用客户端，无新第三方依赖，无新表或版本兼容迁移。主要风险是渠道对 JSON Schema 的支持差异：请求要求支持所用参数的端点，并保留现有服务端内容校验。

不包含：修改命理推理策略、换用其他模型、启用 Flex、自动换模型、改页面、修改认证/支付功能、发布工作区无关改动。推荐 Prompt 的唯一补充是明确后端已执行的事实有效期交集条件。

## 依赖

- OpenRouter：公开 model endpoints API 已返回 200，`google/gemini-3.8-flash` 支持 response_format / structured_outputs / reasoning。
- OPENROUTER_API_KEY：本机 api/.env 与 Vercel Production Secret 均已配置，完整密钥未写入聊天或 Git。旧 GEMINI_API_KEY 已从这两处配置移除。
- OpenRouter：用户充值已到账；/auth/key 返回 200，真实生成与用量记录均已核验。生产专用密钥有效期至 2027-03-26，累计用量上限 $100；被替换且从未使用的 ZHIZHI Production 密钥已停用。
- Vercel 与 Supabase：复用已配置项目，不新增基础设施。

## 验收

- 源码运行路径不再请求 generativelanguage.googleapis.com，不再读取 GEMINI_API_KEY。
- 一次真实新日运、40 张中卡、30 张大卡候选池（首批 10 张）、大小卡详情与追问能够完成；从数据库和 OpenRouter usage 核验模型与 Token。
- 日运、中卡和已有详情缓存可继续读取；推荐 V15 使用新生成身份，保留旧 READY 数据与历史，不将旧版本大卡冒充新版本。真实失败明确返回，不能变成示例正文。
- 部署状态与真实 provider 结果分别报告；缺密钥或额度时先完成本地工作，不能宣称线上切换完成。
